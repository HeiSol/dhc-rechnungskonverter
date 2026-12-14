"""Lokale Speicherung (SQLite + Dateisystem) und Protokoll."""
from __future__ import annotations

import hashlib
import json
import logging
import re
import shutil
import sqlite3
from datetime import datetime
from pathlib import Path

from .config import DATABASE, EXPORTS, LOGS, PROCESSED, UPLOADS

DB = DATABASE / "rechnungen.sqlite"

logging.basicConfig(
    filename=str(LOGS / "rechnungskonverter.log"), level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s", encoding="utf-8",
)
log = logging.getLogger("rk")


def _conn():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    c.execute(
        """CREATE TABLE IF NOT EXISTS rechnungen (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sha256 TEXT NOT NULL,
            original_name TEXT,
            stored_path TEXT,
            uploaded_at TEXT,
            status TEXT,
            seller_name TEXT,
            invoice_number TEXT,
            invoice_date TEXT,
            gross_total TEXT,
            data_json TEXT,
            extract_json TEXT,
            confirmed_at TEXT,
            zugferd_path TEXT,
            xrechnung_path TEXT
        )"""
    )
    return c


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def safe_name(name: str) -> str:
    stem = Path(name).stem
    ext = Path(name).suffix.lower()
    stem = re.sub(r"[^A-Za-z0-9ÄÖÜäöüß._ -]", "_", stem).strip(" .")[:80] or "beleg"
    return stem + ext


def store_upload(name: str, data: bytes) -> dict:
    h = sha256(data)
    with _conn() as c:
        dup = c.execute("SELECT id, original_name FROM rechnungen WHERE sha256=?", (h,)).fetchone()
    target = UPLOADS / f"{h[:12]}_{safe_name(name)}"
    if not target.exists():
        target.write_bytes(data)
        target.chmod(0o444)  # Original schreibgeschützt ablegen
    with _conn() as c:
        cur = c.execute(
            "INSERT INTO rechnungen (sha256, original_name, stored_path, uploaded_at, status) VALUES (?,?,?,?,?)",
            (h, name, str(target), datetime.now().isoformat(timespec="seconds"), "hochgeladen"),
        )
        rid = cur.lastrowid
    log.info("Upload %s (%s) als #%s", name, h[:12], rid)
    return {"id": rid, "sha256": h, "duplicate_of": dict(dup) if dup else None}


def update(rid: int, **fields):
    if not fields:
        return
    for k in ("data_json", "extract_json"):
        if k in fields and not isinstance(fields[k], str):
            fields[k] = json.dumps(fields[k], ensure_ascii=False)
    cols = ", ".join(f"{k}=?" for k in fields)
    with _conn() as c:
        c.execute(f"UPDATE rechnungen SET {cols} WHERE id=?", (*fields.values(), rid))


def get(rid: int) -> dict | None:
    with _conn() as c:
        r = c.execute("SELECT * FROM rechnungen WHERE id=?", (rid,)).fetchone()
    if not r:
        return None
    d = dict(r)
    d["data"] = json.loads(d["data_json"]) if d.get("data_json") else None
    d["extract"] = json.loads(d["extract_json"]) if d.get("extract_json") else None
    return d


def list_all() -> list[dict]:
    with _conn() as c:
        rows = c.execute("SELECT id, original_name, uploaded_at, status, seller_name, invoice_number, invoice_date, "
                         "gross_total, confirmed_at, zugferd_path, xrechnung_path, sha256 FROM rechnungen ORDER BY id DESC").fetchall()
    return [dict(r) for r in rows]


def find_duplicates(rid: int, sha: str, seller: str, number: str) -> list[dict]:
    out = []
    with _conn() as c:
        for r in c.execute("SELECT id, original_name, seller_name, invoice_number FROM rechnungen WHERE id<>? AND sha256=?", (rid, sha)):
            out.append({**dict(r), "grund": "identische Datei"})
        if number:
            for r in c.execute(
                "SELECT id, original_name, seller_name, invoice_number FROM rechnungen WHERE id<>? AND sha256<>? "
                "AND lower(trim(invoice_number))=lower(trim(?))", (rid, sha, number)):
                same_seller = (r["seller_name"] or "").strip().lower()[:10] == (seller or "").strip().lower()[:10]
                out.append({**dict(r), "grund": "gleiche Rechnungsnummer" + (" und gleicher Rechnungssteller" if same_seller else "")})
    return out


def output_dir(rid: int) -> Path:
    p = PROCESSED / f"rechnung_{rid:05d}"
    p.mkdir(parents=True, exist_ok=True)
    return p


def delete(rid: int):
    r = get(rid)
    if not r:
        return
    with _conn() as c:
        others = c.execute("SELECT COUNT(*) FROM rechnungen WHERE sha256=? AND id<>?", (r["sha256"], rid)).fetchone()[0]
        c.execute("DELETE FROM rechnungen WHERE id=?", (rid,))
    if not others and r.get("stored_path") and Path(r["stored_path"]).exists():
        p = Path(r["stored_path"])
        p.chmod(0o644)
        p.unlink()
    shutil.rmtree(PROCESSED / f"rechnung_{rid:05d}", ignore_errors=True)
    log.info("Rechnung #%s gelöscht", rid)


def delete_everything():
    """Löscht alle Arbeitskopien, Exporte und die Datenbank der Anwendung."""
    for folder in (UPLOADS, PROCESSED, EXPORTS):
        for p in folder.iterdir():
            if p.is_dir():
                shutil.rmtree(p, ignore_errors=True)
            else:
                try:
                    p.chmod(0o644)
                except OSError:
                    pass
                p.unlink(missing_ok=True)
    if DB.exists():
        DB.unlink()
    log.info("Alle gespeicherten Rechnungen wurden gelöscht")

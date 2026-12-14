"""Pfade und Vereinskonfiguration."""
from __future__ import annotations

import json
import os
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent
RESOURCES = BASE / "resources"
# Für Tests kann ein anderes Datenverzeichnis gesetzt werden
DATA = Path(os.environ.get("RK_DATA_DIR", BASE))
UPLOADS = DATA / "uploads"
PROCESSED = DATA / "processed"
EXPORTS = DATA / "exports"
DATABASE = DATA / "database"
LOGS = DATA / "logs"
CONFIG_DIR = DATA / "config"
CONFIG_FILE = CONFIG_DIR / "verein.json"

for _d in (UPLOADS, PROCESSED, EXPORTS, DATABASE, LOGS, CONFIG_DIR):
    _d.mkdir(parents=True, exist_ok=True)

DEFAULT_CONFIG = {
    "verein_name": "",
    "verein_strasse": "",
    "verein_plz": "",
    "verein_ort": "",
    "verein_land": "DE",
    "verein_ust_id": "",
    "verein_steuernummer": "",
    "verein_iban": "",
    "standard_kaeuferreferenz": "",
    "tesseract_pfad": "",
    "ocr_sprache": "deu+eng",
    "ocr_mindest_konfidenz": 70,
}


def load_config() -> dict:
    cfg = dict(DEFAULT_CONFIG)
    if CONFIG_FILE.exists():
        try:
            cfg.update(json.loads(CONFIG_FILE.read_text(encoding="utf-8")))
        except Exception:
            pass
    return cfg


def save_config(cfg: dict) -> None:
    CONFIG_FILE.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")

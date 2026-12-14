// Bereitet alle Laufzeit-Dateien vor, damit die Seite NICHTS von fremden Servern nachlädt:
// pdf.js-Worker, Tesseract (Worker, WebAssembly, deutsches Sprachmodell), xmllint (XSD-Prüfung),
// SaxonJS (Regelprüfung) sowie die kompilierten Regelwerke EN 16931 und XRechnung.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const nm = path.join(root, 'node_modules');
const pub = path.join(root, 'public');
const res = path.join(root, '..', 'resources');
const mk = (p) => fs.mkdirSync(p, { recursive: true });
const cp = (from, to) => { mk(path.dirname(to)); fs.copyFileSync(from, to); };

// pdf.js
cp(path.join(nm, 'pdfjs-dist/build/pdf.worker.min.mjs'), path.join(pub, 'lib/pdfjs/pdf.worker.min.mjs'));
// Tesseract
cp(path.join(nm, 'tesseract.js/dist/worker.min.js'), path.join(pub, 'lib/tesseract/worker.min.js'));
for (const f of ['tesseract-core-lstm.wasm.js', 'tesseract-core-simd-lstm.wasm.js', 'tesseract-core-relaxedsimd-lstm.wasm.js']) {
  cp(path.join(nm, 'tesseract.js-core', f), path.join(pub, 'lib/tesseract/core', f));
}
cp(path.join(nm, '@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz'), path.join(pub, 'lib/tesseract/lang/deu.traineddata.gz'));
// Schrift für das neue, auslesbare Dokument (DejaVu, freie Lizenz)
for (const f of ['DejaVuSansCondensed.ttf', 'DejaVuSansCondensed-Bold.ttf']) cp(path.join(nm, 'dejavu-fonts-ttf/ttf', f), path.join(pub, 'fonts', f));
cp(path.join(nm, 'dejavu-fonts-ttf/LICENSE'), path.join(pub, 'fonts/LICENSE-DejaVu.txt'));
// xmllint (XSD)
for (const f of ['index-browser.mjs', 'xmllint-browser.mjs', 'xmllint.wasm', 'COPYING']) cp(path.join(nm, 'xmllint-wasm', f), path.join(pub, 'lib/xmllint', f));
for (const f of fs.readdirSync(path.join(res, 'facturx-en16931'))) {
  if (f.endsWith('.xsd')) cp(path.join(res, 'facturx-en16931', f), path.join(pub, 'rules/xsd', f));
}
cp(path.join(res, 'facturx-en16931/FACTUR-X_EN16931_codedb.xml'), path.join(pub, 'rules/FACTUR-X_EN16931_codedb.xml'));

// SaxonJS (npm-Paket, für den Browser gebündelt)
const esbuild = path.join(nm, '.bin/esbuild');
const stubs = path.join(root, 'scripts/stubs');
execFileSync(esbuild, [path.join(stubs, 'saxon-entry.cjs'), '--bundle', '--format=iife', '--platform=browser', '--minify',
  `--outfile=${path.join(pub, 'lib/saxonjs/saxon.browser.js')}`,
  `--alias:fs=${path.join(stubs, 'empty.cjs')}`, `--alias:axios=${path.join(stubs, 'empty.cjs')}`,
  `--alias:path=${path.join(stubs, 'path.cjs')}`, `--alias:stream=${path.join(stubs, 'stream.cjs')}`,
  `--alias:url=${path.join(stubs, 'url.cjs')}`, `--alias:util=${path.join(stubs, 'util.cjs')}`], { stdio: 'inherit' });
cp(path.join(nm, 'saxon-js/LICENSE.txt'), path.join(pub, 'lib/saxonjs/LICENSE.txt'));

// Regelwerke nach SEF kompilieren (nur wenn noch nicht vorhanden oder älter)
const xslt3 = path.join(nm, '.bin/xslt3');
for (const [src, out] of [
  [path.join(res, 'facturx-en16931/FACTUR-X_EN16931.xslt'), path.join(pub, 'rules/en16931.sef.json')],
  [path.join(res, 'xrechnung/XRechnung-CII-validation.xsl'), path.join(pub, 'rules/xrechnung.sef.json')],
]) {
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs > fs.statSync(src).mtimeMs) continue;
  mk(path.dirname(out));
  execFileSync(xslt3, [`-xsl:${src}`, `-export:${out}`, '-nogo', '-relocate:on'], { stdio: 'inherit' });
}
cp(path.join(res, 'xrechnung/LICENSE-KoSIT-Apache-2.0.txt'), path.join(pub, 'rules/LICENSE-KoSIT-Apache-2.0.txt'));
console.log('Assets bereit.');

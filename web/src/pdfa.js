// ZUGFeRD-/Factur-X-PDF (PDF/A-3b) aus Seitenbildern bauen – wie rk/pdfa.py:
// Seiten als JPEG (keine Schriften/Transparenz), sRGB-OutputIntent, XMP mit PDF/A-3- und
// Factur-X-Kennung, factur-x.xml (Alternative) und Originalbeleg (Supplement) als Anhänge.
import { PDFDocument, PDFName, PDFHexString, PDFString, AFRelationship, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { drawInvoice } from './document.js';

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const isoDate = (d) => d.toISOString().replace(/\.\d{3}Z$/, 'Z');

function xmp({ title, author, subject, producer, date }) {
  const dt = isoDate(date);
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:format>application/pdf</dc:format>
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(title)}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${xmlEsc(author)}</rdf:li></rdf:Seq></dc:creator>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xmlEsc(subject)}</rdf:li></rdf:Alt></dc:description>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdf:Producer>${xmlEsc(producer)}</pdf:Producer>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreatorTool>${xmlEsc(producer)}</xmp:CreatorTool>
      <xmp:CreateDate>${dt}</xmp:CreateDate>
      <xmp:ModifyDate>${dt}</xmp:ModifyDate>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
      <pdfaExtension:schemas>
        <rdf:Bag>
          <rdf:li rdf:parseType="Resource">
            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
            <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
            <pdfaSchema:prefix>fx</pdfaSchema:prefix>
            <pdfaSchema:property>
              <rdf:Seq>
                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentFileName</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The name of the embedded XML document</pdfaProperty:description></rdf:li>
                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>DocumentType</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The type of the hybrid document in capital letters, e.g. INVOICE or ORDER</pdfaProperty:description></rdf:li>
                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>Version</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The actual version of the standard applying to the embedded XML document</pdfaProperty:description></rdf:li>
                <rdf:li rdf:parseType="Resource"><pdfaProperty:name>ConformanceLevel</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>The conformance level of the embedded XML document</pdfaProperty:description></rdf:li>
              </rdf:Seq>
            </pdfaSchema:property>
          </rdf:li>
        </rdf:Bag>
      </pdfaExtension:schemas>
    </rdf:Description>
    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>
      <fx:Version>1.0</fx:Version>
      <fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

function randomHex(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * Baut das neue, auslesbare ZUGFeRD-Dokument:
 *  Seite 1 ff.: Rechnungsdaten als echter Text (eingebettete Schrift DejaVu Sans)
 *  danach:      Bilder der Originalseiten (zur Ansicht)
 *  Anhänge:     factur-x.xml (Alternative) und unveränderter Originalbeleg (Supplement)
 * opts: { inv, meta, xml, original, originalName, originalMime, icc, fonts: {regular, bold}, originalImages: [{jpeg, widthPt, heightPt}], title, author, subject }
 */
export async function buildZugferdPdf(opts) {
  const date = new Date();
  const producer = 'DHC Rechnungskonverter (Browser)';
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.registerFontkit(fontkit);
  const fonts = { regular: await doc.embedFont(opts.fonts.regular, { subset: true }), bold: await doc.embedFont(opts.fonts.bold, { subset: true }) };
  const imgs = opts.originalImages || [];
  drawInvoice(doc, opts.inv, opts.meta, fonts, { originalPages: imgs.length });
  for (const [i, p] of imgs.entries()) {
    const img = await doc.embedJpg(p.jpeg);
    const band = 26;
    const page = doc.addPage([p.widthPt, p.heightPt + band]);
    page.drawRectangle({ x: 0, y: p.heightPt, width: p.widthPt, height: band, color: rgb(0.969, 0.969, 0.973) });
    page.drawRectangle({ x: 0, y: p.heightPt + band - 3, width: p.widthPt, height: 3, color: rgb(0.753, 0.051, 0.055) });
    page.drawText(`Originalbeleg „${opts.meta.originalName}“ – Seite ${i + 1} von ${imgs.length} (Abbild, unverändert als Anhang enthalten)`,
      { x: 20, y: p.heightPt + 8, size: 8, font: fonts.bold, color: rgb(0.165, 0.176, 0.196) });
    page.drawImage(img, { x: 0, y: 0, width: p.widthPt, height: p.heightPt });
  }
  // Info-Dictionary passend zu den XMP-Daten
  doc.setTitle(opts.title, { showInWindowTitleBar: true });
  doc.setAuthor(opts.author || '');
  doc.setSubject(opts.subject || '');
  doc.setProducer(producer);
  doc.setCreator(producer);
  doc.setCreationDate(date);
  doc.setModificationDate(date);
  doc.setLanguage('de-DE');

  // Anhänge (Namen sortiert: Großbuchstaben vor Kleinbuchstaben)
  // XML-Originale nicht als *.xml anhängen, damit Leseprogramme nur factur-x.xml als E-Rechnung finden
  const origName = 'Originalbeleg_' + opts.originalName + (/xml/.test(opts.originalMime) ? '.original' : '');
  await doc.attach(opts.original, origName, {
    mimeType: opts.originalMime, description: 'Unveränderter Originalbeleg des Rechnungsstellers',
    creationDate: date, modificationDate: date, afRelationship: AFRelationship.Supplement,
  });
  await doc.attach(new TextEncoder().encode(opts.xml), 'factur-x.xml', {
    mimeType: 'text/xml', description: 'Factur-X/ZUGFeRD Rechnungsdaten (EN 16931)',
    creationDate: date, modificationDate: date, afRelationship: AFRelationship.Alternative,
  });

  const ctx = doc.context;
  // XMP-Metadaten (unkomprimiert)
  const meta = ctx.stream(new TextEncoder().encode(xmp({ title: opts.title, author: opts.author || '', subject: opts.subject || '', producer, date })),
    { Type: 'Metadata', Subtype: 'XML' });
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(meta));
  // OutputIntent mit sRGB-Profil
  const icc = ctx.flateStream(opts.icc, { N: 3 });
  const oi = ctx.obj({
    Type: 'OutputIntent', S: 'GTS_PDFA1', OutputConditionIdentifier: PDFString.of('sRGB IEC61966-2.1'),
    Info: PDFString.of('sRGB IEC61966-2.1'), RegistryName: PDFString.of('http://www.color.org'), DestOutputProfile: ctx.register(icc),
  });
  doc.catalog.set(PDFName.of('OutputIntents'), ctx.obj([oi]));
  // Datei-ID
  const id = PDFHexString.of(randomHex(16));
  ctx.trailerInfo.ID = ctx.obj([id, id]);
  return doc.save({ useObjectStreams: false });
}

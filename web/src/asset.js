// Absolute URL einer mitgelieferten Datei (funktioniert unabhängig vom Unterordner auf GitHub Pages)
export const asset = (p) => new URL(p, document.baseURI).href;

module.exports = {
  URL: globalThis.URL,
  resolve: (from, to) => new URL(to, from || 'http://localhost/').href,
  parse: (u) => { const x = new URL(u, 'http://localhost/'); return { protocol: x.protocol, href: x.href, pathname: x.pathname, host: x.host }; },
  pathToFileURL: (p) => new URL('file://' + p),
  fileURLToPath: (u) => new URL(u).pathname,
  format: (u) => String(u.href || u),
};

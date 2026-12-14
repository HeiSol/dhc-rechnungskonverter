module.exports = {
  sep: '/', delimiter: ':',
  join: (...a) => a.join('/').replace(/\/+/g, '/'),
  resolve: (...a) => a.join('/').replace(/\/+/g, '/'),
  dirname: (p) => p.replace(/\/[^/]*$/, '') || '/',
  basename: (p) => p.replace(/.*\//, ''),
  extname: (p) => (p.match(/\.[^./]*$/) || [''])[0],
  isAbsolute: (p) => p.startsWith('/'),
  normalize: (p) => p,
};

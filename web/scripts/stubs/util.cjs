module.exports = { TextEncoder: globalThis.TextEncoder, TextDecoder: globalThis.TextDecoder, inspect: (x) => String(x), promisify: (f) => f, format: (...a) => a.join(' ') };

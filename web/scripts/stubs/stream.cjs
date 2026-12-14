function Stream() {}
Stream.prototype.pipe = function () { throw new Error('stream nicht verfügbar'); };
module.exports = { Stream, Readable: Stream, Writable: Stream, Transform: Stream, PassThrough: Stream };

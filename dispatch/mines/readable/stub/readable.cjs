'use strict';
const { Readable: NodeReadable } = require('node:stream');
class Readable extends NodeReadable {
  constructor () { super(); }
  async text () { return ''; }
  async json () { return null; }
  async arrayBuffer () { return new ArrayBuffer(0); }
  async bytes () { return new Uint8Array(0); }
  async blob () { return new Blob([]); }
  get bodyUsed () { return false; }
}
module.exports = { Readable };

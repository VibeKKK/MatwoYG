'use strict';
class SnapshotRecorder {
  constructor () { this.n = 0; }
  record () { this.n += 1; return Promise.resolve({}); }
  findSnapshot () { return undefined; }
  size () { return this.n; }
  clear () { this.n = 0; }
  async saveSnapshots () {}
  async loadSnapshots () { return 0; }
}
module.exports = {
  SnapshotRecorder,
  formatRequestKey: () => ({ method: undefined, url: '', headers: {}, body: '' }),
  createRequestHash: () => 'x',
  filterHeadersForMatching: () => ({}),
  filterHeadersForStorage: () => ({}),
  createHeaderFilters: () => ({ match: new Set(), ignore: new Set(), exclude: new Set() }),
};

'use strict';
class Dispatcher {
  dispatch() { throw new Error('not implemented'); }
  close() { return Promise.resolve(); }
  destroy() { return Promise.resolve(); }
}
class Interceptor {
  constructor() { this.dispatched = false; }
  onRequest() { return 'not implemented'; }
}
module.exports = { Dispatcher, Interceptor };

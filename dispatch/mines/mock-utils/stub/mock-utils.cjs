'use strict';
module.exports = {
  deleteMockDispatch: () => false,
  getMockDispatch: () => ({}),
  getResponseData: () => '',
  getStatusText: () => '',
  getHeaderByName: () => undefined,
  buildHeadersFromArray: () => ({}),
  normalizeSearchParams: () => new URLSearchParams(),
  normalizeOrigin: (o) => o,
};

'use strict';
class MockNotMatchedError extends Error {
  constructor (message) {
    super(message);
    this.name = 'MockNotMatchedError';
    this.code = 'UND_MOCK_ERR_MOCK_NOT_MATCHED';
    Error.captureStackTrace?.(this, MockNotMatchedError);
  }
}
module.exports = { MockNotMatchedError };

'use strict'
class Response { constructor () { throw new Error('未实现：Response') } }
module.exports = { Response, makeResponse: () => { throw new Error('未实现') }, filterResponse: () => { throw new Error('未实现') }, cloneResponse: () => { throw new Error('未实现') }, fromInnerResponse: () => { throw new Error('未实现') }, getResponseState: () => { throw new Error('未实现') }, isNetworkError: () => false, makeNetworkError: () => { throw new Error('未实现') }, makeAppropriateNetworkError: () => { throw new Error('未实现') } }

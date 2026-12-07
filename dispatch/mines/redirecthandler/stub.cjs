'use strict'

// 空壳：只有形状（能 new），没有任何跳转语义。
// 用途：证明判官不是「跑起来就绿」——它必须在空壳上给出 0 分。
// 之前 gradient.json 里写着 stub: 0 但盘上没有这个文件（等于不可复现），补上。
module.exports = class RedirectHandler {
  constructor () {
    this.history = []
  }
  onResponseStart () {}
  onResponseData () { return true }
  onResponseEnd () {}
  onResponseError () {}
}

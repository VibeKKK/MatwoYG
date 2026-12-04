'use strict'

// 从零实现：定长环形缓冲的链式队列（undici lib/dispatcher/fixed-queue 的判官是它自带的测试）
// 设计要点（先读测试再写码）：
//   1. 每块容量固定 2048，用掩码取模（kSize 必须是 2 的幂）
//   2. top === bottom 判空；(top + 1) & mask === bottom 判满 —— 牺牲一格换两次比较
//   3. 满时在 head 后追加新块，head 指向新块；tail 块空了才推进到 tail.next
//   4. 未写入的槽是 undefined，shift 到 undefined 视为空返回 null

const kSize = 2048
const kMask = kSize - 1

class Ring {
  constructor () {
    this.bottom = 0
    this.top = 0
    this.items = new Array(kSize).fill(undefined)
    this.next = null
  }

  isEmpty () {
    return this.top === this.bottom
  }

  isFull () {
    return ((this.top + 1) & kMask) === this.bottom
  }

  push (value) {
    this.items[this.top] = value
    this.top = (this.top + 1) & kMask
  }

  shift () {
    const value = this.items[this.bottom]
    if (value === undefined) return null
    this.items[this.bottom] = undefined
    this.bottom = (this.bottom + 1) & kMask
    return value
  }
}

module.exports = class FixedQueue {
  constructor () {
    this.head = this.tail = new Ring()
  }

  isEmpty () {
    return this.head.isEmpty()
  }

  push (value) {
    if (this.head.isFull()) {
      const fresh = new Ring()
      this.head.next = fresh
      this.head = fresh
    }
    this.head.push(value)
  }

  shift () {
    const tail = this.tail
    const value = tail.shift()
    if (tail.isEmpty() && tail.next !== null) {
      this.tail = tail.next
      tail.next = null
    }
    return value
  }
}

'use strict';
// 空壳：只有形状，没有任何算法 —— 用来证明「尺子不能白拿」
const NOT = (n) => { throw new Error('未实现：' + n); };
module.exports = {
  stripIPv6Brackets: (a) => NOT('stripIPv6Brackets'),
  buildAddressBuffer: () => NOT('buildAddressBuffer'),
  parseAddress: () => NOT('parseAddress'),
};

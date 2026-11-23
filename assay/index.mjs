// assay/index.mjs —— 门面。atwo 和 owta 都从这里进，不要各自 import 内部模块。
export { toClaim, parseTriplet, idents, novelty } from './claim.mjs';
export { TESTS, runTests } from './tests.mjs';
export { assay, assayAll, briefOf, tally, V } from './verdict.mjs';

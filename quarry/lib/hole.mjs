// 把一份实现变成「只留一个洞」的种子：其他函数原样保留，只把目标函数的函数体掏空。
//
// 为什么需要（2026-11-20 实测）：整文件重写的题，模型一次要读 15KB、写 15KB、还要满足 30 条用例，
// 结果两代 20 次尝试全是 0 分。根子不是模型笨，是题太大 —— 它一次只能顾一两件事。
// 掏洞之后题目变成「填空」：其余 3 个函数本来就是对的，它只需要把缺的这个写出来，
// 而且能立刻从分数上看到自己有没有补对（30 例里属于这个函数的那几条会从红变绿）。
//
// 与「给现实现当种子」的区别：给现实现是满分起点，进化没空间（学不到东西）；
// 掏洞是「其他都对、就这一个缺」，起点既不是 0 也不是满分，才是真的可爬。

/**
 * 从源码里切出一个导出函数的完整文本（含 `export function` 到配对的右大括号）。找不到返 null。
 *
 * 必须先把**参数表**跳过去再找函数体的 `{`：`export function pickReviewer(author, opts = {})`
 * 里的 `{` 是参数默认值，直接当函数体起点会让花括号配对错位，掏洞结果变成半截签名
 * （2026-11-20：`export function pickReviewer(author, opts = {` 后面直接接 TODO，
 * 整个模块 link 失败，判 0/40，看起来像「实现写坏了」）。
 */
export function sliceFunction(src, name) {
  const text = String(src || '');
  const re = new RegExp('export\\s+(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(text);
  if (!m) return null;
  const start = m.index;
  // 先配平参数表：从左括号走到对应的右括号
  let p = m.index + m[0].length - 1; // 指向 '('
  let pdepth = 0;
  for (; p < text.length; p += 1) {
    const ch = text[p];
    if (ch === '(') pdepth += 1;
    else if (ch === ')') {
      pdepth -= 1;
      if (pdepth === 0) break;
    }
  }
  if (pdepth !== 0) return null;
  // 参数表之后再找函数体起点
  const i = text.indexOf('{', p + 1);
  if (i < 0) return null;
  let depth = 0;
  for (let k = i; k < text.length; k += 1) {
    const ch = text[k];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return { start, end: k + 1, text: text.slice(start, k + 1), bodyStart: i };
    }
  }
  return null;
}

/**
 * 生成「只留一个洞」的种子。
 * 返回 { source, hole, line, bytes } —— line 是洞在第几行（给人看），bytes 是产出的字节数。
 * 掏空方式保留函数签名与 `export`，函数体换成 `return undefined;`（不是 throw：
 * throw 会让整条用例链在第一条就断，后面的用例连跑都跑不到，分数就没有梯度了）。
 */
export function holeSeed(src, name) {
  const slice = sliceFunction(src, name);
  if (!slice) return null;
  const bodyAt = slice.bodyStart !== undefined ? slice.bodyStart : slice.text.indexOf('{');
  const head = slice.text.slice(0, bodyAt - slice.start + 1);
  const tail = '}';
  const hole =
    head + '\n  // TODO: 这个函数还没实现 —— 只补这里，别动其他函数。\n  return undefined;\n' + tail;
  const source = String(src).slice(0, slice.start) + hole + String(src).slice(slice.end);
  const line = String(src).slice(0, slice.start).split(/\r?\n/).length;
  return { source, hole: name, line, bytes: Buffer.byteLength(source, 'utf8') };
}

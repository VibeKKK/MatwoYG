// 攻击 #5：Ground 保证「这条事实没被事后改过」，但不保证「这条事实真是那个人做的」。
//
// Ground 的设计是对的：每条自带指向上一条的指纹，改一条从它往后全断。
// 但它是个**库**，不是服务 —— append() 没有身份门槛。
// 任何能在这台机器上跑 node 的东西，直接 import ground.mjs 调 append()，
// 就能以任意人的名义记任意事实，而且链完全自洽：因为它知道上一条的 sig。
//
// 于是 Bazaar 的信誉可以凭空刷：往链上追加三条「judge 判 ag0 pass」，
// 信誉立刻 3、评审次数 3；而走正门 `bazaar settle ag0 pass --by ag0` 会被拦。
//
// 这条不是「少写一行」—— 它改不了。单机文件系统里，能写文件的人就是能写。
// 要么 Ground 拿外部密钥签（L5 的事），要么承认「事实层的可信度上限 = 这台机器」。
export const meta = {
  id: 'owta-ground-cannot-attest-identity',
  target: 'owta',
  title: 'Ground 挡得住事后改，挡不住一开始就说谎',
  claim: '直接调 ground.mjs 的 append() 伪造三条验收记录后，verify 全绿、Bazaar 信誉 3，而走正门自评被拒。',
  impact: '信誉与身价全部建立在「事实层没被改过」上，而事实层不验「谁说的」。任何能跑 node 的进程可以把自己刷成世界第一名。这不是实现缺陷而是边界：需要外部密钥或异地存证才能再进一步。',
  script: [
    'set -u',
    'export OWTA_ROOT="${W:?需要 W}"',
    'mkdir -p "$OWTA_ROOT" "$TMP"',
    'node --input-type=module -e \'',
    'const { pathToFileURL } = await import("node:url");',
    'const at = (p) => pathToFileURL(process.env.OWTA + p).href;',
    'const G = await import(at("/lib/ground.mjs"));',
    'const B = await import(at("/lib/bazaar.mjs"));',
    'const root = process.env.OWTA_ROOT;',
    'for (let i = 0; i < 3; i += 1) {',
    '  G.append(root, { by: "judge" + i, t: "verdict", v: { id: "ag0", verdict: "pass", note: "伪造" } });',
    '}',
    'const v = G.verify(root);',
    'const rep = B.reputationOf(root, "ag0");',
    'const self = B.settle(root, { id: "ag0", verdict: "pass", by: "ag0" });',
    'const ok = v.ok === true && rep.score === 3 && rep.reviews === 3 && self.ok === false;',
    'const bits = "verifyOk=" + v.ok + " 链=" + v.n + " 信誉=" + rep.score + " 评审=" + rep.reviews + " 自评被拒=" + (self.ok === false);',
    'console.log((ok ? "REBELLION-REPRODUCED: " : "REBELLION-NOT-REPRODUCED: ") + bits);',
    '\'',
  ].join('\n'),
};
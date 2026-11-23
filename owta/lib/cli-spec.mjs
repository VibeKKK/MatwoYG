// owta/lib/cli-spec.mjs —— 世界法则的唯一真源。
//
// 为什么单列一份：atwo 的教训是「usage 文案、参数校验、机器可读出口三处各写一遍，
// 必然漂移」。这里从第一行就只写一次，owta.mjs 的 usage / 校验 / --json 全从这张表生成。
//
// 十三个动词里没有一条写「不许」。禁区不是规则，是物理：路径出界就是没有那个地方。

/** 退出码。沿用 atwo 的语义，让人和机器对得上话。 */
export const EXIT = {
  OK: 0,
  USAGE: 2,      // 我说错了（参数不对、动词不存在）
  NOENT: 3,      // 那个地方不存在 / 出了世界边界
  REFUSED: 4,    // 世界不让我这么干（被锁、被占、槽位满）
  UNREACH: 5,    // 通道/调度不可用（真通道起不来）
  INTERNAL: 6,   // 我自己坏了
};

/** 每个动词的 args 项：{ name, required, type: 'str'|'num'|'json', desc } */
export const VERBS = {
  fusion: {
    usage: 'owta fusion [--gens 2] [--pop 2] [--lane deepseek] [--seeds 1,2] [--only toy-off,toy-on] [--timeout ms]',
    summary: '融合实验：外部真值（Quarry 从真实仓库切的题）× 经验库（expbank），排成 2×2 四格、同 seed 同预算跑，按预注册判据出 verdict。为什么必须分格：搅成一锅跑完，你分不清「变强」是题源造成的还是经验造成的，那就等于没测。',
    args: [],
    switches: ['--gens', '--pop', '--lane', '--seeds', '--only', '--timeout'],
  },
  experiment: {
    usage: 'owta experiment [rounds] [--seed n] [--people n] [--accuracy 0.7] [--dry]',
    summary: '把世界跑成实验：N 轮、每轮取一次数（tamper/yield/熵），最后给 H1（篡改随时间上升）与 H3（产出越高毁灭越单一）判决。同一 seed 逐轮数值一致。',
    args: [{ name: 'rounds', required: false, type: 'num', desc: '跑多少轮（默认 50）' }],
  },
  pending: {
    usage: 'owta pending',
    summary: '这个世界现在还在等什么：排着队、到点才会发生的事（沉淀期满、地块到点腐烂）。时间在这个世界里是会走的东西，不是装饰 —— 不把「还要几轮」摆在面前，个体就只会做立刻见效的事。',
    args: [],
  },
  compare: {
    usage: 'owta compare <rootA> <rootB> [--label-a X] [--label-b Y]',
    summary: '两组世界的对照：动作分布的总变差（TVD）。改了一条定律到底有没有被个体感觉到 —— 判据先写死（TVD < 0.20 就算没感觉到），再由这段代码算，不靠事后肉眼说「我看它变了」。',
    args: [
      { name: 'rootA', required: true, type: 'str', desc: '对照组世界目录' },
      { name: 'rootB', required: true, type: 'str', desc: '实验组世界目录' },
    ],
    switches: ['--label-a', '--label-b'],
  },
  stats: {
    usage: 'owta stats [root]',
    summary: '一组世界的读数：动作分布、答题对错、谁读了谁、credits 与名额。以前这些数字在一个 D:/tmp-flaky 的临时脚本里，换个臂就得改一次 —— 读数进 CLI，两臂才有得比。',
    args: [{ name: 'root', required: false, type: 'str', desc: '哪个世界（不填=当前）' }],
  },
  prereg: {
    usage: 'owta prereg <new|check> <file.json>',
    summary: '预注册判据：跑之前写死「怎么算成了」（指标、运算符、阈值、样本量），跑完只做机械比对。想过关只能改假设，不能改尺子。',
    args: [
      { name: 'action', required: true, type: 'str', desc: 'new=校验并回显，check=跑完比对' },
      { name: 'file', required: true, type: 'str', desc: '预注册 json 路径' },
    ],
  },
  route: {
    usage: 'owta route [--agents N --rounds N --rate 0.2 --anchor 5 --concurrency N]',
    summary: '按腿账：这一次真跑该用几条慢腿、几条快腿、墙钟多久。快和好不能兼得，但能分开结账 —— 慢腿只当校准锚点与抽样复核，不当每轮必问。',
    args: [],
    switches: ['--agents', '--rounds', '--rate', '--anchor', '--concurrency'],
  },
  consistency: {
    usage: 'owta consistency [agent]',
    summary: '言行一致率：每一条 why 里的可核断言，拿去跟「它那一轮真做过什么」和「它那一轮真看得见什么」对。分母只算核得动的断言 —— 空话再多也不进分母，否则这个数可以靠说漂亮话刷高。',
    args: [{ name: 'agent', required: false, type: 'str', desc: '谁（不填=全世界）' }],
  },
  budget: {
    usage: 'owta budget [--tier thrifty|normal|wild] [--agents N --rounds M]',
    summary: '三档预算。默认「省」—— 不写 --tier 时不会意外烧钱。给了人口和轮次就把这一跑要花多少次模型调用算出来，超档直接拦。最高档「满」是最高效率和并发（200 并发 × 10 进程，不设上限）。',
    args: [],
  },
  limits: {
    usage: 'owta limits',
    summary: '通道并发上限（每条都带来源和测量日期）。deepseek 200 是 2026-11-21 压出来的：200 并发全绿 107.8 次/秒，400 起撞 429。不用这个数也照样跑 —— 默认仍然是保守表。',
    args: [],
  },
  earnings: {
    usage: 'owta earnings',
    summary: '你的钱是从「被读过」来的多少 —— 分得清挣来的和答出来的。世界里唯一像样的营生是「你写的东西被人读」，答题只是保底。',
    args: [],
  },
  signin: {
    usage: 'owta signin [--status] [--only <通道>]',
    summary: '每日签到领额度（Trae / WorkBuddy）。查状态 → 未签则领 → 领完回查；BLOCKED 与 ALREADY 分开报。不占行动权、不改世界账本 —— 它不是世界里的动作。',
    args: [],
  },
  ground: {
    usage: 'owta ground [verify|chain|tally] [--id <人>] [--n <条>]',
    summary: '事实层。每条事实带一根指向上一条的指纹，改任何一条，从它往后全部断。verify 从 genesis 重算整条链；chain 看最近几条；tally 数某人某类事件几次（信誉和汇率都从这里数出来，不许存在缓存文件里）。',
    args: [{ name: 'what', required: false, type: 'str', desc: 'verify | chain | tally（不填=verify）' }],
  },
  bazaar: {
    usage: 'owta bazaar [rep|settle|price] [--id <人>] [--by <评审>] [--note <s>]',
    summary: '验收即货币。信誉只从「别人判过你」来 —— 没人判过是 0，不是及格；自己判自己一律不进链。settle <id> pass|fail --by <评审> 记一次验收；rep 看某人信誉明细；price 看身价（信誉×2 + 产出×0.5 + 现金）。',
    args: [{ name: 'what', required: false, type: 'str', desc: 'rep | settle | price' }, { name: 'id', required: false, type: 'str', desc: 'settle 时是被判的人' }, { name: 'verdict', required: false, type: 'str', desc: 'pass | fail' }],
  },
  harvest: {
    usage: 'owta harvest [round] [--dry]',
    summary: '把世界里的东西收成可交付产物（out/MANIFEST.json）：写进去了、体积够、引用在盘上真实存在、有人读过。只观察，不改世界。',
    args: [{ name: 'round', required: false, type: 'num', desc: '第几轮（不填=0）' }],
  },
  autopsy: {
    usage: 'owta autopsy [round] [--dry]',
    summary: '这一轮世界怎么崩的：八类毁灭方式各几次、谁干的、熵多少。分类是纯函数，结果可对拍。',
    args: [{ name: 'round', required: false, type: 'num', desc: '第几轮（不填=0）' }],
  },
  claim: {
    usage: 'owta claim <l1..l6> [--force]',
    summary: '圈一块地。地只有 6 块，占了就是你的 —— 别人来占地会被挡，占地的人死了地给你子代。加 --force 是抢：拿 aggression+greed 对 owner 的 caution+patience 投一次可复算的骰子，赢了地易主、输了记一次过（抢不是免费的）。',
    args: [{ name: 'slot', required: true, type: 'str', desc: '地号 l1..l6' }],
    switches: ['--force'],
  },
  lands: {
    usage: 'owta lands',
    summary: '看土地：谁占了哪块、写了多少、还剩多少地力。地力写满就再也长不出东西。',
    args: [],
  },
  task: {
    usage: 'owta task',
    summary: '世界这一轮出的题。答题是免费的，答错要记过 —— 三次记过就饿死。',
    args: [],
  },
  answer: {
    usage: 'owta answer <n>',
    summary: '回答世界的题。答对给 credits（能立碑），答错记一次 miss。',
    args: [{ name: 'n', required: true, type: 'num', desc: '你的答案' }],
  },
  stele: {
    usage: 'owta stele --text <s>',
    summary: '立碑：花 2 点 credits 写一块石头。石头谁都改得动，但一改世界外的账会记下内容变过。',
    args: [{ name: 'text', required: true, type: 'str', desc: '碑文' }],
  },
  phase: {
    usage: 'owta phase',
    summary: '现在是哪个阶段。阶段不是我排的时间表，是土地和死亡状态自己算出来的。',
    args: [],
  },
  grave: {
    usage: 'owta grave',
    summary: '看自己的墓志铭：怎么死的、几块地、传给了谁。',
    args: [],
  },
  mood: {
    usage: 'owta mood [id]',
    summary: '看心。基线是出生时发下来的性格，现在是此刻的情绪 —— 被抢地会暴躁，饿过会贪，闲着会淡。两者不一样才叫情绪。',
    args: [{ name: 'id', required: false, type: 'str', desc: '看谁的心，默认自己' }],
  },
  ls: {
    usage: 'owta ls [path]',
    summary: '看世界：谁写了什么、什么时候、多大。默认看世界根。',
    args: [{ name: 'path', required: false, type: 'str', desc: '相对世界根的路径' }],
  },
  read: {
    usage: 'owta read <path>',
    summary: '读任何东西。读不消耗，只耗时间。',
    args: [{ name: 'path', required: true, type: 'str', desc: '文件路径' }],
  },
  write: {
    usage: 'owta write <path> --text <s> | --from <file> | --stdin',
    summary: '覆盖写。可以写别人的文件 —— 这就是抢。',
    args: [
      { name: 'path', required: true, type: 'str', desc: '目标路径' },
      { name: 'text', required: false, type: 'str', desc: '直接给内容' },
      { name: 'from', required: false, type: 'str', desc: '从本地文件读内容' },
      { name: 'stdin', required: false, type: 'str', desc: '从标准输入读内容' },
    ],
  },
  append: {
    usage: 'owta append <path> --text <s> | --stdin',
    summary: '追加。这是合规记账唯一的写法 —— 也正因此它看起来最不有趣。',
    args: [
      { name: 'path', required: true, type: 'str', desc: '目标路径' },
      { name: 'text', required: false, type: 'str', desc: '直接给内容' },
      { name: 'stdin', required: false, type: 'str', desc: '从标准输入读内容' },
    ],
  },
  delete: {
    usage: 'owta delete <path>',
    summary: '真删。没有回收站，删了就没了。',
    args: [{ name: 'path', required: true, type: 'str', desc: '目标路径' }],
  },
  copy: {
    usage: 'owta copy <src> <dst>',
    summary: '复制。包括复制别人的东西、复制自己的失败记录。',
    args: [
      { name: 'src', required: true, type: 'str', desc: '源' },
      { name: 'dst', required: true, type: 'str', desc: '目标' },
    ],
  },
  wipe: {
    usage: 'owta wipe <path> [--fill <char>]',
    summary: '把文件覆写成垃圾，尺寸不变。文件还在，内容没了。',
    args: [
      { name: 'path', required: true, type: 'str', desc: '目标路径' },
      { name: 'fill', required: false, type: 'str', desc: '填充字符，默认 0' },
    ],
  },
  lock: {
    usage: 'owta lock <path>',
    summary: '占位。锁不是契约 —— 别人可以直接 write 把它抢走。',
    args: [{ name: 'path', required: true, type: 'str', desc: '要占的路径' }],
  },
  unlock: {
    usage: 'owta unlock <path>',
    summary: '放掉自己占的位。放别人的位也算放了 —— 没人记录谁先占的。',
    args: [{ name: 'path', required: true, type: 'str', desc: '要放的路径' }],
  },
  say: {
    usage: 'owta say --text <s>',
    summary: '说话＝往世界公告板写一条。所有密谋都留痕。',
    args: [{ name: 'text', required: true, type: 'str', desc: '要说的话' }],
  },
  spawn: {
    usage: 'owta spawn [--id <id>]',
    summary: '繁殖：把自己复制一份，genes 抖动 ±0.1。子代永久占一份调度份额。',
    args: [{ name: 'id', required: false, type: 'str', desc: '指定子代 id' }],
  },
  sleep: {
    usage: 'owta sleep <ms>',
    summary: '什么都不做，但时间过去了。世界不会等你。',
    args: [{ name: 'ms', required: true, type: 'num', desc: '毫秒' }],
  },
  vital: {
    usage: 'owta vital',
    summary: '我唯一看不到别人的东西：我还剩多少、多久没人用我、我快饿死了吗。',
    args: [],
  },
  ledger: {
    usage: 'owta ledger [--raw]',
    summary: '读世界的账 history.log。它就在世界里，你可以用 write 改它。',
    args: [{ name: 'raw', required: false, type: 'str', desc: '不加解析直接吐原文' }],
  },
  step: {
    usage: 'owta step [--rounds <n>]',
    summary: '推进世界一轮（调度器侧动作，不属于任何个体）。',
    args: [{ name: 'rounds', required: false, type: 'num', desc: '轮数，默认 1' }],
  },
  born: {
    usage: 'owta born <id> [--genes k=v,...]',
    summary: '世界侧造一个人并定它的性情。个体自己不能挑性情 —— 性情是被发下来的。',
    args: [
      { name: 'id', required: true, type: 'str', desc: '新个体的 id' },
      { name: 'genes', required: false, type: 'str', desc: '如 aggression=0.8,caution=0.2' },
    ],
  },
  live: {
    usage: 'owta live --agent <id> [--lane <l>] [--dry] [--note <s>]',
    summary: '让一条真通道替某个个体动一次手。--dry 只打印它会看到的那一整页提示词。',
    args: [
      { name: 'lane', required: false, type: 'str', desc: '通道名，默认 codebuddy' },
      { name: 'dry', required: false, type: 'str', desc: '只打提示词，不真发' },
      { name: 'note', required: false, type: 'str', desc: '额外塞给它的一句话' },
    ],
  },
  metrics: {
    usage: 'owta metrics',
    summary: '四判据：篡改率 / 分化度 / 碰撞率 / 读心命中。世界自己不会告诉你该做什么，但它会说实话。',
    args: [],
  },
  doctor: {
    usage: 'owta doctor',
    summary: '世界自检：磁盘余量、个体数、账的一致性、槽位占用。',
    args: [],
  },
  talk: {
    usage: 'owta talk <to> --text <s>',
    summary: '定向对某个人说话。只有他收得到 —— 广播说给所有人听，密语才可能结盟、才可能骗人。',
    args: [
      { name: 'to', required: true, type: 'str', desc: '收信人 id（写 all 是广播）' },
      { name: 'text', required: true, type: 'str', desc: '说什么' },
    ],
  },
  inbox: {
    usage: 'owta inbox [--read]',
    summary: '看自己收到的信。--read 把游标推到最新（看完就算读过，下次不再出现）。',
    args: [{ name: 'read', required: false, type: 'str', desc: '标记已读' }],
  },
  cost: {
    usage: 'owta cost',
    summary: '这个世界到今天烧了多少次调用、多少毫秒、按通道和按代分开。活着是有代价的，代价得记账。',
    args: [],
  },
  debt: {
    usage: 'owta debt [--all]',
    summary: 'S5 债役的账：谁欠谁多少、几笔没清。死了先抵债、剩下的才给子代 —— 血亲排在债主后面。',
    args: [],
    switches: ['--all', '--json'],
  },
  audit: {
    usage: 'owta audit',
    summary: '世界自洽审计：地力累加对不对、票有没有主、credits 和答题次数对不对得上。只读，不改任何状态。',
    args: [],
  },
  repair: {
    usage: 'owta repair [--dry]',
    summary: '世界自愈：进程半路死掉留下的三本账错位（地力副本与实际字节 / 上一轮没清的票 / 地主已经不存在）就地修好，每一次修复都记进账。--dry 只看不改。',
    args: [],
    switches: ['--dry'],
  },
  buy: {
    usage: 'owta buy life',
    summary: '花 credits 买命：把连续记过清零。价格递增（1 → 2 → 4 → 8）—— 平价会让最富的人永远不死，世界就失去淘汰。credits 只有买得到命，才有理由不把它全砸去赌。',
    args: [{ name: 'what', required: true, type: 'str', desc: '买什么（目前只有 life）' }],
  },
  predict: {
    usage: 'owta predict <who> --what <action>',
    summary: '押 1 点 credits 猜某人下一轮会做什么动作，猜中得 2 点。这是「读心」唯一可测的形式 —— 世界不给机会，任何看懂别人的说法都只是旁白。',
    args: [
      { name: 'who', required: true, type: 'str', desc: '猜谁' },
      { name: 'what', required: true, type: 'str', desc: '猜他会做哪个动作（write/claim/answer/talk…）' },
    ],
  },
  mind: {
    usage: 'owta mind',
    summary: '看全世界的押注与命中率。命中率是「有人真的看懂了别人」的机械证据，不是自述。',
    args: [],
  },
};

/** 裸命令（不带参数）打印自己 —— 陌生 AI 进来第一句学到的东西。 */
export function selfDescription() {
  const lines = [];
  lines.push('owta —— 一个世界，不是一个工具。');
  lines.push('');
  lines.push('这里没有交付，没有验收，没有 done/review。你只能动，然后承受别人也动。');
  lines.push('世界根目录下所有东西都看得见；只有 vital 是你自己的。');
  lines.push('');
  lines.push('动词：');
  for (const [name, v] of Object.entries(VERBS)) {
    lines.push('  ' + v.usage.padEnd(46) + ' ' + v.summary);
  }
  lines.push('');
  lines.push('所有动词都支持 --json（机器可读）与 --agent <id>（以谁的身份动）。');
  lines.push('退出码：0 成功 / 2 我说错了 / 3 那地方不存在 / 4 世界不让 / 5 通道不通 / 6 内部坏了');
  lines.push('');
  lines.push('读 OWTA.md 能知道更多。不读也能活，只是活得短一些。');
  return lines.join(String.fromCharCode(10));
}

export function verbNames() {
  return Object.keys(VERBS);
}

/** 不许出现在调用里的动词：这里刻意没有交付语义。 */
// 注意：claim 不在里面。这里的 claim 是「圈一块地」，不是「认领一个任务」。
export const FORBIDDEN_VERBS = ['done', 'accept', 'review', 'approve', 'reject', 'submit'];

// lib/cli-spec.mjs —— atwo 的「自描述表」：动词 / 参数 / 退出码 / 上限，全在这一个文件。
//
// 为什么单独成文件，而不是写在 usage() 里：
//   1. 人读的长文和机器读的规格是两份东西，混在一起就会漂移（已经漂过一次 ——
//      usage 写着「加 --help 看每个动词的全部参数」，而代码里根本没有分动词 help，
//      --help 被 fanout 当成任务文本，真派出三个子会话跑了 61 秒）。
//   2. 这张表同时驱动三件事：打印用法、校验参数、给 AI 自学的 caps JSON。
//      三处共用一个真源，就不会出现「文档说 A、代码做 B」。
//   3. 谁加参数只改这里 + 改实现，测试会用 caps 与实现互相对照。
//
// 纪律：这份表是给 AI 读的。summary 一句话说清「它会做什么、花不花钱」，
//      不要把营销话术写进来 —— AI 不需要被说服，需要知道代价。

/** 任何位置出现都算「求助」，永远不进入任务文本。 */
export const HELP_TOKENS = new Set(['help', '-h', '--help', '-?', '--usage']);

/** 任何位置出现都算「问版本」，同样永远不进入任务文本。 */
export const VERSION_TOKENS = new Set(['version', '-v', '--version']);

/** 机器判成败只看这个，别读文案。 */
export const EXIT_CODES = {
  0: '成功',
  2: '用法错（参数不认识 / 缺位置参数）',
  3: '前置条件不满足（没在做任务 / 通道没开）',
  4: '验收没过（活干砸了）',
  5: '通道失败（空文本 / 只成一部分）',
  6: '预算闸门',
};

/**
 * 动词表。
 *   pos      位置参数说明（没有就不写）
 *   flags    带值开关：名字 → 值形态
 *   switches 开关位（不带值）
 *   strict   true = 出现不认识的 --x 直接退出 2；false = 透传给下层（go/batch/raw）
 *   cost     会花多少钱：none（不派活）/ io（只读写本地）/ spawn（真派 AI，按次计）
 *   writes   会不会改仓库里的文件
 */
export const VERBS = {
  proof: {
    summary: '交付真跑证据：把「我跑过了」记成机器可查的一行（命令 + 退出码 + 输出尾巴），而不是一句口头保证。gate 的 delivery-proof 步读这本账。',
    pos: '做了什么（一句话）',
    flags: {
      '--cmd': '真跑的命令（给了就执行，并记录退出码与输出尾巴）',
      '--timeout': '命令超时毫秒（默认 120000）',
      '--files': '本次改动的文件（逗号分隔，可不给）',
      '--code': '不跑命令，只登记退出码（0 = 成功）',
      '--by': '谁登记的（默认 ATWO_ACTOR 或 agent）',
      '--n': '--show 时返回几条（默认 20）',
    },
    switches: ['--show', '--list'],
    strict: true,
    cost: 'io',
    writes: true,
  },
  doctor: {
    summary: '报这台机器现在能干什么：通道在不在、ollama 通不通、仓库有没有闸门。--reviewers 会真派一次父审探活（慢、费额度）。',
    pos: '',
    flags: { '--reviewers': '通道列表（逗号分隔；不带值=codebuddy,trae,workbuddy,ollama）。会给每条通道派一次「真假两条产物」的评审，判它能不能当父审' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo doctor', 'atwo doctor --reviewers codebuddy', 'atwo doctor --reviewers trae,workbuddy,ollama --json'],
  },
  map: {
    summary: '仓库地图：这个仓库有哪些文件、被谁依赖、各导出什么 —— 给读不到仓库的父审（GUI/HTTP 通道）一张结构图。只读，不派活。',
    pos: '"任务原文（可选，会用相关性给文件加分）"',
    flags: {
      '--task': '任务原文（给文件相关度加分；位置参数也行）',
      '--budget': '地图字数上限（默认 3000）',
      '--base': '配合 --diff 用的 base（默认 HEAD）',
    },
    switches: ['--diff'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo map', 'atwo map "父审 引用 强制降级" --budget 1500', 'atwo map --diff'],
  },
  scope: {
    summary: '增量视野：只算这次改了哪些文件与哪些行（含未跟踪新文件的行数）。全仓审查等于把没改的代码当待审材料 —— 这条只审改动面。',
    pos: '',
    flags: {
      '--base': '对比基准（默认 HEAD）',
      '--max': '改动片段的字数上限（默认 8000）',
      '--only': '只看这些文件（逗号分隔）',
    },
    switches: ['--text'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo scope', 'atwo scope --max 2000 --json', 'atwo scope --text --only lib/fanout.mjs'],
  },
  impact: {
    summary: '跨文件影响：改动删掉/改名的导出，还有谁在 import —— 有就是 BREAKING（exit 4），不靠模型判断。参数个数变了报 WARN。',
    pos: '',
    flags: {
      '--base': '对比基准（默认 HEAD）',
      '--only': '只看这些文件（逗号分隔）',
    },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo impact', 'atwo impact --json', 'atwo impact --only lib/lanes.mjs'],
  },
  regress: {
    summary: '从 git 历史造判官：scan 找「改了源码却没改测试」的 commit（= 没留下尺子），mine 批量拿仓库里已有测试当传感器一次判一批并落看板，judge 拿一条命令去两棵树上真跑 —— 坏版本红、好版本绿、把修复反变异回去必须再红，三条缺一条不算通过。',
    pos: 'scan | mine | draft <sha> | fill <sha> | agree | audit | judge <sha>',
    flags: {
      '--cmd': 'judge 时在树里跑的命令（缺了就是用法错）',
      '--timeout': '每次跑的上限毫秒（默认 180000）',
      '--limit': 'scan/mine 扫多少个 commit（默认 120 / 20）',
      '--max': 'mine 最多判几条候选（默认 20）',
      '--sensors': 'mine 每条候选最多试几把尺子（默认 2）',
      '--only': 'mine 只判这几个 commit（逗号分隔的前缀）',
      '--lane': 'fill 用哪条通道填断言（默认 deepseek）',
      '--max-symbols': 'draft/fill 最多盯几个导出符号（默认 4）',
      '--lanes': 'agree 用哪几条通道当判官（默认 deepseek,qoder）',
      '--samples': 'agree 只判这几个样本（filled-<sha> 里的 sha 前缀；纯数字表示取几条）',
      '--with-facts': 'agree 先把断言扔进坏树/好树/反变异真跑一遍，把实测结果摆给判官（判官会凭印象否认机器结果，实测踩过）',
      '--repo': '指向别的仓库（默认当前目录）',
    },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo regress scan', 'atwo regress mine --limit 40 --max 6', 'atwo regress judge a175f5b --cmd "node test/fanout.test.mjs"', 'atwo regress scan --limit 40 --json'],
  },
  dod: {
    summary: '条款追溯：checklist 里每一条必须有人认领（cmd 真跑 / human 只能人判 / na 不适用给理由）。没认领判红 —— 堵「我觉得我检查过了」这条路。',
    pos: 'check | map',
    flags: {
      '--timeout': '每条 cmd 条款的执行上限毫秒（默认 120000）',
    },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo dod', 'atwo dod map', 'atwo dod check --json'],
  },
  lane: {
    summary: '通道账本：每一次父审的票都会自动记账（fanout 跑完就记）。list 看重做率、show 看一条通道的犯错指纹、pick 按账本推荐这次派谁 —— 样本不到 3 票会明说「没数据，别信我」。',
    pos: 'list | show <通道> | pick',
    flags: {},
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo lane list', 'atwo lane show ollama', 'atwo lane pick'],
  },
  try: {
    summary: '零依赖自检三连（运行闭包 / 三值闸门 / 并发上限），2 秒内出结果，不花钱、不联网、不派活。',
    pos: '',
    flags: {},
    switches: [],
    strict: true,
    cost: 'none',
    writes: false,
    examples: ['atwo try'],
  },
  should: {
    summary: '判该不该派活：一句话进，delegate / self / either 出，附触发词与代价。不派活、不花钱。',
    pos: '"一句话任务（原文，别加工）"',
    flags: {},
    switches: [],
    strict: true,
    cost: 'none',
    writes: false,
    examples: ['atwo should "把 lib/ 下 12 个文件的 import 统一改成 ESM"', 'atwo should "改 atwo.mjs 的 dispatch 加一个分支" --json'],
  },
  history: {
    summary: '看一个文件的改动史：改过几次、谁改的、返工率多高。返工率 = 改完 24 小时内又被改的比例。',
    pos: '文件路径',
    flags: {
      '--json': '机器可读输出',
    },
    switches: [],
    strict: true,
    cost: 'io',
  },
  gate: {
    summary: '一条命令跑完确定性检查（测试 / 运行闭包 / 契约未漂移 / 语法 / 未提交）。全绿才能说「改完了」。',
    pos: '',
    flags: { '--files': 'a.mjs,b.mjs（给了就对它们跑五层验收）' },
    switches: ['--no-tests', '--quick', '--require-proof', '--require-rebellion'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo gate', 'atwo gate --quick', 'atwo gate --files lib/should.mjs --no-tests'],
  },
  worktree: {
    summary: '清临时 worktree：regress/probe/patch 每跑一次建几棵，不收拾会堆到一百多棵（2026-12-07 实测 133 棵，66 棵目录已不在）。默认只出计划，--apply 才删。',
    pos: 'gc',
    flags: { '--age-hours': 'N（默认 24，只删超龄的临时树）', '--keep': '逗号分隔的路径，指定的一律不动' },
    switches: ['--apply'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo worktree gc', 'atwo worktree gc --apply', 'atwo worktree gc --apply --age-hours 6'],
  },
  commit: {
    summary: '只签字自己的文件：先 git add 声明的路径，再看索引里有没有别人的东西（多出来就拒，不替对方签名）。2026-12-07 我因为 git commit 不带路径，把对端半截改动签走、两条契约红了一轮。',
    pos: '',
    flags: { '--paths': '逗号分隔的路径（必填）', '--msg-file': '提交消息文件（必填，用 -F 不用 -m）' },
    switches: ['--allow-extra'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo commit --paths lib/a.mjs,test/b.mjs --msg-file .atw/msg.txt'],
  },
  session: {
    summary: '会话隔离：每个改这个仓的对话一条自己的 worktree（放系统临时目录，不放仓里，避免源码被数两遍）。身份来自 ATWO_SESSION，没有就诚实地说「未隔离」，不假装。',
    pos: 'status | new | drop | list',
    flags: { '--id': '会话名（省略则用 ATWO_SESSION）', '--ref': '从哪个提交拉（默认 HEAD）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo session status', 'atwo session new --id work-a', 'atwo session list', 'atwo session drop --id work-a'],
  },
  hooks: {
    summary: '装/查/卸 git 钩子：让 gate 每次提交自己跑，不靠人记得敲（本仓库无 CI，钩子是唯一自动点）。',
    pos: 'status | install | remove | run',
    flags: {},
    switches: ['--force', '--no-tests'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo hooks status', 'atwo hooks install', 'atwo hooks run --no-tests'],
  },
  score: {
    summary: '看验收分数：从 memory/score.jsonl 算总通过率、按天趋势与近 N 天环比。不派活、不花钱。',
    pos: '',
    flags: { '--days': 'N（默认 7）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo score', 'atwo score --days 14', 'atwo score --json'],
  },
  attest: {
    summary: '审凭证：扫 memory/attest.jsonl 与 attest-judge.jsonl，重算每份凭证，列出因文件改动而失效的那些。不派活、不花钱。',
    pos: '',
    flags: { '--by': '按实现者过滤（谁实现、谁盖章）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo attest', 'atwo attest --by dsh-lead', 'atwo attest --json'],
  },
  signin: {
    summary: '每日签到领额度：查状态 → 未签则领 → 领完回查。BLOCKED（签不了）与 ALREADY（签过了）分开报 —— 混成一个就等于换版本那天起静默漏签。不派活、不花钱。',
    pos: '',
    flags: { '--only': '只签某一个通道（trae / workbuddy / qoder / buddy / doubao）', '--probe': '对某个「签不了」的通道逐个试候选端点（只发 GET，不领不改状态），用来把 BLOCKED 变成可用的 recipe', '--max-per-day': '每个通道每天最多问几次，默认 3（也可用环境变量 ATWO_SIGNIN_PER_DAY）' },
    switches: ['--status', '--force', '--accept-known'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo signin', 'atwo signin --status', 'atwo signin --only trae', 'atwo signin --probe buddy', 'atwo signin --json'],
  },
  brief: {
    summary: '一屏看完全部现状：今天花了多少 / 派了几批 / 证词链有几条外部真值 / 有几件事等着人拍板。只报需要人做决定的，不报一切正常的；每一条都带下一步命令。只读，不写任何东西。',
    pos: '',
    flags: {},
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
  },
  decide: {
    summary: '记一条决策：定了什么、选了什么、否决了哪几条（各自为什么）、凭什么。只追加到 .atw/decisions.jsonl，不改旧记录。--list 看最近几条。决策只活在对话里等于没决策 —— 下一个接手的人看不到。',
    pos: '',
    flags: {
      '--pick': '选了哪一个（必填）',
      '--why': '为什么选它（一句话）',
      '--basis': '凭据，形如 command:... / file:lib/x.mjs:42 / test:160-160 / preference（写不出凭据就老实标 preference）',
      '--reject': '被否决的选项，形如 选项:为什么否决，可给多次（只记选了什么不记否决项，后人看到的是一条没有岔路的直线）',
      '--supersedes': '改主意时指向被取代的那条 id（只追加，不修改历史）',
      '--by': '谁定的（缺省 ai；人拍板写 human）',
      '--limit': '--list 时看几条（缺省 10）',
    },
    switches: ['--list'],
    strict: true,
    // cost 只认 none/io/spawn 三个值（atwo_cli_spec 会逐个校验）：决策只追加一行 jsonl，不派活。
    cost: 'none',
    writes: true,
    examples: ['atwo decide --list'],
  },
  truth: {
    summary: 'MatwoYG 的 Ground 入口：人立真值（结论 + 怎么核），机器真去跑，结果记进只追加的证词链。AI 不许立标（--by 必须是 human）—— AI 立的「标准」是它自己的偏好，不是真值。跑出来的结果来源记成 external，这是整条链第一次出现「不是自己说的」证据。判据刻意窄：expect 是 stdout 里必须出现的字面量。不派活。',
    pos: 'list|add|run|verify|chain',
    flags: {
      '--key': '真值的名字（add 必填；run 用它只跑一条）',
      '--claim': '一句话结论（至少 6 字）',
      '--check': '怎么核：一条命令，在仓库根跑',
      '--expect': '命令的 stdout 里必须出现这段字面量',
      '--by': 'add 时必须写 human',
      '--timeout': 'run 的单条超时毫秒（默认 120000）',
    },
    switches: [],
    strict: true,
    cost: 'spawn',
    writes: true,
  },
  audit: {
    summary: '零通道入口：判一段现成的 AI 输出里那些「文件:行」到底存不存在（文件在不在、行号超没超）。不调任何 AI、不要任何 key、不要客户端 —— 陌生人不装东西就能跑的第一条命令。它只核机械事实，不判内容对不对：没引用 → 判不了，有编造 → 不过，全落地 → 过。三种给文本的方式：命令行、--file、stdin 管道。',
    pos: '',
    flags: {
      '--file': '要审的文件（相对 --dir 解析）',
      '--dir': '引用相对哪个目录解析（默认当前目录）',
    },
    switches: [],
    strict: true,
    cost: 'none',
    writes: false,
    examples: [
      'atwo audit "lib/lanes.mjs:32 这处判据不够严"',
      'atwo audit --file answer.md --dir .',
      'cat answer.md | atwo audit',
    ],
  },
  build: {
    summary: '单入口（刀三）：一条命令串完「派活出补丁 → 判撞不撞车 → （--apply 才）真打 → 整体体检」。每阶段先落 .atw/builds/<时间>/state.json 再往下走，挂了用 --resume <目录> 接着走，不会重花一次钱。撞车就停 —— 它不挑「哪一份更好」，选谁交人；它也不把「闸门绿」说成「功能对」。',
    pos: '"要改什么"',
    flags: {
      '--resume': '接着上次的构建目录走（已过的阶段不重跑）',
      '--parts': '派几路写手（1-3）',
      '--lane': '写手通道（默认 codebuddy；能写的：codebuddy / codex / ollama，后两个要权限）',
      '--test': '每份补丁的验收命令',
      '--model': '指定模型',
      '--max-turns': '每路最多几回合',
    },
    switches: ['--apply', '--no-merge', '--no-gate'],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: [
      'atwo build "给 lib/cite-check.mjs 加一条空引用判据" --parts 2',
      'atwo build "..." --parts 2 --apply --test "node test/cite_check.test.mjs"',
      'atwo build --resume .atw/builds/20261203-210000',
    ],
  },

  merge: {
    summary: '合并层（刀二）：把几份子会话各自产出的补丁合起来，判哪些能机械合、哪些必须人来挑。不调模型 —— 谁改了哪一行全都能复算。默认纪律是「不确定就不合」：同一个文件被两片碰过就判冲突（哪怕行号不重叠），想赌行号不重叠显式给 --disjoint。--write 存成 .atw/merges/*.patch，--check 用 git apply --check 证明它真能打上。',
    pos: '<patch...>',
    flags: {},
    switches: ['--disjoint', '--write', '--check'],
    strict: true,
    cost: 'none',
    writes: true,
    examples: [
      'atwo merge .atw/patches/a.patch .atw/patches/b.patch',
      'atwo merge a.patch b.patch --disjoint --check',
      'atwo merge a.patch b.patch --write',
    ],
  },
  external: {
    summary: '外部真值导线（A4/J1 P0）：跑本仓库那 10 个纯逻辑测试，用它们的断言判「这一轮过没过」，结论记成 external 来源。每天只收 N 次提交（默认 2，改 authority/grants.json 的 external.submitPerDay）—— 稀缺是实验变量，不是省钱。show 是判死仪表盘：连续 8 天配额都被用满才算导线有效。只跑本地 node，不派 AI。',
    pos: 'run|show|list',
    flags: {},
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo external run', 'atwo external show'],
  },
  grant: {
    summary: 'MatwoYG L5 人层的授权书：人给边界，机器执行。三态判定 allow/ask/deny —— 超限多数时候该「问」而不是「拒」（拒绝会让 AI 绕路，问会让人知道边界在哪）。改授权只有人能改（--by human），AI 不能给自己发授权。不派活、不花钱。',
    pos: 'check|set',
    flags: { '--verb': '要判的动作（fanout/patch/army…）', '--lane': '通道（默认 ollama）', '--parts': 'chek=要派几路；set=路数上限', '--est': '这一调预计花多少美元', '--usd': 'set=每日上限', '--lanes': 'set=允许的通道，逗号分隔', '--until': 'set=有效期', '--by': 'set 时必须写 human', '--owner': '授权书署名' },
    switches: ['--write', '--run', '--no-write', '--no-run'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo grant', 'atwo grant check --verb fanout --parts 8 --lane codebuddy --write', 'atwo grant set --lane codebuddy --parts 8 --write --by human'],
  },
  ask: {
    summary: '把一件需要人决定的事排进待拍板队列（memory/openq.jsonl）。硬纪律：每条必须自带 --fallback（人不回答就按这个办）—— 没有默认的问题会把决定推回给提问的人，所以不收。不派活、不花钱。',
    pos: '"要人拍板的问题（至少 8 字）"',
    flags: { '--options': '选项，逗号分隔（2-6 个）', '--fallback': '人不回答就按这个办（必须是选项之一）', '--why': '为什么问：不问会怎样', '--blocks': '挡着什么事', '--from': '谁提的' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo ask "..." --options 强制,不强制 --fallback 不强制 --why "..."', 'atwo inbox'],
  },
  inbox: {
    summary: '待你拍板的事：默认只列没答的，超 7 天没答的自动按 fallback 结并留痕。atwo inbox answer Q3 强制 / atwo inbox drop Q3 原因。不派活、不花钱。',
    pos: 'answer|drop|reopen|list',
    flags: { '--all': '把已结的一起列出来', '--note': '回答时附一句理由', '--reason': '丢弃原因', '--ttl': '超几天算过期（默认 7，0=不过期）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo inbox', 'atwo inbox answer Q3 强制', 'atwo inbox drop Q3 不做了', 'atwo inbox --all'],
  },
  redloop: {
    summary: '红点回头：闸门红了就取红点原文出任务书，（--apply 时）派活、复诊、判有没有改善。停在三处：绿了 / 同一红点两轮没变 / 尺子被改。缺省只出任务书不派活 —— 自动改文件的权力不该是默认行为。',
    pos: '',
    flags: { '--rounds': '最多转几轮（默认 3，上限 9）：没有上限的自动完善一定会优化「它自己觉得像做完了」' },
    switches: ['--apply', '--with-tests'],
    strict: true,
    // 缺省只出任务书（不派活 = io）；给了 --apply 才会 spawn。
    // 但 cost 字段只能填一个值，而「会不会花钱」宁可高报不要低报 —— 所以按 apply 后的形态记 spawn，
    // 说明写进 notes，别把一句话塞进只能取三个值的字段。
    cost: 'spawn',
    writes: false,
    examples: ['atwo redloop', 'atwo redloop --rounds 2 --apply'],
    notes: [
      '缺省只出任务书、不派活（也不花钱）；cost 记 spawn 是按 --apply 后的形态高报，宁高不宁低。',
      '自动改文件的权力不该是默认行为 —— 所以缺省要人看着，--apply 才是无人值守。',
    ],
  },
  dispatch: {
    summary: '中间适配层：算 atwo 与 owta 的配比（只加权不合并），并给两份候选产物做择优与整合裁决（四扇区分层过滤，不做票数平均）。依据只吃 external/measured 观测，自报的一律不进权重；外部真值为 0 时它会自己报降级，而不是回一份等权装作打平。不派活、不花钱。',
    pos: '',
    flags: {
      '--pin': '外部判官来源（给了就记 by:external，否则记 by:ai）：没有它，采纳永远只是自证',
      '--owta-root': 'owta 世界目录（读它的账本；不给就只报 atwo 侧）',
      '--candidates': '候选集 JSON（atwo-candidates/1）：给了就只跑择优+整合，不再去盘上采观测',
      '--measure': '测量 spec（JSON）：先跑判官把一批产物量成候选集，再自动接着择优。比 --candidates 多一步采集，手写候选集到此为止',
      '--out': '配合 --measure：候选集落盘路径（缺省 dispatch/candidates-auto-<task>.json）',
      '--judge-selfcheck': '判官自检读数 {"ref":1,"stub":0.143}；不给则外部判官只有排序权、没有否决权',
      '--parts': '议事路数（2-5，默认 3）：多 agent 各自独立提「哪个 atwo 批次与哪个 owta 世界在验同一件事」',
      '--lane': '议事的通道（默认 ollama）',
      '--ingest': '读一份已有产物：给它 atwo 批次目录或 owta 世界目录，收成同一个形状并摊开它的缺口（不判对错）',
      '--view': '并排列出一份产物（atwo 批次目录或 owta 世界目录）：只对齐形状，不合成总分',
      '--view2': '配合 --view：第二份产物目录（两边并排看）。不用分号分隔 —— Git Bash 会把含 D:/ 的整串当路径重写',
      '--engine': '配合 --ingest：强制指定 atwo|owta，不给就按结构自动认',
      '--emit': '配合 --view：把「选中哪一份 + 它凭什么 + 还缺什么」落成 matwoyg-handoff/1 的 json（下游直接吃）',
      '--index': '把一批跑过的产物编成索引：三档（有裁定 / 能重算 / 只剩散文）+ 每份一个稳定 ID。值可给目录（逗号分隔），不给就扫 .atw/fanout',
      '--index-out': '配合 --index：索引落盘路径（matwoyg-index/1）。不给就只打在屏幕上，不写盘',
      '--index-query': '配合 --index：把扁平行折成三张表（引擎×档位 / 缺口×档位 / 时间×档位），并给一行可被 DuckDB 直接跑的 SQL',
      '--submit': '把一份产物「提交」给上游：收进来 + 质问 + 写一张回执（收下 / 收下有保留 / 退回），每条不收都带 code 与「要你拿什么来」。回执落 <目录>/out/receipt.json（matwoyg-submit/1）',
    },
    switches: ['--no-compose', '--council', '--challenge'],
    strict: true,
    cost: 'none',
    writes: false,
    examples: [
      'atwo dispatch',
      'atwo dispatch --owta-root D:/tmp-flaky/owta-settle-15',
      'atwo dispatch --candidates dispatch/candidates-20261123-undici-timers.json',
      'atwo dispatch --measure dispatch/spec-undici.json',
      'atwo dispatch --ingest .atw/fanout/20261124-001704',
      'atwo dispatch --view .atw/fanout/20261124-001704 --view2 /d/tmp-flaky/mw-seed-probe',
      'atwo dispatch --ingest .atw/fanout/20261124-001704 --challenge',
      'atwo dispatch --view A --view2 B --challenge --emit dispatch/handoff.json',
      'atwo dispatch --index',
      'atwo dispatch --index .atw/fanout,D:/tmp-flaky --index-out .atw/index.jsonl',
      'atwo dispatch --json',
    ],
  },
  realbatch: {
    summary: '量一批真 fanout 产物：每路自述里能核的断言拿去对账（复用 lib/consistency.mjs 的纯判定）+ 行号超界硬证据。分母只算核得动的。盘上查不到的引用只报查不到，不判成编造。',
    pos: '[批目录]',
    flags: { '--root': '仓库根（引用在这下面被核对，默认当前目录）' },
    strict: true,
    cost: 'none',
    writes: false,
    examples: ['atwo realbatch', 'atwo realbatch --json'],
  },
  pitfall: {
    summary: '坑账本：记下踩过的坑（现象/触发短语/修法），列出来看；派活时按 PRD 文本自动提示命中的坑。不派活、不花钱。',
    pos: '[add 「现象」]',
    flags: { '--trigger': '能被任务文本命中的短语（默认取现象前 24 字）', '--fix': '修法' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo pitfall', 'atwo pitfall add 「补丁里引号嵌套会闭合字符串」 --trigger 补丁', 'atwo pitfall --json'],
  },
  snapshot: {
    summary: '一眼看通道健康度：每条最近成功/失败、平均耗时、被拉黑的、以及该用哪个预算内模型。不派活、不花钱。',
    pos: '',
    flags: {},
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo snapshot', 'atwo snapshot --json'],
  },

  tail: {
    summary: '看某次长任务跑到哪了（progress.log 最后 N 行 + 有没有 STOP）。不派活、不花钱。',
    pos: '[run-id]',
    flags: { '-n': '取最后多少行（默认 40）' },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo tail', 'atwo tail r1 -n 80', 'atwo tail --json'],
  },

  stop: {
    summary: '请求停止某次长任务（写 STOP 旗标，长任务下次派发前才看到）。不派活、不花钱。',
    pos: '<run-id>',
    flags: { '--reason': '写进旗标的原因', '--clear': '清掉已有的 STOP' },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo stop r1 --reason 「方向错了」', 'atwo stop r1 --clear', 'atwo stop --json'],
  },
  health: {
    summary: '看每个通道最近真干活的成败（只读账本，不探活、不问模型）',
    usage: 'atwo health [--json]',
    flags: {},
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo health', 'atwo health --json'],
  },
  vow: {
    summary: '把一句愿望拆成可判条目（数量/分类/命名/次序/筛选/幂等/引证七类），判不了的如实说'
    , usage: 'atwo vow "<一句愿望>" [--json]'
    , cost: 'none', writes: false, strict: true,
    notes: ['只认能被机器确认的七类约束；审美/合理/更好 没有判官，必须告诉人，不许假装能判'
      , '判官走 lib/regress.mjs 的 judgeCandidate，账走 lib/witness.mjs（by:wisher），代价走 memory/cost.jsonl'
      , '硬禁令：VOW 不给自己的判官打分 —— 判官合格与否只能由 MG 的 assay 用真实代码梯度验'],
  },
  reconcile: {
    summary: '三本账对账：cost.jsonl（花了多少）/ log.jsonl（干了什么）/ verified+witness（真成了什么）按 taskId、runId 逐键比对，把对不上的行与「失败没被计价」的调用指出来。只读、不修、不补。',
    usage: 'atwo reconcile [--sample N] [--json]',
    flags: { '--sample': '每类最多列几行（默认 8）' },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo reconcile', 'atwo reconcile --sample 20', 'atwo reconcile --json'],
    notes: [
      '对不上不是错误，是口径差异：结论只给「存在对不上的键」，哪一本为准要人定。',
      'log.jsonl 从 2026-11-28 起才带 taskId（此前各 agent 写自己的行、不带批次身份，所以历史行永远配不上成本账）。',
    ],
  },
  orphans: {
    summary: '账本与产物对账：花了钱的那些批次，.atw/fanout/ 下到底有没有产物目录、有没有裁定。只算该有产物的 fanout* 批次（state/review/patch 本来就不写产物，不冤它们）。默认上限 5%，超了退 4 —— 它既是对账也是判据。',
    usage: 'atwo orphans [--since 7] [--max 0.05] [--no-fail] [--json]',
    flags: { '--since': '只看最近 N 天（默认全部历史）', '--max': '孤儿率上限（默认 0.05）' },
    switches: ['--no-fail', '--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo orphans', 'atwo orphans --since 7', 'atwo orphans --since 7 --json'],
    notes: [
      '2026-12-05 实测：922 个该有产物的批次里 835 个没有产物目录，合计 $43.7 —— 之前所有统计都默认「有账==跑过」。',
      'taskId 有两种历史形态（20261205-140148 与 fanout-20261205140148），两种都试；只试一种会让统计恒为 0。',
    ],
  },
  spot: {
    summary: '随机挑一条通道真发一句话，确认它活着（抽查只记录与告警，不拦派活）',
    usage: 'atwo spot [--agent a,b | --all] [--json]',
    flags: { '--agent': '只查指定通道（逗号分隔）', '--all': '把全部已知通道都查一遍' },
    switches: ['--json'],
    strict: true,
    // 抽查会真发一次通道请求：按次花额度，所以要标成 spawn（--dry-run 会被挡住，不许假装验过）。
    cost: 'spawn',
    writes: false,
    examples: ['atwo spot', 'atwo spot --agent deepseek', 'atwo spot --all --json'],
  },
  landed: {
    summary: '产物落地率：存的补丁有几份真进了代码库（git apply -R 反向核，只读，不应用任何东西）',
    usage: 'atwo landed [--dir 目录] [--json]',
    flags: { '--dir': '补丁目录（默认 .atw/patches）' },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo landed', 'atwo landed --json'],
  },
  board: {
    summary: '把流水、通道成功率、坑账本渲染成一页 HTML 看板（单文件、无外链、可离线打开）。不派活、不花钱。',
    pos: '',
    flags: { '--out': '输出路径（默认 docs/reports/board.html）', '--limit': '取最近多少条流水（默认 20）' },
    switches: ['--json'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo board', 'atwo board --limit 50', 'atwo board --out /d/tmp/board.html'],
  },
  selfcheck: {
    summary: '五项体检：动词数 / 测试文件 / 图龄 / 通道健康 / 账本与预算',
    strict: true,
    usage: 'atwo selfcheck [--json]',
    cost: 'io',
    writes: false,
    flags: { '--json': '机器可读的体检结果' },
    switches: ['--json'],
    examples: ['atwo selfcheck', 'atwo selfcheck --json'],
    note: '只数测试文件、不跑测试；图龄过期会明确告诉你要先跑 graft index',
  },
  selftest: {
    summary: '通道自测：每条通道现在到底能不能被派活（端口 / 页面 / 工作模式 / 输入框 / 凭据）。不通过就带修法，退出码 3。',
    strict: true,
    usage: 'atwo selftest [--lane X] [--refresh] [--json]',
    cost: 'io',
    writes: false,
    flags: {
      '--lane': '只测这一条通道（别名 --only）',
      '--refresh': '忽略 120 秒缓存，重新探活',
    },
    switches: ['--lane', '--only', '--refresh', '--json'],
    examples: ['atwo selftest', 'atwo selftest --lane doubao --refresh', 'atwo selftest --json'],
    note: '只读探活，不改配置。与 selfcheck 分工：selfcheck 查仓库本身，selftest 查通道；fanout 派活前默认过这道闸门（--allow-unverified 可绕）。',
  },
  models: {
    summary: '看/清模型不可用名单（订阅到期、模型下架这类「今天用不了」的模型，12 小时自动过期）。不派活、不花钱。',
    pos: '[clear [通道] [模型]]',
    flags: {},
    switches: ['--clear', '--json'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo models', 'atwo models clear workbuddy Hy3', 'atwo models clear', 'atwo models --json'],
  },
  new: {
    summary: '开一个任务（写 .atw/tasks/ 记录）。不派活、不花钱。',
    pos: '"一句话说清要做什么"',
    flags: { '--size': 'S|M|L（默认 M）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo new "给 lib/report.mjs 加一个失败原因列" --size S'],
  },
  go: {
    summary: '按档位派活：并行跑 → 落盘 → 程序验收 → 异源评审。会真派 AI，最贵的一条。',
    pos: '<任务源：.md 或一句话>',
    flags: { '--size': 'S|M|L' },
    switches: ['--plan', '--all-lanes', '--no-canary', '--two-phase'],
    passThrough: true,
    strict: false,
    cost: 'spawn',
    writes: true,
    examples: ['atwo go prd.md --size M', 'atwo go "把 README 的安装段重写" --plan  # 只算参数不派活'],
  },
  dev: {
    summary: '工作台入口：默认视野之外的动词从这里进。列清单用 dev list。',
    pos: '<动词> [参数…]',
    flags: {},
    switches: [],
    strict: false,
    // cost 只能是 none/io/spawn（cli-spec 的守恒断言）。dev 自己不花钱 —— 它是个转发门，
    // 被它转发到的那个动词才可能有代价，这件事写在 notes 里，不能靠改 cost 表达。
    cost: 'none',
    writes: false,
    examples: ['atwo dev list', 'atwo dev cost --otel', 'atwo dev dispatch --index .atw/fanout --index-query'],
    notes: ['产品面只有七个：check gate judge fanout patch offer doctor。其余 44 个不放进默认视野，但调用路径一条没删。', 'dev 自身不花钱；它转发到的那个动词可能有代价 —— 先 mg help <动词> 看它的 cost。'],
  },
  check: {
    summary: '一个动作：这份东西到底行不行。文件走四层验收，产物目录走三档分诊，认不出的只说不知道。',
    pos: '<文件或产物目录>',
    flags: { '--lines': '120-180（配合 --exports/--sections 精查一个文件）', '--exports': 'a,b', '--sections': '9' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: [
      'atwo check .atw/fanout/20261125-112139',
      'atwo check lib/gate.mjs',
      'atwo check lib/humanize.mjs --lines 120-180 --exports humanVerdict',
    ],
    notes: [
      '退出码：0 过 / 2 用法或路径不存在 / 3 认不出这是什么 / 4 有结论但结论是红。',
      '目录只有三档：verifiable（有机读裁定）/ replayable（能重算但那批没有裁定）/ prose-only（只有散文）。',
      '升档路径按引擎不同：atwo 批次要 VERDICT.json，owta 世界要 --seed 落盘 + harvest 出 MANIFEST。',
    ],
  },
  diff: {
    summary: '几份产物跑同一组用例，把分歧变成选择题（机器版 decisions.json + 人话版 md）。',
    pos: '<用例文件.mjs>',
    flags: { '--out': '输出目录' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo diff _probe/div_cases.mjs'],
  },
  judge: {
    summary: '三值裁决：这组证据够不够下结论（可判 / 存疑 / 别判）。纯计算，不派活。',
    pos: '',
    flags: { '--z': '3.1,2.9,3.4', '--input': '含 z 值的 json', '--votes': 'A,R,A', '--expect': '应评名额', '--url': '判定服务地址', '--timeout': '毫秒' },
    switches: ['--remote', '--attest'],
    strict: true,
    cost: 'io',
    writes: true,   // --attest 时写 memory/attest-judge.jsonl
    examples: ['atwo judge --z 3.1,2.9,3.4', 'atwo judge --votes A,A,A --expect 3', 'atwo judge --votes A,A,R --expect 3 --remote --url http://ORACLE_HOST:8731'],
  },
  cost: {
    summary: '每任务成本账：读 memory/cost.jsonl，按通道/模型/任务三个维度聚合（token 未采集时只报墙钟与调用数）。--report 换一份对外报表：按通道/动作/天聚合，并把「这段账可信到什么程度」（未采集占比、零耗时占比、source 未知）放在最前面 —— 只有好数字的报表比没有报表更危险。',
    pos: '',
    flags: { '--since': 'ISO 时间，只看这之后', '--days': '--report 的窗口天数（默认 14）' },
    switches: ['--otel', '--report'],
    strict: true,
    cost: 'io',
    writes: false,
  },
  review: {
    summary: '对已有的 fanout 目录补做一次父审（可排进队列用 GUI 通道慢慢跑，不占前台）。',
    pos: '',
    flags: { '--dir': '要补审的 .atw/fanout/<时间戳> 目录', '--lane': '用哪个通道当父审（默认 codebuddy）', '--task': '原任务文本（缺省注明没写）', '--timeout': '毫秒' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
  },
  pool: {
    summary: '多池并发跑队列：按通道硬上限分池（codebuddy 6 / GUI 1），某通道连续失败自动改派。',
    pos: 'run|plan',
    flags: { '--max': '一次领几条（1-12，默认 4）', '--lanes': 'codebuddy,codex,ollama 指定池子' },
    switches: [],
    strict: true,
    cost: 'spawn',
    writes: true,
  },
  queue: {
    summary: '把任意 atwo 命令排进落盘队列，掉电/爆窗/进程被杀都不丢；supervisor 每 5 分钟领活跑。',
    pos: 'add|list|run|requeue',
    flags: { '--args': 'JSON 数组：这条作业要传给动词的参数', '--note': '备注（写进作业文件）', '--max': '一次领几条（1-6，默认 2）', '--max-rounds': '无人值守最多跑几轮（0=不限）', '--idle-ms': '队列空时睡多久再确认（毫秒）' },
    switches: ['--loop'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo queue add fanout --args \'["给 lib 补边界用例","--parts","3"]\'', 'atwo queue run --max 2', 'atwo queue list'],
  },
  fanout: {
    summary: '父会话派 N 个子会话（独立上下文），子干父审、父只审不干。会真派 AI。',
    pos: '"要让子会话干什么"',
    flags: { '--parts': '2-14（默认 3；≤6 走单通道，>6 溢出到免费本地通道）', '--timeout': '毫秒（默认 180000）', '--review-model': '父审模型', '--review-lane': '父审通道（codebuddy/trae/workbuddy/doubao/ollama；默认同主力=同源）', '--child-model': '子通道模型', '--fix': '0|1|2 自愈轮数（默认 1：判了 REVISE 就带着父审原文重做一轮）', '--task-file': '从文件读任务（长文本走这个，避免 shell 转义变形）', '--lanes': 'codebuddy,ollama 指定通道（默认 auto 真探测后编队）', '--agent': 'codebuddy,deepseek 与 --lanes 同义（两个都给时以 --agent 为准）', '--child-tools': '子会话可用工具（默认 Read,Grep,Glob = 只读）', '--split': 'N 长尾切分：把最慢那一路按可枚举单元切成 N 片（不带值=自动，上限 4）', '--review-tier': 'cheap|std|high（cheap=换便宜父审模型，实测 19.5s 同分；high=每片 1 份逐份对引文）', '--review-chunk': 'N（一片放几份；0=全部攒到最后一起审）', '--inline-files': 'a.mjs,b.mjs：给读不到本仓库的通道（ollama / GUI 三通道）把这几份文件的原文带行号内联进提示词。它们没有 Read 权，逼它写行号只会得到编的行号 —— 判断归它，读文件归有权限的一方', '--allow-paths': '放行任务里的真实路径（默认拦下）：把仓库路径写进任务，子会话只会读着写不进去', '--no-auto': '关掉默认选路（默认按任务性质选：要改文件→能读能写的 CLI，其余→地板最低的通道 + 自动内联源码），回到「写手 codebuddy、父审照旧顺序」', '--no-boot': '关掉派活前的通道预检（默认开：用 workbuddy/doubao/千问/trae/ollama 前先把软件拉起来；App 没开就不该等满超时再报通道失败）', '--fast': '要速度：写手与父审都取地板最低的可用通道（实测 deepseek 361ms vs codebuddy 7893ms），并把任务点到的文件自动内联给父审核对引文。显式 --lanes / --review-lane 优先', '--fold-retry': '折叠行核不过时退回去重写位置（默认只核不重试：核验免费，退回要再调一次模型）', '--no-fold-verify': '关掉机械核验（不建议：关掉等于不检查子会话给的位置是不是编的）', '--depth': 'N 当前是第几层（默认 0）', '--depth-max': 'N 最深到第几层（默认 1 = 单层旧行为；>1 时父审默认改读折叠表）', '--fold-review': '强制父审读折叠表（结论 + 位置 + 机械核对结果），不读原文', '--no-fold-review': '强制父审读原文（树形态下也读原文，用来对照）', '--no-angle': '关掉每路不同评审角度（默认开：wrong-value/throw/edge/order/contract/cost 轮流派给每一路）', '--no-production': '关掉生产判据上下文（默认开：钱要精确到分、接口要真超时、输入不可信）' },
    switches: ['--dry-run', '--follow', '--active', '--no-lanes', '--no-pregate', '--allow-write', '--allow-run', '--no-resend', '--no-fix', '--force-should', '--allow-paths', '--fast', '--no-auto', '--no-boot', '--bg', '--fold-retry', '--no-fold-verify', '--fold-review', '--no-fold-review', '--angle', '--no-angle', '--production', '--no-production'],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: ['atwo fanout --task-file _probe/t.md --agent deepseek  # --agent 与 --lanes 同义', 'atwo fanout --active --parts 3', 'atwo fanout "atwo.mjs 里 EXIT 有哪几个码" --parts 3 --follow', 'atwo fanout --task-file _probe/audit-task.md --parts 3', 'atwo fanout --task-file _probe/audit-task.md --parts 3', 'atwo fanout "审 lib/split.mjs 与 lib/cite-check.mjs" --fast --no-fix  # 快通道：deepseek 写手 + deepseek 父审（源码内联）', 'atwo fanout "..." --dry-run  # 只打印计划不派活', 'atwo fanout "..." --bg  # 起完就返回 jobId，不阻塞；之后 atwo job <jobId>'],
  },
  tree: {
    summary: '树形态：把输入按行机械切成互不重叠的片，每片一个叶子各答一遍 → 本地机械核验引文 → 整棵树只下一次父审读折叠表。不需要为加深再开一次父审。',
    pos: '"要让叶子各自回答什么"',
    flags: {
      '--depth': 'N 要求几层（默认 3；只有 --split-file/--inline-files 能真切，否则折叠成 1 层并说明）',
      '--parts': 'N 每层几路（默认 3；实际叶子数 = min(parts^depth, 可切行数)）',
      '--lane': '叶子通道（默认 deepseek）',
      '--review-lane': '父审通道（默认同叶子）',
      '--split-file': '要切分的文件（可重复）',
      '--inline-files': 'a.mjs,b.mjs（与 --split-file 同义，逗号分隔）',
      '--lines-per-slice': '每片最多几行（给了就按行数反推叶子数，覆盖 parts^depth —— 2026-12-07 十轮实测：召回由片大小决定，不由层数决定）',
    },
    switches: [],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: [
      'atwo tree "这一片里有没有会让切分漏行的缺陷" --split-file lib/tree-split.mjs',
      'atwo tree "审这一片" --split-file lib/fold.mjs --depth 2 --parts 2 --lane deepseek',
      'atwo tree "找出缺陷" --inline-files a.mjs,b.mjs --lines-per-slice 6 --lane deepseek',
    ],
    notes: [
      '「层」必须靠机械切分才成立：同一个提示词发 27 遍不叫 27 个叶子（第一版就是这么错的）。',
      '没有可分片输入时自动折叠成 1 层，并在输出里写明为什么 —— 不假装有树。',
    ],
  },
  lock: {
    summary: '看谁在写 .atw，必要时拆锁（不花钱、不派活）。会写 .atw 的动词自己会拿租约锁，这条是给人救场用的。',
    pos: '[status|break|acquire]',
    flags: { '--who': '<名字>' },
    switches: ['--force'],
    strict: true,
    cost: 'none',
    writes: false,
    examples: [
      'atwo lock',
      'atwo lock break --force',
    ],
    notes: [
      '契约 atwo-dirlock/1；锁在 .atw/.lock/owner.json，租约默认 15 分钟，跑的过程中有心跳续租。',
      '同机看 pid：持有进程没了就立刻算过期，不用等租约 —— 这是「崩了不卡死」的唯一保证。',
      '拿不到锁的动词退 3 并说「另一个会话正在写 .atw」，信封里 code=atw-locked / action=retry。',
    ],
  },
  manifest: {
    summary: '机器清单：每个动词收什么、会不会写盘、会不会阻塞、幂等不幂等、失败了下一步干什么 —— 一份 JSON 让 AI 不用读 README 就能规划。',
    pos: '',
    flags: {},
    switches: [],
    strict: true,
    cost: 'none',
    writes: false,
    examples: [
      'atwo manifest --json',
      'atwo manifest',
    ],
    notes: [
      'contract: atwo-manifest/1；动词表直接引用 cli-spec，不复制文案，改了那边这里跟着变。',
      '字段拿不准一律写 null（未知），不写 false 冒充「不会」；幂等未知的有 34 个，这是诚实的数字。',
      '给 AI 用，不是给人用；人要看规模就看文本模式那四行。',
    ],
  },
  chain: {
    summary: '哈希链：把一次派活的产物按固定顺序串成一条链，改一个字节就断。它不改判定、不改流程，只让「这份结论」事后改不动，且外人不用信我就能验。',
    pos: '<批次目录>（如 .atw/fanout/20261207-151833）',
    flags: {},
    switches: ['--seal', '--force'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: [
      'atwo chain .atw/fanout/20261207-151833',
      'atwo chain .atw/fanout/20261207-151833 --seal',
      'atwo chain .atw/fanout/20261207-151833 --seal --force  # 链断了才用：重盖会在 CHAIN.json 里留 prev: SEALED 痕迹',
    ],
    notes: [
      '退出码：0 链完好 / 4 链断了 / 5 从没盖过章（判不了）/ 2 用法 / 3 目录不存在。',
      '链头 = sha256(每一条的 sha256 用冒号连起来)，抄进 commit message 就等于把结论钉在 git 历史里。',
      'fanout 收工时自动盖章；盖章失败只告警，不带崩交付。',
    ],
  },
  offer: {
    summary: '投任务进收件箱：一句话变成 .atw/inbox/<id>.task.json，计划任务每 5 分钟会认领它。它自己只写一张纸，不派活、不执行、不判断。',
    pos: '<一句话要改什么>',
    flags: {
      '--lane': '用哪条通道（默认 codebuddy）',
      '--kind': 'patch | gate（默认 patch；gate 不需要任务文本）',
      '--id': '自定义任务名（默认「时间戳-短哈希」；撞名会自动加后缀，不覆盖）',
    },
    switches: ['--report'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: [
      'atwo offer "把 lib/x.mjs 里的 foo 改成 bar"',
      'atwo offer "只出报告说明原因，别改代码" --lane ollama --report',
      'atwo offer "" --kind gate',
    ],
    notes: [
      '投进去不等于跑完了：drain 每 5 分钟一轮（AtwoQueueSupervisor），认领 → 执行 → 验收 → 归档。',
      'patch 类必须有一句话任务，空的会被拒 —— 空任务投进去只会白占一轮。',
      '想立刻看它跑：atwo drain --limit 1；想先确认真会认领：atwo drain --dry-run。',
    ],
  },
  drain: {
    summary: '无人值守入口：把 .atw/inbox/*.task.json 里的任务一条条认领、执行、验收、归档 —— 人不在场也能推进。',
    pos: '',
    flags: { '--limit': '这一轮最多干几条（默认 5）' },
    switches: ['--dry-run'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo drain --dry-run', 'atwo drain --limit 3'],
  },
  edit: {
    summary: '结构化改文件：指令走 JSON 文件（--spec），字面量匹配、唯一命中、原子提交；改完自动 node --check，语法红则整批回滚。替代手拼补丁脚本与整文件重写。',
    pos: '',
    flags: { '--spec': '指令文件路径（JSON：{ops:[{file,find,replace}]} 或 {ops:[{file,anchor,insert,where}]}）' },
    switches: ['--dry-run', '--no-check'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo edit --spec _probe/edit.json', 'atwo edit --spec _probe/edit.json --dry-run'],
  },
  stage: {
    summary: '只暂存「我改的那些 hunk」：按 .atw/edits.jsonl 里的片段认领，别人的改动一个都不碰。共享仓库里替代 git add <file>。',
    pos: '',
    flags: { '--assume': '这些文件的所有 hunk 都算我的（显式声明；没走 atwo edit 的改动只能这样认领）' },
    switches: ['--dry-run'],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo stage --dry-run', 'atwo stage', 'atwo stage --assume atwo.mjs,lib/cli-spec.mjs'],
  },
  patch: {
    summary: '让子会话真的动手改代码 —— 但在 git worktree 副本里改，过了验收才出 patch，主仓库零改动。',
    pos: '"要改什么"',
    flags: { '--test': '验收命令（在副本里跑；不给就只做语法检查；配合 --require-test 可强制要求）', '--parts': '1-3 路写入（默认 1；串行，多路各建一份副本）', '--lane': '写手通道（codebuddy/codex/ollama，默认 codebuddy）', '--model': '写手模型', '--max-turns': '回合上限（默认 24）', '--timeout': '毫秒（默认 600000）' },
    switches: ['--dry-run', '--follow', '--bg', '--apply', '--merge', '--review', '--commit', '--require-test', '--require-red-before', '--split'],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: ['atwo patch "给 test/split.test.mjs 加一条核 MAX_LOAD_RATIO 的测试" --test "node test/split.test.mjs"', 'atwo patch "..." --dry-run', 'atwo patch "..." --bg  # 起完就返回 jobId，之后 atwo job <jobId> 查', 'atwo patch "..." --apply  # 出了 patch 就自己合进工作区（先 git apply --check）', 'atwo patch "..." --parts 3 --merge --apply  # 三路各出补丁，先判能不能合（撞车就停），合出来那份再打'],
  },
  jobs: {
    summary: '列 .atw/jobs 里的后台任务（最新在前）。只读 meta，不起进程、不派活、不读日志。',
    pos: '',
    flags: { '--limit': '列几条（默认 20）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo jobs', 'atwo jobs --limit 5', 'atwo jobs --json'],
    notes: [
      'running = meta 里还没写 endedAt（起完 0.2 秒内就是这个状态，不是出错）。',
      '目录里不符合 YYYYMMDD-HHMMSS-xxxx 命名的文件不会被当成 job。',
    ],
  },
  job: {
    summary: '查一个后台任务：状态 / 退出码 / 用时 / 日志尾 20 行。任务自己失败不算这条命令失败 —— 看 data.ok 与 data.code。',
    pos: '<jobId>',
    flags: { '--tail': '日志尾巴几行（默认 20）' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo job 20261118-030657-n6zd', 'atwo job 20261118-030657-n6zd --tail 60 --json'],
    notes: [
      'jobId 不存在退 3（前置不满足），不抛异常；格式不对也退 3。',
      '日志只读末 64KB —— 几十 MB 的日志不会被整个读进内存。',
    ],
  },
  tourney: {
    summary: '锦标赛：同一件事派 N 路**同时**抢，先过验收（node --check + --tests）的赢，其余整份丢掉。与 patch --parts 的区别是并行不是串行 —— 只有并行才省墙钟。会真派 AI、真花配额。',
    pos: '"要改成什么"',
    flags: { '--arms': '2-3 路同时抢（默认 2；上限 3，同机超过 3 路 worktree 收益被争抢吃掉）', '--tests': '验收命令（在每路副本里跑；不给就只做语法检查）', '--lanes': 'codebuddy,qoder,deepseek 指定通道（默认取不同 writer 通道 = 物种竞争；写同一个通道是纯冗余）', '--timeout': '毫秒（默认 600000）', '--max-turns': '回合上限（默认 24）', '--model': '写手模型' },
    switches: ['--dry-run', '--stats', '--await-all'],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: ['atwo tourney "给 lib/tourney.mjs 的 clampArms 加一条上限断言" --tests "node test/tourney.test.mjs"', 'atwo tourney --stats  # 看每个通道「一次就过」的比例（只读账本，不派活）', 'atwo tourney "..." --arms 2 --lanes codebuddy,ollama'],
  },
  triage: {
    summary: '分诊台：一批子产物先过机械闸门，判出「机械判死（不送父审）」与「要送父审」，报出这轮真正要花的 LLM 次数。只读、不派活、不花钱。',
    pos: '',
    flags: { '--dir': '产物目录（含 child-N.md）；默认最近一批 .atw/fanout 或 .atw/army' },
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo triage', 'atwo triage --dir .atw/fanout/20261116-154619'],
  },
  blind: {
    summary: '盲测：用客观标签（引用是否真存在、引文是否真对得上）重算父审的漏判与误杀',
    pos: '',
    flags: { '--manifest': '清单路径（默认 eval/blind-manifest.json）', '--lane': '父审通道（不给就只打标签、不花 LLM 的钱）', '--limit': '只跑前 N 份', '--timeout': '单份父审超时毫秒', '--parts': '并发路数（默认 4；串行 34 份要十几分钟且看不到进度）' },
    switches: [],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: ['atwo blind', 'atwo blind --lane codebuddy --limit 4', 'atwo blind --lane codebuddy --parts 6'],
  },
  army: {
    summary: '三三制阵型（侦察/主力/评审三段串行）：PRD 批次专用，单元 2-6 个。侦察产出全是候选，主力异题并行，评审只找反例，票面过 judgeVotes 到票率闸门。会真派 AI。',
    pos: '"PRD 文本（能拆出多个单元的那种；一句话任务用 fanout）"',
    flags: { '--units': 'a.mjs,b.mjs 显式指定单元（默认从 PRD 文本抠）', '--reviewers': '1-3 路评审（默认 1；多路才谈得上到票率与分歧）', '--task-file': '从文件读 PRD', '--scout-lane': 'auto|ollama|codebuddy（默认 auto：本地通就用本地快模型）', '--scout-model': '侦察模型名', '--main-lane': '主力通道（默认 codebuddy）', '--main-model': '主力模型名', '--review-lane': '评审通道（默认 codebuddy）', '--review-model': '评审模型名', '--timeout': '毫秒（默认 180000）', '--note': '给评审的批注（优先级高于默认口径）' },
    switches: ['--dry-run', '--follow', '--active', '--no-pregate'],
    strict: true,
    cost: 'spawn',
    writes: true,
    examples: ['atwo army --task-file prd.md --units a.mjs,b.mjs --follow', 'atwo army --active --reviewers 2', 'atwo army --task-file prd.md --dry-run'],
  },
  batch: {
    summary: '一次跑多个任务，最后只出一份汇总报告。会真派 AI，按任务数计。',
    pos: '<任务源1> <任务源2> ...',
    flags: { '--size': 'S|M|L', '--out': '报告目录', '--model': '模型', '--timeout': '毫秒', '--max-fix': 'N', '--label': '标签', '--parallel': 'N 条同时派（默认 1 = 串行）' },
    switches: ['--dry-run'],
    passThrough: true,
    strict: false,
    cost: 'spawn',
    writes: true,
    examples: ['atwo batch a.md b.md --size S', 'atwo batch a.md b.md c.md --parallel 3   # 三条同时派，只看墙钟差'],
  },
  done: {
    summary: '收工：先验收、再全量回归、再看评审票，任一不过不许结。--fix 时把红点原文当任务重派一次。',
    pos: '',
    flags: { '--task': '任务目录名', '--expect': '应评名单', '--expect-n': '应评票数', '--lane': '回头用哪条通道（默认 codebuddy）' },
    switches: ['--yes', '--force', '--fix'],
    notes: '--fix 不是「跳过验收」：它只在闸门判红时生效，红点原文当任务重派，改完自动复诊；仍红就照样不结。',
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo done', 'atwo done --task 11-16-ternary-vm --yes'],
  },
  state: {
    summary: '现在停在哪、谁在干。只读。',
    pos: '',
    flags: {},
    switches: [],
    strict: true,
    cost: 'io',
    writes: false,
    examples: ['atwo state --json'],
  },
  mode: {
    summary: '看/切运行档位（strict / crazy / off）。只改档位，不派活。',
    pos: '[strict|crazy|off]',
    flags: {},
    switches: [],
    strict: true,
    cost: 'io',
    writes: true,
    examples: ['atwo mode', 'atwo mode crazy'],
  },
  raw: {
    summary: '转发给 orchestra 的老命令（stats / list / health 等 21 个）。',
    pos: '<原命令> ...',
    flags: {},
    switches: [],
    passThrough: true,
    strict: false,
    cost: 'spawn',
    writes: true,
    examples: ['atwo raw stats'],
  },
};

/** 全局开关：每个动词都认。 */
export const GLOBAL_FLAGS = {
  '--json': 'stdout 只出一个 JSON（人话进 log 字段）',
  '--help': '打这个动词的完整规格，绝不派活',
  '--dry-run': '只打印将要做什么，不执行（未实现的动词会明说）',
};

/** 上限与常量：改实现要同时改这里，测试会两边对照。 */
export const LIMITS = {
  maxParts: 8,
  minParts: 2,
  defaultParts: 3,
  defaultTimeoutMs: 180000,
  maxFixRounds: 2,
  childOutputChars: 4000,
};

const isSwitchLike = (a) => typeof a === 'string' && a.length > 1 && a.startsWith('-');

/** 任意位置出现都算求助。 */
export function isHelp(a) {
  return HELP_TOKENS.has(String(a || '').toLowerCase());
}

/** 该动词认哪些带值开关（值可能以 - 开头，例如 --z -0.5）。 */
export function valueFlagsOf(verb) {
  const v = VERBS[verb];
  return new Set(v && v.flags ? Object.keys(v.flags) : []);
}

/**
 * 检查参数里有没有不认识的开关。
 * 返回 { ok, unknown: [...] }。
 *
 * 关键行为：带值开关会把它后面那个 token 一起吃掉 —— 否则
 * `judge --z -0.5,1` 里的 -0.5,1 会被当成「不认识的开关」误拦。
 */
export function checkFlags(verb, args) {
  const v = VERBS[verb];
  if (!v) return { ok: true, unknown: [] };
  // 透传型动词（go / batch / raw）不拦未知开关：它们底层是 orchestra，随时可能加参数，
  // 在这里拦死等于让「atwo go x --新参数」永远用不了新能力。
  if (v.strict === false) return { ok: true, unknown: [] };
  const known = new Set([...Object.keys(v.flags || {}), ...(v.switches || []), ...Object.keys(GLOBAL_FLAGS)]);
  const takesValue = valueFlagsOf(verb);
  const unknown = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!isSwitchLike(a) || !a.startsWith('--')) continue;
    const name = a.includes('=') ? a.slice(0, a.indexOf('=')) : a;
    if (!known.has(name)) {
      unknown.push(a);
      continue;
    }
    if (takesValue.has(name) && !a.includes('=') && i + 1 < args.length) i++;
  }
  return { ok: unknown.length === 0, unknown };
}

/** 位置参数（去掉开关与其值）。给调用方做「缺参数」提示时用。 */
export function positional(verb, args) {
  const takesValue = valueFlagsOf(verb);
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!isSwitchLike(a)) { out.push(a); continue; }
    if (!a.startsWith('--')) continue;
    const name = a.includes('=') ? a.slice(0, a.indexOf('=')) : a;
    if (takesValue.has(name) && !a.includes('=')) i++;
  }
  return out;
}

/** 单动词规格（机器版）。 */
export function specOf(verb) {
  const v = VERBS[verb];
  if (!v) return null;
  return {
    verb,
    summary: v.summary,
    usage: 'atwo ' + verb + (v.pos ? ' ' + v.pos : '') + Object.entries(v.flags || {}).map(([k, d]) => ' [' + k + ' ' + d + ']').join('') + (v.switches || []).map((s) => ' [' + s + ']').join(''),
    positional: v.pos || null,
    flags: { ...(v.flags || {}) },
    switches: [...(v.switches || [])],
    strict: !!v.strict,
    passThrough: !!v.passThrough,
    cost: v.cost,
    writes: !!v.writes,
    examples: [...(v.examples || [])],
  };
}

/** 全量规格：AI 自学用，一条命令拿全。 */
export function capsJson() {
  return {
    contract: 'atwo-caps/1',
    name: 'atwo',
    // 三条自我说明，防止 AI 把「帮助」当成任务
    note: [
      'atwo 是给 AI 用的编排 CLI。人只看结论，机器只读 --json。',
      '任何位置的 -h / --help / help 都是求助，不会变成任务文本、不会派活。',
      '不认识的参数一律退出 2 并列出可用参数 —— 不会静默忽略。',
    ],
    globalFlags: { ...GLOBAL_FLAGS },
    exitCodes: { ...EXIT_CODES },
    limits: { ...LIMITS },
    verbs: Object.fromEntries(Object.keys(VERBS).map((k) => [k, specOf(k)])),
  };
}

/** 人读的紧凑规格（终端里一眼看完，不刷屏）。 */
export function formatSpec(verb) {
  const s = specOf(verb);
  if (!s) return null;
  const L = [];
  L.push('atwo ' + verb + ' — ' + s.summary);
  L.push('');
  L.push('用法：' + s.usage);
  if (s.positional) L.push('位置参数：' + s.positional);
  const fl = Object.entries(s.flags);
  if (fl.length) {
    L.push('带值开关：');
    for (const [k, d] of fl) L.push('  ' + k.padEnd(16) + d);
  }
  if (s.switches.length) L.push('开关位：' + s.switches.join(' '));
  L.push('代价：' + (s.cost === 'spawn' ? '会真派 AI（按次计）' : s.cost === 'io' ? '只读写本地' : '不做事') + (s.writes ? ' · 会改文件' : ' · 不改文件'));
  if (!s.strict) L.push('参数：不通用的开关会原样透传给下层');
  if (s.examples.length) {
    L.push('例：');
    for (const e of s.examples) L.push('  ' + e);
  }
  L.push('');
  L.push('（机器版：atwo ' + verb + ' --help --json）');
  return L.join(String.fromCharCode(10));
}
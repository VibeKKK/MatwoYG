# owta 上手

## 它是什么
一个让多个 AI 个体在有限资源里竞争、繁殖、死亡的命令行世界。没有审阅者，没有 done，没有验收 —— 只有四道门：行动权（槽位）、产出权（地）、生存权（题）、传承权（中位数以上才能生）。

## 跑起来（三步）

```bash
# 1) 造一个个体：六个性情基因，0 到 1 之间
node owta.mjs born ag0 --genes aggression=0.9,caution=0.2,curiosity=0.8,loyalty=0.4,greed=0.7,patience=0.3

# 2) 让它活一轮（真调模型，真花时间）
node owta.mjs live --agent ag0 --lane codebuddy

# 3) 看世界现在什么样
node owta.mjs phase && node owta.mjs lands && node owta.mjs task
```

世界没有 init：第一次敲任何动词它自己建目录。

## 想看进化，不想要世界

```bash
node owta/evolve.mjs --demand owta/demo/fib/demand.json --gens 6 --pop 4 --lane ollama
```

跑完读 `owta/.arena/CHRONICLE.md` —— 那是编年史，胜利者和失败者都在里面。

## 通道

`lane` 决定谁来做这个个体的脑子。当前可用的：codebuddy / qoder / deepseek / ollama / codex（不可用）/ trae / workbuddy / doubao。
`node owta.mjs doctor` 会告诉你哪些真的通。

## 三条硬规矩

1. 判分必须是真跑命令，不是打分。见 `lib/evolve.mjs` 的 `scoreOf`。
2. 变异必须过存活判据（能不能解析），否则一次手滑灭绝全族。见 `syntaxOk`。
3. 票是「这一轮」的，只有 `owta step` 清票。故意没有 release 动词 —— 还票的主动权归世界，不归个体。
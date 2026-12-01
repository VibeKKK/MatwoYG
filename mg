#!/bin/sh
# 产品名 mg —— 一个入口，三家引擎。
#
# 原来这里只有一行 `exec node atwo.mjs "$@"`：atwo 既是引擎又是门面，用户必须
# 自己记住「判定产出敲 atwo、判定行为敲 owta/evolve.mjs、验证能不能打穿敲
# rebellion.mjs」。三个引擎说的是同一种退出码（4 = 判了但没过），却没有一个
# 地方把它们同时说出来。
#
# 2026-11-30 起门面开始路由。路由表故意写得很小：只收另外两家独有的动词，
# 其余一律透传 atwo —— 加一个引擎只需在这里加一行，不用改别处，也不会把
# atwo 的 51 个动词复制一遍。
#
# 退出码语义三家共用：0 成功 / 2 用法错 / 3 前置不满足 / 4 判了但没过 /
# 5 通道失败 / 6 预算闸门。4 不管来自产出没过、行为没过、还是被打穿，都是 4。
HERE=$(dirname "$0")
case "$1" in
  status)  shift; exec node "$HERE/tools/mg-status.mjs" "$@" ;;
  attack)  shift; exec node "$HERE/rebellion/rebellion.mjs" "$@" ;;
  evolve)  shift; exec node "$HERE/owta/evolve.mjs" "$@" ;;
  *)       exec node "$HERE/atwo.mjs" "$@" ;;
esac

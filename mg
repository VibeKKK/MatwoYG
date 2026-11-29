#!/bin/sh
# 产品名 mg，实现仍是 atwo.mjs —— 一个入口两个名字，不搞第二份代码。
exec node "$(dirname "$0")/atwo.mjs" "$@"

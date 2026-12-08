#!/bin/sh
# tools/publish-matwoyg.sh —— 把本仓库推到 GitHub 上的 MatwoYG（v1.0.0 首发用）。
#
# 为什么要脚本：本机没有 gh、没有 ~/.git-credentials、也没有 GH_TOKEN，
# 每次靠人肉记三条命令容易漏（尤其 --tags：不推 tag，Release 页就挂不出来）。
#
# 用法：
#   GH_TOKEN=github_pat_xxx sh tools/publish-matwoyg.sh     # 真推
#   DRY=1 sh tools/publish-matwoyg.sh                       # 只打印将做什么
#
# 前置：token 需要 repo 权限（classic: repo；fine-grained: Contents 写 + Administration）
set -u

OWNER=${GH_OWNER:-}

DRY=${DRY:-0}
if [ "$OWNER" = "" ]; then OWNER=VibeKKK; fi
REPO=${GH_REPO:-}
if [ "$REPO" = "" ]; then REPO=MatwoYG; fi
BRANCH=${GH_BRANCH:-}
if [ "$BRANCH" = "" ]; then BRANCH=main; fi
API=https://api.github.com

say() { printf "%s\n" "$*"; }

if [ "$DRY" != "1" ] && [ "${GH_TOKEN:-}" = "" ]; then
  say "缺 GH_TOKEN。"
  say "  - 造一个：GitHub → Settings → Developer settings → Personal access tokens（勾 repo / Contents 写）"
  say "  - 或者装 gh 后 gh auth login，再用 DRY=1 看一遍计划"
  say "  - 只想看计划：DRY=1 sh tools/publish-matwoyg.sh"
  exit 3
fi

COUNT=$(git rev-list --count "$BRANCH" 2>/dev/null || echo "?")
TAGS=$(git tag -l | wc -l | tr -d " ")
say "目标：$OWNER/$REPO · 分支 $BRANCH · $COUNT 个 commit · $TAGS 个标签"

say ""
say "第一步 建仓库（已存在则跳过）"
if [ "$DRY" = "1" ]; then
  say "[dry] POST $API/user/repos  name=$REPO private=false"
else
  BODY=$(printf '{"name":"%s","description":"MG (MatwoYG) — task orchestration and verification CLI for AI","private":false,"has_issues":true,"has_wiki":false}' "$REPO")
  CODE=$(curl -s -o /tmp/matwoyg-create.json -w "%{http_code}" -X POST "$API/user/repos" -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" -d "$BODY")
  case "$CODE" in
    201) say "已创建：$OWNER/$REPO" ;;
    422) say "仓库已存在，跳过创建" ;;
    *)   say "建仓失败 HTTP $CODE：$(head -c 300 /tmp/matwoyg-create.json)"; exit 5 ;;
  esac
fi

say ""
say "第二步 推 main + 标签"
CLEAN="https://github.com/$OWNER/$REPO.git"
if [ "$DRY" = "1" ]; then
  say "[dry] git remote add matwoyg <token-url> && git push matwoyg $BRANCH --tags"
  say "[dry] 推完把 remote 换回 $CLEAN（token 不留在 .git/config）"
else
  git remote remove matwoyg 2>/dev/null || true
  git remote add matwoyg "https://x-access-token:$GH_TOKEN@github.com/$OWNER/$REPO.git"
  if git push matwoyg "$BRANCH" --tags; then
    say "推完了：$CLEAN"
  else
    say "推送失败 —— 两种常见原因：① token 没有 repo 写权限 ② 到 github.com 的网络不通（本机直连不通，需要走代理）"
    git remote set-url matwoyg "$CLEAN"
    exit 5
  fi
  git remote set-url matwoyg "$CLEAN"
fi

say ""
say "推完建议做三件事："
say "  1) Release 页贴 docs/releases/v1.0.0.md：gh release create v1.0.0 -F docs/releases/v1.0.0.md"
say "  2) 仓库描述换成一句话（原来的 description 是 ai）"
say "  3) 看一眼 Actions —— 新库会按 [20,22,24] 矩阵重跑一次（旧库那次 failure 是 Node 20 静态 import 了 node:sqlite，已修）"
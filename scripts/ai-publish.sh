#!/bin/sh
set -eu

if [ "$#" -lt 2 ] || [ -z "$1" ]; then
  printf '%s\n' '用法: npm run publish -- "提交说明" 文件...' >&2
  exit 2
fi
message=$1
shift

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"
for path in "$@"; do
  case "$path" in /*|../*|*/../*|*.note|*.goodnotes|*.freenotes|*.pdf|*.zip|*.m4a|*.mov|*.mp4|.env|.env.*|清理笔记-*.json|清理记录-*.json) printf "拒绝发布文件: %s\n" "$path" >&2; exit 1;; esac
  [ -e "$path" ] || { printf "文件不存在: %s\n" "$path" >&2; exit 1; }
done
branch=$(git branch --show-current)
if [ -z "$branch" ]; then
  printf '%s\n' '当前处于 detached HEAD，已停止。' >&2
  exit 1
fi

if [ "$branch" != "main" ]; then
  stashed=0
  if ! git diff --quiet || ! git diff --cached --quiet || [ -n "$(git ls-files --others --exclude-standard)" ]; then
    git stash push --include-untracked -m "ai-publish-before-main-switch"
    stashed=1
  fi
  git switch main
  if [ "$stashed" -eq 1 ] && ! git stash pop; then
    printf "%s\n" "恢复本地修改时发生冲突，已停止。" >&2
    exit 1
  fi
  branch=main
fi

git fetch --prune origin

if git show-ref --verify --quiet "refs/remotes/origin/$branch"; then
  git rebase --autostash "origin/$branch"
fi

if ! git diff --cached --quiet; then
  printf '%s\n' '暂存区已有修改。为避免把无关文件一起提交，请先清空暂存区后重试。' >&2
  git diff --cached --name-only >&2
  exit 1
fi

git add -- "$@"
if git diff --cached --quiet; then
  printf '%s\n' '没有可提交的修改。'
  exit 0
fi

git diff --cached --check
git commit -m "$message"
git push origin HEAD:main

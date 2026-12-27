# Repository publishing and privacy rules

- Keep development in this existing project directory. Do not copy the project into a second folder for publication.
- Before publishing to the public GitHub repository, inspect the exact changed-file list and review each changed file for private notes, sample documents, local paths, credentials, cleanup records, or unrelated project material.
- Never publish user note/document samples or files with `.note`, `.goodnotes`, `.freenotes`, `.pdf`, `.zip`, `.m4a`, `.mov`, or `.mp4` extensions. Never publish `开发方案.md`, `验收清单.md`, or `test/native-samples.test.mjs`. Treat files matching `清理笔记-*.json` and `清理记录-*.json` as private local records.
- `.gitignore` is a safeguard for local Git commands. GitHub API uploads do not automatically apply it. For API-based publication, use an explicit allowlist of reviewed source, tests, project configuration, and dependency-license files. Do not upload everything in the directory.
- Keep unrelated local files in place. Do not delete or overwrite them while preparing a publication.
- Run the relevant tests before publishing. Report the exact files published and confirm the deployment result.


## Git 提交和同步

- 仓库根目录是 NoteDesk-Web-Converter，远程仓库名是 origin。
- 唯一长期维护的分支是 main。无论 AI 当前在哪个分支，提交前都自动回到 main。先读取 git status --short --branch，不要在父目录寻找或创建另一个 Git 仓库，也不要为普通任务创建新分支。
- 提交前先执行 git fetch --prune origin，再执行 git rebase --autostash origin/main。这样可以先吸收 GitHub 上的新提交，并暂存未提交的本地修改。
- 变基出现冲突时停止并报告冲突文件。不要使用 git push --force、git reset --hard 或删除用户修改。
- 提交前只加入本次任务相关的文件。先检查 git diff --stat 和 git status，不要因为提交方便而把所有未跟踪文件加入版本库。
- 提交完成后执行 git push origin HEAD:main。推送失败时说明具体错误，网络错误可以重试一次。
- 用户只说提交、保存或上传时，直接按上述流程提交到 main，不要求用户额外说明分支。遇到身份验证、网络权限或真实合并冲突时才停下来。

## 检查范围

- 修改 JavaScript 逻辑时运行相关测试。只有用户要求或修改影响多个格式时才运行完整测试。
- 修改网页文件时按需要运行 npm run build。
- Git 提交前运行 git diff --check，避免提交空白字符错误。
- 不要把 node_modules/、dist/、本地样本文件、环境变量文件或密钥加入提交。

## 推荐命令

仓库提供了一个安全的快捷流程：

    npm run publish -- "描述本次修改" 文件1 文件2

这个命令会同步远程 main、保留本地未提交修改、检查指定文件、创建提交并推送。文件列表由 AI 根据本次任务确定。它不会强制覆盖远程历史。

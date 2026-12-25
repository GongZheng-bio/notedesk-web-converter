# Repository publishing and privacy rules

- Keep development in this existing project directory. Do not copy the project into a second folder for publication.
- Before publishing to the public GitHub repository, inspect the exact changed-file list and review each changed file for private notes, sample documents, local paths, credentials, cleanup records, or unrelated project material.
- Never publish user note/document samples or files with `.note`, `.goodnotes`, `.freenotes`, `.pdf`, `.zip`, `.m4a`, `.mov`, or `.mp4` extensions. Never publish `开发方案.md`, `验收清单.md`, or `test/native-samples.test.mjs`. Treat files matching `清理笔记-*.json` and `清理记录-*.json` as private local records.
- `.gitignore` is a safeguard for local Git commands. GitHub API uploads do not automatically apply it. For API-based publication, use an explicit allowlist of reviewed source, tests, project configuration, and dependency-license files. Do not upload everything in the directory.
- Keep unrelated local files in place. Do not delete or overwrite them while preparing a publication.
- Run the relevant tests before publishing. Report the exact files published and confirm the deployment result.

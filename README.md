# NoteDesk Web Converter

在浏览器中转换 PDF、Goodnotes、Notability 和自由笔记文件。转换在本地浏览器的 Web Worker 中进行。

## 使用

访问 https://gongzheng-bio.github.io/notedesk-web-converter/ ，选择笔记文件和目标格式，转换后下载。复杂内容可能存在格式兼容差异，请保留原文件并检查结果。

## 开发和发布

使用 Node.js 24，运行 `node --test test/*.test.mjs` 执行测试。运行 `python3 -m http.server 4173` 后访问 http://localhost:4173/ 。

修改本地源码并测试后，提交并推送到 main 分支。GitHub Actions 会构建并发布到 GitHub Pages。

私人笔记、原生样本、本地验收文档和内部开发方案不包含在公开仓库中。依赖许可证位于 src/vendor/licenses/ 。

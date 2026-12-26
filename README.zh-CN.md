# NoteDesk 笔记转换器

[简体中文使用指南](./README.md) · [English](./README.en.md)

[华为笔记（.hinote）导入与导出说明](./README.md#huawei-notes)

## MarginNote（.marginpkg）

支持导入 MarginNote 5 导出的 `.marginpkg` 学习集备份。备份中的源 PDF 会按文档顺序作为页面底图读入，之后可以转换为 PDF、Goodnotes、Notability、自由笔记或华为笔记。MarginNote 的卡片、脑图和数据库批注会保留在原始 `.marginpkg` 中，当前不会写回到其他笔记格式。

当前版本可以生成一个单文档 MarginNote 包。文字框会写入 MarginNote 卡片，手写和图片会保留在 PDF 页面中。多文档 Study Set、独立媒体卡片和完整脑图关系会在后续版本继续补充。写出仍是实验性功能。实际在 MarginNote 5 中测试时，学习集和文档记录可以出现，但浏览器端无法复现 MarginNote 原生 PDF 导入器生成的 64 位文档标识，首次打开可能需要在 MarginNote 中使用“重新链接源文件”选择对应 PDF。重新链接后页面和文档工具可以正常恢复。

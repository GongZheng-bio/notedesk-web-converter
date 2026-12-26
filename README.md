# NoteDesk 笔记转换器｜MarginNote、Goodnotes、Notability、自由笔记、华为笔记与 PDF 互转

**简体中文** · [English](./README.en.md)

[**免费打开笔记转换器**](https://gongzheng-bio.github.io/notedesk-web-converter/)

想把 MarginNote、华为笔记、Goodnotes、Notability 或自由笔记互相转换，或批量导出为 PDF？NoteDesk 可以在浏览器里直接转换，笔记文件留在你的设备上，不会上传。

## 支持的格式

以下六种格式均可导入和导出。华为笔记和 MarginNote 导出属于实验功能。大文件建议在电脑上逐个转换，完成后及时下载。可处理的文件大小取决于设备内存和文件内容。笔记解压和 ZIP 打包仍有 256 MB 的限制。

| 格式 | 文件扩展名 |
| --- | --- |
| Goodnotes | `.goodnotes` |
| Notability | `.note` |
| 自由笔记（FreeNotes） | `.freenotes` |
| <img src="./src/icons/hinote.png" width="20" alt=""> 华为笔记（Huawei Notes） | `.hinote` |
| PDF | `.pdf` |
| MarginNote（实验） | `.marginpkg` |

<a id="huawei-notes"></a>

## 华为笔记（.hinote）

- **从华为笔记转出**时，在华为笔记中选择「导出为 hinote」，将 `.hinote` 文件拖入 NoteDesk，再选择 Goodnotes、Notability、自由笔记或 PDF。
- **转入华为笔记**时，选择「华为笔记（实验）」。默认优先保留图层遮挡顺序，部分笔迹会合入底图。勾选「优先保留华为可编辑笔迹（实验）」可保留更多独立笔迹，但笔迹可能遮挡文字和图片。

**生成的 `.hinote` 文件尚未在华为设备上验证导入效果。** 请保留原件，批量迁移前先用一本小笔记试转。

## MarginNote（.marginpkg，实验功能）

- **从 MarginNote 转出**时，选择 MarginNote（实验）并加入 `.marginpkg` 学习集备份。源 PDF 会按文档顺序作为页面底图，卡片文字、部分手写、脑图节点和连接会尽量重建到 PDF、Goodnotes、Notability、自由笔记或华为笔记。
- **转入 MarginNote**时，NoteDesk 会生成一个单文档 `.marginpkg` 包。文字框会写入 MarginNote 卡片，手写和图片保留在 PDF 页面中。
- 这项功能不会完整保留多文档 Study Set、独立媒体卡片、录音、原生脑图对象和全部数据库关系。脑图采用视觉方式重建，节点位置可能变化，目标软件不会得到 MarginNote 原生节点对象。
- 浏览器无法复现 MarginNote 原生 PDF 导入器生成的 64 位文档标识。首次打开生成包可能需要在 MarginNote 中使用“重新链接源文件”选择对应 PDF。

**MarginNote 互转目前用于实验和小范围迁移。** 请保留原始 `.marginpkg` 和源笔记，先用小文件检查页面、文字、手写、脑图连线和可编辑性，再决定是否迁移整套资料。

## 第一次转换

网页默认显示简体中文。点击右上角的 **English** 可切换到英文。

1. 在「转换为」下选择目标格式。
2. 点击「选择笔记文件」，或把文件拖入虚线框。批量添加后，也可以单独调整每个文件的目标格式。
3. 点击「开始转换」，完成后选择「下载」或「下载全部」。
4. 在目标应用中打开转换结果，检查页面、笔迹和图片。确认无误前请保留原件。

## 转换后还能编辑吗？

- **笔记应用之间互转**时，部分手写笔迹可以继续编辑。文字和图形可能合入底图，字体和图层遮挡顺序也可能变化。
- **PDF 转笔记**时，默认将原页面保留为底图，你可以在上面批注。勾选「提取 PDF 可编辑对象（实验）」后，可以尝试提取部分短文本、简单线条和 RGB 图片。复杂页面可能仍以底图保留。

## 免费声明

NoteDesk 是免费项目。请通过本仓库提供的页面使用公开版本。

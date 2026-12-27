// Translate only application messages. Never run replacements over the DOM or user filenames.
const phrases = new Map(Object.entries({
  '无法读取 Wellnote 目录，请检查文件或重新导出。':'Cannot read the Wellnote archive. Check the file or export it again.',
  '未识别出 Wellnote 笔记结构，请检查文件。':'Unrecognized Wellnote archive. Check the file.',
  'Wellnote 笔记已加密，无法直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。':'This Wellnote file is encrypted. Export a PDF with annotations from Wellnote and add the PDF here.',
  '已识别 Wellnote，暂不支持直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。':'Wellnote detected. Direct conversion is unavailable. Export a PDF with annotations from Wellnote and add the PDF here.',
  '检测到多个 Goodnotes 笔记目录，请分别导出每本笔记后再转换。':'Multiple Goodnotes folders found. Export each notebook separately and try again.',
  '未找到完整的 Goodnotes 页面索引，请从 Goodnotes 重新导出单本 .goodnotes 文件。':'Missing Goodnotes page indexes. Export a single notebook from Goodnotes as a .goodnotes file and try again.',
  '华为笔记 · 待转换':'Huawei Notes · Ready',
  '华为文字的字体和换行可能变化':'Fonts and wrapping may change.',
  '喷枪、铅笔或特殊笔刷以近似笔迹呈现':'Airbrush, pencil and special brushes are approximated.',
  '未识别的华为页面对象':'Unsupported Huawei page object.',
  '未识别对象：未全面统计。视觉效果及选择、擦除和编辑能力未完成实际软件验证':'Unrecognized objects have not been fully counted. Appearance, selection, erasing and editing have not been checked in the destination app.',
  '部分华为录音未识别':'Some Huawei recordings were not recognized.',
  '部分华为录音缺少有效附件、时长或日期':'Some Huawei recordings lack a valid attachment, duration or date.',
  '实验格式，尚未在华为设备验证。特殊笔刷、文字与层次可能变化，请保留原件':'Experimental format, unverified on Huawei devices. Brush appearance, text and stacking may change. Keep the original.',
  '手写位于文字与图片上方，虚线拆分为短笔画':'Handwriting appears above text and pictures. Dashes become separate strokes.',
  '未生成华为页面缩略图':'Huawei page thumbnails were not generated.',
  '未识别的华为纸张模板仅保留底色':'Only the background color was preserved for unsupported Huawei paper.',
  '已是目标格式':'Already in this format', '格式暂不支持':'Unsupported format',
  '每批最多添加 100 个文件。':'Add up to 100 files per batch.',
  '转换中…':'Converting…', '已取消，可重试':'Canceled. Try again.',
  '已取消。已完成的文件仍可下载。':'Canceled. Completed files are still available for download.',
  '转换失败 · 查看说明':'Conversion failed · Open help for details', '正在打包…':'Creating ZIP…',
  '本地转换模块无法启动':'Could not start the local converter.', '无法读取转换结果':'Could not read the result.',
  '处理失败':'Processing failed.', '暂不支持此转换方向':'Unsupported conversion.',
  '文件为空，请选择有内容的文件':'Choose a non-empty file.',
  '文件缺少 PDF 文件头':'Missing PDF header.', '当前版本仅支持无密码 PDF':'Remove the PDF password first.',
  '当前版本仅支持无密码 ZIP':'Password-protected archives are unsupported.',
  'PDF 损坏或无法读取':'The PDF is damaged or unreadable.', 'PDF 页数须在 1 到 3000 之间':'PDFs must have 1–3,000 pages.',
  'ZIP 超过 256 MB，请分批下载':'ZIP exceeds 256 MB. Download in smaller batches.',
  'ZIP 超过 256 MB，请分批处理':'ZIP exceeds 256 MB. Use smaller batches.',
  'ZIP 解压后超过 256 MB':'Unpacked files exceed 256 MB.', 'ZIP 文件校验失败':'ZIP integrity check failed.',
  '笔迹已绘制到 PDF 页面':'Handwriting rendered on PDF pages', '已生成 PDF 页面':'PDF created',
  'PDF 分层导入':'Imported PDF layers', '页面使用独立方格纸模板':'Separate grid paper template',
  '页面以 PDF 底图导入':'PDF pages imported as backgrounds',
  '已提取部分 PDF 对象，其他内容保留在底图。字体、位置和遮挡顺序可能变化':'Some PDF objects were extracted. Other content remains in the background. Fonts, positions and layer order may change.',
  '原生文本框可能出现白底或文字截断，优先还原版面时请关闭原生文本框':'Text boxes may have a white background or clipped text. Turn off native text boxes to preserve the layout.',
  '在 Notability 中长按“新建”，选择“批量导入”并选取仅含目标文件的文件夹。图片、笔迹和底图的遮挡顺序可能变化，请保留原件':'In Notability, press and hold New, choose Bulk Import and select a folder containing only the converted files. Layer order may change. Keep the originals.',
  '页面书签未随笔记导出':'Page bookmarks were omitted.', '尚未识别此纸张样式，线格可能缺失':'Unrecognized paper style. Grid lines may be missing.',
  '原生对象与底图内容重叠时，遮挡顺序可能改变':'Layer order may change where objects overlap the background.',
  '原字体需在目标设备可用，否则自由笔记可能替换字体':'FreeNotes may substitute fonts missing on the destination device.',
  '原字体需在目标设备可用，否则 Goodnotes 可能替换字体':'Goodnotes may substitute fonts missing on the destination device.'
}));
const counts = new Map(Object.entries({
  '条写入原生笔迹层':'native strokes', '条合入 PDF 底图':'strokes merged into PDF background',
  '个文本框写入原生文字层':'native text boxes', '个文本框已绘制到页面，字体与排版可能有差异':'text boxes rendered on the page (fonts and layout may vary)',
  '张图片写入原生对象层':'editable images', '张图片合入页面':'flattened images', '个图形合入页面':'flattened shapes',
  '段录音未随笔记导出':'recordings omitted', '页未提取对象，保留原页':'pages kept as backgrounds',
  '个图片资源缺失':'missing images', '条遮字胶带转为普通笔迹，无法点击揭开':'tapes converted to static strokes',
  '条自由笔记胶带无法点击揭开，未提供印花的胶带按纯色显示':'static tapes (solid color if no pattern provided)',
  '条笔迹按自由笔记的显示效果调整了笔宽，极细线可能偏粗':'stroke widths calibrated for FreeNotes. Very fine lines may appear thicker.',
  '张图片摘录已恢复':'picture excerpts recovered',
  '项图片摘录未能读取':'picture excerpts could not be read',
  '张独立图片摘录按来源页排序':'standalone picture excerpts sorted by source page',
  '个笔迹对象按自由笔记 4.1 的显示效果校准了笔宽':'stroke widths adjusted for FreeNotes 4.1',
  '条铅笔或细线使用自由笔记的对应笔刷，笔宽和深浅可能有差异':'strokes mapped to FreeNotes brushes (width and tone may vary)',
  '条虚线或点线已拆成笔迹段':'dashed or dotted lines split into segments', '个轮廓图形已转为笔迹':'outlines converted to strokes',
  '个复杂图形已转为独立图片，图形节点无法编辑':'complex shapes converted to images with fixed outlines',
  '个字使用本地字体转成独立图片，不能直接改字':'characters rendered as non-editable images', '条胶带按原路径铺印花并转成独立图片':'patterned tapes converted to images',
  '个 Goodnotes 带文字的形状已拆成形状和文本框':'Goodnotes labels separated from shapes', '条对象连线已近似绘制':'approximated connectors',
  '条双线各写入两条可编辑笔迹':'double lines split into editable strokes', '张大图保留像素尺寸并重新编码为高质量 JPEG':'images re-encoded as full-resolution JPEGs',
  '张符合压缩条件的大图仍保留原始附件':'images kept at original quality', '个图形已转换为笔迹路径':'shapes converted to strokes',
  '个自由笔记专用字形使用苹方并按原字形范围调整，文字仍可编辑':'editable FreeNotes characters mapped to PingFang'
}));
function detail(value) {
  const n = value.match(/^(\d+) (.+)$/);
  if (n && counts.has(n[2])) return n[1] + ' ' + counts.get(n[2]);
  return phrases.get(value) ?? value;
}
export function english(message) {
  if (!message || phrases.has(message)) return phrases.get(message) ?? '';
  const failure = message.match(/^(?:Conversion failed|转换失败) · (.*)$/s);
  if (failure) return 'Conversion failed · ' + detail(failure[1]);
  const result = message.match(/^(\d+) 页 · (.*)$/s);
  if (result) return result[1] + (result[1]==='1' ? ' page · ' : ' pages · ') + result[2].split(' · ').map(part =>
    part.split(/，(?=\d+ 条合入 PDF 底图)/).map(detail).join(', ')).join(' · ');
  return message.replace(/^自由笔记 · 待转换$/, 'FreeNotes · Ready')
    .replace(/ · 待转换$/, ' · Ready').replace(/^正在处理 /, 'Processing ')
    .replace(/^本批完成 (\d+) 个，失败 (\d+) 个。$/, 'Completed: $1 · Failed: $2')
    .replace(/^已打包 (\d+) 个文件。$/, 'Files in ZIP: $1');
}

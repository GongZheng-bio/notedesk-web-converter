// Translate only application messages. Never run replacements over the DOM or user filenames.
const phrases = new Map(Object.entries({
  'Notability 笔迹组不完整，已使用整本配套 PDF，页内对象不可单独编辑':'Incomplete Notability ink groups. The complete companion PDF was used. Page objects cannot be edited individually.',
  '部分几何图形按笔迹路径重建，曲线、箭头和虚线可能有差异':'Some shapes were reconstructed as ink paths. Curves, arrows and dashed lines may differ.',
  '已实现，未完成实际软件验证':'Implemented, pending target-app verification',
  '实验性实现，未完成实际软件验证':'Experimental, pending target-app verification',
  '目标软件视觉及编辑实测：未进行':'Target-app visual and editing checks pending',
  '无法读取 Wellnote 目录，请检查文件或重新导出。':'Cannot read the Wellnote archive. Check the file or export it again.',
  '未识别出 Wellnote 笔记结构，请检查文件。':'Unrecognized Wellnote archive. Check the file.',
  'Wellnote 笔记已加密，无法直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。':'This Wellnote file is encrypted. Export a PDF with annotations from Wellnote and add the PDF here.',
  '已识别 Wellnote，暂不支持直接转换。请从 Wellnote 导出含批注的 PDF，再添加 PDF。':'Wellnote detected. Direct conversion is unavailable. Export a PDF with annotations from Wellnote and add the PDF here.',
  '检测到多个 Goodnotes 笔记目录，请分别导出每本笔记后再转换。':'Multiple Goodnotes folders found. Export each notebook separately and try again.',
  '未找到完整的 Goodnotes 页面索引，请从 Goodnotes 重新导出单本 .goodnotes 文件。':'Missing Goodnotes page indexes. Export a single notebook from Goodnotes as a .goodnotes file and try again.',
  'OneNote（实验） · 待转换':'OneNote (experimental) · Ready',
  '请添加空白 OneNote .one 分区模板':'Choose a blank OneNote .one section template',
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
  '正在读取文件…':'Reading files…',
  'ZIP 中没有找到 .goodnotes 笔记。':'No .goodnotes notebooks found in this ZIP.',
  'ZIP 损坏或使用不支持的结构':'The ZIP is damaged or uses an unsupported structure.',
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
  '已保留完整 PDF 底图':'The complete PDF is embedded as the background.',
  'StarNote 暂不提取 PDF 对象，已保留完整 PDF 底图':'The complete PDF is embedded as the background. PDF object extraction is unavailable for StarNote.',
  '请在支持本地笔记导入的 StarNote 客户端中导入此文件。macOS StarNote 1.0.0 未提供本地导入入口':'Import this file in a StarNote client that supports local notebook import. StarNote 1.0.0 for macOS has no local import option.',
  '已提取部分 PDF 对象，其他内容保留在底图。字体、位置和遮挡顺序可能变化':'Some PDF objects were extracted. Other content remains in the background. Fonts, positions and layer order may change.',
  '原生文本框可能出现白底或文字截断，优先还原版面时请关闭原生文本框':'Text boxes may have a white background or clipped text. Turn off native text boxes to preserve the layout.',
  '在 Notability 中长按“新建”可批量导入。若在 Mac 上打开单个 .note 后没有出现新笔记，请新建空白笔记，点页内“导入”并选取下载的 .note 文件。请核对页数和对象遮挡顺序':'In Notability, press and hold New for Bulk Import. On a Mac, if opening a single .note file does not add a note, create a blank note, click Import on the page, and select the downloaded .note file. Check the page count and layer order.',
  '页面书签未随笔记导出':'Page bookmarks were omitted.', '尚未识别此纸张样式，线格可能缺失':'Unrecognized paper style. Grid lines may be missing.',
  '原生对象与底图内容重叠时，遮挡顺序可能改变':'Layer order may change where objects overlap the background.',
  '原字体需在目标设备可用，否则自由笔记可能替换字体':'FreeNotes may substitute fonts missing on the destination device.',
  '如果 MarginNote 提示找不到 PDF，请点「重新链接源文件」，并选择本次转换下载的配套 PDF。仅在确认选中的是同一转换结果的配套 PDF 后，再继续绑定。':'If MarginNote cannot find the PDF, choose Relink Source File and select the companion PDF downloaded for this conversion. Continue only after confirming that it belongs to this conversion result.',
  '未识别对象未全面统计。视觉效果及选择、擦除和编辑能力未完成实际软件验证':'Unrecognized objects were not fully counted. Appearance, selection, erasing and editing have not been verified in the target app.',
  '原字体需在目标设备可用，否则 Goodnotes 可能替换字体':'Goodnotes may substitute fonts missing on the destination device.',
  'Notability 文本字体审计：源字体 ':'Notability text font audit. Source fonts ',
  '；原生文本 ':'; native text objects ',
  ' 个，PDF 底图保留 ':' and PDF background text objects ',
  '；底图原因 ':'; fallback reasons ',
  ' 个。客户端字体替换数量未知，尚未实际验证':'. Client font substitutions are unknown. App rendering has not been verified.'
}));
const counts = new Map(Object.entries({
  '个文本对象另写入 MarginNote 卡片，页面文字保留在 PDF 底图中':'text objects also saved as MarginNote cards. Page text remains in the PDF background.',
  '个文本对象写入 MarginNote 可编辑卡片，已从 PDF 底图中排除':'text objects saved as editable MarginNote cards and removed from the PDF background.',
  '项附件未随笔记导出':'attachments omitted',
  '页带有导出的 PDF 底图':'pages with exported PDF backgrounds',
  '个 Notability 笔迹组已通过原生分组回读，整体编辑待实测':'Notability ink groups passed native readback. Whole-group editing remains untested.',
  '个 Notability 笔迹组已合入 PDF 底图，无法单独编辑':'Notability ink groups were merged into the PDF background and cannot be edited separately.',
  '个 Notability 文本框使用未验证字体，添加配套 PDF 可保留这些页的排版':'Notability text boxes use unverified fonts. Add a companion PDF to preserve their page layout.',
  '个 Notability 笔迹组已拆开，无法按原组整体编辑':'Notability ink groups were separated and cannot be edited as the original groups.',
  '个 StarNote 图形已保留原生定义并通过回读，整体编辑待实测':'StarNote shapes retained their native definitions on readback. Whole-shape editing remains untested.',
  '个 StarNote 图形拆为多条记录，可能无法整体编辑':'StarNote shapes were split into multiple records and may not be editable as a whole.',
  '页复用原始 PDF 字节':'pages reference the original PDF bytes',
  '页使用重建的 PDF 底图':'pages use rebuilt PDF backgrounds',
  '条写入原生笔迹层':'native strokes', '条合入 PDF 底图':'strokes merged into PDF background',
  '个文本框写入原生文字层':'native text boxes', '个文本框已绘制到页面，字体与排版可能有差异':'text boxes rendered on the page (fonts and layout may vary)',
  '张图片写入原生对象层':'editable images', '张图片合入页面':'flattened images', '个图形合入页面':'flattened shapes',
  '条页面跳转链接未随笔记导出':'page navigation links omitted',
  '个笔迹对象存在笔刷映射差异，详见报告':'strokes have brush mapping differences. See the report.',
  '段录音未随笔记导出':'recordings omitted', '页未提取对象，保留原页':'pages kept as backgrounds',
  '个笔迹对象的线宽被调整，调整前后宽度见报告':'strokes have adjusted widths. Before and after values are in the report.',
  '个笔迹对象使用渲染补偿线宽，详见报告':'strokes have renderer-compensated widths. See the report.',
  '个笔迹对象的写入线宽包含笔刷渲染补偿，实际显示线宽需在目标软件中测量':'strokes have encoded widths that compensate for brush rendering. Measure the displayed widths in the target app.',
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
  '个 StarNote SVG 对象已按位图保留，路径无法单独编辑，详见报告':'StarNote SVG objects kept as bitmap images with fixed paths. See the report.',
  '个字使用本地字体转成独立图片，不能直接改字':'characters rendered as non-editable images', '条胶带按原路径铺印花并转成独立图片':'patterned tapes converted to images',
  '个 Goodnotes 带文字的形状已拆成形状和文本框':'Goodnotes labels separated from shapes', '条对象连线已近似绘制':'approximated connectors',
  '条双线各写入两条可编辑笔迹':'double lines split into editable strokes', '张大图保留像素尺寸并重新编码为高质量 JPEG':'images re-encoded as full-resolution JPEGs',
  '张符合压缩条件的大图仍保留原始附件':'images kept at original quality', '个图形已转换为笔迹路径':'shapes converted to strokes',
  '个自由笔记专用字形使用苹方并按原字形范围调整，文字仍可编辑':'editable FreeNotes characters mapped to PingFang'
}));
function detail(value) {
  const media=value.match(/^第 (\d+) 页 · Notability 图片或媒体 · (.+)$/s);
  if (media) {
    const reason=media[2].startsWith('缺少可读取的快照')
      ? 'The snapshot is missing. Add a PDF exported from the same notebook to preserve its appearance.'
      : 'The missing snapshot could not be verified at its original location. Export the complete note again.';
    return 'Page '+media[1]+' · Notability image or media · '+reason;
  }
  const bodyText=value.match(/^(页码未知|第 (\d+) 页) · Notability 正文 · (.+)$/s);
  if (bodyText) {
    const reasons={
      '无法可靠确定正文的分页和原始排版。请添加同一本 Notability 笔记导出的配套 PDF':'Add a PDF from the same Notability notebook to preserve page breaks and text layout.',
      '无法读取配套 PDF 中的正文，请检查 PDF 文件':'Could not read body text from the companion PDF. Check the PDF file.',
      '无法可靠确定正文的原始排版。请添加同一本 Notability 笔记导出的配套 PDF':'The original text layout could not be determined. Add a PDF exported from the same Notability notebook.',
      '无法在配套 PDF 中核对正文。请从同一本笔记导出包含可提取正文的 PDF':'The body text could not be matched in the companion PDF. Export a PDF with extractable text from the same notebook.',
    };
    return (bodyText[2] ? 'Page '+bodyText[2] : 'Page unknown')+' · Notability body text · '+(reasons[bodyText[3]]??bodyText[3]);
  }
  const freeNotesFixedLeading=value.match(/^第 (\d+) 页 · FreeNotes 文本 · Notability 原生文本框无法保留固定行高，请使用配套 PDF 保留原排版。错误页码 ([\d、]+)；请在自由笔记中将当前笔记导出为包含手写的 PDF，添加到当前文件行的手写 PDF 栏后重试(.*)$/s);
  if (freeNotesFixedLeading) return 'Page '+freeNotesFixedLeading[1]+' · FreeNotes text · Notability text boxes cannot preserve fixed line height. Affected pages '+
    freeNotesFixedLeading[2].replaceAll('、',', ')+'. Export a PDF from the same FreeNotes notebook with handwriting included, add it to this file row, and retry'+freeNotesFixedLeading[3];
  const partialStarAppearance=value.match(/^第 ([0-9、]+) 页使用配套 PDF 底图，留在底图中的对象无法单独编辑$/);
  if (partialStarAppearance) return 'Pages '+partialStarAppearance[1].replaceAll('、',', ')+' use the companion PDF as their background. Objects kept in the PDF cannot be edited individually.';
  const restoredCompanionInk=value.match(/^([0-9]+) 个笔迹对象经配套 PDF 与导出回读渲染对照，已写入 Notability 笔迹层。选择与擦除尚未在客户端验证$/);
  if (restoredCompanionInk) return 'Wrote '+restoredCompanionInk[1]+' strokes to the Notability ink layer after comparing the readback rendering with the companion PDF. App selection and erasure remain unverified.';
  const notabilityWidth=value.match(/^第 (\d+) 页 · Notability 笔迹宽度 · 第 (\d+) 条曲线缺少逐点宽度采样，无法恢复原始线宽。请在该文件下添加同一本 Notability 笔记导出的配套 PDF，包含全部页面和批注，再重试(.*)$/s);
  if (notabilityWidth) return 'Page '+notabilityWidth[1]+' · Notability stroke width · Stroke '+notabilityWidth[2]+
    ' has missing width samples. Add a companion PDF exported from the same Notability notebook with all pages and annotations, then retry.'+notabilityWidth[3];
  const companionDifferences=value.match(/^导出回读的 PDF 预览与配套 PDF 存在像素差异，输出页码 ([\d、]+)$/);
  if (companionDifferences) return 'The PDF preview reconstructed from the export differs from the companion PDF on output pages '+
    companionDifferences[1].replaceAll('、',', ')+'.';
  const companionGlyphs=value.match(/^(\d+) 个手写识别文字对象随配套 PDF 页面保留，无法单独编辑$/);
  if (companionGlyphs) return companionGlyphs[1]+' recognized handwriting objects retained on companion PDF pages. Individual editing is unavailable.';
  const renderedGlyphs=value.match(/^(\d+) 个手写识别文字对象已重绘到 PDF 底图，字形可能有差异。可添加源笔记导出的配套 PDF$/);
  if (renderedGlyphs) return renderedGlyphs[1]+' recognized handwriting objects redrawn in the PDF background. Glyph shapes may differ. Add a PDF exported from the source notebook to preserve its appearance.';
  const textFrames=value.match(/^([0-9]+) 个 FreeNotes 文本框的边界变化与导出计划一致，实际换行尚未验证$/);
  if (textFrames) return 'Readback matched the planned frame changes for '+textFrames[1]+
    ' FreeNotes text boxes. App line wrapping has yet to be verified.';
  const companionAttachments=value.match(/^回读确认 ([0-9]+) 项配套 PDF 页面附件，客户端打开尚未验证$/);
  if (companionAttachments) return 'Readback verified '+companionAttachments[1]+
    ' companion PDF page attachments. Opening them in the target app has yet to be verified.';
  const fontAudit=value.match(/^Notability 文本字体审计：源字体 (.*)；原生文本 (\d+) 个，PDF 底图保留 (\d+) 个；底图原因 (.*)。客户端字体替换数量未知，尚未实际验证$/);
  if (fontAudit) return 'Notability text font audit. Source fonts '+fontAudit[1]+'; native text objects '+fontAudit[2]+
    ', PDF background text objects '+fontAudit[3]+'; fallback reasons '+(fontAudit[4]||'none')+
    '. Client font substitutions are unknown. App rendering has not been verified.';
  const overlappedInk=value.match(/^(\d+) 个笔迹对象因前景遮挡保留在 PDF 底图，无法单独编辑$/);
  if (overlappedInk) return overlappedInk[1]+' ink objects remain in the PDF background to preserve overlapping content. Individual editing is unavailable.';
  const companionText=value.match(/^([0-9]+) 个文本对象随配套 PDF 保留，转换器未重新绘制文字，页内文字无法单独编辑$/);
  if (companionText) return companionText[1]+' text objects were kept in the companion PDF without redrawing. The text cannot be edited individually.';
  const renderedText=value.match(/^([0-9]+) 个文本对象由转换器重新绘制到 PDF 底图，字体和排版可能与源文件不同$/);
  if (renderedText) return renderedText[1]+' text objects were redrawn into the PDF background. Fonts and layout may differ from the source.';
  const defaultFont=value.match(/^([0-9]+) 个 Notability 文本框至少有一个文字区间使用默认字体，源文件未指定该字体$/);
  if (defaultFont) return defaultFont[1]+' Notability text boxes use a default font for at least one range with no source font specified.';
  const textPadding=value.match(/^([0-9]+) 个 Notability 文本框按导出计划增加了容器内边距，实际换行尚未验证$/);
  if (textPadding) return textPadding[1]+' Notability text boxes include the planned container padding. App line wrapping has yet to be verified.';
  const flattenedPressure=value.match(/^([0-9]+) 个笔迹对象因最小线宽限制丢失了粗细变化$/);
  const equalizedWidths=value.match(/^([0-9]+) 组笔迹原本的最大线宽不同，调整后最大线宽相同，详见报告$/);
  if (equalizedWidths) return equalizedWidths[1]+' groups of strokes had different peak widths before adjustment and share a peak width after adjustment. See the report.';
  if (flattenedPressure) return 'The minimum width removed width variation from '+flattenedPressure[1]+' stroke(s).';
  if (value === '1 个文本对象写入 MarginNote 可编辑卡片，已从 PDF 底图中排除')
    return '1 text object saved as an editable MarginNote card and removed from the PDF background.';
  if (value === '1 个文本对象另写入 MarginNote 卡片，页面文字保留在 PDF 底图中')
    return '1 text object also saved as a MarginNote card. Page text remains in the PDF background.';
  const model = value.match(/^转换模型对象 (\d+) 个（笔迹 (\d+)、文本 (\d+)、图片 (\d+)、图形 (\d+)）$/);
  if (model) return model[1] + ' model objects (' + model[2] + ' strokes, ' + model[3] + ' text, ' + model[4] + ' images, ' + model[5] + ' shapes)';
  const objects = value.match(/^原生对象 (?:(\d+) 个|写入 (\d+) 条记录（含拆分）)(?:，完整合入 PDF 底图 (\d+) 个)?(?:，另有 (\d+) 个对象部分保留在 PDF 底图)?$/);
  if (objects) {
    const [, native, records, flattened, partial] = objects;
    const summary = native === undefined ? records + ' native object records (including split objects)' : native + ' native page objects';
    return summary + (flattened ? ', ' + flattened + ' complete objects merged into the PDF background' : '') +
      (partial ? ', ' + partial + (partial==='1'?' object is':' objects are') + ' also partly retained in the PDF background' : '');
  }
  const unknown = value.match(/^未识别对象 (\d+) 个。视觉效果及选择、擦除和编辑能力未完成实际软件验证$/);
  if (unknown) return unknown[1] + ' unrecognized objects. Appearance, selection, erasing and editing have not been verified in the target app.';
  const readback = value.match(/^输出已重新解析并核对 (\d+) 页的页面尺寸，回读模型对象 (\d+) 个$/);
  if (readback) return 'Re-imported output, checked dimensions for ' + readback[1] + ' pages and read ' + readback[2] + ' model objects.';
  if (value==='导出 PDF 与输入 PDF 字节一致') return 'The exported PDF is byte-for-byte identical to the source PDF.';
  if (value==='导出 PDF 与配套 PDF 字节一致') return 'The exported PDF is byte-for-byte identical to the companion PDF.';
  if (value==='请对照原笔记核实配套 PDF 的页序及批注。输出回读无法确认两者一致') {
    return 'Check the companion PDF page order and annotations against the original notebook. Reading back the output cannot confirm that they match.';
  }
  const companionOrder=value.match(/^配套 PDF 的 (\d+) \/ (\d+) 个替换页已匹配源页。请对照原笔记核实批注外观(?:。待核对页序：第 ([\d、]+) 页)?$/);
  if (companionOrder) return 'Matched '+companionOrder[1]+' of '+companionOrder[2]+
    ' replacement pages to the source. Check annotation appearance against the original notebook.'+
    (companionOrder[3] ? ' Page order still needs checking on pages '+companionOrder[3].replaceAll('、',', ')+'.' : '');
  const pdfRecords=value.match(/^回读核对 (\d+) 页的输出 PDF 页序与内容流引用$/);
  if (pdfRecords) return 'Checked page order and content stream references for '+pdfRecords[1]+' pages in the output PDF.';
  const pdfPaperGeometry=value.match(/^回读核对 (\d+) 页的 PDF 底图裁切框和旋转$/);
  if (pdfPaperGeometry) return 'Checked PDF background crop boxes and rotation for '+pdfPaperGeometry[1]+' pages.';
  const pdfPaperUnits=value.match(/^回读核对 (\d+) 页的 PDF 底图裁切框、旋转和页面单位$/);
  if (pdfPaperUnits) return 'Checked PDF background page boxes, rotation, and units for '+pdfPaperUnits[1]+' pages.';
  const strokes = value.match(/^按页核对 (\d+) 条笔迹记录$/);
  if (strokes) return 'Matched ' + strokes[1] + ' stroke records by page.';
  const backgroundReferences = value.match(/^回读确认 ([0-9]+) 页有有效的 PDF 底图引用$/);
  if (backgroundReferences) return 'Readback found valid PDF background references on ' + backgroundReferences[1] + ' pages.';
  if (value==='页面内容随 PDF 底图保留，原有文字、图片和笔迹无法在目标笔记中单独编辑') {
    return 'Page content is preserved in the PDF backgrounds. Original text, images, and ink cannot be edited individually in the target notebook.';
  }
  const comparison = value.match(/^与源笔迹逐点对照 ([0-9]+) 条、([0-9]+) 个采样点，最大坐标偏差 ([<0-9.]+) pt，最大(?:编码)?线宽差 ([<0-9.]+) pt（含线宽补偿）$/);
  if (comparison) return 'Compared ' + comparison[1] + ' strokes and ' + comparison[2] + ' sample points with the source. Maximum position difference ' + comparison[3] + ' pt and maximum encoded width difference ' + comparison[4] + ' pt, including width adjustments.';
  const restoredWidths = value.match(/^PDF 已按原始逐点线宽重建 ([0-9]+) 条笔迹，详见报告$/);
  if (restoredWidths) return 'Rebuilt '+restoredWidths[1]+' PDF strokes using their original per-point widths. See the report.';
  const encodedWidths = value.match(/^按导出计划核对 ([0-9]+) 个采样点的编码线宽，最大偏差 ([<0-9.]+) pt$/);
  if (encodedWidths) return 'Checked encoded widths at '+encodedWidths[1]+' sample points against the export plan. Maximum difference '+encodedWidths[2]+' pt.';
  const outlines=value.match(/^按导出计划核对 ([0-9]+) 条转换笔迹的 ([0-9]+) 个采样点，其中 ([0-9]+) 条核对了颜色和透明度$/);
  if (outlines) return 'Checked '+outlines[2]+' samples across '+outlines[1]+
    ' converted strokes against the export plan, including color and opacity for '+outlines[3]+' strokes.';
  const tapeColors=value.match(/^([0-9]+) 条胶带拆分笔迹按计划使用花纹颜色，详见报告$/);
  if (tapeColors) return tapeColors[1]+' tape strokes use the planned pattern colors. See the conversion report.';
  const widthMismatches=value.match(/^回读发现 ([0-9]+) 条笔迹的实际线宽与导出计划不同，详见报告$/);
  if (widthMismatches) return 'Readback found '+widthMismatches[1]+' strokes with widths that differ from the export plan. See the report.';
  const originalWidths=value.match(/^回读核对 ([0-9]+) 条笔迹的原始逐点线宽$/);
  if (originalWidths) return 'Readback verified the original per-point widths for '+originalWidths[1]+' stroke(s).';
  const widthOutput=value.match(/^线宽调整对象去向：原生 (\d+) 个，PDF 底图 (\d+) 个，原生与底图混合 (\d+) 个，无法分类 (\d+) 个$/);
  if (widthOutput) return 'Width change output. Native '+widthOutput[1]+' objects, PDF background '+widthOutput[2]+
    ' objects, mixed native and PDF background '+widthOutput[3]+' objects, unclassified '+widthOutput[4]+' objects.';
  const minimumShapes = value.match(/^(\d+) 个图形的轮廓应用了最小线宽，详见报告$/);
  if (minimumShapes) return 'Applied the minimum width to outlines from '+minimumShapes[1]+' shapes. See the report for details.';
  const minimum = value.match(/^(\d+) 个笔迹对象的 (\d+) 个极细采样点由 ([\d.–]+) pt 调至 ([\d.–]+) pt，详见报告$/);
  if (minimum) return minimum[2] + ' very fine sample points across ' + minimum[1] + ' strokes changed from ' + minimum[3] + ' pt to ' + minimum[4] + ' pt.';
  const visibility = value.match(/^([0-9]+) 个笔迹对象使用渐进细线补偿，采样点及调整前后线宽见报告$/);
  if (visibility) return 'Applied gradual thin-ink compensation to '+visibility[1]+' strokes. The report lists the affected samples and their widths before and after conversion.';
  const goodnotesLinks=value.match(/^Goodnotes 第 ([\d、]+) 页有 (\d+) 条页面跳转链接无法保留。每页使用独立的 PDF 底图，详细位置见转换报告$/);
  if (goodnotesLinks) return 'Goodnotes omitted '+goodnotesLinks[2]+' navigation links on pages '+
    goodnotesLinks[1].replaceAll('、',', ')+'. Each page uses a separate PDF background. See the conversion report for details.';
  const sourceAppearance=value.match(/^第 ([\d、]+) 页(?:改用|使用)提供的 (StarNote|Goodnotes|Notability) 整页 PDF，页内对象不可单独编辑，尚未逐对象核对外观$/);
  if (sourceAppearance) return 'Pages '+sourceAppearance[1].replaceAll('、',', ')+' use the supplied '+sourceAppearance[2]+' PDF. Individual editing is unavailable on those pages and their appearance has yet to be compared.';
  const uncompared = value.match(/^([0-9]+) 条已回读的笔迹未逐点对照$/);
  if (uncompared) return uncompared[1] + ' matched stroke records were left out of the point-by-point comparison.';
  const erasure = value.match(/^FreeNotes 局部擦除：(\d+) 条源笔迹裁切后保留 (\d+) 个笔迹段，(\d+) 条完全擦除。边缘为几何近似，未完成客户端视觉对照$/);
  if (erasure) return 'FreeNotes partial erasure: '+erasure[1]+' source strokes yielded '+erasure[2]+
    ' remaining fragments. Fully erased: '+erasure[3]+'. Cut edges are approximate and await comparison in the apps.';
  const appearance = value.match(/^第 (\d+(?:、\d+)*) 页(?:因局部擦除蒙版改用提供的整页 PDF，页内对象不可单独编辑|的局部擦除笔迹使用配套 PDF 保留外观)，未验证 PDF 是否包含擦除后的笔迹$/);
  if (appearance) return 'The supplied PDF replaces the following pages because of partial erasure masks: ' + appearance[1].replaceAll('、', ', ') + '. Page objects cannot be edited separately. Check that the PDF shows the ink as it appeared after erasing.';
  const unresolved = value.match(/^第 (\d+(?:、\d+)*) 页有无法解析的对象，已改用提供的整页 PDF，页内对象不可单独编辑，未验证 PDF 是否包含这些对象$/);
  if (unresolved) return 'The supplied PDF replaces the following pages because some objects could not be read: ' + unresolved[1].replaceAll('、', ', ') + '. Page objects cannot be edited separately. Check that the PDF includes those objects.';
  const tape = value.match(/^第 (\d+(?:、\d+)*) 页因胶带外观改用提供的整页 PDF，页内对象不可单独编辑，未验证 PDF 中的胶带遮盖状态$/);
  if (tape) return 'The supplied PDF replaces the following pages to preserve tape appearance: ' + tape[1].replaceAll('、', ', ') + '. Page objects cannot be edited separately. Check the tape coverage in the PDF.';
  const textLayout=value.match(/^第 (\d+(?:、\d+)*) 页使用配套 PDF 保留原字体及文字排版，页内对象不可单独编辑$/);
  if (textLayout) return 'Pages '+textLayout[1].replaceAll('、', ', ')+' use the supplied PDF to preserve the original fonts and text layout. Page objects cannot be edited separately.';
  const fontUnverified=value.match(/^第 (\d+(?:、\d+)*) 页含未验证的自由笔记字体，已用配套 PDF 保留外观，文字不可作为 Notability 原生对象编辑$/);
  if (fontUnverified) return 'Pages '+fontUnverified[1].replaceAll('、', ', ')+' contain unverified FreeNotes fonts. The supplied PDF preserves their appearance. The text is not editable as native Notability text.';
  const pageHeaderImage=value.match(/^第 ([0-9]+(?:、[0-9]+)*) 页使用配套 PDF 保留页首图片外观，页内对象不可单独编辑$/);
  if (pageHeaderImage) return 'Pages '+pageHeaderImage[1].replaceAll('、', ', ')+' use the supplied PDF to preserve images at the top of the page. Page objects cannot be edited individually.';
  const brushMismatch=value.match(/^(\d+) 个对象存在已知笔刷映射差异，详见报告$/);
  if (brushMismatch) return brushMismatch[1]+(brushMismatch[1]==='1' ? ' object has' : ' objects have')+
    ' known brush mapping differences. See the report.';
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
  if (/^第 \d+ 页 · Notability 笔迹宽度 · /.test(message)) return detail(message);
  return message.replace(/^自由笔记 · 待转换$/, 'FreeNotes · Ready')
    .replace(/ · 待转换$/, ' · Ready').replace(/^正在处理 /, 'Processing ')
    .replace(/^本批完成 (\d+) 个，失败 (\d+) 个。$/, 'Completed: $1 · Failed: $2')
    .replace(/^已打包 (\d+) 个文件。$/, 'Files in ZIP: $1');
}

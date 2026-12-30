import {readPdfInkWidths,writePdfInkWidths} from './pdf-ink-widths.js';
import {filledShapeInk} from './shape-ink.js';
import {readEmbeddedFiles,writeEmbeddedFiles} from './embedded-files.js';
import {starPrimitive} from './starnote-geometry.js';
import {tapePaths} from './starnote-ink.js';
import {hasCompletePictureData,imageSize} from './image-size.js';
import {frame, freeText} from './objects.js';
import {hasCharacterHighlight} from './text-render.js';
import {readPlist, writePlist, UID, PlistReal} from './plist.js';
import md5 from './vendor/md5.js';
import {freeNotesTextTemplate} from './freenotes-template.js';
import {concat as join, crc32, zipCompact} from './archive.js';
import {field as f, real, pairs, empty, uuid, vint, Wire} from './wire.js';
import {hasFreeNotesStandardWidth,dashRuns,displayPaths,objectFailure,starUnderlayMarker,paintBounds,paintBoundsIndex,recordInkChange,documentModel, sampledEllipse, sheet, stroke, hexColor} from './model.js';
import {foldPdfAnnotationAppearances, isBlankPdfContent, makePdfWithLinkReport, readPdf, pageSize, createCompanionPaperOrderCheck, sameBytes, samePdfApartFromInfo, sameNotebookPaper, samePdfPage} from './pdf.js';

function templateBytes() {
  const raw=atob(freeNotesTextTemplate), bytes=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++) bytes[i]=raw.charCodeAt(i);
  return bytes;
}

function colorComponents(value) {
  if(Array.isArray(value)) return value.slice(0,3).map(n=>Math.max(0,Math.min(255,Number(n)||0))/255);
  const parts=String(value??'#000000').replace('#','').match(/../g)??['00','00','00'];
  return parts.slice(0,3).map(n=>parseInt(n,16)/255);
}

function writeTextStyles(objects, item, scale) {
  const add = value => new UID(objects.push(value) - 1);
  // NSParagraphStyle uses the UIKit alignment values in FreeNotes archives.
  const alignment = {left:0,right:1,center:2,justify:3}[item.align] ?? 0;
  Object.assign(objects[10], {NSAlignment:alignment, savedAlignment:alignment});
  if(item.lineHeight>0) {
    const height=new PlistReal(item.lineHeight*scale);
    // FDParagraphStyle can reuse another box's leading when only the
    // Apple keys differ. Its own lineHeight is an archived NSNumber.
    Object.assign(objects[10],{NSMinLineHeight:height,NSMaxLineHeight:height,lineHeight:add(height)});
  }
  function fontName(style) {
    let font = style.fontKey ?? 'PingFangSC-Regular';
    if (font === 'Helvetica Neue') font = 'HelveticaNeue';
    if (/^Arial(?:-(?:BoldItalic|Bold|Italic))?(?:MT)?$/.test(font) && (style.bold!=null || style.italic!=null)) {
      const bold=style.bold??font.includes('Bold');
      const italic=style.italic??font.includes('Italic');
      const suffix=(bold?'Bold':'')+(italic?'Italic':'');
      if (suffix) return 'Arial-'+suffix+'MT';
      if (font.includes('-')) return 'ArialMT';
    }

    // FreeNotes reads the PostScript face from NSFont. Goodnotes can
    // store the family and weight separately, even in a rich text run.
    if (font === 'Futura') return style.bold ? 'Futura-Bold' : style.italic ? 'Futura-MediumItalic' : 'Futura-Medium';
    if (/^(?:Helvetica(?:Neue)?|Georgia)(?:-Bold|-Oblique|-Italic|-BoldOblique|-BoldItalic)?$/.test(font)) {
      const bold = style.bold ?? /Bold/.test(font);
      const italic = style.italic ?? /Oblique|Italic/.test(font);
      const family = font.split('-')[0];
      const slant = family === 'Helvetica' ? 'Oblique' : 'Italic';
      const suffix = (bold ? 'Bold' : '') + (italic ? slant : '');
      font = suffix ? family+'-'+suffix : family;
    }
    return font;
  }
  function makeColor(components, opacity) {
    const [red, green, blue] = components;
    return {$class:objects[7].$class, UIColorComponentCount:4,
      UIRed:new PlistReal(red), UIGreen:new PlistReal(green), UIBlue:new PlistReal(blue),
      UIAlpha:new PlistReal(opacity), NSColorSpace:1, NSRGB:new TextEncoder().encode(components.join(' '))};
  }
  const opacityOf = style => Math.max(0, Math.min(1, style.opacity ?? 1));
  function addDecorations(keys, values, style) {
    if(style.highlightColor) {
      keys.push(add('NSBackgroundColor'));
      values.push(add(makeColor(colorComponents(style.highlightColor),1)));
    }
    for (const [property,key] of [['underline','NSUnderline'],['strikethrough','NSStrikethrough']]) {
      if (style[property]) { keys.push(add(key)); values.push(add(1)); }
    }
  }
  if (!item.runs?.length) {
    // Keep the 26-object layout shared by the Windows writer and native sample.
    const size = new PlistReal(Math.max(0.1, (item.fontSize ?? 16) * scale));
    objects[11].NSSize = objects[11].UIFontPointSize = objects[17] = size;
    objects[12] = fontName(item);
    const components = colorComponents(item.color), opacity = opacityOf(item);
    if (opacity !== 1 || components.some(value => value !== 0)) objects[7] = makeColor(components,opacity);
    addDecorations(objects[3]['NS.keys'],objects[3]['NS.objects'],item);
    return;
  }
  const styles = new Map();
  function styleRef(style) {
    const font = fontName(style);
    const size = Math.max(0.1, (style.fontSize ?? 16) * scale);
    const components = colorComponents(style.color);
    const opacity = opacityOf(style);
    const key = JSON.stringify([font,size,components,opacity,style.highlightColor,Boolean(style.underline),Boolean(style.strikethrough)]);
    if (styles.has(key)) return styles.get(key);
    const name = add(font);
    const encodedSize = new PlistReal(size);
    const attributes = add({...objects[14], 'NS.objects':[add(encodedSize), name]});
    const descriptor = add({...objects[13], UIFontDescriptorAttributes:attributes});
    const face = add({...objects[11], NSName:name, UIFontName:name, NSSize:encodedSize, UIFontPointSize:encodedSize,
      UIFontMaximumPointSizeAfterScaling:new PlistReal(0), UIFontPointSizeForScaling:new PlistReal(0), UIFontDescriptor:descriptor});
    const color = add(makeColor(components,opacity));
    const keys = [...objects[3]['NS.keys']], values = [color, new UID(10), face];
    addDecorations(keys,values,style);
    const entry = {index:styles.size, ref:add({...objects[3], 'NS.keys':keys, 'NS.objects':values})};
    styles.set(key, entry);
    return entry;
  }
  const offsets = [0];
  for (const ch of item.text) offsets.push(offsets.at(-1) + ch.length);
  const info = [];
  function segment(start, end, style) {
    if (end > start) info.push(vint(offsets[end] - offsets[start]), vint(styleRef(style).index));
  }
  let cursor = 0;
  for (const run of item.runs) {
    if (!Number.isInteger(run.start) || !Number.isInteger(run.end) || run.start < cursor || run.end <= run.start || run.end >= offsets.length) {
      throw Error('自由笔记富文本范围无效');
    }
    segment(cursor, run.start, item);
    segment(run.start, run.end, {...item, ...run});
    cursor = run.end;
  }
  segment(cursor, offsets.length - 1, item);
  const arrayClass = add({$classname:'NSMutableArray', $classes:['NSMutableArray','NSArray','NSObject']});
  const dataClass = add({$classname:'NSMutableData', $classes:['NSMutableData','NSData','NSObject']});
  objects[1].NSAttributes = add({$class:arrayClass, 'NS.objects':Array.from(styles.values(), entry => entry.ref)});
  objects[1].NSAttributeInfo = add({$class:dataClass, 'NS.data':join(info)});
}

// PingFang SC Regular ASCII advances from AppKit, rounded up in hundredths
// of an em. A uniform Latin width overestimates parentheses and misses W/M.
const pingFangAdvances=[
  34,33,44,60,60,95,73,27,33,33,49,60,27,61,27,49,
  59,40,60,59,60,60,60,55,60,60,27,27,61,61,61,55,
  87,66,68,73,71,64,58,75,73,24,52,70,59,89,72,77,
  65,77,68,64,62,72,64,94,64,67,63,33,49,33,53,50,
  34,56,59,55,59,56,38,60,56,26,27,53,24,86,57,59,
  59,59,37,51,36,57,49,76,52,50,49,32,20,32,50
];
const fallbackGlyph=/[\u2460-\u24ff\u25a0-\u25ff\u2776-\u2793\p{Extended_Pictographic}]/u;
function goodnotesTextLayout(item,scale,width,pageWidth,columns,inferredPitch) {
  const base=(item.fontSize??16)*scale, fixed=(item.lineHeight??inferredPitch??0)*scale;
  const runs=item.runs??[];
  let offset=0,index=0,x=0,largest=0,height=0,longest=0,hardWidth=0,maxSize=0;
  const start=item.rect[0]*scale;
  // Float32 transforms on axis-aligned Goodnotes labels can contain a few
  // millionths of a degree. Keep the transform, but allow inset compensation.
  const horizontal=Math.abs(item.rotation??0)<=1e-4;
  const room=!horizontal ? 0 : item.align==='right' ? start : item.align==='center' ?
    2*Math.min(start,pageWidth-start-width) : pageWidth-start-width;
  const allowance=Math.max(0,Math.min(room,base+8));
  let widestRow=0,descent=0,fallbackRow=false,rows=0;
  const measuredRow=item.wrappingWidth && !fixed && !item.text.includes('\n') && (item.rect[3]-item.rect[1])*scale<base*1.6 &&
    Array.from(item.text).reduce((sum,ch)=>sum+(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(ch) ? 1 : .2),0)*base<=width &&
    width+1e-6>=(item.rect[2]-item.rect[0])*scale+8;
  const mixed=!fixed && /^Helvetica/.test(item.fontKey??'') && /[\uFF01-\uFF60\u25a0-\u25ff•²³]/u.test(item.text);
  function finishLine(){
    rows++;
    widestRow=Math.max(widestRow,x);
    const size=largest || base;
    // TextKit may expand individual rows containing fallback glyphs such
    // as circled numbers. Ordinary rows only need descent at the end.
    // Automatic leading can expand for CJK fallback in Latin text.
    height+=Math.max(fixed,size*(mixed ? 1.7 : 1.4));
    descent=fixed && !inferredPitch ? size*.36 : 0;
    if(fallbackRow){height+=descent;descent=0;}
    fallbackRow=false;
    x=largest=0;
  }
  for(const ch of item.text){
    while(index<runs.length && offset>=runs[index].end) index++;
    const run=runs[index], style=run && offset>=run.start ? run : item;
    offset++;
    if(ch==='\n'){longest=Math.max(longest,hardWidth);hardWidth=0;finishLine();continue;}
    const size=(style.fontSize??item.fontSize??16)*scale;
    // Conservative fallback when font metrics aren't available in the worker.
    const face=style.fontKey ?? item.fontKey;
    const latin=face==='PingFangSC-Regular' && !style.bold && !style.italic && /[ -~]/.test(ch) ?
      pingFangAdvances[ch.charCodeAt(0)-32]/100 : .65;
    const advance=ch==='\t'?size*4:/[\p{Mark}\u200d]/u.test(ch)?0:/[ -~]/.test(ch)?size*latin:size;
    maxSize=Math.max(maxSize,size);
    hardWidth+=advance;
    // A measured Goodnotes row wider than its glyphs already includes
    // fallback space. Avoid a spurious second row from estimated advances.
    // Estimated Latin advances can substantially overstate the width of
    // narrow glyphs. Trust a measured row unless even a conservative
    // estimate exceeds its width, then reserve all soft-wrapped rows.
    if(x && x+advance>width && !measuredRow) finishLine();
    // Explicit Apple Color Emoji runs already have their own font metrics.
    if(fallbackGlyph.test(ch) && face!=='AppleColorEmoji') fallbackRow=true;
    x+=advance;
    largest=Math.max(largest,size);
  }
  finishLine();
  longest=Math.max(longest,hardWidth);
  // Only rescue near-fit lines. Long paragraphs keep their original wrap width.
  const explicitLines=item.text.split('\n').length;
  const hasWrapRoom=(item.rect[3]-item.rect[1])*scale >= (explicitLines+1)*(fixed || base*1.4)-.01;
  // FreeNotes also needs the inset on soft-wrapped CJK rows. Limit this
  // compensation to less than one glyph so the next character stays wrapped.
  const wrapped=hasWrapRoom || longest>width+base;
  const inset=wrapped ? Math.min(8,base*.5) : 8;
  // On wide wrapped paragraphs the fractional space after the last glyph
  // belongs to the source line. Restore both TextKit insets in full.
  const paragraph=wrapped && explicitLines>1 && width>=base*4 && !item.wrappingWidth;
  const target=paragraph ? width : wrapped ? Math.min(width,widestRow) : longest;
  // A custom face available inside FreeNotes can be wider than the system
  // fallback. Protect the measured single-line advance before adding insets.
  const measuredAdvance=item.goodnotesFloatingText && explicitLines===1 && !wrapped ?
    (item.rect[2]-item.rect[0])*scale : 0;
  const needed=Math.max(0,Math.max(target,measuredAdvance)+inset-width);
  let grow=Math.min(allowance,needed);
  // Avoid a second line of empty selection area when the last glyph fits.
  if(grow && explicitLines===1 && longest+8<=width+grow){
    height=0;
    rows=0;
    largest=maxSize;
    finishLine();
  }
  // Flow rows already carry their own leading. Avoid extending their
  // editable frames into adjacent rows when all glyphs fit in the line.
  const fitsRow=item.positionedLine && rows===1 && fixed>=maxSize*1.2 && longest+8<=width+grow &&
    !fallbackGlyph.test(item.text);
  // Goodnotes flow text spans the entire page, including any floating
  // column on the right. Keep a full glyph of slack and both frame insets.
  let trim=0;
  if(columns?.length && item.positionedLine && rows===1 && !item.rotation &&
      (!item.align || item.align==='left') && !item.text.includes('\t')){
    const top=item.rect[1]*scale-Math.max(0,fixed-base*1.4);
    const bottom=top+Math.max(height+descent+2,(item.rect[3]-item.rect[1])*scale);
    let available=width;
    for(const [left,y,,end] of columns){
      if(left*scale>start && y*scale<bottom && end*scale>top)
        available=Math.min(available,left*scale-start-10);
    }
    if(available>=Math.max(longest,Array.from(item.text).length*maxSize)+maxSize+8)
      trim=width-available;
  }
  // A neighbouring text frame starts five canvas units before its first
  // glyph. For a narrow label at a column boundary, use empty space on
  // the left rather than pushing the last glyph into that hit target.
  let shift=0;
  // At the page edge borrow only the missing inset from the opposite
  // side. Keep the page-facing edge fixed and avoid adjacent captions.
  if(!wrapped && horizontal && !item.positionedLine && explicitLines===1 &&
      needed>grow && needed<=8 && start>=0 && start+width<=pageWidth+1e-6){
    const leftGap=start, rightGap=Math.max(0,pageWidth-start-width);
    const anchor=item.align==='right' ? 1 : item.align==='center' ? .5 : 0;
    const borrow=Math.min(needed,leftGap+rightGap);
    const move=Math.max(borrow-rightGap,Math.min(leftGap,anchor*borrow));
    const blocked=columns?.some(rect=>rect!==item.rect && rect[3]>item.rect[1] && rect[1]<item.rect[3] &&
      rect[2]*scale>start-move-5 && rect[0]*scale<start+width+borrow-move+5);
    if(!blocked && borrow>grow){
      shift=move-anchor*borrow;
      grow=borrow;
    }
  }
  if(grow && !item.positionedLine && !item.rotation && columns?.length &&
      (!item.align || item.align==='left') && width<pageWidth/3){
    let leftLimit=5,rightLimit=pageWidth;
    for(const rect of columns){
      if(rect===item.rect || rect[3]<=item.rect[1] || rect[1]>=item.rect[3]) continue;
      if(rect[0]*scale>start) rightLimit=Math.min(rightLimit,rect[0]*scale);
      else leftLimit=Math.max(leftLimit,rect[2]*scale+10);
    }
    if(rightLimit<pageWidth && rightLimit>=start+width-base*.15){
      const intrusion=start+width+grow-rightLimit;
      // The first glyph sits about three units inside the original border.
      // Keep it inside the border when borrowing space for the last glyph.
      shift=Math.max(shift,Math.min(intrusion,start-leftLimit,base*.5,3));
    }
  }
  // The native hit area extends 5 units left of the nominal frame. Keep
  // that margin inside a roomy right column beside a tight single label.
  if(columns?.length && !item.positionedLine && !item.rotation && rows===1 &&
      (!item.align || item.align==='left') && width>pageWidth/2 &&
      offset*maxSize+maxSize+13<width && !item.text.includes('\t')){
    for(const rect of columns){
      const gap=start-rect[2]*scale;
      if(gap>=0 && gap<5 && rect[3]>item.rect[1] && rect[1]<item.rect[3]){
        trim=Math.max(trim,5-gap);
      }
    }
    shift=-trim;
  }
  return {height:fitsRow ? fixed : height+descent+2,grow:grow-trim,fitsRow,shift};
}

function freeTextArchive(item, scale, page, seconds, order, anchorTop=false, key=uuid(), pageWidth=0, columns, pageHeight=0) {
  const archive=readPlist(templateBytes(), {preserveReals:true}), objects=archive.$objects;
  const [left,top,right,bottom]=item.rect, size=Math.max(0.1,(item.fontSize??16)*scale);
  const text = String(item.text ?? '');
  // Modern Goodnotes stores a wrapping limit even for one-character labels.
  // The measured frame already accounts for the font and its alignment.
  const lines=text.split('\n').length;
  // A measured floating caption with uniform type and explicit breaks
  // records the combined height of its rows. Automatic FreeNotes leading
  // expands mixed-script rows. Exclude sticky notes, wraps and rich runs.
  let inferredPitch,baselineOffset=0;
  if(pageWidth && item.goodnotesFloatingText && lines>1 && !item.lineHeight &&
      !item.runs?.length && !item.backgroundColor && !text.endsWith('\n')){
    const pitch=(bottom-top)/lines;
    if(pitch>=item.fontSize*1.1 && pitch<=item.fontSize*1.35)
      inferredPitch=pitch;
    // Georgia uses a different face for a Han-only second line. In the
    // native apps, 1.25 em matches the gap after the Latin title. Fixed
    // leading also lowers the first baseline, so reclaim part of the inset.
    if(inferredPitch && lines===2 && !item.rotation && item.bold &&
        /^Georgia(?:-Bold)?$/.test(item.fontKey) && /^[A-Za-z][^\n\p{Script=Han}]*\n\p{Script=Han}+$/u.test(text)){
      const extra=Math.max(0,item.fontSize*1.25-pitch);
      inferredPitch+=extra;
      baselineOffset=Math.min(8,extra*2/3);
    }
  }
  // Preserve multiline wrap limits that fit the page. An oversized limit
  // on a short title otherwise makes the entire page a selection target.
  const measured=pageWidth && !item.backgroundColor && item.wrappingWidth>right-left &&
    (lines===1 || item.wrappingWidth*scale>pageWidth);
  const slack=Array.from(text).length===1 ? 8 : size*1.5+8;
  const room=item.align==='right' ? left : item.align==='center' ?
    2*Math.min(left,pageWidth/scale-right) : pageWidth/scale-right;
  const originalWidth = measured ? right-left+Math.max(0,Math.min(item.wrappingWidth-(right-left),slack/scale,room)) :
    Math.max(right-left, item.wrappingWidth ?? 0);
  const layout=pageWidth && !item.backgroundColor ? goodnotesTextLayout(item,scale,originalWidth*scale,pageWidth,columns,inferredPitch) : null;
  const contentWidth=originalWidth+(layout?.grow??0)/scale;
  const width = contentWidth*scale+(item.backgroundColor ? 0 : 10);
  // Reserve the full final line and rounding space without shrinking the glyphs.
  const tallest=(item.runs??[]).reduce((n,r)=>Math.max(n,(r.fontSize??0)*scale),size);
  const fixedHeight=item.lineHeight>0 ? item.lineHeight*scale : 0;
  const required=layout?.fitsRow ? fixedHeight : lines>1 || fixedHeight ? Math.max(fixedHeight,tallest*1.4)+
    (lines-1)*(fixedHeight || size*1.4)+2 : tallest*1.35;
  // Modern Goodnotes supplies a padded estimate for multiline captions.
  // Keep the source height and calculated line metrics when that estimate
  // alone would extend the selection into the next caption.
  let minimum=(item.minFreeNotesHeight ?? 0)*scale;
  if((measured || inferredPitch) && lines>1 && !item.rotation && columns){
    for(const [x,y,end] of columns){
      if(y>=bottom && x<right && end>left) minimum=Math.min(minimum,(y-top)*scale);
    }
  }
  const height = Math.max((bottom-top)*scale,minimum,required,
    layout?.height ?? 0);
  const angle=(item.rotation??0)*Math.PI/180, dx=Math.cos(angle), dy=Math.sin(angle);
  // FreeNotes 4.1 places the first glyph about 3 units farther inside
  // the box than the Notability caption anchor. Follow the local text axis.
  const insetCorrection = item.notabilityCaption ? 3 : layout?.shift??0;
  const anchor=item.align==='center' ? .5 : item.align==='right' ? 1 : 0;
  const extraWidth = measured ? (contentWidth-(right-left))*scale*(.5-anchor) :
    (contentWidth-(right-left))*scale/2-anchor*(layout?.grow??0);
  const cx = (left+right)*scale/2 + (extraWidth-insetCorrection)*dx;
  // Grow short PDF text boxes downwards to keep their original top edge.
  const extraHeight = item.minFreeNotesHeight || anchorTop || pageWidth || fixedHeight || lines>1 ? (height-(bottom-top)*scale)/2 : 0;
  // Goodnotes flow text already includes a baseline inset. FreeNotes adds
  // the difference between fixed leading and the natural PingFang line box.
  const leading=item.positionedLine ? Math.min(Math.max(0,top*scale),Math.max(0,fixedHeight-size*1.4)) : 0;
  const centerY = (top+bottom)*scale/2 + (extraWidth-insetCorrection)*dy + extraHeight*dx-leading;
  let originX=cx-extraHeight*dy-width/2, originY=centerY-height/2;
  if(pageWidth && !item.rotation){
    originY=Math.max(0,top*scale-leading);
    // Modern floating captions use the outer origin. Compare the glyphs
    // against the original grid and highlighter: FreeNotes already adds
    // about three horizontal canvas units inside its editable frame.
    if(item.goodnotesFloatingText && !item.backgroundColor){
      const roomX=Math.max(0,pageWidth-originX-width+5);
      if(!anchor) originX+=Math.min(roomX,Math.max(0,10*scale-3));
      originY+=(8-baselineOffset)*scale;
    }
    if(!item.backgroundColor && originY+height>pageHeight)
      originY=Math.max(0,pageHeight-height);
  }else if(pageWidth && !item.backgroundColor){
    // The stored rectangle is unrotated. Constrain the projected content,
    // excluding the five-unit selection handles on the local horizontal axis.
    const halfX=(Math.abs(dx)*contentWidth*scale+Math.abs(dy)*height)/2;
    const halfY=(Math.abs(dy)*contentWidth*scale+Math.abs(dx)*height)/2;
    if(2*halfX<=pageWidth)
      originX=Math.max(halfX,Math.min(pageWidth-halfX,originX+width/2))-width/2;
    originY=Math.max(halfY,Math.min(Math.max(halfY,pageHeight-halfY),centerY))-height/2;
  }
  objects[2]=text;
  // Goodnotes flow headings can specify 30 units of leading for a 34 pt
  // face in a 40.8-unit row. FreeNotes clips the top within that line even
  // in a taller frame. Use the available single row without resizing glyphs.
  const heading=pageWidth && item.positionedLine && lines===1 && fixedHeight>0 && fixedHeight<size;
  const rowHeight=Math.min(bottom-top,size*1.2/scale);
  // The measured caption already reserves natural line height and padding.
  // Adding fixed-line descent again would cover the next caption.
  const lineHeight=heading && rowHeight>item.lineHeight ? rowHeight : inferredPitch;
  writeTextStyles(objects,lineHeight ? {...item,lineHeight} : item,scale);
  const data=writePlist(archive);
  const digest=attachmentDigest(data);
  const fill = item.backgroundColor;
  const background = fill
    ? parseInt(fill.slice(1),16)*256+Math.round((item.backgroundOpacity??1)*255)
    : 0xffffff00;
  const rich=join([f(1,uuid()),f(2,2),f(3,data),f(4,digest),f(5,background),f(6,0)]);
  const transform=join([real(1,dx),real(4,dx),...(Math.abs(dy)>1e-9?[real(2,dy),real(3,-dy)]:[])]);
  const origin=join([f(1,pairs(originX,originY)),f(2,pairs(width,height))]);
  const stamp=join([f(1,seconds),f(2,(order+1)*10000)]);
  const object=join([f(1,key),f(3,stamp),f(4,origin),f(5,transform),f(6,rich),f(8,0),f(9,pairs(1,1)),real(11,seconds+(order+1)/100000)]);
  const inset=background & 255 ? 0 : Math.min(5,width/4);
  return {bytes:join([f(1,key),f(2,join([f(1,object),f(2,page)]))]),
    rect:frame((originX+inset)/scale,originY/scale,(width-2*inset)/scale,height/scale)};
}

function attachmentDigest(data) {
  // This is the legacy filename and integrity field required by the format.
  return Array.from(md5(data), byte => byte.toString(16).padStart(2,'0')).join('');
}

function freeImageObject(item, dimensions, scale, page, seconds, order, assets, key=uuid()) {
  const digest = attachmentDigest(item.bytes);
  if (!assets.has(digest)) assets.set(digest, {bytes:item.bytes, extension:item.bytes[0]===255?'jpg':'png', links:[]});
  assets.get(digest).links.push(f(3,join([f(1,page),f(2,key)])));
  const [x,y,right,bottom] = item.rect;
  const origin = join([f(1,pairs(x*scale,y*scale)),f(2,pairs((right-x)*scale,(bottom-y)*scale))]);
  const angle = (item.rotation ?? 0)*Math.PI/180;
  const cos = Math.cos(angle), sin = Math.sin(angle);
  const transform = join([real(1,cos),real(4,cos),...(angle ? [real(2,sin),real(3,-sin)] : [])]);
  const asset = join([f(1,uuid()),f(2,digest),f(3,assets.get(digest).extension),f(4,pairs(...dimensions))]);
  const stamp = join([f(1,seconds),f(2,(order+1)*10000)]);
  const object = join([f(1,key),f(2,1),f(3,stamp),f(4,origin),f(5,transform),
    f(7,join([f(1,uuid()),f(2,asset),real(5,1)])),f(8,0),f(9,pairs(1,1)),real(11,seconds+(order+1)/100000)]);
  return join([f(1,key),f(2,join([f(1,object),f(2,page)]))]);
}

// FreeNotes 4.1 drops very fine pen samples. This encoded diameter matches
// the Windows exporter and rendered as a thin line in the app test.
const REFERENCE_PEN_DIAMETER = 2.285371780395508;

// The sampled path remains available alongside the editable snapped geometry.
// FreeNotes smooths consecutive pen samples. Bracket sharp vertices with
// close samples on both edges so straight sides stay straight in one stroke.
function preserveStarCorners(ink,scale) {
  const p=ink.points;
  if(p.length<3 || p.length>33000 || ink.tapePattern || ink.blend) return ink;
  const points=[],widthFactors=[];
  const sourceWidths=ink.originalPdfInkWidths;
  const originalPdfInkWidths=sourceWidths && [];
  const factor=i=>ink.widthFactors?.[i]??1;
  function near(i,j,length) {
    const t=Math.min(.25,.15/(length*scale));
    points.push(p[i].map((v,k)=>v+t*(p[j][k]-v)));
    widthFactors.push(factor(i)+t*(factor(j)-factor(i)));
    if (sourceWidths) originalPdfInkWidths.push(sourceWidths[i]+t*(sourceWidths[j]-sourceWidths[i]));
  }
  for(let i=0;i<p.length;i++) {
    const [x,y]=p[i],a=p[i-1],b=p[i+1];
    const left=a && Math.hypot(x-a[0],y-a[1]),right=b && Math.hypot(b[0]-x,b[1]-y);
    const corner=left && right && Math.max(left,right)*scale>1 &&
      (x-a[0])*(b[0]-x)+(y-a[1])*(b[1]-y)<.97*left*right;
    if(corner) near(i,i-1,left);
    points.push(p[i]);widthFactors.push(factor(i));
    if (sourceWidths) originalPdfInkWidths.push(sourceWidths[i]);
    if(corner) near(i,i+1,right);
  }
  return points.length===p.length?ink:{...ink,points,widthFactors,originalPdfInkWidths};
}

function encodeFreeGeometry(type,values,width,extra=[]) {
  const data=new Uint8Array(values.length*8),view=new DataView(data.buffer);
  values.forEach((n,i)=>view.setFloat64(i*8,n,true));
  return f(4,join([f(1,type),f(2,data),real(3,width),...extra]));
}

function resaveFreeCurve(ink,scale) {
  const type=ink.freeNotesCurveType, points=ink.points;
  if (![1002,2002,2003].includes(type) || !Number.isFinite(ink.width) || !(ink.width>0) ||
      ink.line!=='solid' || ink.widthFactors?.some(n=>n!==1)) return;
  let values;
  if(type===1002 && points.length===65) {
    const a=points[0],b=points[64];
    const control=a.map((v,i)=>2*points[32][i]-(v+b[i])/2);
    values=[...a,...b,...control].map(n=>n*scale);
  } else if(type!==1002 && points.length===129) {
    const center=points[0].map((v,i)=>(v+points[64][i])/2);
    const [x,y]=points[0].map((v,i)=>v-center[i]);
    const rx=Math.hypot(x,y),ry=Math.hypot(...points[32].map((v,i)=>v-center[i]));
    values=type===2003 ? [...center.map(n=>n*scale),rx*scale] :
      [...center.map(n=>n*scale),2*rx*scale,2*ry*scale,Math.atan2(y,x)*180/Math.PI];
  } else return;
  const packet=encodeFreeGeometry(type,values,ink.width*scale);
  // Only reuse a curve when the newly encoded geometry reproduces all samples.
  // Edited or sheared curves must not silently snap to a different path.
  const candidate=snappedStroke(new Wire(packet).sub(4));
  if(candidate?.points.every(([x,y],i)=>Math.hypot(x/scale-points[i][0],y/scale-points[i][1])<1e-7)) return packet;
}

function freeSnap(ink,scale) {
  if (ink.freeNotesStraightGeometry && ink.points.length===2 && ink.parallelSpacing>0 &&
      ink.parallelSpacing*scale<1000 && ink.line==='solid' && !ink.blend && !ink.brush &&
      !ink.highlighter && !ink.widthFactors?.some(value=>value!==1)) {
    return encodeFreeGeometry(1001,ink.points.flat().map(value=>value*scale),ink.width*scale,
      [f(4,3),real(6,ink.parallelSpacing*scale)]);
  }
  if (ink.notabilityNativeGeometry && ['circle','ellipse'].includes(ink.shapeType)) {
    const shape=sampledEllipse(ink.points);
    if (!shape || ink.widthFactors?.some(value=>value!==1)) return;
    const {center,rx,ry,angle}=shape;
    const circle=ink.shapeType==='circle';
    if (circle && Math.abs(rx-ry)>1e-6) return;
    const values=circle ? [...center.map(n=>n*scale),rx*scale] :
      [...center.map(n=>n*scale),2*rx*scale,2*ry*scale,angle];
    return encodeFreeGeometry(circle?2003:2002,values,ink.width*scale);
  }
  if(ink.goodnotesStraight && ink.points.length<=500 && !ink.blend) {
    const data=new Uint8Array(ink.points.length*16), view=new DataView(data.buffer);
    ink.points.flat().forEach((n,i)=>view.setFloat64(i*8,n*scale,true));
    return f(4,join([f(1,1001),f(2,data),real(3,ink.width*scale)]));
  }
  // Imported native rectangles and triangles carry their original vertex order.
  // Reuse that shape family only when edited geometry still fits it.
  const geometry=ink.freeNotesPolygon ?? (ink.freeNotesStraightGeometry && !ink.closed && !ink.parallelSpacing &&
    !ink.displayWidth && !ink.blend && !ink.highlighter && !ink.brush && ink.line==='solid' ? 'line' : undefined);
  const primitive=starPrimitive(geometry ? {...ink,starGeometry:geometry} : ink,
    ([x,y])=>[x*scale,y*scale]);
  if(!primitive) return;
  const {kind,geometry:g}=primitive;
  let type,values;
  if(kind==='line'){
    type=g.controlPoint1?1002:1001;
    values=[...g.startPt,...g.endPt,...(g.controlPoint1??[])];
  } else if(kind==='triangle'||kind==='rectangle'||kind==='square'){
    type=kind==='triangle'?2004:2001;
    const center=[0,1].map(i=>g.points.reduce((sum,p)=>sum+p[i],0)/g.points.length);
    values=[...g.points.flat(),...center];
  } else if(kind==='ellipse'||kind==='circle'){
    const [a,b,c]=g.rotatedRect.corners;
    const center=a.map((v,i)=>(v+c[i])/2);
    const w=Math.hypot(b[0]-a[0],b[1]-a[1]),h=Math.hypot(c[0]-b[0],c[1]-b[1]);
    const angle=Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI;
    type=kind==='circle'?2003:2002;
    values=type===2003?[...center,w/2]:[...center,w,h,angle];
  } else return;
  return encodeFreeGeometry(type,values,ink.width*scale);
}

function freeInkTool(ink) {
  // FreeNotes uses tool 2 for an editable translucent highlighter. Tool 4 is
  // reserved for tape and other texture-backed marks. OneNote highlighters
  // previously used tool 4, which looked correct but was ignored by the
  // client's highlighter eraser.
  return ink.freeTape || ink.brush==='tape' ? 4 : ink.blend || ink.highlighter ? 2 :
    ink.brush === 'pencil' ? 3 : ink.brush === 'fine-pen' ? 5 : ink.opacity<0.99 ? 2 : 1;
}

const freeBrushNames = {1:'standard-ink',2:'highlighter',3:'pencil',4:'tape',5:'fine-pen'};
const starBrushNames = {2:'ballpoint',5:'starnote-brush-5',15:'highlighter',47:'broad-nib',49:'starnote-brush-49'};

function replaceFreeRecordField(record,tag,value) {
  const wire=new Wire(record), old=wire.data(tag);
  const prefix=f(tag,old);
  const start=old.byteOffset-record.byteOffset-(prefix.length-old.length);
  if (wire.fields.get(tag)?.length!==1 || !old.length || start<0 ||
      !sameBytes(record.subarray(start,start+prefix.length),prefix)) {
    throw Error('无法原样保留 FreeNotes 对象的记录结构');
  }
  return join([record.subarray(0,start),f(tag,value),record.subarray(start+prefix.length)]);
}

export function matchesFreeFullPageText(before,after,id) {
  return Boolean(before && after && sameBytes(replaceFreeRecordField(before,1,id),after));
}

export function restampMaskedInk(bytes,id,stamp) {
  // Preserve transforms, brush, geometry and eraser subrecords verbatim.
  const path=new Wire(bytes).data(4);
  return replaceFreeRecordField(replaceFreeRecordField(bytes,4,replaceFreeRecordField(path,3,stamp)),1,id);
}

function freeStrokeObject(ink, scale, id, now, order, minDiameter = 0.01, preservePressureWidths = false, snap=empty, key=uuid(), pathPlans, sourcePointCount, widthHistory) {
  const rgba = parseInt(ink.color.slice(1),16)*256+Math.round(ink.opacity*255);
  const tool = freeInkTool(ink);
  const nativeTape = ink.freeTape || ink.brush==='tape';
  // FreeNotes texture IDs refer to local stickers. Use the source colour
  // for native tape and reserve patterned strokes for appearance mode.
  const style = ink.freeNotesTapeStyle ?? join([f(1,tool),f(2,rgba),nativeTape ?
    join([f(4,1),f(7,Math.floor(rgba/256)*256+128)]) : empty]);
  const variable = Array.isArray(ink.widthFactors);
  const peak = variable ? ink.widthFactors.reduce((max, factor) => Math.max(max, factor), 0) : 1;
  const width = variable && !preservePressureWidths && minDiameter > 0 && peak > 0
    ? Math.max(ink.width * scale, minDiameter) / scale : ink.width;
  // Each point has two fixed-size pairs and a fixed64 timestamp. Write the
  // 51-byte protobuf record directly instead of allocating per-field buffers.
  const stepsAt=i=>{
    // Imported FreeNotes strokes already carry the native brush samples.
    if(!i || ink.freeNotesToolCode!==undefined || (variable && !ink.brush)) return 1;
    const current=ink.points[i], previous=ink.points[i-1];
    return Math.min(512,Math.max(1,Math.ceil(Math.hypot(current[0]-previous[0],current[1]-previous[1])*scale/3)));
  };
  let count=0;
  for(let i=0;i<ink.points.length;i++) count+=stepsAt(i);
  if(!Number.isSafeInteger(count)||count*51>256*1024**2) throw Error('自由笔记单笔数据过大或无效');
  const points=new Uint8Array(count*51), view=new DataView(points.buffer);
  const samples=pathPlans && count!==sourcePointCount ? new Float64Array(count*3) : null;
  let at=0;
  function fixed(tag,value){points[at++]=tag;view.setFloat64(at,value,true);at+=8;}
  for(let i=0;i<ink.points.length;i++) {
    const current=ink.points[i], previous=ink.points[i-1], steps=stepsAt(i);
    for(let step=1;step<=steps;step++) {
      const t=step/steps, x=previous ? previous[0]+(current[0]-previous[0])*t : current[0],
        y=previous ? previous[1]+(current[1]-previous[1])*t : current[1];
      const factor=variable ? (ink.widthFactors[i-1] ?? ink.widthFactors[i] ?? 1)+
        ((ink.widthFactors[i] ?? 1)-(ink.widthFactors[i-1] ?? ink.widthFactors[i] ?? 1))*t : 1;
      const diameter=factor<=0?0:preservePressureWidths?width*factor*scale:Math.max(minDiameter,width*factor*scale), index=at/51;
      if (widthHistory) {
        const end=widthHistory.original[i];
        const start=widthHistory.original[i-1] ?? end;
        widthHistory.sampled.push(step===steps ? end : start+(end-start)*t);
      }
      if (samples) {
        samples[index*3]=x;
        samples[index*3+1]=y;
        samples[index*3+2]=diameter/scale;
      }
      points[at++]=18;points[at++]=49;
      points[at++]=10;points[at++]=18;fixed(9,x*scale);fixed(17,y*scale);
      points[at++]=26;points[at++]=18;fixed(9,diameter);fixed(17,diameter);
      fixed(33,(index-1.1)/120);
    }
  }
  if (samples) pathPlans.set(key,{samples,color:ink.color,opacity:(rgba%256)/255,tape:!!ink.tapePattern});
  const path = join([f(1,uuid()),points,f(3,join([now,f(2,(order+1)*10000)])),snap,f(6,4)]);
  const obj = join([f(1,key),f(2,style),f(3,join([real(1,1),real(4,1)])),f(4,path)]);
  return join([f(1,key),f(2,join([f(1,obj),f(2,id),f(3,id)]))]);
}

// Match the Windows export's use of editable ink for outlines and individual
// transparent image objects for shapes with fills. The latter can be moved or
// resized, but their vector control points are no longer editable.
async function shapeImage(item) {
  if (typeof OffscreenCanvas === 'undefined') throw Error('当前浏览器无法导出填充图形');
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const [x,y] of item.points) {
    left = Math.min(left,x); top = Math.min(top,y);
    right = Math.max(right,x); bottom = Math.max(bottom,y);
  }
  const padding = item.width / 2 + 0.75;
  left -= padding; top -= padding; right += padding; bottom += padding;
  const width = right-left, height = bottom-top;
  const resolution = Math.min(6,2048/Math.max(width,height));
  const canvas = new OffscreenCanvas(Math.ceil(width*resolution),Math.ceil(height*resolution));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('当前浏览器无法绘制自由笔记图形');
  ctx.scale(canvas.width/width,canvas.height/height);
  ctx.translate(-left,-top);
  ctx.beginPath();
  if (item.path) {
    for (const {code,points} of item.path) {
      switch (code) {
        case 'M': ctx.moveTo(...points[0]); break;
        case 'L': ctx.lineTo(...points[0]); break;
        case 'Q': ctx.quadraticCurveTo(...points.flat()); break;
        case 'C': ctx.bezierCurveTo(...points.flat()); break;
        case 'Z': ctx.closePath(); break;
      }
    }
  } else {
    ctx.moveTo(...item.points[0]);
    for (const point of item.points.slice(1)) ctx.lineTo(...point);
    if (item.closed) ctx.closePath();
  }
  if (item.width > 0 && item.opacity > 0) {
    ctx.globalAlpha = item.opacity;
    ctx.strokeStyle = item.color;
    ctx.lineWidth = item.width;
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.stroke();
  }
  if (item.fillOpacity > 0) {
    ctx.globalAlpha = item.fillOpacity;
    ctx.fillStyle = item.fill;
    ctx.fill();
  }
  const blob = await canvas.convertToBlob({type:'image/png'});
  return {bytes:new Uint8Array(await blob.arrayBuffer()), rect:[left,top,right,bottom]};
}

// Preserve pen lifts between independent Bézier subpaths. FreeNotes stores
// samples along the centerline, while strokePath encloses the painted area.
function sampleSubpaths(commands) {
  const paths = [];
  let points;
  let count = 0;
  for (const {code,points:controls} of commands) {
    if (code === 'M') {
      points = [controls[0]];
      paths.push(points);
      continue;
    }
    const curve = [points.at(-1), ...(code === 'Z' ? [points[0]] : controls)];
    const length = curve.slice(1).reduce((sum,[x,y],i) =>
      sum + Math.hypot(x-curve[i][0], y-curve[i][1]),0);
    const steps = Math.max(curve.length === 2 ? 1 : 8,Math.ceil(length/0.6));
    count += steps;
    if (count > 100000) throw Error('局部图形的路径采样点过多');
    for (let i=1; i<=steps; i++) {
      const t = i/steps;
      let row = curve;
      while (row.length > 1) {
        row = row.slice(1).map(([x,y],j) => [
          row[j][0]*(1-t)+x*t, row[j][1]*(1-t)+y*t
        ]);
      }
      points.push(row[0]);
    }
  }
  return paths.filter(line => line.length > 1);
}

function partialInk(item) {
  if (item.shapeType !== 'partialshape' || !item.path || !(item.penWidth > 0)) return null;
  const ink = (points,width) => ({kind:'stroke',points,width,color:item.color,
    opacity:item.opacity,blend:item.opacity < 0.99,line:'solid'});
  if (item.centerPath) {
    const lines = sampleSubpaths(item.centerPath);
    if (lines.length) return lines.map(points => ink(points,item.penWidth));
  }
  // Tiny clipped remnants can lack a centerline. Approximate each with
  // a round-ended stroke along the longer axis of its sampled bounds.
  const fragments = [];
  for (const points of sampleSubpaths(item.path)) {
    const bounds = [0,1].map(axis => {
      const values = points.map(p => p[axis]);
      return [Math.min(...values),Math.max(...values)];
    });
    const center = bounds.map(([a,b]) => (a+b)/2);
    const spans = bounds.map(([a,b]) => b-a);
    const axis = spans[0] >= spans[1] ? 0 : 1;
    if (spans[axis] > item.penWidth*2) return null;
    const width = Math.max(0.01,spans[1-axis]);
    const radius = Math.max(0.005,(spans[axis]-width)/2);
    const ends = [-1,1].map(sign => {
      const point = center.slice();
      point[axis] += sign*radius;
      return point;
    });
    fragments.push(ink(ends,width));
  }
  return fragments.length ? fragments : null;
}

function detailedOutline(item) {
  if(item.goodnotesStraight) return item;
  const points = [item.points[0]];
  const path = item.closed ? [...item.points,item.points[0]] : item.points;
  const factors=item.widthFactors;
  const widthFactors=factors ? [factors[0]??1] : undefined;
  for (let i=1; i<path.length; i++) {
    const [x,y] = path[i-1], [u,v] = path[i];
    const steps = Math.max(1,Math.ceil(Math.hypot(u-x,v-y)/3));
    if (points.length + steps > 100000) throw Error('自由笔记图形边线点数过多');
    const before=factors?.[i-1]??1, after=factors?.[i%item.points.length]??1;
    for (let j=1; j<=steps; j++) {
      const t=j/steps;
      points.push([x+(u-x)*t,y+(v-y)*t]);
      widthFactors?.push(before+(after-before)*t);
    }
  }
  return {...item,points,widthFactors};
}

function filledTrace(item) {
  if (item.path || !item.closed || !item.fillOpacity || item.width <= 0) return null;
  if (!['rectangle','square','ellipse','circle','polygon','triangle'].includes(item.shapeType)) return null;
  const vertices = item.points.length > 1 &&
    item.points[0][0] === item.points.at(-1)[0] && item.points[0][1] === item.points.at(-1)[1]
    ? item.points.slice(0,-1) : item.points;
  if (vertices.length < 3 || vertices.length > 64) return null;
  if (vertices.length === 4 && ['rectangle','square'].includes(item.shapeType)) {
    // Work in the rectangle's local axes, including rotated and grouped shapes.
    const [[x,y],b,,d] = vertices;
    const w = Math.hypot(b[0]-x,b[1]-y), h = Math.hypot(d[0]-x,d[1]-y);
    if (!w || !h) return null;
    const u = [(b[0]-x)/w,(b[1]-y)/w], v = [(d[0]-x)/h,(d[1]-y)/h];
    if (Math.abs(u[0]*v[0]+u[1]*v[1]) < 1e-5) {
      // A single continuous stroke avoids double alpha at the outline. Trace
      // the rounded outer edge densely so spline smoothing preserves corners.
      const same = item.color === item.fill && Math.abs(item.opacity-item.fillOpacity)<1e-6;
      const radius = same ? item.width/2 : 0;
      const diameter = Math.min(3, Math.min(w,h)/2, radius || 3);
      const points = [];
      function append(a,b) {
        points.push([x+u[0]*a+v[0]*b,y+u[1]*a+v[1]*b]);
      }
      const r = Math.max(0,radius-diameter/2);
      const inset = Math.max(0,diameter/2-radius);
      const corners = [[w-inset,inset],[w-inset,h-inset],[inset,h-inset],[inset,inset]];
      for (const [i,[a,b]] of corners.entries()) {
        for (let j=0;j<=10;j++) {
          const angle = (i-1+j/10)*Math.PI/2;
          append(a+r*Math.cos(angle),b+r*Math.sin(angle));
        }
      }
      append(w-inset,inset-r);
      const rows = Math.ceil((h+2*r-2*inset)/(diameter*.65));
      if (rows > 4096) return null;
      for (let i=0;i<=rows;i++) {
        const yLocal = inset-r+(h+2*r-2*inset)*i/rows;
        const dy = Math.max(0,-yLocal,yLocal-h);
        const edge = inset-Math.sqrt(Math.max(0,r*r-dy*dy));
        append(i%2 ? edge : w-edge,yLocal);
        append(i%2 ? w-edge : edge,yLocal);
      }
      return {...item,kind:'stroke',points,width:diameter,color:item.fill,opacity:item.fillOpacity,
        fillOpacity:0,blend:false,line:'solid'};
    }
  }
  const cross = vertices.map((point,i) => {
    const next=vertices[(i+1)%vertices.length], after=vertices[(i+2)%vertices.length];
    return (next[0]-point[0])*(after[1]-next[1])-(next[1]-point[1])*(after[0]-next[0]);
  }).filter(value => Math.abs(value)>1e-6);
  if (cross.length && cross.some(value => Math.sign(value)!==Math.sign(cross[0]))) return null;
  const center = vertices.reduce(([x,y],[u,v]) => [x+u/vertices.length,y+v/vertices.length],[0,0]);
  const extent = Math.min(...vertices.map(([x,y]) => Math.hypot(x-center[0],y-center[1])));
  const rings = Math.min(256,Math.max(1,Math.ceil(extent/(Math.max(item.width,1)*.75))));
  const points=[];
  for (let ring=0; ring<rings; ring++) {
    const factor=1-ring/rings;
    const outline=vertices.map(([x,y]) => [center[0]+(x-center[0])*factor,center[1]+(y-center[1])*factor]);
    points.push(...outline,outline[0]);
  }
  points.push(center);
  return {...item,kind:'stroke',points,width:Math.max(item.width,1),
    widthFactors:Array(points.length).fill(1),color:item.fill,opacity:item.fillOpacity,fillOpacity:0,blend:false,line:'solid',markerTrace:true};
}

function editableFilledShape(item) {
  const fill=filledTrace(item);
  if (!fill) return null;
  const sameColor=item.color===item.fill && Math.abs(item.opacity-item.fillOpacity)<1e-6;
  return {fill,outline:sameColor?null:{...item,fillOpacity:0}};
}

function* splitDash(ink) {
  for (const run of dashRuns(ink)) {
    const diameters=run.map(([, ,factor])=>ink.width*factor);
    if (!diameters.some(diameter=>diameter>0)) continue;
    yield {...ink,...stroke(run.map(([x,y])=>[x,y]),diameters,ink.color,ink.opacity,ink.blend),
      closed:false,dashPattern:undefined,dashPhase:undefined};
  }
}

export function nativePaths(item) {
  if (item.kind === 'stroke') {
    return item.line === 'solid' ? [item] : Array.from(splitDash(item));
  }
  if (item.kind !== 'shape') return null;
  const partial = partialInk(item);
  if (partial) return partial;
  if (!item.path && !item.fillOpacity && item.width > 0) {
    const outline = {...detailedOutline(item), kind:'stroke', line:item.line || 'solid'};
    return nativePaths(outline);
  }
  const editable = editableFilledShape(item);
  if (!editable) return null;
  const paths = [editable.fill];
  if (editable.outline?.opacity > 0) paths.push({...detailedOutline(editable.outline),kind:'stroke',line:'solid'});
  return paths;
}

function snappedStroke(geometry) {
  const type = geometry.num(1), bytes = geometry.data(2), width = geometry.num(3);
  if (!(width > 0) || bytes.length % 8 || bytes.length > 8000) return null;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const values = Array.from({length:bytes.length/8},(_,i)=>view.getFloat64(i*8,true));
  if (!values.every(value=>Math.abs(value)<1e7)) return null;
  const pair = index => values.slice(index*2,index*2+2);
  if (type === 1001 && values.length >= 4 && values.length % 2 === 0) {
    const points = Array.from({length:values.length/2},(_,i)=>pair(i)).filter(([x,y],i)=>
      i === 0 || x !== values[2*i-2] || y !== values[2*i-1]);
    return {points,width,straight:true,decoration:geometry.num(4),spacing:geometry.num(6),
      fineWidth:geometry.num(12),dashLength:geometry.num(8),dashGap:geometry.num(9)};
  }
  if (type===1002 && values.length===6) {
    const a=pair(0),b=pair(1),control=pair(2);
    const points=Array.from({length:65},(_,i)=>{
      const t=i/64;
      return a.map((v,k)=>v*(1-t)**2+2*control[k]*t*(1-t)+b[k]*t*t);
    });
    return {points,width,curveType:type};
  }
  if ((type === 2001 && values.length === 10) || (type === 2004 && values.length === 8)) {
    return {points:[...Array.from({length:values.length/2-1},(_,i)=>pair(i)),pair(0)],width,
      polygon:type===2001?'rectangle':'triangle'};
  }
  if ((type === 2003 && values.length === 3) || (type === 2002 && values.length === 5)) {
    const [x,y] = values;
    const rx = type === 2003 ? values[2] : values[2]/2;
    const ry = type === 2003 ? rx : values[3]/2;
    if (!(rx>0 && ry>0)) return null;
    const angle = type === 2003 ? 0 : values[4]*Math.PI/180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const points = Array.from({length:129},(_,i)=>{
      const t = i*Math.PI/64, u = rx*Math.cos(t), v = ry*Math.sin(t);
      return [x+u*cos-v*sin,y+u*sin+v*cos];
    });
    return {points,width,curveType:type};
  }
  return null;
}

function quadraticIntervals(a,b,c) {
  const roots=[];
  if (Math.abs(a)<1e-12) {
    if (Math.abs(b)>=1e-12) roots.push(-c/b);
  } else {
    const discriminant=b*b-4*a*c;
    if (discriminant>=0) {
      const root=Math.sqrt(discriminant);
      roots.push((-b-root)/(2*a),(-b+root)/(2*a));
    }
  }
  const edges=[0,...roots.filter(value=>value>0&&value<1),1].sort((left,right)=>left-right);
  const inside=t=>a*t*t+b*t+c<=1e-9;
  const intervals=[];
  for(let index=1;index<edges.length;index++) {
    const start=edges[index-1],end=edges[index];
    if(inside((start+end)/2)) intervals.push([start,end]);
  }
  return intervals;
}

function linearRange(start,slope,min,max) {
  if(Math.abs(slope)<1e-12) return start>=min-1e-9&&start<=max+1e-9?[[0,1]]:[];
  const first=(min-start)/slope,second=(max-start)/slope;
  const lower=Math.max(0,Math.min(first,second)),upper=Math.min(1,Math.max(first,second));
  return lower<=upper?[[lower,upper]]:[];
}

function intersectIntervals(first,second) {
  const intersections=[];
  for(const [a,b] of first) for(const [c,d] of second) {
    const start=Math.max(a,c),end=Math.min(b,d);
    if(start<=end+1e-9) intersections.push([start,end]);
  }
  return intersections;
}

function mergeIntervals(intervals) {
  const merged=[];
  for(const [start,end] of intervals.sort((left,right)=>left[0]-right[0])) {
    const previous=merged.at(-1);
    if(previous&&start<=previous[1]+1e-8) previous[1]=Math.max(previous[1],end);
    else merged.push([start,end]);
  }
  return merged;
}

function capsuleIntervals(start,end,startWidth,endWidth,eraserStart,eraserEnd,eraserWidth,endEraserWidth=eraserWidth) {
  const dx=end[0]-start[0],dy=end[1]-start[1];
  const ex=eraserEnd[0]-eraserStart[0],ey=eraserEnd[1]-eraserStart[1];
  const lengthSquared=ex*ex+ey*ey;
  const qx=start[0]-eraserStart[0],qy=start[1]-eraserStart[1];
  const radius=(startWidth+eraserWidth)/2,slope=(endWidth-startWidth)/2;
  const rise=(endEraserWidth-eraserWidth)/2;
  const circle=(cx,cy,r)=>quadraticIntervals(
    dx*dx+dy*dy-slope*slope,
    2*((start[0]-cx)*dx+(start[1]-cy)*dy-r*slope),
    (start[0]-cx)**2+(start[1]-cy)**2-r*r,
  );
  const intervals=[...circle(...eraserStart,radius),...circle(...eraserEnd,radius+rise)];
  if (rise!==0) {
    // Minimize squared center distance minus squared combined radius along
    // the eraser segment. If concave, only the endpoint disks can minimize it.
    const curvature=lengthSquared-rise*rise;
    if (curvature<=1e-12) return intervals;
    const projection=qx*ex+qy*ey+radius*rise;
    const velocity=dx*ex+dy*ey+slope*rise;
    intervals.push(...intersectIntervals(quadraticIntervals(
      dx*dx+dy*dy-slope*slope-velocity*velocity/curvature,
      2*(qx*dx+qy*dy-radius*slope-projection*velocity/curvature),
      qx*qx+qy*qy-radius*radius-projection*projection/curvature,
    ),linearRange(projection/curvature,velocity/curvature,0,1)));
    return intervals;
  }
  if(lengthSquared>1e-12) {
    const length=Math.sqrt(lengthSquared);
    const crossStart=(qx*ey-qy*ex)/length,crossSlope=(dx*ey-dy*ex)/length;
    const rectangle=intersectIntervals(
      quadraticIntervals(crossSlope*crossSlope-slope*slope,
        2*(crossStart*crossSlope-radius*slope),crossStart*crossStart-radius*radius),
      linearRange((qx*ex+qy*ey)/lengthSquared,(dx*ex+dy*ey)/lengthSquared,0,1),
    );
    intervals.push(...rectangle);
  }
  return intervals;
}

function hasKnownMaskFields(record,numbers,messages,repeated) {
  return [...record.fields].every(([key,values])=>{
    if (key===repeated) return values.every(value=>value instanceof Uint8Array);
    if (values.length!==1) return false;
    const [value]=values;
    return (numbers.includes(key) && Number.isFinite(value)) ||
      (messages.includes(key) && value instanceof Uint8Array);
  });
}

function eraseStrokeFragments(points,diameters,erasers) {
  if(!erasers.length) return [{points,diameters}];
  const fragments=[],currentPoints=[],currentDiameters=[];
  let active=false;
  const interpolate=(start,end,factor)=>start+(end-start)*factor;
  const append=(point,diameter)=>{
    const previous=currentPoints.at(-1);
    if(previous&&Math.hypot(previous[0]-point[0],previous[1]-point[1])<1e-8) {
      currentDiameters[currentDiameters.length-1]=diameter;
      return;
    }
    currentPoints.push(point);currentDiameters.push(diameter);
  };
  const finish=()=>{
    if(currentPoints.length>=2) fragments.push({points:[...currentPoints],diameters:[...currentDiameters]});
    currentPoints.length=0;currentDiameters.length=0;active=false;
  };
  if (points.every(point=>point[0]===points[0][0] && point[1]===points[0][1])) {
    const center=points[0], diameter=diameters.reduce((max,width)=>Math.max(max,width),0);
    let overlaps=false;
    for (const path of erasers) for (let index=1;index<path.length;index++) {
      const {point:end,diameter:eraserWidth}=path[index];
      const {point:start,diameter:startWidth}=path[index-1];
      if (startWidth!==eraserWidth) {
        if (capsuleIntervals(center,center,diameter,diameter,start,end,startWidth,eraserWidth).length) overlaps=true;
        continue;
      }
      if (eraserWidth>=diameter && capsuleIntervals(center,center,0,0,start,end,eraserWidth-diameter).length) {
        return [];
      }
      if (capsuleIntervals(center,center,diameter,diameter,start,end,eraserWidth).length) overlaps=true;
    }
    if (overlaps) throw Error('暂无法可靠保留被局部擦除的点状笔迹');
    return [{points,diameters}];
  }
  for(let index=1;index<points.length;index++) {
    const start=points[index-1],end=points[index],startWidth=diameters[index-1],endWidth=diameters[index];
    const erased=[];
    for(const path of erasers) for(let at=1;at<path.length;at++) {
      const left=path[at-1],right=path[at];
      const overlaps=capsuleIntervals(start,end,startWidth,endWidth,left.point,right.point,left.diameter,right.diameter);
      const maxEraserWidth=Math.max(left.diameter,right.diameter);
      // Removing an interval cuts through the entire stroke. An eraser narrower
      // than the ink at the overlap can leave both sides of the stroke intact.
      if (overlaps.some(([from,to])=>to-from>1e-9 && maxEraserWidth+1e-8<
          Math.min(interpolate(startWidth,endWidth,from),interpolate(startWidth,endWidth,to)))) {
        throw Error('橡皮宽度不足以擦穿笔迹，无法用分段笔迹保留剩余轮廓');
      }
      erased.push(...overlaps);
    }
    const covered=mergeIntervals(erased),kept=[];
    let cursor=0;
    for(const [from,to] of covered) {
      if(from>cursor+1e-9) kept.push([cursor,from]);
      cursor=Math.max(cursor,to);
    }
    if(cursor<1-1e-9) kept.push([cursor,1]);
    if(!kept.length) {finish();continue;}
    for(const [from,to] of kept) {
      const first=[interpolate(start[0],end[0],from),interpolate(start[1],end[1],from)];
      const last=[interpolate(start[0],end[0],to),interpolate(start[1],end[1],to)];
      if(!active||Math.hypot(currentPoints.at(-1)[0]-first[0],currentPoints.at(-1)[1]-first[1])>1e-7) {
        finish();active=true;append(first,interpolate(startWidth,endWidth,from));
      }
      append(last,interpolate(startWidth,endWidth,to));
      if(to<1-1e-9) finish();
    }
  }
  finish();
  return fragments;
}

export async function importFreeNotes(files, name, {appearancePdf,appearanceBytes,preserveAllPdfPages=false,recoverErasedInk=false,preserveLegacyGlyphAppearance=false,preserveHighlightedTextAppearance=false,preserveTextAppearance=false,requireTapeTextureAppearance=false,preserveHighlighterAppearance=false,textFallback,imageNeedsSourceAppearance,preserveHighDepthImageAppearance=false,reuseTapeStyle=false,reuseErasure=false,reuseRecordingFiles=false} = {}) {
  const roots = [...files.keys()].filter(path => path.endsWith('.frnote/document.dat'));
  if (roots.length !== 1) throw Error('自由笔记文档目录无效');
  const root = roots[0].slice(0, -'document.dat'.length);
  function read(path) {
    const bytes = files.get(root + path);
    if (!bytes) throw Error('自由笔记缺少组件 ' + path);
    return bytes;
  }
  const pdfInkWidths=readPdfInkWidths(files,root);
  const entries = new Wire(read('document.dat')).sub(4).all(1);
  if (!entries.length || entries.length > 3000) throw Error('自由笔记页数无效');
  if (appearancePdf && appearancePdf.getPageCount()!==entries.length) {
    const failure=objectFailure(null,'FreeNotes 手写 PDF','PDF 页数与原笔记不一致');
    failure.pageCount=entries.length;
    throw failure;
  }
  const layout = new Map(new Wire(read('layout.dat')).all(3).map(raw => {
    const row = new Wire(raw);
    return [row.text(5), row];
  }));
  const papers = new Map(), pages = [];
  const checkedAppearanceAssets = new Map();
  const appearanceIssues = [];
  const appearancePages = [];
  const appearanceSourceAnnotations = new Map();
  const originalAppearancePapers = new Map();
  const appearanceRenderChecks=[];
  const renderAvailable=appearanceBytes && typeof OffscreenCanvas!=='undefined';
  const warnings = new Set();
  const erasureRecovery=[];
  let foldedAppearancePdf;
  let tapeCount = 0;
  async function indexedPageSize(raw) {
    const entry=new Wire(raw), row=layout.get(entry.text(1)), link=entry.sub(4);
    const attachedPdf=link.text(2);
    if (attachedPdf) {
      const bytes=read('PDFs/'+attachedPdf+'.pdf');
      if (!papers.has(attachedPdf)) papers.set(attachedPdf,await readPdf(bytes));
      const pdf=papers.get(attachedPdf), index=link.num(3);
      if (!Number.isInteger(index) || index<0 || index>=pdf.getPageCount()) return null;
      const dimensions=row?.sub(1);
      return dimensions ? [dimensions.num(1),dimensions.num(2)] : pageSize(pdf.getPage(index));
    }
    const dimensions=row?.sub(1);
    const size=[dimensions?.num(1),dimensions?.num(2)];
    return size.every(value=>Number.isFinite(value)&&value>0) ? size : null;
  }
  async function readPage(raw) {
    const entry = new Wire(raw), row = layout.get(entry.text(1)), link = entry.sub(4);
    const template = entry.sub(5).sub(5);
    const attachedPdf = link.text(2), asset = attachedPdf || template.text(5);
    const index = attachedPdf ? link.num(3) : template.num(3);
    const scale = attachedPdf ? row?.num(2, 1) ?? 1 : 1;
    if (!(scale > 0 && scale < 1e6)) throw Error('自由笔记页面比例无效');
    let paper = null, size;
    if (asset) {
      const resource='PDFs/' + asset + '.pdf';
      let originalBytes;
      try {
        originalBytes=read(resource);
        if (!papers.has(asset)) papers.set(asset, await readPdf(originalBytes));
      } catch (error) {
        throw objectFailure(pages.length+1,'FreeNotes PDF 底图',error.message);
      }
      const pdf = papers.get(asset);
      if (!Number.isInteger(index) || index < 0 || index >= pdf.getPageCount())
        throw objectFailure(pages.length+1,'FreeNotes PDF 底图','自由笔记底图页码无效');
      paper = {pdf, index, resource, originalBytes};
      const dimensions = row?.sub(1);
      size = attachedPdf || !dimensions ? pageSize(pdf.getPage(index)) : [dimensions.num(1), dimensions.num(2)];
      if (!attachedPdf && dimensions) {
        const source=pdf.getPage(index), media=source.getMediaBox(), crop=source.getCropBox();
        // FreeNotes template exports can retain a one-point trailing margin
        // outside the embedded artwork. Keep its PDF placement and line spacing.
        if (source.getRotation().angle===0 && media.x===0 && media.y===0 &&
            Object.keys(media).every(key=>media[key]===crop[key]) &&
            size[0]===media.width && size[1]===media.height+1) {
          paper.preserveTemplateScale=true;
        }
      }
    } else {
      const dimensions = row?.sub(1);
      size = [dimensions?.num(1), dimensions?.num(2)];
    }
    const annotations = [];
    const pageNumber = pages.length + 1;
    const firstIssue = appearanceIssues.length;
    const pageErasureRecovery=[];
    const readObject = (raw, fullPage) => {
      const record=new Wire(raw), obj=record.sub(2).sub(1), box=obj.sub(4), pos=box.sub(1), dims=box.sub(2), matrix=obj.sub(5);
      const x=pos.num(1)/scale,y=pos.num(2)/scale,w=dims.num(1)/scale,h=dims.num(2)/scale;
      const rotation=Math.atan2(matrix.num(2),matrix.num(1,1))*180/Math.PI;
      const stamp = obj.sub(3);
      let item;
      if (obj.data(7).length) {
        const asset=obj.sub(7).sub(2);
        const extension=asset.text(3);
        const bytes = files.get(root+'Objects/Images/'+asset.text(2)+'.'+extension);
        if (!bytes?.length) {
          throw objectFailure(pageNumber,'FreeNotes 图片','缺少图片资源，无法确认 PDF 底图包含该图片');
        }
        if (/^(png|jpe?g)$/i.test(extension)) {
          if (!imageSize(bytes)) {
            throw objectFailure(pageNumber,'FreeNotes 图片','图片头或尺寸无效，无法读取原图片');
          }
          // Older notes may contain PNGs that render despite a bad chunk CRC.
          if (!hasCompletePictureData(bytes,bytes[0]===255?'jpg':'png',{verifyChecksum:false})) {
            throw objectFailure(pageNumber,'FreeNotes 图片','图片数据不完整，无法读取原图片');
          }
        }
        item = {kind:'image',bytes,rect:frame(x,y,w,h),rotation};
      } else {
        if (!obj.data(6).length && !obj.data(10).length) {
          const error=objectFailure(pageNumber,'FreeNotes 对象','无法识别对象内容，也无法确认 PDF 底图包含该对象');
          error.objectIssue.status='unrecognized';
          throw error;
        }
        const rich = obj.sub(obj.data(6).length?6:10), background = rich.num(5);
        const hasBackground = (background & 255) !== 0;
        const inset = hasBackground ? 0 : Math.min(5/scale,w/4);
        let text;
        try { text = freeText(rich.data(3),scale); }
        catch (error) { throw objectFailure(pageNumber,'FreeNotes 富文本',error.message); }
        item = {...text,rect:frame(x+inset,y,w-2*inset,h),rotation,
          ...(hasBackground ? {backgroundColor:hexColor(background>>>8),backgroundOpacity:(background & 255)/255} : {})};
        // The full-page editor inserts a zero-width character into empty pages.
        if (fullPage && !hasBackground && !item.text.replaceAll('​','').trim()) return;
        if (fullPage) Object.assign(item,{freeNotesFullPageText:record.sub(2).data(1),freeNotesTextScale:scale});
      }
      const sourceId=obj.text(1) || record.text(1);
      if (sourceId) Object.assign(item,{sourceId,targetObjectId:sourceId});
      annotations.push({item,stamp,fullPage});
    };
    const addObject = (raw, fullPage = false) => {
      try { readObject(raw, fullPage); }
      catch (error) {
        if (!error.objectIssue) throw error;
        const record = new Wire(raw);
        const sourceObjectId = error.objectIssue.sourceObjectId || record.sub(2).sub(1).text(1) || record.text(1);
        appearanceIssues.push({...error.objectIssue,...(sourceObjectId ? {sourceObjectId} : {})});
      }
    };
    if (entry.data(9).length) {
      try {
        const full=new Wire(read('FNPagesFullScreenText/'+entry.text(9)+'.dat'));
        const unknownFields=[...full.fields.keys()].filter(key=>![1,2,3].includes(key));
        if (unknownFields.length) {
          appearanceIssues.push({...objectFailure(pageNumber,'FreeNotes 全文文本层',
            '全文文本层含有暂未识别的字段 '+unknownFields.join('、')).objectIssue,objectCountKnown:false});
        }
        full.all(3).forEach(raw => addObject(raw,true));
      } catch (error) {
        appearanceIssues.push({...objectFailure(pageNumber,'FreeNotes 全文文本层',error.message).objectIssue,
          objectCountKnown:false});
      }
    }
    for (const layer of entry.all(6)) {
      let objects;
      try { objects=new Wire(read('FNPages/' + new TextDecoder().decode(layer) + '.dat')); }
      catch (error) {
        appearanceIssues.push({...objectFailure(pageNumber,'FreeNotes 对象层',error.message).objectIssue,
          objectCountKnown:false});
        continue;
      }
      const unknownFields=[...objects.fields.keys()].filter(key=>![1,2,3,4,6].includes(key));
      if (unknownFields.length) {
        appearanceIssues.push({...objectFailure(pageNumber,'FreeNotes 对象层',
          '对象层含有暂未识别的字段 '+unknownFields.join('、')).objectIssue,objectCountKnown:false});
      }

      for (const item of objects.all(3)) {
        let sourceObjectId;
        try {
          const record = new Wire(item);
          sourceObjectId = record.text(1);
          const ink = record.sub(2).sub(1), style = ink.sub(2), m = ink.sub(3), path = ink.sub(4);
          const maskFields=ink.fields.get(5)??[];
          const unsupportedMask=detail=>{
            const error=objectFailure(pageNumber,'FreeNotes 笔迹',
            (paper ? '无法保留局部擦除蒙版，原 PDF 底图无法证明包含擦除后的笔迹' :
              '无法保留局部擦除蒙版，此页没有可用的 PDF 底图')+(detail?'（'+detail+'）':''));
            error.objectIssue.status='appearance-unsupported';
            return error;
          };
          if(maskFields.some(mask=>!(mask instanceof Uint8Array)))
            throw unsupportedMask('蒙版记录含无法识别的字段');
          const rawMasks=maskFields.filter(mask=>mask.length>0);
          if (rawMasks.length && (!(recoverErasedInk || reuseErasure) || preserveAllPdfPages)) throw unsupportedMask();
          const a=m.num(1,1), b=m.num(2), c=m.num(3), d=m.num(4,1), tx=m.num(5), ty=m.num(6);
          const transform = ([x,y]) => [(x*a+y*c+tx)/scale,(x*b+y*d+ty)/scale];
          const widthScale = Math.hypot(a,b)/scale;
          const rgba = style.num(2,255), points = [], diameters = [];
          const nativeGeometry = path.sub(4);
          const geometry = snappedStroke(nativeGeometry);
          const hasGeometry = path.fields.get(4)?.some(value=>!(value instanceof Uint8Array) || value.length);
          if (hasGeometry && !geometry) {
            throw objectFailure(pageNumber,'FreeNotes 图形',
              '无法读取吸附图形的原生几何记录（类型 '+nativeGeometry.num(1)+'）');
          }
          if (rawMasks.length && !geometry && (path.fields.get(2)??[]).some(value=>!(value instanceof Uint8Array))) {
            throw unsupportedMask('原始笔迹采样记录类型无效');
          }
          if (geometry) {
            for (const point of geometry.points) {
              points.push(transform(point));
              diameters.push(geometry.width*widthScale);
            }
          } else for (const value of path.all(2)) {
            const sample = new Wire(value), p = sample.sub(1), size=sample.sub(3);
            // Protobuf can omit zero coordinates. An explicitly invalid value
            // must not become a point at the origin before applying the mask.
            if (rawMasks.length && ([sample.fields.get(1),sample.fields.get(3)].some(values=>
              values && (values.length!==1 || !(values[0] instanceof Uint8Array))) ||
              [p.fields.get(1),p.fields.get(2),size.fields.get(1)].some(values=>
                values && (values.length!==1 || !Number.isFinite(values[0]))) || size.num(1,1)<0)) {
              throw unsupportedMask('原始笔迹采样点含无效坐标或线宽');
            }
            const x=p.num(1), y=p.num(2), diameter=size.num(1,1);
            points.push(transform([x,y]));
            diameters.push(diameter);
          }
          // Native FreeNotes can omit the ordinary pen code.
          const tool = style.num(1,1), tape = tool === 4 && style.num(4) > 0;
          const referenceSwatch = !geometry && tool === 1 && diameters.every(diameter=>
            Math.abs(diameter-REFERENCE_PEN_DIAMETER)<0.0001);
          if (!geometry) {
            for (let i=0;i<diameters.length;i++) diameters[i]*=widthScale;
          }
          const pen = stroke(points, diameters, hexColor(rgba >>> 8), (rgba & 255)/255, tool === 4 && !tape);
          // Keep the archive diameter for readback and re-export. Other formats
          // use the swatch's calibrated appearance through displayPaths.
          if (referenceSwatch) pen.displayWidth=0.8*widthScale;
          if (!Object.hasOwn(freeBrushNames,tool)) {
            throw objectFailure(pageNumber,'FreeNotes 笔刷','未识别的 FreeNotes 笔刷工具码 '+tool+'，无法确认原始外观');
          }
          pen.freeNotesToolCode=tool;
          if (tape) {
            pen.brush = 'tape';
            if (reuseTapeStyle) pen.freeNotesTapeStyle=ink.data(2);
            const texture = style.text(5);
            if (texture) pen.texture = texture;
            tapeCount++;
          }
          if (tool === 3) pen.brush = 'pencil';
          if (tool === 5) pen.brush = 'fine-pen';
          if (tool === 1 && style.num(3) === 2) pen.line = 'dashed';
          // Snapped figures use a native geometry record but are rendered as paths in the model.
          if (geometry) pen.freeNotesSnappedGeometry = true;
          if (geometry?.curveType && !rawMasks.length && (tool===1 || tool===2) && pen.line==='solid') {
            pen.freeNotesCurveType=geometry.curveType;
            if (geometry.curveType!==1002) pen.closed=true;
          }
          if (geometry?.polygon && !rawMasks.length && tool===1 && pen.line==='solid') {
            pen.freeNotesPolygon=geometry.polygon;
            pen.closed=true;
          }
          if (geometry?.straight) {
            if (points.length===2) pen.freeNotesStraightGeometry=true;
            // These display parameters are stored in the same units as the centerline.
            const {decoration,spacing,fineWidth,dashLength,dashGap} = geometry;
            if (tool === 1 && decoration === 3 && points.length === 2 && spacing > 0 && spacing < 1000) {
              pen.parallelSpacing = spacing * widthScale;
            }
            if (tool === 5 && fineWidth > 0 && fineWidth <= geometry.width) pen.displayWidth = fineWidth * widthScale;
            if (pen.line === 'dashed' && dashLength > 0 && dashGap > 0 && dashLength < 1000 && dashGap < 1000) {
              pen.dashPattern = [dashLength * widthScale,dashGap * widthScale];
            }
          }
          if (tool === 2) {
            pen.sourceHighlighter = 'freenotes';
            pen.highlighter = true;
          }
          if (sourceObjectId) Object.assign(pen,{sourceId:sourceObjectId,targetObjectId:sourceObjectId});
          // PDF paint metadata is valid only for the matching native stroke.
          const saved=pdfInkWidths.get(sourceObjectId);
          // Invert only our own calibration. A client edit invalidates the record.
          if (tool===2 && !geometry && !rawMasks.length && pen.line==='solid' &&
              saved?.markerCalibration==='starnote' && saved.scale===scale && saved.record===crc32(item)) {
            pen.starMarkerScale=scale;
          }
          if (tool===1 && !geometry && !rawMasks.length && pen.line==='solid' &&
              saved?.scale===scale && saved.record===crc32(item)) {
            if (Array.isArray(saved.widths) && saved.widths.length===points.length &&
                saved.widths.every(width=>Number.isFinite(width) && width>=0 && width<100000) &&
                saved.widths.some(width=>width>0)) {
              pen.originalPdfInkWidths=saved.widths;
            }
            if (saved.roundStroke===true) pen.pdfRoundStroke=true;
            if (saved.buttStroke===true) pen.pdfButtStroke=true;
          }
          if (rawMasks.length && reuseErasure) {
            pen.freeNotesMaskedInk=record.sub(2).data(1);
            pen.freeNotesInkScale=scale;
            annotations.push({item:pen,stamp:path.sub(3)});
          } else if(rawMasks.length) {
            // A clipped centerline cannot reproduce the compositing or texture
            // of a masked highlighter or tape as another native stroke.
            if (tool===2 || tool===4) throw unsupportedMask('暂无法可靠保留此笔刷的擦除外观，工具码 '+tool);
            // Source PDF exports show dash lengths and spacing that differ from the archive geometry.
            if (pen.line!=='solid') throw unsupportedMask('虚线或点线的间距和擦除缺口无法可靠重建');
            if(a!==1 || b!==0 || c!==0 || d!==1 || tx!==0 || ty!==0)
              throw unsupportedMask('暂未验证带变换的原始笔迹');
            const erasers=[];
            for(const rawMask of rawMasks) {
              const mask=new Wire(rawMask),transform=mask.sub(3),erasePath=new Wire(mask.data(4));
              const eraserStyle=mask.sub(2);
              if (!hasKnownMaskFields(mask,[],[1,2,3,4]) ||
                  !hasKnownMaskFields(eraserStyle,[1],[]) ||
                  !hasKnownMaskFields(transform,[1,2,3,4,5,6],[]) ||
                  !hasKnownMaskFields(erasePath,[6],[1,3],2) || ![0,4].includes(erasePath.num(6))) {
                throw unsupportedMask('蒙版记录含未知字段、重复字段或不支持的路径模式');
              }
              if(eraserStyle.num(1,-1)!==101 || !mask.data(4).length)
                throw unsupportedMask('局部擦除蒙版类型或擦除路径暂不支持');
              const ma=transform.num(1,1),mb=transform.num(2),mc=transform.num(3),md=transform.num(4,1),
                mtx=transform.num(5),mty=transform.num(6);
              if(ma!==1 || mb!==0 || mc!==0 || md!==1 || mtx!==0 || mty!==0)
                throw unsupportedMask('暂未验证带变换的擦除路径');
              const eraseSamples=[];
              for(const rawSample of erasePath.all(2)) {
                const sample=new Wire(rawSample),position=sample.sub(1),size=sample.sub(3);
                if (!hasKnownMaskFields(sample,[4],[1,3]) || !hasKnownMaskFields(position,[1,2],[]) ||
                    !hasKnownMaskFields(size,[1,2],[])) {
                  throw unsupportedMask('擦除采样点含未知字段或重复字段');
                }
                const diameter=size.num(1);
                if (size.num(2,diameter)!==diameter) throw unsupportedMask('暂无法保留非圆形橡皮路径');
                const x=position.num(1,NaN),y=position.num(2,NaN);
                if(![x,y,diameter].every(Number.isFinite)||diameter<=0)
                  throw unsupportedMask('擦除路径含无效坐标或线宽');
                eraseSamples.push({point:[x/scale,y/scale],diameter:diameter/scale});
              }
              if(!eraseSamples.length||!eraseSamples.every(sample=>sample.point.every(value=>Math.abs(value)<1e7)))
                throw unsupportedMask('擦除路径为空或超出有效坐标范围');
              if(eraseSamples.length===1) eraseSamples.push({...eraseSamples[0],point:[...eraseSamples[0].point]});
              erasers.push(eraseSamples);
            }
            // Resolve parallel rails, display width and dash phase on the original
            // path before clipping. Restarting the decoration on a fragment would
            // shift the rails or turn most of the remaining line into a gap.
            const visiblePaths=displayPaths(pen).flatMap(nativePaths);
            const segmentCount=erasers.reduce((sum,samples)=>sum+samples.length-1,0);
            const sampleCount=visiblePaths.reduce((sum,visible)=>sum+visible.points.length,0);
            if(sampleCount*segmentCount>1_000_000) throw unsupportedMask('擦除路径过于复杂');
            const fragments=visiblePaths.flatMap(visible=>{
              const widths=visible.widthFactors.map(factor=>visible.width*factor);
              let remaining;
              try { remaining=eraseStrokeFragments(visible.points,widths,erasers); }
              catch (error) { throw unsupportedMask(error.message); }
              return remaining
                .filter(fragment=>fragment.diameters.some(diameter=>diameter>0))
                .map(fragment=>({...visible,...stroke(fragment.points,fragment.diameters,pen.color,pen.opacity,pen.blend),
                  displayWidth:undefined,parallelSpacing:undefined,sourceHighlighter:undefined,freeNotesSnappedGeometry:undefined}));
            });
            pageErasureRecovery.push({page:pageNumber,sourceObjectId,eraserPaths:erasers.length,
              pathSource:geometry?'snapped-geometry':'raw-samples',sourceSamples:points.length,
              remainingFragments:fragments.length,remainingSamples:fragments.reduce((count,fragment)=>count+fragment.points.length,0)});
            fragments.forEach((fragment,index)=>{
              const item={...fragment,erasedFromSourceObjectId:sourceObjectId,
                erasureFragment:index+1,erasureFragmentCount:fragments.length};
              if(index) {delete item.sourceId;delete item.targetObjectId;}
              annotations.push({item,stamp:path.sub(3)});
            });
          } else annotations.push({item:pen,stamp:path.sub(3)});
        } catch (error) {
          const issue = error.objectIssue ?? objectFailure(pageNumber,'FreeNotes 笔迹',error.message).objectIssue;
          appearanceIssues.push({...issue,...(sourceObjectId ? {sourceObjectId} : {})});
        }
      }
      for (const raw of objects.all(6)) {
        let sourceObjectId;
        try {
          const record=new Wire(raw);
          sourceObjectId=record.text(1);
          const glyph=record.sub(2).sub(1), matrix=glyph.sub(10), text=glyph.text(2);
          const fontSize=glyph.num(3)*Math.min(matrix.num(1,1),matrix.num(2,1))/scale;
          const x=(glyph.num(7)+matrix.num(5))/scale, y=(glyph.num(6)+matrix.num(6))/scale;
          const fontKey = glyph.text(5) || 'PingFangSC-Regular';
          if (!text) continue;
          const box = glyph.sub(8), pos = box.sub(1), size = box.sub(2);
          const w = size.num(1)/scale, h = size.num(2)/scale;
          const glyphBounds = w > 0 && h > 0 ? frame(pos.num(1)/scale,pos.num(2)/scale,w,h) : null;
          const item = {kind:'text',text,fontKey,fontSize,color:hexColor(glyph.num(4,255)>>>8),opacity:(glyph.num(4,255)&255)/255,
            rect:frame(x,y-fontSize,fontSize*(Array.from(text).length+.5),fontSize*1.4),
            ...(glyphBounds ? {glyphBounds,baseline:y} : {})};
          if (sourceObjectId) Object.assign(item,{sourceId:sourceObjectId,targetObjectId:sourceObjectId});
          annotations.push({item,stamp:glyph.sub(9)});
        } catch (error) {
        const issue=error.objectIssue ?? objectFailure(pageNumber,'FreeNotes 文本',error.message).objectIssue;
          appearanceIssues.push({...issue,...(sourceObjectId ? {sourceObjectId} : {})});
        }
      }
      objects.all(4).forEach(raw => addObject(raw));
    }
    annotations.sort((a,b) => Number(Boolean(b.fullPage))-Number(Boolean(a.fullPage)) ||
      a.stamp.num(1)-b.stamp.num(1) || a.stamp.num(2)-b.stamp.num(2));
    if (requireTapeTextureAppearance) {
      for (const [index,{item}] of annotations.entries()) {
        if (item.brush!=='tape' || !item.texture) continue;
        appearanceIssues.push({page:pageNumber,type:'FreeNotes 印花胶带',object:index+1,
          sourceObjectId:item.sourceId,status:'appearance-unsupported',alreadyCounted:true,
          reason:'无法用档案中的纹理标识重建胶带印花，请使用包含胶带外观的配套 PDF'});
      }
    }
    if (appearancePdf && preserveHighlighterAppearance) {
      for (const [index,{item}] of annotations.entries()) {
        if (item.sourceHighlighter!=='freenotes') continue;
        appearanceIssues.push({page:pageNumber,type:'FreeNotes 荧光笔',object:index+1,
          sourceObjectId:item.sourceId,status:'appearance-unsupported',alreadyCounted:true,
          reason:'使用配套 PDF 保留荧光笔与底图的叠色及笔尖外观'});
      }
    }
    if (preserveLegacyGlyphAppearance || (appearancePdf && (preserveHighlightedTextAppearance || preserveTextAppearance)) || textFallback) {
      for (const [index,{item}] of annotations.entries()) {
        if (item.kind!=='text') continue;
        const legacyGlyph=preserveLegacyGlyphAppearance && item.glyphBounds;
        const highlighted=appearancePdf && preserveHighlightedTextAppearance && hasCharacterHighlight(item);
        const textAppearance=(item.text?.trim() || item.backgroundColor) &&
          (textFallback?.(item,size) ?? (preserveTextAppearance && appearancePdf ? 'text-layout' : undefined));
        if (!legacyGlyph && !highlighted && !textAppearance) continue;
        const detail=highlighted ? 'character-highlight' : legacyGlyph ? undefined : textAppearance;
        appearanceIssues.push({page:pageNumber,type:'FreeNotes 文本',object:index+1,
          sourceObjectId:item.sourceId,fontKey:item.fontKey,status:'appearance-unsupported',alreadyCounted:true,
          ...(detail ? {detail} : {}),
          reason:highlighted ? '使用配套 PDF 保留字符高亮及原文字排版' : legacyGlyph ?
            'FreeNotes 字形外观不能从字体名称和边界可靠重建' : detail==='font-unverified' ?
            'FreeNotes 字体未验证，无法确认 Notability 或浏览器能按原字体绘制' : detail==='text-page-origin' ?
            '原生文本框的定位点超出本页，使用配套 PDF 保留文字位置及排版' : detail==='text-background' ?
            'Notability 原生文本框无法保留此背景，使用配套 PDF 保留文字外观' : detail==='text-line-height' ?
            'Notability 原生文本框无法保留此多行文本的行高，请使用配套 PDF 保留原排版' : '使用配套 PDF 保留源字体及文字排版'});
      }
    }
    if (appearancePdf && (imageNeedsSourceAppearance || preserveHighDepthImageAppearance)) {
      for (const [index,{item}] of annotations.entries()) {
        if (item.kind!=='image') continue;
        const highDepth=preserveHighDepthImageAppearance && item.bytes[0]===137 && item.bytes[24]===16;
        if (!highDepth && !imageNeedsSourceAppearance?.(item,size,pageNumber-1)) continue;
        appearanceIssues.push({page:pageNumber,type:'FreeNotes 图片',object:index+1,sourceObjectId:item.sourceId,
          status:'appearance-unsupported',alreadyCounted:true,detail:highDepth ? 'image-high-depth' : 'image-page-origin',
          reason:highDepth ? '使用配套 PDF 保留 16 位 PNG 的原始色彩与缩放显示' :
            '图片靠近后续页的页首，使用配套 PDF 保留原始位置和外观'});
      }
    }
    const page = sheet(size, paper, annotations.map(({item})=>item));
    const paperStyle = entry.sub(5).sub(3);
    const style = paperStyle.num(1);
    const templateName = {1:'freenotes-ruled',2:'freenotes-grid',3:'freenotes-dotted'}[style];
    const spacing = paperStyle.num(2);
    if (!paper && templateName && spacing > 0 && spacing <= 1000) {
      const color = paperStyle.num(4,0xbcbcbcff);
      page.paperTemplate = templateName;
      page.paperSpacing = spacing * (style === 3 ? 14.2 : 8.5);
      page.paperLineColor = hexColor(color >>> 8);
      page.paperLineOpacity = (color & 255) / 255;
      // FreeNotes PDF exports draw ruled and grid lines at the stored width.
      page.paperLineWidth = Math.max(0.25,paperStyle.num(5,1));
    }
    if (!paper && paperStyle.fields.has(3)) {
      const color = paperStyle.num(3);
      if (color !== 0xffffffff && (color & 255)) {
        page.paperBackgroundColor = hexColor(color >>> 8);
        page.paperBackgroundOpacity = (color & 255) / 255;
      }
    }
    if (appearancePdf) {
      const index=pageNumber-1;
      const pdfSize=pageSize(appearancePdf.getPage(index));
      if (!size.every((value,axis)=>Math.abs(value-pdfSize[axis])<=0.5)) {
        throw objectFailure(pageNumber,'FreeNotes 手写 PDF','页面尺寸或方向与原笔记不一致');
      }
      // With no editable objects to retain, use the original export for styled paper.
      const paperOnly=annotations.length===0 && !pageErasureRecovery.length &&
        (page.paperTemplate || page.paperBackgroundColor);
      if (preserveAllPdfPages || appearanceIssues.length>firstIssue || paperOnly) {
        const recoveredMasks=pageErasureRecovery.map(({sourceObjectId})=>({
          page:pageNumber,type:'FreeNotes 笔迹',sourceObjectId,status:'appearance-unsupported',
          reason:'此页使用配套 PDF 保留局部擦除外观',
        }));
        // Count each masked source stroke once on a replacement page.
        const parsedObjects=[];
        const replacementIndices=new Map();
        for (const [index,annotation] of annotations.entries()) {
          if (annotation.item.erasureFragment) continue;
          parsedObjects.push(annotation);
          replacementIndices.set(index+1,parsedObjects.length);
        }
        const objects=appearanceIssues.slice(firstIssue).map(issue=>issue.alreadyCounted
          ? {...issue,object:replacementIndices.get(issue.object)} : issue);
        objects.push(...recoveredMasks);
        const objectCountKnown=objects.every(issue=>issue.objectCountKnown!==false);
        const needsObjectAppearance=objects.length>0 || annotations.length>0;
        if (paper && needsObjectAppearance) {
          if (!checkedAppearanceAssets.has(asset)) {
            const original=read('PDFs/' + asset + '.pdf');
            const sameFile=appearanceBytes && sameBytes(original,appearanceBytes);
            const match=sameFile ? '底图文件' : samePdfApartFromInfo(paper.pdf,appearancePdf) ? '底图内容' : null;
            checkedAppearanceAssets.set(asset,match);
          }
          const match=checkedAppearanceAssets.get(asset);
          if (match) {
            throw objectFailure(pageNumber,'FreeNotes 手写 PDF','提供的 PDF 与原笔记的'+match+'完全相同，请选择包含手写内容的导出 PDF');
          }
          if (await sameNotebookPaper({size,paper},appearancePdf,index,{ignoreLinkAnnotations:true,ignoreFileAttachments:true})) {
            throw objectFailure(pageNumber,'FreeNotes 手写 PDF','提供的 PDF 对应页与原底图相同，请选择包含该页对象外观的导出 PDF');
          }
        }
        if (!paper && needsObjectAppearance && (page.paperTemplate || page.paperBackgroundColor)) {
          const blankPage={...page,annotations:[]};
          const blankBytes=(await makePdfWithLinkReport(documentModel(name,[blankPage]))).bytes;
          const blankPaper=await readPdf(blankBytes);
          if (await samePdfPage({pdf:blankPaper,index:0},appearancePdf,index,{ignoreLinkAnnotations:true,ignoreFileAttachments:true})) {
            throw objectFailure(pageNumber,'FreeNotes 手写 PDF','提供的 PDF 对应页与原底图相同，请选择包含该页对象外观的导出 PDF');
          }
          if (renderAvailable) appearanceRenderChecks.push({number:pageNumber,paper:{originalBytes:blankBytes,index:0}});
        }
        let foldedAnnotationCount=0;
        try {
          const reference=appearancePdf.getPage(index);
          if (reference.node.Annots()?.size()) {
            // Keep all destination references intact while folding on a private copy.
            foldedAppearancePdf ??= await readPdf(appearanceBytes ?? await appearancePdf.save());
            foldedAnnotationCount=foldPdfAnnotationAppearances(foldedAppearancePdf.getPage(index),undefined,{preserveInteractiveAnnotations:true});
          }
          if (isBlankPdfContent(foldedAppearancePdf?.getPage(index) ?? reference)) {
            const hasPaperAppearance=page.paperTemplate || page.paperBackgroundColor ||
              (paper && !isBlankPdfContent(paper.pdf.getPage(paper.index)));
            if (needsObjectAppearance || hasPaperAppearance) throw Error('提供的 PDF 对应页没有绘制内容');
          }
        } catch (error) {
          throw objectFailure(pageNumber,'FreeNotes 手写 PDF',error.message);
        }
        if (renderAvailable && needsObjectAppearance) {
          const nativeSize=paper && pageSize(paper.pdf.getPage(paper.index));
          if (paper?.originalBytes && nativeSize.every((value,axis)=>Math.abs(value-pdfSize[axis])<=.01)) {
            appearanceRenderChecks.push({number:pageNumber,paper});
          } else if (paper || !(page.paperTemplate || page.paperBackgroundColor)) {
            const blankPage={...page,size:pdfSize,annotations:[]};
            const blankBytes=(await makePdfWithLinkReport(documentModel(name,[blankPage]))).bytes;
            appearanceRenderChecks.push({number:pageNumber,paper:{originalBytes:blankBytes,index:0}});
          }
        }
        appearanceIssues.splice(firstIssue);
        appearanceSourceAnnotations.set(pageNumber,parsedObjects.map(({item})=>item));
        originalAppearancePapers.set(index,{size,paper});
        appearancePages.push({page:pageNumber,objects,foldedAnnotations:foldedAnnotationCount>0,
          reason:preserveAllPdfPages ? 'whole-document-pdf' : objects.length ? 'object-appearance' : 'styled-paper-only',
          parsedObjects:parsedObjects.map(({item},index)=>({object:index+1,kind:item.kind,
            sourceObjectId:item.sourceId??null})),
          foldedAnnotationCount,flattenedObjects:objectCountKnown
            ? parsedObjects.length+objects.filter(issue=>!issue.alreadyCounted).length : null,objectCountKnown});
        const replacement=sheet(preserveAllPdfPages ? pdfSize : size,{pdf:appearancePdf,index});
        if (paper) replacement.linkSource=paper;
        pages.push(replacement);
        return;
      }
    }
    erasureRecovery.push(...pageErasureRecovery);
    pages.push(page);
  }
  try {
    for (const raw of entries) await readPage(raw);
    if (appearanceRenderChecks.length) {
      // A changed content stream can still paint exactly the same page.
      // Compare the displayed paper before relying on the replacement PDF.
      let unchanged;
      try {
        const {unchangedCompanionPages}=await import('./margin-paper-match.js');
        const reference=foldedAppearancePdf ? await foldedAppearancePdf.save() : appearanceBytes;
        unchanged=await unchangedCompanionPages(reference,appearanceRenderChecks);
      } catch {
        // Structural checks still apply when a PDF cannot be rendered.
      }
      if (unchanged?.size) {
        const failures=[...unchanged].map(page=>objectFailure(page,'FreeNotes 手写 PDF',
          '提供的 PDF 对应页渲染后与原底图相同，请选择包含该页对象外观的导出 PDF'));
        throw Object.assign(failures[0],{objectIssues:failures.map(error=>error.objectIssue)});
      }
    }
    if (appearancePages.length) {
      const replacements=new Map(appearancePages.map(entry=>[entry.page-1,entry]));
      const checkPaperOrder=createCompanionPaperOrderCheck(appearancePdf,pages.length,index=>
        originalAppearancePapers.get(index)??pages[index]);
      const unresolvedOrder=[];
      for (const index of pages.keys()) {
        try {
          // Retained pages can still receive links from the supplied PDF.
          const result=await checkPaperOrder(index);
          const entry=replacements.get(index);
          if (entry) entry.backgroundOrderCheck=result;
          if (result!=='unique-background-match') unresolvedOrder.push(index);
        } catch (error) {
          throw objectFailure(index+1,'FreeNotes 手写 PDF',error.message);
        }
      }
      const originalPapers=new Map(pages.flatMap((page,index)=>{
        const paper=(originalAppearancePapers.get(index)??page).paper;
        return paper?.originalBytes ? [[index+1,paper]] : [];
      }));
      let textMatcher;
      if (appearanceBytes && unresolvedOrder.length) {
        try {
          const {createCompanionTextMatcher}=await import('./margin-paper-match.js');
          textMatcher=createCompanionTextMatcher(appearanceBytes);
        } catch {
          // Text extraction is optional evidence for page identity.
        }
      }
      if (textMatcher && originalPapers.size) {
        let matches;
        try {
          matches=await textMatcher.matchPaper(originalPapers);
        } catch {
          // Without extractable text the structural check remains the available evidence.
        }
        for (const index of unresolvedOrder) {
          const match=matches?.[index];
          if (!match) continue;
          if (match.page!==index+1) {
            const error=objectFailure(index+1,'FreeNotes 手写 PDF',
              '提供的 PDF 对应页正文与原笔记第 '+match.page+' 页相同，请核对页序');
            Object.assign(error.objectIssue,{matchedSourcePage:match.page,pageIdentityMethod:'unique-normalized-pdf-text'});
            throw error;
          }
          const entry=replacements.get(index);
          if (entry && match.confirmedRows>=2) entry.backgroundOrderCheck='unique-text-and-baseline-match';
        }
      }
      if (textMatcher) {
        let matches;
        try {
          const sourcePages=pages.map((page,index)=>appearanceSourceAnnotations.get(index+1)??page.annotations);
          matches=await textMatcher.matchObjects(sourcePages);
        } catch {
          // Some companion exports rasterize the text or omit its character mapping.
        }
        for (const index of unresolvedOrder) {
          const match=matches?.[index];
          if (!match) continue;
          if (match.page!==index+1) {
            const error=objectFailure(index+1,'FreeNotes 手写 PDF',
              '提供的 PDF 对应页包含原笔记第 '+match.page+' 页的文字，请核对页序');
            Object.assign(error.objectIssue,{matchedSourcePage:match.page,
              pageIdentityMethod:match.method??'unique-note-text-objects',matchedTextObjects:match.objects});
            throw error;
          }
          const entry=replacements.get(index);
          if (entry && entry.backgroundOrderCheck!=='unique-text-and-baseline-match') {
            entry.backgroundOrderCheck=match.method??'unique-note-text-objects';
            entry.matchedTextObjects=match.objects;
          }
        }
      }
      const visualPages=unresolvedOrder.filter(index=>replacements.has(index) &&
        !['unique-text-and-baseline-match','unique-note-text-objects'].includes(replacements.get(index).backgroundOrderCheck));
      if (appearanceBytes && visualPages.length && visualPages.length*pages.length<=1200) {
        const {assertCompanionVisualAgreement,matchCompanionVisualPages}=await import('./margin-paper-match.js');
        let matches;
        try {
          const sourcePages=pages.map((page,index)=>({size:page.size,
            annotations:appearanceSourceAnnotations.get(index+1)??page.annotations}));
          matches=await matchCompanionVisualPages(sourcePages,appearanceBytes,visualPages);
        } catch {
          // A rendering failure leaves page identity unresolved.
        }
        for (const [index,match] of matches??[]) {
          assertCompanionVisualAgreement(index,match,'FreeNotes 手写 PDF');
          const inkEvidence=match.hits===undefined ? {} : {matchedInkObjects:match.hits};
          if (match.page!==index+1) {
            const object=match.hits===undefined ? '图片' : '笔迹';
            const error=objectFailure(index+1,'FreeNotes 手写 PDF',
              '提供的 PDF 对应页包含原笔记第 '+match.page+' 页的'+object+'，请核对页序');
            Object.assign(error.objectIssue,{matchedSourcePage:match.page,pageIdentityMethod:match.method,...inkEvidence});
            throw error;
          }
          Object.assign(replacements.get(index),{backgroundOrderCheck:match.method,...inkEvidence});
        }
      }
    }
  } catch (error) {
    const issues = [...appearancePages.flatMap(page => page.objects), ...appearanceIssues];
    if (issues.length) error.objectIssues = [...issues,...(error.objectIssues??(error.objectIssue ? [error.objectIssue] : []))];
    if (issues.length || error.objectIssue?.type === 'FreeNotes 手写 PDF') error.pageCount = entries.length;
    throw error;
  }
  if (appearanceIssues.length) {
    const {page,type,reason} = appearanceIssues[0];
    const failure = objectFailure(page,type,reason);
    failure.objectIssue={...failure.objectIssue,...appearanceIssues[0]};
    failure.message += '。错误页码 '+[...new Set(appearanceIssues.map(issue=>issue.page))].join('、')+'；请在自由笔记中将当前笔记导出为包含手写的 PDF，添加到当前文件行的手写 PDF 栏后重试。';
    failure.objectIssues = appearanceIssues;
    failure.pageCount = entries.length;
    throw failure;
  }
  if (appearancePages.length) {
    const pdf=foldedAppearancePdf ?? appearancePdf;
    const originalBytes=preserveAllPdfPages && !foldedAppearancePdf ? appearanceBytes : undefined;
    pages.forEach((page,index)=>{
      if (page.paper?.pdf === appearancePdf) {
        page.paper.pdf=pdf;
        if (originalBytes) page.paper.originalBytes=originalBytes;
      } else page.linkSource={pdf,index};
    });
  }
  const candidate=pages[0].paper?.originalBytes;
  const originalPdf=candidate && pages.every(page=>page.paper?.originalBytes===candidate)
    ? candidate : null;
  const model=documentModel(name,pages,originalPdf);
  const audio = new Map([...files].filter(([path, bytes]) =>
    path.startsWith(root+'Records/') && bytes.length && /[.](m4a|wav|caf|mp3|aac)$/i.test(path)));
  model.recordings = [];
  try {
    for (const raw of new Wire(files.get(root+'Records/record.dat')).all(1)) {
      const record = new Wire(raw);
      const id = record.text(1), extension = record.text(7).toLowerCase();
      if (!/^[a-f0-9-]{36}$/i.test(id) || !/^[a-z0-9]+$/.test(extension)) continue;
      const source = root+'Records/'+id+'.'+extension;
      if (!audio.has(source)) continue;
      const date = record.sub(3);
      model.recordings.push({name:id+'.'+extension,title:record.text(2),bytes:audio.get(source),
        recordedAt:date.num(1)*1000+date.num(2)/1e6,duration:record.sub(4).num(2)});
      audio.delete(source);
    }
  } catch {
    // Keep audio whose metadata comes from an unrecognized archive revision.
  }
  for (const [path, bytes] of audio) model.recordings.push({name:path.split('/').at(-1),bytes});
  if (reuseRecordingFiles) {
    model.freeNotesRecordingFiles=new Map([...files].flatMap(([path,bytes])=>{
      if (!path.startsWith(root)) return [];
      const relative=path.slice(root.length);
      const recordingPath=relative.startsWith('Records/') || relative.startsWith('RecordExtensions/');
      return recordingPath && !relative.endsWith('/') ? [[relative,bytes]] : [];
    }));
  }
  readEmbeddedFiles(model,files,root,'自由笔记');
  model.warnings = [...warnings];
  if (erasureRecovery.length) {
    const maskedStrokeCount=erasureRecovery.length;
    const erasedFragmentCount=erasureRecovery.reduce((count,item)=>count+Math.max(0,item.remainingFragments-1),0);
    const fullyErasedStrokeCount=erasureRecovery.filter(item=>item.remainingFragments===0).length;
    model.erasureRecovery={maskedStrokes:maskedStrokeCount,additionalFragments:erasedFragmentCount,
      fullyErasedStrokes:fullyErasedStrokeCount,objects:erasureRecovery};
    const remainingFragments=erasureRecovery.reduce((count,item)=>count+item.remainingFragments,0);
    model.warnings.push('FreeNotes 局部擦除：'+maskedStrokeCount+' 条源笔迹裁切后保留 '+remainingFragments+
      ' 个笔迹段，'+fullyErasedStrokeCount+' 条完全擦除。边缘为几何近似，未完成客户端视觉对照');
  }
  if (appearancePages.length) {
    model.appearancePages=appearancePages;
    model.appearanceSourceAnnotations=appearanceSourceAnnotations;
    if (preserveAllPdfPages) model.warnings.push('已使用提供的 FreeNotes 手写 PDF 保留整本页面外观，页内对象不可单独编辑。请核对 PDF 与原笔记的页序和内容');
    const isMask=issue=>issue.type==='FreeNotes 笔迹' && issue.status==='appearance-unsupported';
    const maskedPages=appearancePages.filter(page=>page.objects.some(isMask));
    const unresolvedPages=appearancePages.filter(page=>page.objects.some(issue=>!isMask(issue) && !issue.alreadyCounted));
    const glyphPages=appearancePages.filter(page=>page.objects.some(issue=>issue.type==='FreeNotes 文本' && issue.alreadyCounted && !issue.detail));
    const layoutPages=appearancePages.filter(page=>page.objects.some(issue=>
      ['text-layout','text-background','text-line-height','text-page-origin','font-unverified'].includes(issue.detail)));
    const highlightPages=appearancePages.filter(page=>page.objects.some(issue=>issue.detail==='character-highlight'));
    const markerPages=appearancePages.filter(page=>page.objects.some(issue=>issue.type==='FreeNotes 荧光笔'));
    const tapePages=appearancePages.filter(page=>page.objects.some(issue=>issue.type==='FreeNotes 印花胶带'));
    const imagePages=appearancePages.filter(page=>page.objects.some(issue=>issue.detail==='image-page-origin'));
    if (maskedPages.length) model.warnings.push('第 '+maskedPages.map(item=>item.page).join('、')+' 页的局部擦除笔迹使用配套 PDF 保留外观，未验证 PDF 是否包含擦除后的笔迹');
    if (unresolvedPages.length) model.warnings.push('第 '+unresolvedPages.map(item=>item.page).join('、')+' 页有无法解析的对象，已使用配套 PDF，未验证 PDF 是否包含这些对象');
    if (glyphPages.length) model.warnings.push('第 '+glyphPages.map(item=>item.page).join('、')+' 页的旧版字形使用配套 PDF 保留外观，无法单独编辑');
    const fontPages=appearancePages.filter(page=>page.objects.some(issue=>issue.detail==='font-unverified'));
    if (fontPages.length) model.warnings.push('第 '+fontPages.map(item=>item.page).join('、')+' 页含未验证的自由笔记字体，已用配套 PDF 保留外观，文字不可作为 Notability 原生对象编辑');
    if (layoutPages.length) model.warnings.push('第 '+layoutPages.map(item=>item.page).join('、')+' 页的文字使用配套 PDF 保留原字体及排版，无法单独编辑');
    if (markerPages.length) model.warnings.push('第 '+markerPages.map(item=>item.page).join('、')+' 页使用配套 PDF 保留荧光笔叠色及笔尖外观');
    if (tapePages.length) model.warnings.push('第 '+tapePages.map(item=>item.page).join('、')+' 页的胶带使用配套 PDF 保留印花及遮盖外观，无法单独编辑');
    if (imagePages.length) model.warnings.push('第 '+imagePages.map(item=>item.page).join('、')+' 页的页首图片使用配套 PDF 保留外观，无法单独编辑');
    if (highlightPages.length) model.warnings.push('第 '+highlightPages.map(item=>item.page).join('、')+' 页使用配套 PDF 保留字符高亮及排版，无法单独编辑，尚未逐项核对外观');
  }
  if (tapeCount && !reuseTapeStyle) model.warnings.push(tapeCount+' 条自由笔记胶带无法点击揭开');
  if (!reuseTapeStyle && pages.some(page=>page.annotations.some(item=>item.brush==='tape' && item.texture))) {
    model.warnings.push('未恢复印花的自由笔记胶带按纯色显示');
  }
  return model;
}

function writeRecordings(model,enabled,include,warnings) {
  if (enabled && model.sourceFormat==='freenotes' && model.freeNotesRecordingFiles?.size) {
    for (const [path,bytes] of model.freeNotesRecordingFiles) include(path,bytes);
    const recordingEncoding=model.recordings.map((audio,index)=>({object:index+1,page:null,
      sourceObjectId:audio.sourceId??null,status:'exported',targetFile:audio.name,
      durationSeconds:audio.duration??null,timingPreserved:null,pageAssociationPreserved:null,
      nativeRecordingFilesReused:true}));
    const hasRecordingData=[...model.freeNotesRecordingFiles.values()].some(bytes=>bytes.length>0);
    if (hasRecordingData) warnings.push(recordingEncoding.length
      ? '已保留自由笔记原生录音文件、索引及扩展数据，客户端播放、笔迹同步和页面关联尚未实测'
      : '录音归档数据已保留，未识别出可迁移的音频，客户端播放尚未实测');
    return {nativeRecordings:recordingEncoding.length,recordingEncoding};
  }
  const rows=[], recordingEncoding=[];
  const pages=new Set(model.pageOrder);
  for(const [index,audio] of (model.recordings??[]).entries()) {
    const {recordedAt,duration,bytes,page}=audio;
    const trace={object:index+1,page:page??null,sourceObjectId:audio.sourceId??null,status:'omitted',targetFile:null};
    recordingEncoding.push(trace);
    if(!enabled) trace.reason='未启用录音迁移';
    else if(page!=null && !pages.has(page)) trace.reason='录音关联页不在导出范围内';
    else if(!bytes?.length) trace.reason='录音资源缺失或为空';
    else if(!/[.]m4a$/i.test(audio.name)) trace.reason='自由笔记只能迁移 M4A 录音';
    else if(!Number.isFinite(duration) || duration<=0 || !(recordedAt>0 && recordedAt<=8.64e15)) trace.reason='录音时长或创建时间无效';
    else {
      const id=uuid(),targetFile=id+'.m4a';
      const timestamp=join([f(1,Math.floor(recordedAt/1000)),f(2,Math.floor((recordedAt%1000)*1e6))]);
      // Native Records/record.dat stores a creation timestamp and a timed segment.
      rows.push(f(1,join([f(1,id),f(2,audio.title||'录音 '+(index+1)),f(3,timestamp),
        f(4,join([f(1,timestamp),real(2,duration)])),f(6,0),f(7,'m4a')])));
      include('Records/'+targetFile,bytes);
      Object.assign(trace,{status:'exported',targetFile,durationSeconds:duration,recordedAt,timingPreserved:false,
        pageAssociationPreserved:page==null?null:false});
    }
  }
  include('Records/record.dat',join(rows));
  if(rows.length) warnings.push(rows.length+' 段录音写入自由笔记，未迁移页面关联、笔迹同步和转写，客户端播放待验证');
  return {nativeRecordings:rows.length,...(recordingEncoding.length?{recordingEncoding}:{})};
}

function notabilityPdfInkBounds(item, bounds) {
  const plainStroke=item.kind==='stroke' && item.line==='solid' && !item.tapePattern && !item.tapeRect && !item.parallelSpacing;
  const straightShape=item.kind==='shape' && item.shapeType==='line' && item.points?.length===2 &&
    !item.fillOpacity && !item.closed && !item.path;
  if (!bounds || (!plainStroke && !straightShape) || item.shadow) return [bounds];
  const [ink]=displayPaths(item);
  const {points,width}=ink;
  const factor=ink.widthFactors?.reduce((peak,value)=>Math.max(peak,value),1)??1;
  // The PDF paints these paths as line segments and caps. Keep padding for
  // both recorded widths and vector coordinate rounding.
  const pad=(ink.originalPdfInkWidths?.reduce((peak,value)=>Math.max(peak,value),width*factor)??width*factor)+.002;
  if (points.length===2) {
    const [[x,y],[endX,endY]]=points;
    const dx=endX-x,dy=endY-y;
    const count=Math.max(1,Math.min(16,Math.ceil(Math.min(Math.abs(dx),Math.abs(dy))/Math.max(2*pad,4))));
    return Array.from({length:count},(_,i)=>paintBounds({kind:'stroke',width:pad,
      points:[i===0 ? points[0] : [x+dx*i/count,y+dy*i/count],
        i===count-1 ? points[1] : [x+dx*(i+1)/count,y+dy*(i+1)/count]],
    }));
  }
  const boxes=[];
  const span=Math.max(1,Math.ceil((points.length-1)/16));
  for (let start=0;start<points.length;start+=span) {
    boxes.push(paintBounds({kind:'stroke',width:pad,points:points.slice(start,start+span+1)}));
  }
  return boxes;
}

export async function exportFreeNotes(model, {vectorShapes=false,nativeTape=false,includeRecordings=false,editableText=true} = {}) {
  // The 2.0-unit standard pen sample was visible at 119% on macOS, and
  // whole-stroke erasure persisted after reopening the sample.
  const standardInkFloor=model.sourceFormat==='note' ? 2 : 2.1;
  // A native FreeNotes marker rounds the flat ends of a translucent Notability line.
  const flatMarkerLine = item => model.sourceFormat==='note' && item.kind==='shape' &&
    item.shapeType==='line' && item.opacity<.99 && !item.fillOpacity;
  // Repeated marker passes cannot preserve the source fill and outline alpha.
  const translucentShape = item => model.sourceFormat==='note' && item.kind==='shape' &&
    item.fillOpacity>0 && (item.fillOpacity<1 || (item.width>0 && item.opacity>0 && item.opacity<1));
  // Use native template pages for the known legacy grid, with an independent
  // vector paper asset. Keep the PDF-backed route for general input documents.
  const firstPage = model.pages[0];
  const customGrid = model.pages.every(page => page.paperTemplate === 'notability-legacy-grid' && !page.paper &&
    !page.annotations.some(item=>item.airbrush || flatMarkerLine(item) || translucentShape(item)) &&
    page.paperBackgroundColor === firstPage.paperBackgroundColor &&
    page.paperBackgroundOpacity === firstPage.paperBackgroundOpacity &&
    page.size.every((value,i) => value === firstPage.size[i]));
  const doc=uuid(), asset=uuid(), ref=uuid(), root=doc+'.frnote/';
  const seconds=Math.floor(Date.now()/1000), now=f(1,seconds), width=customGrid ? model.pages[0].size[0] : 791;
  const pages=[], rows=[], ids=[], mapping=[], bands=new Map(), files=[];
  const include = (name, data) => files.push([root+name, data]);
  const background = model.pages.map(page => ({...page, annotations:[]}));
  const preparedBackgroundPages = new Set();
  const imageAssets = new Map();
  const templateName = 'Notability 方格纸';
  const gridTemplate = customGrid ? join([f(2,2),f(5,join([f(2,1),f(4,ref),f(5,asset),f(7,templateName),f(8,0xffffffff)]))]) : empty;
  let offset=0, nativeStrokes=0, nativeText=0, nativeImages=0, flattenedForOrder=0;
  let liftedMarkers=0, splitStrokes=0, outlineShapes=0, inkFillShapes=0, imageShapes=0, flattenedShapes=0, mappedBrushes=0;
  let nativeShapes=0, nativeTapes=0, reusedTapeStyles=0, adjustedStrokes = 0, calibratedMarginStrokes = 0, flattenedObjects = 0;
  const widthChanges=[], brushChanges=[], objectEncoding=[];
  const pdfInkWidths=writePdfInkWidths(include);
  const pathPlans=new Map();
  const embeddedFileEncoding=writeEmbeddedFiles(model,include);
  const isUnderlay = item =>
    (item.kind === 'stroke' && (item.blend || item.opacity < 0.99)) ||
    (item.kind === 'shape' && (item.fillOpacity || item.opacity) < 0.99);
  for (const [i, physical] of model.pageOrder.entries()) {
    const page = model.pages[physical-1], id = uuid();
    // The PDF renderer copies this source page for every occurrence in pageOrder.
    const prepareBackground = !preparedBackgroundPages.has(physical);
    preparedBackgroundPages.add(physical);
    const fullPageText=model.sourceFormat==='freenotes' ? page.annotations.find(item=>item.freeNotesFullPageText) : undefined;
    const scale=page.annotations.find(item=>item.freeNotesMaskedInk)?.freeNotesInkScale ?? fullPageText?.freeNotesTextScale ?? width/page.size[0];
    const pageWidth=page.size[0]*scale, height=page.size[1]*scale;
    if (height>100000 || offset+height>1e8) throw Error('自由笔记页面比例超出限制');
    const index=i ? f(3,i) : empty;
    let layerRef=empty;
    const entries = [];
    const fullPageEntries = [];
    let strokeCount = 0, boxCount = 0;
    let sourceItem, trace;
    function addNative(kind, serialize) {
      const targetObjectId=uuid();
      const isInk=['stroke','shape','tape'].includes(kind);
      entries.push(f(isInk?3:4,serialize(targetObjectId)));
      trace.method='native-layer';
      trace.targetObjects.push({page:i+1,targetObjectId,kind});
      if (kind==='stroke') nativeStrokes++;
      if (kind==='shape') nativeShapes++;
      if (kind==='tape') nativeTapes++;
      if (kind==='text') nativeText++;
      if (kind==='image') nativeImages++;
    }
    const objectIndex=new Map(page.annotations.map((item,index)=>[item,index+1]));
    function prepareStroke(ink, nativeGeometry=false) {
      let gridAdjusted=false, penAdjusted=false;
      // FreeNotes 4.1 renders marker diameters 7.77 and 15.53 at about
      // 11.6 and 27 page units. Invert that response for open marker lines.
      const marker = ink.blend || (ink.shapeType === 'line' && ink.opacity < 0.99);
      const pen = !marker && ink.opacity >= 0.99;
      if (customGrid && (marker || pen)) {
        const encoded = diameter => diameter <= 0 ? 0 : Math.min(diameter * 4, 2 + diameter / 2);
        const width = encoded(ink.width);
        if (width > 0) {
        const widthFactors = ink.widthFactors?.map(factor => factor<=0?0:encoded(ink.width * factor) / width);
          // In FreeNotes 4.1 tool 4 tints intersecting handwriting even when
          // stored first. Use the same translucent ink as snapped highlights.
          ink = {...ink,width,widthFactors,blend:ink.blend && ink.opacity >= 0.99};
          gridAdjusted=true;
        }
      }
      // FreeNotes 4.1 pen swatches: 2.5, 2.85 and 3.5 canvas units
      // render near 1, 1.7 and 3. Below 2 the samples can disappear.
      const marginPen=model.sourceFormat==='marginpkg' && pen && !ink.brush;
      // Tool 5 renders fine writing faintly. Use tool 1 for opaque Goodnotes
      // ink, including variable strokes that cross the fine-pen threshold.
      // 2.26 stored units give a visible floor of about 0.52 canvas units.
      const reuseFreeNotesWidth=!customGrid && ink.freeNotesStandardWidth===true && hasFreeNotesStandardWidth(ink);
      if (reuseFreeNotesWidth) ink={...ink,brush:undefined};
      const goodPen=!reuseFreeNotesWidth && ['goodnotes','starnote','onenote'].includes(model.sourceFormat) && !ink.freeTape && !customGrid && pen && (!ink.brush || ink.brush==='fine-pen');
      if (goodPen && ink.brush) ink={...ink,brush:undefined};
      // Leave tips on otherwise visible strokes and retain native FreeNotes widths.
      const entirelyThinStandardInk = !reuseFreeNotesWidth && Boolean(model.sourceFormat) && model.sourceFormat !== 'freenotes' &&
        !customGrid && pen && !ink.brush && !ink.freeTape && ink.kind === 'stroke' && ink.width * scale < standardInkFloor;
      // Keep the PDF visibility compensation for wholly thin standard ink.
      // On a visible stroke the low-width samples may be intentional tips.
      const minimum=goodPen ? 2.26 : marginPen ? 2.3 : entirelyThinStandardInk
        ? (model.extractedPdf ? REFERENCE_PEN_DIAMETER : standardInkFloor) : model.sourceFormat==='freenotes' || reuseFreeNotesWidth ? 0 : 0.01;
      const peak=ink.width*scale;
      const floorTransition=2*(minimum-2);
      const thinPressure=goodPen && ['goodnotes','starnote'].includes(model.sourceFormat) &&
        Boolean(ink.widthFactors?.some(factor=>factor>0 && factor<1 && peak*factor<floorTransition));
      const preservePressureWidths=thinPressure;
      // Snapped OneNote polygons carry their width in the geometry record.
      // The freehand point-width compensation would also thicken that record.
      if(!nativeGeometry && (marginPen || goodPen)) {
        const transition=Math.min(peak,floorTransition);
        // The old clamp made distinct positive samples below 0.52 identical.
        // Use the observed 2.1 standard-ink floor for their lower endpoint.
        const encode=diameter=>{
          if (diameter<=0) return 0;
          if (thinPressure && diameter<transition) return 2.1+(minimum-2.1)*diameter/transition;
          return Math.max(minimum,diameter,2+diameter/2);
        };
        const encoded=encode(peak);
        const factors=ink.widthFactors?.map(f=>f<=0?0:encode(peak*f)/encoded);
        penAdjusted=encoded!==peak || Boolean(factors?.some((f,i)=>Math.abs(f-ink.widthFactors[i])>1e-9));
        ink={...ink,width:encoded/scale,widthFactors:factors};
      }
      // A 21-unit tape swatch spans 38 canvas units in FreeNotes 4.1.
      // Invert the broad-stroke response, leaving narrow rectangle rows alone.
      if(ink.freeTape) {
        const diameter=d=>Math.min(d,d/2+2/scale);
        const width=diameter(ink.width);
        ink={...ink,width,widthFactors:ink.widthFactors?.map(f=>diameter(ink.width*f)/width)};
      }
      const encoded=ink;
      return {ink,encoded,peakDiameter:Math.max(minimum/scale,encoded.width),
        minimum,entirelyThinStandardInk,gridAdjusted,penAdjusted,goodPen,marginPen,preservePressureWidths,thinPressure};
    }
    function addStroke(candidate) {
      const original=candidate.points===sourceItem.points ? sourceItem : candidate;
      const nativeGeometry=candidate.oneNoteNativePolygon || candidate.notabilityNativeGeometry;
      // Resolve snapped geometry before compensating freehand widths.
      const snap=(nativeGeometry ? freeSnap(candidate,scale) : undefined) ??
        resaveFreeCurve(candidate,scale) ??
        (model.sourceFormat==='starnote' || candidate.goodnotesStraight || candidate.freeNotesPolygon ||
          candidate.freeNotesStraightGeometry ? freeSnap(candidate,scale) : undefined);
      const {ink:preparedInk,encoded,minimum,entirelyThinStandardInk,gridAdjusted,penAdjusted,goodPen,marginPen,
        preservePressureWidths,thinPressure}=prepareStroke(candidate,!!snap);
      let ink=preparedInk;
      if (gridAdjusted) adjustedStrokes++;
      if (penAdjusted && goodPen) adjustedStrokes++;
      else if (penAdjusted && marginPen) calibratedMarginStrokes++;
      if (model.sourceFormat==='onenote' && ink.blend && ink.width!==original.width) adjustedStrokes++;
      if (ink.brush) mappedBrushes++;
      const tool=freeInkTool(ink);
      const from=sourceItem.tapePattern ? 'tape' : sourceItem.brush ??
        (model.sourceFormat==='starnote' ? starBrushNames[sourceItem.sourceType] : undefined) ??
        (sourceItem.goodnotesBrushCode ? 'brush-'+sourceItem.goodnotesBrushCode : undefined);
      const to=freeBrushNames[tool];
      const toolChanged=from!==to && !(from==='ballpoint' && tool===1);
      const foreignAppearance=model.sourceFormat!=='freenotes' && (tool===2 || tool===3);
      const knownMismatch=from==='tape' ? !ink.freeNotesTapeStyle : toolChanged || foreignAppearance;
      if (from) brushChanges.push({page:i+1,sourcePage:physical,object:trace.modelObject,sourceObjectId:sourceItem.sourceId,
        from,to,targetBrushCode:tool,knownMismatch,
        ...(from==='tape' ? {texturePreserved:ink.freeNotesTapeStyle ? null : false,
          revealInteractionPreserved:ink.freeNotesTapeStyle ? null : false} : {})});
      const previousWidthChanges=widthChanges.length;
      const pressureFloor=2.1/scale;
      recordInkChange(widthChanges,i+1,objectIndex.get(sourceItem),original,encoded,
        thinPressure?0:minimum/scale);
      const targetKind=snap?'shape':tool===4?'tape':'stroke';
      const compareResampledStroke=sourceItem.kind==='stroke' && sourceItem.line==='solid';
      const keepOriginalWidths=targetKind==='stroke' && tool===1 && compareResampledStroke &&
        ink.points===original.points && !original.displayWidth;
      if (keepOriginalWidths) {
        const widths=original.originalPdfInkWidths ??
          (widthChanges.length>previousWidthChanges ? widthChanges.at(-1).before : undefined);
        if (widths?.length===ink.points.length) ink={...ink,originalPdfInkWidths:widths};
      }
      // Report width changes at source points before inserting interpolated corner samples.
      if(ink.goodnotesStraight || (!snap && model.sourceFormat==='onenote' && ink.points.length<=16) || (!snap && model.sourceFormat==='starnote' && ink.sourceType===40)) ink=preserveStarCorners(ink,scale);
      if (ink.freeNotesTapeStyle) reusedTapeStyles++;
      const compareDashSegment=sourceItem.kind==='stroke' && ['dashed','dotted'].includes(sourceItem.line);
      addNative(targetKind,key=>{
        let widthHistory;
        const keepPdfPaint=keepOriginalWidths && ink.points===original.points;
        if (keepOriginalWidths && ink.originalPdfInkWidths?.length===ink.points.length) {
          widthHistory={original:ink.originalPdfInkWidths,sampled:[]};
        }
        const record=freeStrokeObject(ink,scale,id,now,entries.length,
          minimum,preservePressureWidths,snap,key,targetKind==='stroke' &&
            (compareResampledStroke || compareDashSegment || sourceItem.kind==='shape' || sourceItem.tapePattern) ? pathPlans : undefined,
          compareResampledStroke && !sourceItem.tapePattern ? sourceItem.points.length : undefined,widthHistory);
        if (tool===2 && targetKind==='stroke' && (markerCandidate(sourceItem) ||
            sourceItem.starMarkerScale===scale && model.sourceFormat==='freenotes')) {
          pdfInkWidths.add(key,{scale,record:crc32(record),markerCalibration:'starnote'});
        }
        const roundStroke=keepPdfPaint && original.pdfRoundStroke===true;
        const buttStroke=keepPdfPaint && original.pdfButtStroke===true;
        if (widthHistory || roundStroke || buttStroke) pdfInkWidths.add(key,{scale,record:crc32(record),
          ...(widthHistory ? {widths:widthHistory.sampled} : {}),...(roundStroke ? {roundStroke:true} : {}),
          ...(buttStroke ? {buttStroke:true} : {})});
        return record;
      });
      trace.targetObjects.at(-1).brushCode=tool;
      if (ink.freeNotesTapeStyle) trace.targetObjects.at(-1).nativeTapeStyleReused=true;
      if (from) brushChanges.at(-1).targetObjectId=trace.targetObjects.at(-1).targetObjectId;
      if (widthChanges.length>previousWidthChanges) {
        const change=widthChanges.at(-1);
        if (thinPressure) {
          change.minimum=pressureFloor;
          change.calibration={
            sourceFormat:model.sourceFormat,targetFormat:'freenotes',targetBrush:'standard-ink',
            canvasUnitsPerPoint:scale,minimumCanvasWidth:2.1,
            pressureWidthMapping:'monotonic-display-floor',
            evidence:'macos-freenotes-target-width-calibration-extrapolated-across-source-formats',
          };
        }
        // For these tools the input threshold is where the renderer's inverse
        // response meets the encoded floor, not the encoded floor itself.
        const minimumInputWidth=penAdjusted ? 2*(minimum-2)/scale : change.minimum;
        if (penAdjusted) change.minimumInputWidth=minimumInputWidth;
        change.minimumAppliedPoints=change.after.reduce((count,width,index)=>count+Number(
          change.before[index]>0 && change.before[index]<minimumInputWidth-1e-8 && Math.abs(width-change.minimum)<1e-8
        ),0);
        if (change.minimumAppliedPoints>0) {
          const firstPositive=change.before.find(width=>width>0);
          if (change.before.some(width=>width>0 && Math.abs(width-firstPositive)>1e-8) &&
              change.after.every(width=>width===0 || Math.abs(width-change.minimum)<1e-8)) {
            change.pressureVariationFlattenedByMinimum=true;
          }
        }
        if (thinPressure) {
          // The visibility ramp can lift a sample above the floor without clamping it to the floor.
          const transition=Math.min(candidate.width*scale,2*(minimum-2));
          change.visibilityAdjustedSamples=candidate.points.flatMap((_,index)=>{
            const width=candidate.width*(candidate.widthFactors?.[index]??1)*scale;
            return width>0 && width<=transition && change.after[index]>change.before[index]+1e-8 ? [index+1] : [];
          });
        }
        change.rendererCompensation=gridAdjusted || penAdjusted || Boolean(ink.freeTape) ||
          candidate.width!==original.width || candidate.widthFactors!==original.widthFactors;
        change.sourcePage=physical;
        change.sourceKind=sourceItem.kind;
        if (sourceItem.sourceId) change.sourceObjectId=sourceItem.sourceId;
        change.targetObjectId=trace.targetObjects.at(-1).targetObjectId;
        if (!thinPressure && entirelyThinStandardInk && !model.extractedPdf &&
            minimum===standardInkFloor) {
          change.calibration={
            sourceFormat:model.sourceFormat,targetFormat:'freenotes',targetBrush:'standard-ink',
            canvasUnitsPerPoint:scale,minimumCanvasWidth:minimum,
            evidence:model.sourceFormat==='note'
              ? 'macos-freenotes-sample-visible-and-whole-stroke-erase'
              : 'macos-freenotes-target-width-calibration-extrapolated-across-source-formats',
          };
        }
      }
      strokeCount++;
    }
    const markerCandidate=item=>model.sourceFormat==='starnote' && !customGrid &&
      starUnderlayMarker(item) && item.line==='solid' && !item.airbrush;
    function strokeCandidates(item) {
      if (model.sourceFormat==='starnote' && item.tapePattern) {
        if (!nativeTape) return tapePaths(item);
        const body=item.tapeRect?tapePaths({...item,tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'})[0]:item;
        return [{...body,freeTape:true,tapePattern:item.tapePattern}];
      }
      if (model.sourceFormat==='starnote' && (item.highlighter || markerCandidate(item))) {
        const encode=diameter=>diameter>0 ? (2+diameter*scale/2)/scale : 0;
        const width=encode(item.width);
        // A snapped marker can have a sampled flat cap. Preserve its full path.
        return [{...item,width,widthFactors:item.widthFactors?.map(factor=>encode(item.width*factor)/width),
          highlighter:true,blend:true,starGeometry:undefined}];
      }
      if (model.sourceFormat==='onenote' && item.blend && item.highlighter && !item.behindContent) {
        // Invert the marker response in canvas units, including thin arrowheads.
        // Keep tool 4 and avoid making the entire stroke a translucent pen.
        const encode=d=>d>0 ? (2+d*scale/2)/scale : 0;
        const width=encode(item.width);
        return [{...item,width,widthFactors:item.widthFactors?.map(f=>encode(item.width*f)/width)}];
      }
      if (item.behindContent || (model.extractedPdf && item.opacity<.99)) {
        // FreeNotes highlighter paints over text regardless of archive order.
        // A translucent pen follows object order and paints about twice its
        // stored diameter, minus roughly four canvas units.
        const encoded=diameter=>Math.min(diameter,(diameter+4/scale)/2);
        const width=encoded(item.width);
        const widthFactors=item.widthFactors?.map(factor=>factor<=0?0:encoded(item.width*factor)/width);
        return [{...item,width,widthFactors,blend:false}];
      }
      if (model.sourceFormat==='hinote' && !item.brush && item.opacity<.99) {
        // Tool 2 paints 1.5 times the encoded width (see displayPaths).
        return [{...item,width:item.width/1.5}];
      }
      return [item];
    }
    const underlay = customGrid ? isUnderlay : item => item.behindContent === true;
    const annotations = [...page.annotations.filter(underlay), ...page.annotations.filter(item => !underlay(item))];
    const sourceTextFrames=paintBoundsIndex(page.size);
    if (model.sourceFormat==='starnote' && editableText) {
      for (const item of annotations) {
        if (item.kind==='text' && item.text) sourceTextFrames.add([paintBounds({...item,glyphBounds:undefined})]);
      }
    }
    function starCaption(item) {
      const [left,top,right,bottom]=item.rect;
      return {...item,wrappingWidth:right-left+(item.sourceType===45 ? 0 : item.fontSize*(item.sourceGroup ? .36 : .75)),
        minFreeNotesHeight:item.sourceGroup ? bottom-top+item.fontSize*.65 : item.fontSize*1.5};
    }
    const planned = annotations.map(item => {
      const dimensions = item.kind === 'image' ? imageSize(item.bytes) : null;
      // Native FreeNotes highlighter can paint over content regardless of archive order.
      const underlayInk = (model.sourceFormat==='starnote' || model.sourceFormat==='goodnotes') &&
        item.kind==='stroke' && item.behindContent;
      const translucentStarInk = model.sourceFormat==='starnote' && item.kind==='stroke' &&
        item.opacity<.99 && !item.highlighter && !item.blend && !item.brush && !item.tapePattern && !markerCandidate(item);
      const recognitionGlyph = model.sourceFormat==='starnote' && item.kind==='text' && item.sourceType===48 &&
        Array.from(item.text??'').length===1;
      const starTextAppearance = model.sourceFormat==='starnote' && item.kind==='text' && (!editableText || item.starFixedText);
      const caption = model.sourceFormat==='starnote' && item.kind==='text' && item.text && starCaption(item);
      let captionOverlaps=false;
      if (caption && !starTextAppearance && !recognitionGlyph && !item.rotation && !item.backgroundColor &&
          (!item.align || item.align==='left') && !/[\r\n]/.test(item.text) && !item.lineHeight) {
        const [left,top,right,bottom]=item.rect;
        const tallest=(item.runs??[]).reduce((max,run)=>Math.max(max,run.fontSize??0),item.fontSize);
        const expandedRight=left+caption.wrappingWidth;
        const expandedBottom=top+Math.max(caption.minFreeNotesHeight,tallest*1.35);
        // Query the added bands only. The original frame is also in the index.
        const tolerance=1e-7;
        captionOverlaps=sourceTextFrames.overlaps([
          ...(expandedRight>right+tolerance ? [[right+tolerance,top,expandedRight,Math.max(bottom,expandedBottom)]] : []),
          ...(expandedBottom>bottom+tolerance ? [[left,bottom+tolerance,right,expandedBottom]] : []),
        ]);
      }
      const forcePdf = item.airbrush || (underlayInk && !markerCandidate(item)) || translucentStarInk || recognitionGlyph || starTextAppearance || flatMarkerLine(item) || translucentShape(item) ||
        captionOverlaps || (vectorShapes && !customGrid && item.kind === 'shape');
      let partial = null;
      if (!forcePdf && item.kind === 'shape') {
        const thinNotabilityLine = model.sourceFormat==='note' && !customGrid &&
          item.shapeType==='line' && item.points.length===2 && !item.closed && !item.path &&
          !item.fillOpacity && !item.blend && !item.brush && item.opacity>=.99 &&
          item.width>0 && item.width*scale<2.1 && (!item.line || item.line==='solid');
        // Keep the two endpoints for thin Notability lines saved after erasing or moving ink.
        const oneNotePolygon=model.sourceFormat==='onenote' && item.oneNoteNativePolygon && item.opacity===1 && !item.fillOpacity;
        const notabilityOutline=model.sourceFormat==='note' && item.opacity===1 && !item.fillOpacity &&
          !item.path && !item.blend && !item.shadow && !item.behindContent &&
          item.reviewPattern===undefined && (item.line??'solid')==='solid' && item.width*scale>=2.1;
        const notabilityLine=notabilityOutline && !item.closed && item.shapeType==='line' && item.points.length===2 &&
          item.points[0].some((value,axis)=>value!==item.points[1][axis]);
        const notabilityPolygon=notabilityOutline && item.closed &&
          ((item.shapeType==='triangle' && item.points.length===3) ||
            (['rectangle','square'].includes(item.shapeType) && item.points.length===4));
        const notabilityEllipse=notabilityOutline && item.closed && ['circle','ellipse'].includes(item.shapeType);
        const snap=oneNotePolygon || notabilityPolygon || notabilityLine || notabilityEllipse ? {...item,kind:'stroke',line:'solid',
          notabilityNativeGeometry:notabilityPolygon || notabilityLine || notabilityEllipse,
          starGeometry:notabilityLine?'line':item.points.length===3?'triangle':'rectangle',
          points:notabilityLine || notabilityEllipse ? item.points : [...item.points,item.points[0]]} : null;
        partial = snap && freeSnap(snap,scale) ? [snap] : thinNotabilityLine ?
          [{...item,kind:'stroke',line:'solid',widthFactors:item.widthFactors??[1,1]}] : nativePaths(item);
      }
      let fillAsInk=false;
      if (!forcePdf && !partial?.length && !customGrid && item.kind==='shape' && item.fillOpacity>0 &&
          (item.width===0 || item.opacity===0) && !item.blend && !item.shadow && !item.behindContent) {
        // Some source formats store the fill and outline as separate objects.
        try {
          partial=filledShapeInk(item).map(ink=>({...ink,kind:'stroke',line:'solid',
            blend:ink.opacity<.99,width:ink.opacity<.99 ? (2+ink.width*scale/2)/scale : ink.width}));
          fillAsInk=true;
        } catch { /* Unsupported geometry stays in the PDF with an explicit reason. */ }
      }
      const canLift = !forcePdf && (partial?.length || dimensions && (item.opacity??1)===1 ||
        (item.kind === 'text' && item.text?.length) || (item.kind === 'stroke' && (item.line === 'solid' || item.freeNotesMaskedInk)));
      return {item,dimensions,partial,canLift,underlayInk,translucentStarInk,recognitionGlyph,starTextAppearance,caption,captionOverlaps,fillAsInk};
    });
    // Keep editable objects unless moving them above a later PDF object
    // could change what is visible. Use the planned native width and keep
    // the original bounds for anything that falls back to PDF.
    const pdfBounds=paintBoundsIndex(page.size);
    const solidTapeRect=item=>item.kind==='stroke' && item.tapePattern==='TAPE_FILL_STYLE_PURE_COLOR' && item.tapeRect;
    const imagePdfBounds=model.sourceFormat==='starnote' && planned.some(({item})=>solidTapeRect(item))
      ? paintBoundsIndex(page.size) : pdfBounds;
    const foreground=annotations.some(markerCandidate) ? paintBoundsIndex(page.size) : null;
    let hasPdfObjects=false;
    if (!customGrid) for(let index=planned.length-1;index>=0;index--) {
      const entry=planned[index];
      const bounds=paintBounds(entry.item);
      const marker=markerCandidate(entry.item);
      const candidates=entry.canLift && (hasPdfObjects || foreground) ?
        entry.partial ?? (entry.item.kind==='stroke' ? strokeCandidates(entry.item) : []) : [];
      const nativeBounds=candidates.map(candidate=>{
        const {ink,peakDiameter}=prepareStroke(candidate);
        return paintBounds({...ink,width:peakDiameter});
      });
      const laterBounds=entry.item.kind==='image' ? imagePdfBounds : pdfBounds;
      const coverage=[bounds,...nativeBounds];
      if (foreground && !entry.item.behindContent) {
        if (entry.item.shadow) coverage.push(null);
        if (entry.item.kind==='text') coverage.push(paintBounds({...entry.item,glyphBounds:undefined,
          width:(entry.item.fontSize??16)*1.5}));
        foreground.add(coverage);
      }
      entry.pdf=!entry.canLift || laterBounds.overlaps(coverage) || (marker && foreground.overlaps(coverage));
      if(entry.pdf) {
        pdfBounds.add(model.sourceFormat==='note' ? notabilityPdfInkBounds(entry.item,bounds) : [bounds]);
        if (imagePdfBounds!==pdfBounds) {
          // Solid rectangular tape is filled without stroke padding in the PDF.
          imagePdfBounds.add([solidTapeRect(entry.item) || bounds]);
        }
        hasPdfObjects=true;
      }
    }
    const columns=model.sourceFormat==='goodnotes' ? planned.filter(({item,pdf})=>
      !pdf && item.kind==='text' && !item.positionedLine && !item.rotation).map(({item})=>item.rect) : [];
    let previousRow;
    for (const {item,dimensions,partial,canLift,pdf,underlayInk,translucentStarInk,recognitionGlyph,starTextAppearance,
      caption:preparedCaption,captionOverlaps,fillAsInk} of planned) {
      sourceItem=item;
      const order = entries.length;
      trace={page:i+1,modelObject:objectIndex.get(item),sourceObjectId:item.sourceId,
        modelKind:item.kind,targetObjects:[],method:'pdf-background',appVerification:'not-tested'};
      objectEncoding.push(trace);
      if (model.sourceFormat==='freenotes' && item.freeNotesFullPageText) {
        if (pdf || item.freeNotesTextScale!==scale) {
          throw objectFailure(i+1,'FreeNotes 全文文本层','无法保留原生全文文本层的缩放或叠放顺序');
        }
        const key=uuid();
        const object=replaceFreeRecordField(item.freeNotesFullPageText,1,key);
        fullPageEntries.push(f(3,join([f(1,key),f(2,join([f(1,object),f(2,id)]))])));
        trace.method='native-layer';
        trace.targetObjects.push({page:i+1,kind:'text',targetObjectId:key,fullPageText:true});
        nativeText++;
        continue;
      }
      if (item.freeNotesMaskedInk) {
        if (pdf || item.freeNotesInkScale!==scale) {
          throw objectFailure(i+1,'FreeNotes 笔迹','无法在保留页面层级的同时写入原生擦除蒙版');
        }
        addNative(item.brush==='tape'?'tape':item.freeNotesSnappedGeometry?'shape':'stroke',key=>{
          const ink=restampMaskedInk(item.freeNotesMaskedInk,key,join([now,f(2,(order+1)*10000)]));
          return join([f(1,key),f(2,join([f(1,ink),f(2,id),f(3,id)]))]);
        });
        trace.targetObjects.at(-1).nativeErasureReused=true;
        trace.targetObjects.at(-1).brushCode=item.freeNotesToolCode;
        strokeCount++;
        continue;
      }
      if (pdf) {
        if (prepareBackground) background[physical-1].annotations.push(item);
        flattenedObjects++;
        if (item.kind === 'shape') flattenedShapes++;
        if (item.airbrush) {
          trace.reason='FreeNotes 原生笔刷无法保留喷枪的渐变边缘，已用 PDF 渲染近似外观';
        } else if (underlayInk) {
          trace.reason='底层笔迹合入 PDF 底图，保留混合模式以及与正文的遮挡顺序';
        } else if (translucentStarInk) {
          trace.reason='半透明普通笔迹合入 PDF 底图，避免使用会改变线宽的荧光笔';
        } else if (recognitionGlyph) {
          trace.reason='StarNote 手写识别单字的字形边界无法由普通文本框保留，已按原位置绘入 PDF 底图';
        } else if (starTextAppearance) {
          trace.reason='按 StarNote 文本框的排版绘入 PDF 底图，文字无法单独编辑';
        } else if (captionOverlaps) {
          trace.reason='FreeNotes 扩展文本框会侵入相邻文字，已按原文本框绘入 PDF 底图';
        } else if (flatMarkerLine(item)) {
          trace.reason='半透明直线合入 PDF 底图，保留平端、线宽及叠色顺序';
        } else if (translucentShape(item)) {
          trace.reason='半透明填色图形合入 PDF 底图，保留填充、描边和叠色顺序';
        } else if (item.kind==='image' && (item.opacity??1)!==1) {
          trace.reason='FreeNotes 原生图片对象无法保留透明度，已合入 PDF 底图';
        } else if (canLift) {
          trace.reason='保留与后续 PDF 对象的遮挡顺序';
          flattenedForOrder++;
        } else if (item.kind==='shape' && item.fillOpacity>0) {
          trace.reason='当前设置或填色几何无法写入自由笔记原生对象，填色已合入 PDF 底图';
        }
        continue;
      }
      if (partial?.length) {
        const count=nativeShapes;
        partial.forEach(addStroke);
        if(fillAsInk) {
          inkFillShapes++;
          trace.reason='填色近似为独立笔迹，不能作为图形填充属性编辑';
        } else if(nativeShapes===count) {
          outlineShapes++;
          trace.reason='图形轮廓已写为独立笔迹，无法按原生图形调整顶点';
        }
        continue;
      }
      if (item.kind === 'text' && item.text?.length) {
        // Allow space for fallback glyphs without moving the label anchor.
        let caption=preparedCaption || (item.pdfCid ? {...item,wrappingWidth:item.rect[2]-item.rect[0]+item.fontSize+6/scale} : item);
        if(model.sourceFormat==='goodnotes' && item.positionedLine){
          // A tall heading can occupy the blank leading above the next row.
          // Reduce the single-line leading and its upward offset together:
          // FreeNotes places the baseline relative to the bottom of the line.
          if(previousRow && previousRow.fontSize>item.fontSize &&
              Math.abs(previousRow.rect[3]-item.rect[1])<.01 &&
              Math.abs(previousRow.rect[0]-item.rect[0])<.01 &&
              !item.rotation && !item.backgroundColor && !item.text.includes('\n') &&
              item.lineHeight>item.fontSize*1.4 && !fallbackGlyph.test(item.text) &&
              !item.runs?.some(r=>r.fontSize>item.fontSize)){
            const natural=item.fontSize*1.4;
            const layout=goodnotesTextLayout(item,scale,(item.rect[2]-item.rect[0])*scale,width,columns);
            if(layout.fitsRow) caption={...item,lineHeight:natural,
              rect:[item.rect[0],item.rect[1],item.rect[2],item.rect[1]+natural]};
          }
          previousRow=item;
        }
        let textFrame;
        addNative('text',key=>{
          const encoded=freeTextArchive(caption,scale,id,seconds,order,model.sourceFormat==='marginpkg'&&item.pdfCid,
            key,model.sourceFormat==='goodnotes'?width:0,columns,height);
          textFrame=encoded.rect;
          return encoded.bytes;
        });
        trace.targetObjects.at(-1).textFrame=textFrame;
        boxCount++;
      } else if (item.kind === 'stroke' && item.line === 'solid') {
        if (markerCandidate(item)) {
          liftedMarkers++;
          trace.reason='与前景分离，近似为自由笔记荧光笔，移动后不再保证位于正文下方';
        }
        for (const candidate of strokeCandidates(item)) {
          addStroke(candidate);
        }
      } else if (dimensions) {
        addNative('image',key=>freeImageObject(item,dimensions,scale,id,seconds,order,imageAssets,key));
        boxCount++;
      } else if (customGrid && item.kind === 'stroke' && ['dashed','dotted'].includes(item.line)) {
        let parts = 0;
        for (const segment of splitDash(item)) {
          if (++parts > 10000) throw Error('自由笔记虚线分段过多');
          addStroke(segment);
        }
        if (!parts) throw Error('自由笔记虚线无法转换');
        splitStrokes++;
      } else if (customGrid && item.kind === 'shape') {
        const image = await shapeImage(item);
        addNative('image',key=>freeImageObject(image,imageSize(image.bytes),scale,id,seconds,order,imageAssets,key));
        imageShapes++;
        boxCount++;
      } else {
        throw Error('自由笔记原生纸张模式遇到尚未映射的对象：' + item.kind);
      }
    }
    if (entries.length) {
      const layer=uuid();
      include('FNPages/'+layer+'.dat',join([f(1,layer),f(2,id),...entries]));
      include('FNPagesSummary/'+layer+'.dat',join([f(1,strokeCount),f(2,boxCount),f(3,seconds)]));
      layerRef=f(6,layer);
    }
    const pageType = customGrid ? f(5,join([f(1,uuid()),gridTemplate])) :
      join([f(2,1),f(4,join([f(1,uuid()),f(2,asset),index,f(4,ref),f(6,1),f(8,0)]))]);
    let fullPageRef=empty;
    if (fullPageEntries.length) {
      const layer=uuid();
      include('FNPagesFullScreenText/'+layer+'.dat',join([f(1,layer),f(2,id),...fullPageEntries]));
      fullPageRef=f(9,layer);
    }
    pages.push(f(1,join([f(1,id),index,pageType,layerRef,fullPageRef,f(11,now)])));
    ids.push(f(2,id));
    mapping.push(f(3,join([f(1,i),f(2,join([i?f(1,i):empty,f(2,id)]))])));
    rows.push(f(3,join([f(1,pairs(pageWidth,height)),real(2,scale),f(3,i?real(2,offset):empty),i?f(4,i):empty,f(5,id)])));
    for (let b=Math.floor(offset/3000); b<Math.ceil((offset+height)/3000); b++) {
      if (!bands.has(b)) bands.set(b,[]);
      bands.get(b).push(f(2,id));
    }
    offset+=height;
  }
  const state=join([f(1,asset),...ids,...(customGrid ? [f(3,join([f(1,0),f(2,join(ids))]))] : mapping)]);
  const {bytes:paperPdf,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,warnings}=customGrid
    ? await makePdfWithLinkReport({...model,originalPdf:null,pages:background},[1])
    : await makePdfWithLinkReport({...model,pages:background},model.pageOrder,{preserveOutlines:true});
  const resource='PDFs/'+asset+'.pdf';
  include(resource,paperPdf);
  const method=paperPdf===model.originalPdf ? 'original-bytes' : 'rebuilt';
  const pdfBackgrounds=model.pageOrder.map((physical,index)=>({
    page:index+1,resource,resourcePage:customGrid ? 1 : index+1,
    method,flattenedObjects:background[physical-1].annotations.length,
  }));
  include('document.dat',join([f(1,2),f(2,doc),f(4,join([...pages,f(2,state),f(5,customGrid ? 1 : 4)])),f(6,now),f(7,2)]));
  include('metadata.dat',join([f(1,doc),f(3,model.name),f(4,model.name),f(6,now),f(8,now),f(11,6)]));
  pdfInkWidths.flush();
  include('layout.dat',join([f(1,doc),real(2,width),...rows,...[...bands].map(([b,values])=>f(4,join([b?real(1,b*3000):empty,...values])))]));
  include('layerInfo.dat',join([f(1,uuid()),f(2,join([f(1,'图层1'),f(3,1)])),f(4,now),f(5,'00000000-0000-0000-0000-000000000000'),f(6,1)]));
  include('PDFs/idMap.dat',join([f(1,doc),f(2,join([f(1,customGrid ? templateName : ref),f(2,asset)]))]));
  include('AssetState/pdfState.dat',f(1,state));
  const imageState = [];
  for (const [digest, asset] of imageAssets) {
    include('Objects/Images/'+digest+'.'+asset.extension,asset.bytes);
    imageState.push(f(1,join([f(1,digest),f(2,asset.extension),...asset.links])));
  }
  include('AssetState/imageObjectState.dat',join(imageState));
  const audio=writeRecordings(model,includeRecordings,include,warnings);
  for (const name of ['WebVideos/webVideo.dat','AssetState/imageState.dat','AssetState/assetState.dat','Objects/Images/','Images/','FNPages/','FNPagesObject/']) include(name,empty);
  if (calibratedMarginStrokes) warnings.push(calibratedMarginStrokes + ' 条笔迹按自由笔记的显示效果调整了笔宽，极细线可能偏粗');
  if(nativeTapes>reusedTapeStyles) warnings.push('自由笔记原生胶带沿用原色，显示为自由笔记的默认斜纹');
  if(reusedTapeStyles) warnings.push('已保留自由笔记原生胶带样式记录，印花显示和揭开交互尚未实测');
  if (adjustedStrokes) warnings.push(adjustedStrokes + ' 个笔迹对象按自由笔记 4.1 的显示效果校准了笔宽');
  if (mappedBrushes) warnings.push(mappedBrushes + ' 条铅笔或细线使用自由笔记的对应笔刷，笔宽和深浅可能有差异');
  if (nativeText) warnings.push('原字体需在目标设备可用，否则自由笔记可能替换字体');
  if (flattenedForOrder) warnings.push(flattenedForOrder + ' 个前序对象与后续对象一并写入 PDF，以保留遮挡顺序');
  if (liftedMarkers) warnings.push(liftedMarkers+' 条独立底层荧光笔已转为自由笔记荧光笔，笔锋和混合效果可能不同，移动后可能覆盖正文');
  if (splitStrokes) warnings.push(splitStrokes + ' 条虚线或点线已拆成笔迹段');
  if (outlineShapes) warnings.push(outlineShapes + ' 个轮廓图形已转为笔迹');
  if (inkFillShapes) warnings.push(inkFillShapes + ' 个填色已转为独立笔迹，轮廓与透明叠色可能有差异');
  if (imageShapes) warnings.push(imageShapes + ' 个复杂图形已转为独立图片，图形节点无法编辑');
  return {pdfInkWidthPlans:pdfInkWidths.widthPlans,
    ...audio,embeddedFileEncoding,bytes:await zipCompact(files),nativeTapes,nativeShapes,nativeStrokes,nativeText,nativeImages,flattenedShapes,flattenedObjects,pdfBackgrounds,pdfResources:new Map([[resource,paperPdf]]),pdfBackgroundPages:pdfBackgrounds.length,adjustedStrokes,calibratedMarginStrokes,customGrid,warnings,omittedLinks,omittedPageLinks,omittedLinkDetails,omittedPdfOutlines,widthChanges,brushChanges,objectEncoding,pathPlans,approximateObjects:liftedMarkers+splitStrokes+outlineShapes+inkFillShapes+imageShapes};
}

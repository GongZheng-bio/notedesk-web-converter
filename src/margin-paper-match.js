import {objectFailure} from './model.js';

const assets=new URL('./vendor/pdfjs/',import.meta.url);
const inkRenderScale=2;

const normalizeText=value=>value.normalize('NFKC').replace(/[\s\p{P}\p{C}]/gu,'');

async function withPdf(bytes, read, render=false) {
  const node=Boolean(globalThis.process?.versions?.node);
  const {getDocument,PDFWorker}=node ? await import('pdfjs-dist/legacy/build/pdf.mjs') :
    await import('./vendor/pdfjs/pdf.min.mjs');
  const port=node ? null : new Worker(new URL('pdf.worker.min.mjs',assets),{type:'module'});
  let worker, loading;
  try {
    if (port) worker=PDFWorker.create({port});
    const cMapUrl=node ? decodeURIComponent(new URL('../node_modules/pdfjs-dist/cmaps/',import.meta.url).pathname) :
      new URL('cmaps/',assets).href;
    const standardFontDataUrl=node ? cMapUrl.replace(/cmaps\/$/,'standard_fonts/') : new URL('standard_fonts/',assets).href;
    const renderOptions=render ? {CanvasFactory:MarginCanvasFactory,
      wasmUrl:node ? cMapUrl.replace('cmaps/','wasm/') : new URL('wasm/',assets).href,
      iccUrl:node ? cMapUrl.replace('cmaps/','iccs/') : new URL('iccs/',assets).href,
    } : {};
    loading=getDocument({...renderOptions,data:new Uint8Array(bytes),worker,cMapUrl,cMapPacked:true,standardFontDataUrl,
      disableFontFace:true,disableWorkerRendering:true,stopAtErrors:true});
    return await read(await loading.promise);
  } finally {
    try { await loading?.destroy(); }
    finally { worker?.destroy(); port?.terminate(); }
  }
}

async function readPageTexts(bytes, {bodyOnly=false}={}) {
  return withPdf(bytes,async pdf=>{
    const result=[];
    for (let number=1;number<=pdf.numPages;number++) {
      const page=await pdf.getPage(number);
      const viewport=page.getViewport({scale:1});
      const {items}=await page.getTextContent();
      if (bodyOnly) {
        result.push(bodyCharacters(items.map(item=>item.str??'').join('')));
        continue;
      }
      const runs=items.flatMap(item=>{
        const value=normalizeText(item.str??'');
        if (!value) return [];
        const [x,y]=viewport.convertToViewportPoint(item.transform[4],item.transform[5]);
        return [{value,x,y,fontSize:item.height}];
      });
      result.push({value:runs.map(run=>run.value).join(''),runs,width:viewport.width,height:viewport.height});
    }
    return result;
  });
}

const bodyCharacters=text=>text.normalize('NFC').replace(/\s/gu,'');

// Notability stores one flowing string. Only use page boundaries from the
// companion PDF when the complete string can be attributed unambiguously.
export async function matchNotabilityBodyPages(pages,bytes,text) {
  const reference=await readPageTexts(bytes,{bodyOnly:true});
  if (reference.length!==pages.length) return [];
  const expected=bodyCharacters(text);
  const originals=new Map();
  const matches=[];
  let offset=0;
  for (const [index,{paper,annotations}] of pages.entries()) {
    let content=reference[index];
    if (!content) continue;
    const otherText=[];
    if (paper?.originalBytes) {
      if (!originals.has(paper.originalBytes)) {
        originals.set(paper.originalBytes,await readPageTexts(paper.originalBytes,{bodyOnly:true}));
      }
      otherText.push(originals.get(paper.originalBytes)[paper.index]);
    }
    for (const item of annotations) {
      if (item.kind==='text' && item.text) otherText.push(bodyCharacters(item.text));
    }
    for (const other of otherText) {
      if (!other) continue;
      const start=content.indexOf(other);
      if (start<0 || content.indexOf(other,start+1)>=0) return [];
      content=content.slice(0,start)+content.slice(start+other.length);
    }
    if (!content) continue;
    if (!expected.startsWith(content,offset)) return [];
    matches.push(index+1);
    offset+=content.length;
  }
  return offset===expected.length ? matches : [];
}

export function createCompanionTextMatcher(bytes) {
  let reference;
  const readReference=()=>reference??=readPageTexts(bytes);
  return {
    matchPaper:originalPapers=>matchPaperText(originalPapers,readReference),
    matchObjects:(sourcePages,options)=>matchCompanionTextObjects(sourcePages,readReference,options),
  };
}

export async function checkNotebookCompanionOrder(pages, bytes, orderChecks, referenceSizes, type) {
  const originalPapers=new Map(pages.flatMap(({paper},index)=>paper?.originalBytes ? [[index+1,paper]] : []));
  if (orderChecks.every(check=>check==='unique-background-match')) return orderChecks;
  let matches;
  try {
    if (originalPapers.size) matches=await createCompanionTextMatcher(bytes).matchPaper(originalPapers);
  } catch {
    // Some source or companion pages have no extractable text.
  }
  const checks=orderChecks.map((check,index)=>{
    const match=matches?.[index];
    if (!match || check==='unique-background-match') return check;
    if (match.page!==index+1) {
      const error=objectFailure(index+1,type,
        '提供的 PDF 对应页正文与原笔记第 '+match.page+' 页相同，请核对页序');
      Object.assign(error.objectIssue,{matchedSourcePage:match.page,pageIdentityMethod:'unique-normalized-pdf-text'});
      throw error;
    }
    return match.confirmedRows>=2 ? 'unique-text-and-baseline-match' : check;
  });
  if (type==='StarNote 外观 PDF') {
    let textMatches;
    try { textMatches=await createCompanionTextMatcher(bytes).matchObjects(pages.map(page=>page.annotations),{matchTextBoxPosition:true}); }
    catch { /* Text may be rasterized or lack a character map. */ }
    for (const [index,match] of (textMatches??[]).entries()) {
      if (!match) continue;
      if (match.page!==index+1) {
        const error=objectFailure(index+1,type,'提供的 PDF 对应页包含原笔记第 '+match.page+' 页的文字，请核对页序');
        Object.assign(error.objectIssue,{matchedSourcePage:match.page,pageIdentityMethod:'unique-note-text-objects'});
        throw error;
      }
      if (!['unique-background-match','unique-text-and-baseline-match'].includes(checks[index])) {
        checks[index]='unique-note-text-objects';
      }
    }
  }
  const unresolved=checks.flatMap((check,index)=>
    ['unique-background-match','unique-text-and-baseline-match'].includes(check) ? [] : [index]);
  if (typeof OffscreenCanvas==='undefined' || !unresolved.length || unresolved.length*pages.length>1200) return checks;
  // Goodnotes can export the same page in native units or at 6/11 scale.
  const scaled=pages.map(({size,annotations},index)=>{
    const reference=referenceSizes[index];
    const sx=reference[0]/size[0], sy=reference[1]/size[1];
    return {size:reference,annotations:annotations.map(item=>item.kind==='stroke'
      ? {...item,width:item.width*sx,points:item.points.map(([x,y])=>[x*sx,y*sy])}
      : item.kind==='image' && item.rect ? {...item,rect:item.rect.map((value,axis)=>value*(axis%2?sy:sx))} : item)};
  });
  let visual;
  try { visual=await matchCompanionVisualPages(scaled,bytes,unresolved); }
  catch { return checks; }
  for (const [index,match] of visual) {
    assertCompanionVisualAgreement(index,match,type);
    if (match.page!==index+1) {
      const error=objectFailure(index+1,type,
        '提供的 PDF 对应页包含原笔记第 '+match.page+' 页的'+(match.hits===undefined?'图片':'笔迹')+'，请核对页序');
      Object.assign(error.objectIssue,{matchedSourcePage:match.page,pageIdentityMethod:match.method});
      throw error;
    }
    checks[index]=match.method;
  }
  return checks;
}

export function assertCompanionVisualAgreement(index,match,type) {
  if (!match.conflictingSourcePages) return;
  const {image,ink}=match.conflictingSourcePages;
  const error=objectFailure(index+1,type,
    '配套 PDF 的图片匹配原笔记第 '+image+' 页，笔迹匹配第 '+ink+' 页，请核对页面内容');
  error.objectIssue.conflictingSourcePages=match.conflictingSourcePages;
  throw error;
}

// Match independent text objects that occur on exactly one source page.
async function matchCompanionTextObjects(sourcePages, readReference, {matchTextBoxPosition=false}={}) {
  const owners=new Map();
  // FreeNotes PDFs can map 页 to the glyph-equivalent CJK radical U+2EDA.
  // Only fold this in the identity index, never in the exported text.
  const identity=value=>value.replaceAll('\u2eda','页');
  const fullPages=new Map(), positioned=new Map();
  const hasFullPageText=sourcePages.some(items=>items.some(item=>item.freeNotesFullPageText));
  for (const [index,items] of sourcePages.entries()) {
    const keys=new Set();
    for (const item of items) {
      if (item.kind!=='text') continue;
      const value=normalizeText(item.text??'');
      if (value.length<8) continue;
      keys.add(value);
      if (matchTextBoxPosition) {
        const valid=item.rect?.length===4 && item.rect.every(Number.isFinite) && item.fontSize>0 &&
          !item.rotation && (!item.align || item.align==='left') && !/[\r\n]/.test(item.text);
        positioned.set(value,valid && !positioned.has(value) ? {item,page:index+1} : null);
      }
      if (!hasFullPageText) continue;
      const key=identity(value);
      // Ordinary boxes and repeated headings invalidate a unique attribution.
      const single=item.freeNotesFullPageText && item.freeNotesTextScale>0 && item.lineHeight>0 &&
        !item.rotation && !item.runs?.length && item.align==='left' && !/[\r\n]/.test(item.text) &&
        Array.from(key).length>=8;
      fullPages.set(key,single && !fullPages.has(key) ? {item,page:index+1} : null);
    }
    for (const key of keys) owners.set(key,owners.has(key) ? null : index+1);
  }
  if (![...owners.values()].some(Boolean)) return [];
  const reference=await readReference();
  return reference.map(({runs})=>{
    if (runs.length===1) {
      const run=runs[0];
      const owner=fullPages.get(identity(run.value));
      if (owner) {
        const {item,page}=owner;
        // The full-page editor has a three-unit inner margin in addition to
        // the text frame inset. A title alone is insufficient without layout.
        if (Math.abs(run.x-item.rect[0]-3/item.freeNotesTextScale)<0.5 &&
            Math.abs(run.y-item.rect[1]-item.lineHeight)<item.fontSize/4 &&
            Math.abs(run.fontSize-item.fontSize)<0.1) {
          return {page,objects:1,method:'unique-full-page-text-and-baseline'};
        }
      }
    }
    const positions=new Map();
    for (const run of runs) {
      const match=positioned.get(run.value);
      if (!match) continue;
      const {item,page}=match;
      const [x,y,,bottom]=item.rect;
      if (Math.abs(run.x-x)<=.75 && run.y>=y && run.y<=Math.min(bottom,y+item.fontSize*1.5) &&
          Math.abs(run.fontSize-item.fontSize)<=.3) positions.set(page,true);
    }
    const votes=new Map();
    for (const key of new Set(runs.map(run=>run.value))) {
      const page=owners.get(key);
      if (page) votes.set(page,(votes.get(page)??0)+1);
    }
    const ranked=[...votes].sort((a,b)=>b[1]-a[1]);
    const [page,objects]=ranked[0]??[];
    if (objects>=3 && objects>=3*(ranked[1]?.[1]??0)) return {page,objects};
    if (positions.size===1 && votes.size===1) return {page:positions.keys().next().value,objects:1};
    return null;
  });
}

export function matchMarginPaperText(originalPapers, referenceBytes, pages) {
  return matchPaperText(originalPapers,()=>readPageTexts(referenceBytes),pages);
}

async function matchPaperText(originalPapers, readReference, pages) {
  const documents=new Map();
  const sources=[];
  const owners=new Map();
  for (const [page,{originalBytes,index}] of originalPapers) {
    if (!documents.has(originalBytes)) documents.set(originalBytes,await readPageTexts(originalBytes));
    const {value,runs,width,height}=documents.get(originalBytes)[index];
    const keys=new Set();
    for (let offset=0;offset+12<=value.length;offset++) keys.add(value.slice(offset,offset+12));
    for (const key of keys) owners.set(key,owners.has(key) ? null : page);
    sources.push({page,value,keys,runs,width,height});
  }
  const signatures=sources.map(source=>({...source,keys:[...source.keys].filter(key=>owners.get(key)===source.page)}));
  const reference=await readReference();
  const matches=reference.map(({value})=>{
    const candidates=signatures.filter(source=>source.keys.length>=37 &&
      source.keys.every(key=>value.includes(key)) && value.includes(source.value));
    return candidates.length===1 ? candidates[0].page : null;
  });
  return matches.map((page,index)=>{
    if (page==null) return null;
    const source=sources.find(item=>item.page===page);
    const target=reference[index];
    const scale=target.width/source.width;
    const gaps=pages?.[page-1]?.marginNoteGaps??[];
    const targetRuns=new Map();
    for (const run of target.runs) {
      if (!targetRuns.has(run.value)) targetRuns.set(run.value,[]);
      targetRuns.get(run.value).push(run);
    }
    const extraHeight=target.height-source.height*scale-gaps.reduce((sum,gap)=>sum+gap.height,0);
    const shiftedRows=new Set();
    const misalignedRows=new Set();
    const confirmedRows=new Set();
    const confirmedBands=new Set();
    for (const run of source.runs) {
      if (run.value.length<5) continue;
      const candidates=targetRuns.get(run.value);
      if (!candidates?.length) continue;
      const preceding=gaps.filter(gap=>gap.at<run.y);
      const expectedY=run.y*scale+preceding.reduce((sum,gap)=>sum+gap.height,0);
      const aligned=candidates.filter(candidate=>Math.abs(candidate.x-run.x*scale)<=0.5);
      if (!aligned.some(candidate=>Math.abs(candidate.y-expectedY)<=0.5)) {
        misalignedRows.add(Math.round(run.y));
        if (extraHeight>1 && aligned.some(candidate=>Math.abs(candidate.y-expectedY-extraHeight)<=0.5)) {
          shiftedRows.add(Math.round(run.y));
        }
        continue;
      }
      confirmedRows.add(Math.round(run.y));
      confirmedBands.add(preceding.length);
    }
    return {page,confirmedRows:confirmedRows.size,confirmedBands:confirmedBands.size,
      ...(extraHeight>1 ? {extraHeight,misalignedRows:misalignedRows.size,rowsShiftedByExtraHeight:shiftedRows.size} : {})};
  });
}

// Compare visible image interiors at their original positions. Require both
// color variation and a unique source page so repeated logos cannot identify it.
export async function matchCompanionVisualPages(sourcePages,bytes,indices) {
  if (typeof OffscreenCanvas==='undefined') return new Map();
  const edge=12;
  const context=new OffscreenCanvas(edge,edge).getContext('2d',{willReadFrequently:true});
  const imageAnchors=[];
  for (const [index,{size,annotations}] of sourcePages.entries()) {
    if (typeof createImageBitmap!=='function') break;
    const images=annotations.filter(item=>item.kind==='image' && !item.rotation &&
      (item.opacity??1)===1 && item.bytes?.length && item.rect?.every(Number.isFinite))
      .filter(({rect:[x,y,r,b]})=>x>=0 && y>=0 && r<=size[0] && b<=size[1] && r-x>=24 && b-y>=24)
      .slice(0,8);
    for (const {bytes:asset,rect} of images) {
      let bitmap;
      try {
        bitmap=await createImageBitmap(new Blob([asset]));
        context.clearRect(0,0,edge,edge);
        context.drawImage(bitmap,0,0,edge,edge);
        const {data}=context.getImageData(0,0,edge,edge);
        if (data.some((value,i)=>i%4===3 && value!==255)) continue;
        const varied=data.filter((value,i)=>i%4!==3 && Math.abs(value-data[i%4])>35).length;
        if (varied>=edge*edge) imageAnchors.push({page:index+1,size,rect,data});
      } catch {
        // Unsupported image encodings do not supply page identity evidence.
      } finally { bitmap?.close?.(); }
    }
  }
  const inkAnchors=sourcePages.map(({size,annotations})=>{
    const candidates=annotations.filter(item=>item.kind==='stroke' && item.line==='solid' &&
      !item.brush && !item.blend && item.opacity>=.99 && item.width>=.5 &&
      item.points.length>=2 && item.points.length<=600 &&
      Math.hypot(item.points[0][0]-item.points.at(-1)[0],item.points[0][1]-item.points.at(-1)[1])>=15);
    // FreeNotes often stores a highlighted shape as a closed centerline.
    // Use its spread rather than endpoint distance. Repeated passes over
    // the same bounds must not manufacture independent identity evidence.
    if (candidates.length<3) {
      const boxes=new Set();
      for (const item of annotations) {
        if (item.sourceHighlighter!=='freenotes' || item.line!=='solid' ||
            item.opacity<.3 || item.opacity>.85 || item.width<1 ||
            item.points.length<2 || item.points.length>600) continue;
        const xs=item.points.map(point=>point[0]), ys=item.points.map(point=>point[1]);
        const span=Math.hypot(xs[0]-xs.at(-1),ys[0]-ys.at(-1));
        if (span>.01 && span<15) continue;
        const box=[Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
        if (Math.hypot(box[2]-box[0],box[3]-box[1])<15) continue;
        const key=box.map(n=>Math.round(n/3)).join(',');
        if (boxes.has(key)) continue;
        boxes.add(key);
        candidates.push(item);
      }
    }
    const stride=Math.max(1,Math.ceil(candidates.length/20));
    return {size,ink:candidates.filter((_,index)=>index%stride===0).map(item=>({color:item.color,
      markerAlpha:item.sourceHighlighter==='freenotes' ? item.opacity : undefined,
      marginNoteBlankSource:{points:item.points.map(([x,y])=>[x,-y]),width:item.width,sourcePageTop:0,rebuiltPageTop:0},
    }))};
  });
  const hasInk=inkAnchors.some(({ink})=>ink.length>=3);
  if (!hasInk && !imageAnchors.length) return new Map();
  const scale=hasInk ? inkRenderScale : 1;
  return withPdf(bytes,async pdf=>{
    const matches=new Map();
    for (const index of indices) {
      const page=await pdf.getPage(index+1);
      const viewport=page.getViewport({scale});
      const width=Math.ceil(viewport.width),height=Math.ceil(viewport.height);
      if (width*height>4_000_000*scale*scale) continue;
      const canvas=new OffscreenCanvas(width,height),renderer=canvas.getContext('2d');
      try {
        await page.render({canvas:renderer.canvas,canvasContext:renderer,viewport}).promise;
        const pages=new Set();
        for (const {page:source,size,rect:[x,y,r,b],data} of imageAnchors) {
          if (Math.abs(size[0]-viewport.width/scale)>.5 || Math.abs(size[1]-viewport.height/scale)>.5) continue;
          context.drawImage(renderer.canvas,x*scale,y*scale,(r-x)*scale,(b-y)*scale,0,0,edge,edge);
          const actual=context.getImageData(0,0,edge,edge).data;
          let difference=0;
          for (let i=0;i<data.length;i++) if (i%4!==3) difference+=Math.abs(actual[i]-data[i]);
          if (difference/(edge*edge*3)<=8) pages.add(source);
        }
        const imagePage=pages.size===1 ? pages.values().next().value : undefined;
        const data=hasInk ? renderer.getImageData(0,0,width,height).data : null;
        const candidates=data ? inkAnchors.flatMap(({size,ink},sourceIndex)=>{
          if (ink.length<3 || Math.abs(size[0]-viewport.width/inkRenderScale)>.5 ||
              Math.abs(size[1]-viewport.height/inkRenderScale)>.5) return [];
          const hits=ink.filter(item=>matchesBlankStroke(item,1,data,width,height)).length;
          return [{page:sourceIndex+1,hits,total:ink.length}];
        }) : [];
        const strong=candidates.filter(({hits,total})=>hits>=3 && hits>=total*.75);
        const inkMatch=strong.length===1 && candidates.every(candidate=>candidate===strong[0] || candidate.hits<=1)
          ? strong[0] : undefined;
        if (imagePage && inkMatch && imagePage!==inkMatch.page) {
          matches.set(index,{conflictingSourcePages:{image:imagePage,ink:inkMatch.page}});
        } else if (imagePage) {
          matches.set(index,{page:imagePage,method:'unique-rendered-image'});
        } else if (inkMatch) {
          matches.set(index,{...inkMatch,method:'unique-rendered-ink-paths'});
        }
      } catch {
        // An unreadable page does not invalidate evidence from other pages.
      } finally {
        canvas.width=canvas.height=0;
        page.cleanup();
      }
    }
    return matches;
  },true);
}

// PDF.js records three corners of each image in normalized canvas coordinates.
// Compare the rotated bounding box in page points, allowing for Float16 rounding.
function hasImageAt(coordinates,bounds,width,height) {
  if (!coordinates) return false;
  for (let i=0;i+5<coordinates.length;i+=6) {
    const [x,y,u,v,r,b]=coordinates.subarray(i,i+6);
    const xs=[x,u,r,u+r-x], ys=[y,v,b,v+b-y];
    const box=[Math.min(...xs)*width,Math.min(...ys)*height,Math.max(...xs)*width,Math.max(...ys)*height];
    if (box.every((value,axis)=>Math.abs(value/inkRenderScale-bounds[axis])<=1)) return true;
  }
  return false;
}

export async function unchangedCompanionPages(bytes, papers, {allowGoodNotesScale=false, pixelDifferences, regionDifferences}={}) {
  if (typeof OffscreenCanvas==='undefined' || !papers.length) return new Set();
  const unchanged=new Set();
  const groups=new Map();
  for (const entry of papers) {
    const key=entry.paper.originalBytes;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(entry);
  }
  return withPdf(bytes,async reference=>{
    for (const [originalBytes,entries] of groups) {
      await withPdf(originalBytes,async original=>{
        for (const {number,paper,outputPage=number,regions=[],imageRegions} of entries) {
          const source=await original.getPage(paper.index+1);
          const target=await reference.getPage(outputPage);
          const sourceView=source.getViewport({scale:inkRenderScale});
          const targetView=target.getViewport({scale:inkRenderScale});
          const sameSize=Math.abs(sourceView.width-targetView.width)<=0.01 &&
            Math.abs(sourceView.height-targetView.height)<=0.01;
          // Goodnotes can export at 11/6 of the embedded PDF size or the inverse.
          const compatibleScale=allowGoodNotesScale && [11/6,6/11].some(scale=>
            Math.abs(sourceView.width*scale-targetView.width)<=0.01 &&
            Math.abs(sourceView.height*scale-targetView.height)<=0.01);
          if (!sameSize && !compatibleScale) continue;
          const width=Math.ceil(sourceView.width), height=Math.ceil(sourceView.height);
          if (width*height>4_000_000) continue;
          const canvas=new OffscreenCanvas(width,height), context=canvas.getContext('2d');
          try {
            const recordImages=Boolean(imageRegions?.size);
            await source.render({canvas,canvasContext:context,viewport:sourceView,annotationMode:0,recordImages}).promise;
            const before=context.getImageData(0,0,width,height).data;
            const transform=compatibleScale ? [sourceView.width/targetView.width,0,0,
              sourceView.height/targetView.height,0,0] : undefined;
            await target.render({canvas,canvasContext:context,viewport:targetView,transform,annotationMode:0,recordImages}).promise;
            const after=context.getImageData(0,0,width,height).data;
            if (regionDifferences && regions.length) {
              regionDifferences.set(number,regions.map(bounds=>{
                if (imageRegions?.has(bounds) && (!hasImageAt(target.imageCoordinates,bounds,width,height) ||
                    hasImageAt(source.imageCoordinates,bounds,width,height))) return null;
                const [x0,y0,x1,y1]=bounds.map(value=>value*inkRenderScale);
                const startX=Math.max(0,Math.floor(x0)), endX=Math.min(width,Math.ceil(x1));
                const startY=Math.max(0,Math.floor(y0)), endY=Math.min(height,Math.ceil(y1));
                if (startX>=endX || startY>=endY) return null;
                for (let y=startY;y<endY;y++) {
                  const start=(y*width+startX)*4, end=(y*width+endX)*4;
                  for (let index=start;index<end;index++) {
                    if (before[index]!==after[index]) return true;
                  }
                }
                return false;
              }));
            }
            if (!pixelDifferences) {
              if (before.every((value,index)=>value===after[index])) unchanged.add(number);
              continue;
            }
            let changedPixels=0,left=width,top=height,right=0,bottom=0;
            for (let i=0;i<before.length;i+=4) {
              if (before[i]===after[i] && before[i+1]===after[i+1] &&
                  before[i+2]===after[i+2] && before[i+3]===after[i+3]) continue;
              const x=i/4%width,y=Math.floor(i/4/width);
              changedPixels++;
              left=Math.min(left,x); top=Math.min(top,y);
              right=Math.max(right,x+1); bottom=Math.max(bottom,y+1);
            }
            if (!changedPixels) unchanged.add(number);
            pixelDifferences.set(number,{renderDpi:inkRenderScale*72,changedPixels,
              ...(changedPixels ? {differenceBoundsPx:[left,top,right,bottom]} : {})});
          } finally {
            canvas.width=canvas.height=0;
            source.cleanup();
            target.cleanup();
          }
        }
      },true);
    }
    return unchanged;
  },true);
}

// Inspect the composited page so clipped or overpainted ink cannot pass.
export async function checkMarginBlankInk(bytes, requests) {
  if (typeof OffscreenCanvas==='undefined') throw Error('当前环境无法渲染批注 PDF');
  return withPdf(bytes,async pdf=>{
    const results=new Map();
    for (const {number,widthScale,ink} of requests) {
      const page=await pdf.getPage(number);
      const viewport=page.getViewport({scale:inkRenderScale});
      const width=Math.ceil(viewport.width), height=Math.ceil(viewport.height);
      if (width*height>16_000_000) throw Error('批注 PDF 页面太大，无法核对留白笔迹');
      const canvas=new OffscreenCanvas(width,height), context=canvas.getContext('2d');
      try {
        await page.render({canvas:context.canvas,canvasContext:context,viewport}).promise;
        const {data}=context.getImageData(0,0,width,height);
        results.set(number,ink.map(item=>matchesBlankStroke(item,widthScale,data,width,height)));
      } finally {
        canvas.width=canvas.height=0;
        page.cleanup();
      }
    }
    return results;
  },true);
}

export function matchesBlankStroke(item,widthScale,data,width,height) {
  const source=item.marginNoteBlankSource;
  const color=/^#([a-f0-9]{6})$/i.exec(item.color??'')?.[1];
  if (!source?.points?.length || !color) return false;
  const delta=[0,2,4].map(i=>255-parseInt(color.slice(i,i+2),16));
  const dominant=delta.indexOf(Math.max(...delta));
  if (delta[dominant]<28) return false;
  const top=source.sourcePageTop*widthScale+source.rebuiltPageTop-source.sourcePageTop;
  const matchesColor=(index,minimumAlpha,checkOpacity=false)=>{
    const alpha=(255-data[index+dominant])/delta[dominant];
    return alpha>=minimumAlpha && (!checkOpacity || Math.abs(alpha-item.markerAlpha)<=.08) &&
      delta.every((channel,i)=>Math.abs(data[index+i]-(255-alpha*channel))<=7);
  };
  const matches=([x,y],minimumAlpha,radius,checkOpacity=false)=>{
    const centerX=Math.floor(x*inkRenderScale), centerY=Math.floor((top-y)*inkRenderScale);
    if (!(centerX>=0 && centerX<width && centerY>=0 && centerY<height)) return false;
    for (let row=Math.max(0,centerY-radius);row<=Math.min(height-1,centerY+radius);row++) {
      for (let col=Math.max(0,centerX-radius);col<=Math.min(width-1,centerX+radius);col++) {
        if ((row-centerY)**2+(col-centerX)**2>radius**2) continue;
        if (matchesColor((row*width+col)*4,minimumAlpha,checkOpacity)) return true;
      }
    }
    return false;
  };
  // Require nearby pixels outside the ink at intervals along the path.
  // A same-color solid fill can cover every sample without showing the stroke.
  const edgeDistance=Math.ceil((Math.max(0,source.width??0)+4)*inkRenderScale);
  const hasLocalContrast=([x,y])=>{
    const col=Math.floor(x*inkRenderScale), row=Math.floor((top-y)*inkRenderScale);
    return [[col-edgeDistance,row],[col+edgeDistance,row],[col,row-edgeDistance],[col,row+edgeDistance]]
      .some(([cx,cy])=>cx>=0 && cy>=0 && cx<width && cy<height && !matchesColor((cy*width+cx)*4,0.12));
  };
  let strong=0, contrasting=0, samples=0;
  for (const [index,point] of source.points.entries()) {
    const previous=source.points[index-1]??point;
    const steps=Math.max(1,Math.ceil(Math.hypot(point[0]-previous[0],point[1]-previous[1])/2));
    if (!Number.isFinite(steps) || steps>4096) return false;
    for (let step=1;step<=steps;step++) {
      const sample=previous.map((value,axis)=>value+(point[axis]-value)*step/steps);
      if (!matches(sample,0.12,6)) return false;
      // Crossings can be darker. Require the expected translucent color
      // at most centerline samples, not just on antialiased outer edges.
      if (item.markerAlpha===undefined ? matches(sample,0.22,6) : matches(sample,0.22,1,true)) strong++;
      if (hasLocalContrast(sample)) contrasting++;
      samples++;
    }
  }
  return strong>=Math.ceil(samples*0.8) && contrasting>=Math.ceil(samples*0.5);
}

class MarginCanvasFactory {
  create(width,height) {
    const context=new OffscreenCanvas(width,height).getContext('2d');
    return {canvas:context.canvas,context};
  }
  getNoAlphaContext(canvas) { return canvas.getContext('2d',{alpha:false}); }
  reset({canvas},width,height) { canvas.width=width; canvas.height=height; }
  destroy(surface) { this.reset(surface,0,0); surface.canvas=surface.context=null; }
}

export async function compareCompanionInk(source, index, paper, recomposed, inkOnly, candidates) {
  const regions=candidates.map(({ink,fill:{bounds}})=>{
    // A sub-point dot can have too few opaque pixels at the usual line scale.
    const scale=ink.points.length===1 ? 24 : 8;
    const [left,top,right,bottom]=bounds;
    const x=Math.floor((left-1)*scale),y=Math.floor((top-1)*scale);
    const width=Math.ceil((right+1)*scale)-x,height=Math.ceil((bottom+1)*scale)-y;
    return width*height<=4_000_000 ? {x,y,width,height,scale} : null;
  });
  if (regions.reduce((sum,region)=>sum+(region?.width*region?.height||0),0)>8_000_000) {
    return candidates.map(()=>({rejection:'comparison-batch-too-large'}));
  }
  const render=(bytes,pageIndex,background)=>withPdf(bytes,async pdf=>{
    const page=await pdf.getPage(pageIndex+1);
    try {
      const pixels=[];
      for (const region of regions) {
        if (!region) { pixels.push(null); continue; }
        const {x,y,width,height,scale}=region;
        const viewport=page.getViewport({scale});
        const canvas=new OffscreenCanvas(width,height), context=canvas.getContext('2d');
        try {
          await page.render({canvas:context.canvas,canvasContext:context,viewport,background,
            transform:[1,0,0,1,-x,-y]}).promise;
          pixels.push(context.getImageData(0,0,width,height).data);
        } finally {
          canvas.width=canvas.height=0;
        }
      }
      return pixels;
    } finally { page.cleanup(); }
  },true);
  const original=await render(source,index);
  const removed=await render(paper,0);
  const restored=await render(recomposed,0);
  const mask=await render(inkOnly,0,'rgba(0,0,0,0)');
  return regions.map((region,index)=>{
    if (!region) return {rejection:'comparison-region-too-large'};
    const {scale}=region;
    const a=original[index], b=removed[index], c=restored[index];
    const {ink}=candidates[index];
    const [start,end]=ink.points;
    const metrics=()=>({removal:0,residual:0,significant:0,introduced:0,covered:0,stillPainted:0,coveredByForeground:0,outsideInk:0});
    const strands=ink.parallelSpacing ? [metrics(),metrics()] : [metrics()];
    for (let i=0;i<a.length;i+=4) {
      // Divide the entire crop along the source centerline. A clear strand
      // must never dilute the error of its obscured or duplicated partner.
      let strand=strands[0];
      if (ink.parallelSpacing) {
        const x=(region.x+i/4%region.width+.5)/scale-start[0];
        const y=(region.y+Math.floor(i/4/region.width)+.5)/scale-start[1];
        if ((end[0]-start[0])*y>(end[1]-start[1])*x) strand=strands[1];
      }
      const difference=Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));
      const error=Math.max(Math.abs(a[i]-c[i]),Math.abs(a[i+1]-c[i+1]),Math.abs(a[i+2]-c[i+2]));
      strand.removal+=difference;
      strand.residual+=error;
      if (difference>=48) strand.significant++;
      if (difference<12 && error>=48) strand.introduced++;
      if (mask[index][i+3]>=224) {
        strand.covered++;
        if (difference<48) strand.stillPainted++;
        // A short foreground crossing can disappear in the aggregate score
        // for a long stroke. Reject it if lifting the ink changes the crossing.
        if (difference<12 && error>=48) strand.coveredByForeground++;
      }
      if (mask[index][i+3]===0 && difference>=48) strand.outsideInk++;
    }
    if (strands.some(strand=>strand.coveredByForeground>=4)) return {rejection:'foreground-overlap'};
    if (!strands.every(({significant,covered,residual,removal,introduced,stillPainted,outsideInk})=>
      significant>=16 && covered>=16 && residual<=removal*.10 && introduced<=significant*.025 &&
      stillPainted<=covered*.025 && outsideInk<=significant*.025)) return {rejection:'render-mismatch'};
    const sum=key=>strands.reduce((total,strand)=>total+strand[key],0);
    return {
      renderScale:scale,removedInkPixelDifference:sum('removal'),recomposedPixelDifference:sum('residual'),
      inkCorePixels:sum('covered'),inkCorePixelsWithoutVisibleRemoval:sum('stillPainted'),
      ...(ink.parallelSpacing ? {strands} : {}),
    };
  });
}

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

async function readPageTexts(bytes) {
  return withPdf(bytes,async pdf=>{
    const result=[];
    for (let number=1;number<=pdf.numPages;number++) {
      const page=await pdf.getPage(number);
      const viewport=page.getViewport({scale:1});
      const {items}=await page.getTextContent();
      const runs=items.flatMap(item=>{
        const value=normalizeText(item.str??'');
        if (!value) return [];
        const [x,y]=viewport.convertToViewportPoint(item.transform[4],item.transform[5]);
        return [{value,x,y}];
      });
      result.push({value:runs.map(run=>run.value).join(''),runs,width:viewport.width,height:viewport.height});
    }
    return result;
  });
}

export async function matchMarginPaperText(originalPapers, referenceBytes, pages) {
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
  const reference=await readPageTexts(referenceBytes);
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
  const matchesColor=(index,minimumAlpha)=>{
    const alpha=(255-data[index+dominant])/delta[dominant];
    return alpha>=minimumAlpha && delta.every((channel,i)=>Math.abs(data[index+i]-(255-alpha*channel))<=7);
  };
  const matches=([x,y],minimumAlpha,radius)=>{
    const centerX=Math.floor(x*inkRenderScale), centerY=Math.floor((top-y)*inkRenderScale);
    if (!(centerX>=0 && centerX<width && centerY>=0 && centerY<height)) return false;
    for (let row=Math.max(0,centerY-radius);row<=Math.min(height-1,centerY+radius);row++) {
      for (let col=Math.max(0,centerX-radius);col<=Math.min(width-1,centerX+radius);col++) {
        if ((row-centerY)**2+(col-centerX)**2>radius**2) continue;
        if (matchesColor((row*width+col)*4,minimumAlpha)) return true;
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
      if (matches(sample,0.22,6)) strong++;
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

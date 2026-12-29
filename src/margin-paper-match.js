const assets=new URL('./vendor/pdfjs/',import.meta.url);

const normalizeText=value=>value.normalize('NFKC').replace(/[\s\p{P}\p{C}]/gu,'');

async function readPageTexts(bytes) {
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
    loading=getDocument({data:new Uint8Array(bytes),worker,cMapUrl,cMapPacked:true,standardFontDataUrl,
      disableFontFace:true,disableWorkerRendering:true,stopAtErrors:true});
    const pdf=await loading.promise;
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
  } finally {
    try { await loading?.destroy(); }
    finally { worker?.destroy(); port?.terminate(); }
  }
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
  const counts=new Map();
  for (const page of matches) counts.set(page,(counts.get(page)??0)+1);
  return matches.map((page,index)=>{
    if (counts.get(page)!==1 || page==null) return null;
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
        if (extraHeight>1 && aligned.some(candidate=>Math.abs(candidate.y-expectedY-extraHeight)<=0.5)) {
          shiftedRows.add(Math.round(run.y));
        }
        continue;
      }
      confirmedRows.add(Math.round(run.y));
      confirmedBands.add(preceding.length);
    }
    return {page,confirmedRows:confirmedRows.size,confirmedBands:confirmedBands.size,
      ...(extraHeight>1 ? {extraHeight,rowsShiftedByExtraHeight:shiftedRows.size} : {})};
  });
}

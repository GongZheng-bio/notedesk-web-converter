import {getDocument,PDFWorker} from './vendor/pdfjs/pdf.min.mjs';

const assets=new URL('./vendor/pdfjs/',import.meta.url);

class WorkerCanvasFactory {
  getNoAlphaContext(canvas) {
    return canvas.getContext('2d',{alpha:false});
  }
  create(width,height) {
    const canvas=new OffscreenCanvas(width,height);
    return {canvas,context:canvas.getContext('2d')};
  }
  reset({canvas},width,height) {
    canvas.width=width;
    canvas.height=height;
  }
  destroy(surface) {
    this.reset(surface,0,0);
    surface.canvas=surface.context=null;
  }
}

export async function renderOneNotePaper(bytes) {
  const port=new Worker(new URL('pdf.worker.min.mjs',assets),{type:'module'});
  const worker=PDFWorker.create({port});
  let loading;
  try {
    loading=getDocument({
      data:bytes.slice(),worker,CanvasFactory:WorkerCanvasFactory,
      cMapUrl:new URL('cmaps/',assets).href,
      standardFontDataUrl:new URL('standard_fonts/',assets).href,
      wasmUrl:new URL('wasm/',assets).href,
      iccUrl:new URL('iccs/',assets).href,
      useWorkerFetch:true,disableFontFace:true,disableWorkerRendering:true,stopAtErrors:true,
    });
    const pdf=await loading.promise;
    if (pdf.numPages!==1) throw Error('OneNote 底图渲染需要单页 PDF');
    const page=await pdf.getPage(1);
    const size=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:Math.min(2,4096/Math.max(size.width,size.height))});
    const canvas=new OffscreenCanvas(Math.ceil(viewport.width),Math.ceil(viewport.height));
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
    return new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
  } finally {
    try {
      await loading?.destroy();
    } finally {
      worker.destroy();
      port.terminate();
    }
  }
}

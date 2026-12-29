import {zipBlobs} from './archive.js';
import {convert} from './converter.js?v=11';
self.addEventListener('message', async ({data}) => {
  const {file, target, options, results} = data;
  try {
    if (results) {
      self.postMessage({zip:await zipBlobs(results)});
    }
    else {
      if (target==='onenote' && options?.experimentalOneNote) {
        const {renderOneNotePaper}=await import('./onenote-paper.js');
        options.renderOneNotePaper=renderOneNotePaper;
      }
      const result = await convert(file,target,options);
      const bytes = result.bytes.byteLength === result.bytes.buffer.byteLength ? result.bytes : result.bytes.slice();
      self.postMessage({...result,bytes},[bytes.buffer]);
    }
  } catch (error) { self.postMessage({error:error.message || '处理失败',report:error.report}); }
});


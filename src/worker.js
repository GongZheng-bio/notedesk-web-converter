import {convert, zipDownloads} from './converter.js';
self.addEventListener('message', async ({data}) => {
  const {file, target, options, results} = data;
  try {
    if (results) {
      if (results.reduce((size, row) => size + row.blob.size, 0) >= 256 * 1024 ** 2) throw Error('ZIP 超过 256 MB，请分批下载');
      const entries = await Promise.all(results.map(async ({name, blob}) => ({name, bytes: new Uint8Array(await blob.arrayBuffer())})));
      self.postMessage({zip:zipDownloads(entries)});
    }
    else {
      const result = await convert(file,target,options);
      const bytes = result.bytes.byteLength === result.bytes.buffer.byteLength ? result.bytes : result.bytes.slice();
      self.postMessage({...result,bytes},[bytes.buffer]);
    }
  } catch (error) { self.postMessage({error:error.message || '处理失败'}); }
});


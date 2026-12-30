const pdfInkWidthsPath='notedesk/pdf-ink-widths.v1';
const pdfInkWidthsChunkSize=5_000_000;

export function readPdfInkWidths(files, root) {
  const prefix=root+pdfInkWidthsPath;
  const decoder=new TextDecoder();
  const widths=new Map();
  for (const [path, bytes] of files) {
    if (!path.startsWith(prefix) || !/^(?:\.[1-9]\d*)?\.json$/.test(path.slice(prefix.length))) continue;
    try {
      const index=JSON.parse(decoder.decode(bytes));
      if (!index || typeof index!=='object' || Array.isArray(index)) continue;
      for (const [key, row] of Object.entries(index)) {
        // Ambiguous records must never override a stroke's native widths.
        widths.set(key,widths.has(key) ? null : row);
      }
    } catch { /* A damaged optional chunk does not invalidate the others. */ }
  }
  return widths;
}

export function writePdfInkWidths(include) {
  const encoder=new TextEncoder();
  const widthPlans=new Map();
  let chunk=[], size=2, index=0;
  function flush() {
    if (!chunk.length) return;
    const path=pdfInkWidthsPath+(index ? '.'+index : '')+'.json';
    include(path,encoder.encode('{'+chunk.join(',')+'}'));
    index++;
    chunk=[];
    size=2;
  }
  return {
    widthPlans,
    add(key, row) {
      if (row.widths) widthPlans.set(key,row.widths);
      // Generated stroke IDs and serialized numeric values are ASCII.
      const entry=JSON.stringify(key)+':'+JSON.stringify(row);
      if (size+entry.length+(chunk.length ? 1 : 0)>pdfInkWidthsChunkSize) flush();
      size+=entry.length+(chunk.length ? 1 : 0);
      chunk.push(entry);
    },
    flush,
  };
}


import {concat,crc32} from './archive.js';
import {rgb} from './vendor/pdf-lib.mjs';

// A round-ended stroke can cover nearby text and photos in FreeNotes.
const word=n=>Uint8Array.of(n>>>24,n>>>16,n>>>8,n);
function chunk(type,data) {
  const body=concat([new TextEncoder().encode(type),data]);
  return concat([word(data.length),body,word(crc32(body))]);
}
export async function backplate(color,aspect=0) {
  const height=aspect?64:1, width=aspect?Math.max(1,Math.min(512,Math.round(height*aspect))):1;
  const pixels=new Uint8Array(height*(width*4+1));
  for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
    const dx=Math.max(0,height/2-Math.min(x+.5,width-x-.5));
    const coverage=aspect?Math.max(0,Math.min(1,height/2+.5-Math.hypot(dx,y+.5-height/2))):1;
    pixels.set([color>>>16,color>>>8,color,Math.round((color>>>24)*coverage)],y*(width*4+1)+1+x*4);
  }
  const stream=new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'));
  return concat([Uint8Array.of(137,80,78,71,13,10,26,10),
    chunk('IHDR',concat([word(width),word(height),Uint8Array.of(8,6,0,0,0)])),
    chunk('IDAT',new Uint8Array(await new Response(stream).arrayBuffer())),chunk('IEND',new Uint8Array())]);
}

// Render simple path-only templates without relying on a canvas in workers.
export function ruledPaper(page,bytes) {
  if(bytes.length>100000) return false;
  const svg=new TextDecoder().decode(bytes);
  if(!svg.includes('viewBox="0 0 560 792"') || /transform=|<g |<rect/.test(svg)) return false;
  const paths=[...svg.matchAll(/<path[^>]*>/g)].map(([tag])=>({tag,d:/ d="([MLHZ0-9. ]+)"/.exec(tag)?.[1]}));
  if(!paths.length || paths.some(p=>!p.d)) return false;
  const dark=rgb(57/255,57/255,57/255);
  for(const {tag,d} of paths) {
    const faint=tag.includes('stroke-opacity="0.18"');
    const style=tag.includes('fill="#393939"')?{color:dark}:{borderWidth:.35,borderColor:faint?rgb(0,0,0):dark,borderOpacity:faint ? .18 : 1};
    page.drawSvgPath(d,{y:page.getHeight(),scale:page.getWidth()/560,...style});
  }
  return true;
}

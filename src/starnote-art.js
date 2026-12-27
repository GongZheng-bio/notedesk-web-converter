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

// Simple seal covers use page-sized clipping and an axis-aligned paper band.
// Keep the artwork as PDF paths, avoiding a full-resolution PNG round trip.
export function sealCover(page,bytes) {
  if(bytes.length>32768) return false;
  const svg=new TextDecoder().decode(bytes);
  const body=svg.split('<defs>')[0];
  if(!body.includes('viewBox="0 0 594 840"') || /transform=|style=|<(?!svg |g |\/g>|path |rect )/.test(body)) return false;
  const tags=body.match(/<(?:rect|path) [^>]+>/g)??[];
  if(tags.length!==6 || !tags[0].includes('fill="#00000000"') ||
    !svg.includes('<feOffset dy="2"') || !svg.includes('stdDeviation="2"')) return false;
  const attr=(tag,key)=>new RegExp(' '+key+'="([^"]+)"').exec(tag)?.[1];
  const rects=tags.slice(1,3).map(t=>['x','y','width','height'].map(k=>Number(attr(t,k)??0)));
  const paths=tags.slice(3).map(t=>attr(t,'d'));
  if(rects.some(r=>!r.every(v=>Number.isFinite(v)&&v>=0&&v<=840)) ||
    paths.some(d=>!/^M[MLCHVZ0-9. ,\-]+$/.test(d??'')) ||
    attr(tags[1],'fill')!=='black'||attr(tags[2],'fill')!=='white'||
    attr(tags[3],'fill')!=='black'||tags.slice(4).some(t=>attr(t,'stroke')!=='black')) return false;
  const [alpha,fill,a,b,w,v]=[attr(tags[1],'fill-opacity'),attr(tags[3],'fill-opacity'),
    ...tags.slice(4).map(t=>attr(t,'stroke-opacity')),...tags.slice(4).map(t=>attr(t,'stroke-width'))].map(Number);
  if(![alpha,fill,a,b,w,v].every(n=>n>=0&&n<=1)) return false;
  const height=page.getHeight(), scale=page.getWidth()/594, sy=height/840;
  const black=rgb(0,0,0);
  function box([x,y,width,h],color,opacity) {
    page.drawRectangle({x:x*scale,y:height-(y+h)*sy,width:width*scale,height:h*sy,color,opacity});
  }
  box(rects[0],black,alpha);
  const [x,y,width,h]=rects[1];
  // Approximate the two-unit Gaussian drop shadow outside the opaque band.
  for(let i=0;i<8;i++) {
    const tail=z=>0.055*(1-Math.tanh(0.8*z/2));
    box([x,y-i-1,width,1],black,tail(i+2.5));
    box([x,y+h+i,width,1],black,tail(i-1.5));
  }
  box(rects[1],rgb(1,1,1),1);
  page.drawSvgPath(paths[0],{y:height,scale,color:black,opacity:fill});
  for(let i=0;i<2;i++) page.drawSvgPath(paths[i+1],{y:height,scale,borderColor:black,borderOpacity:[a,b][i],borderWidth:[w,v][i]});
  return true;
}

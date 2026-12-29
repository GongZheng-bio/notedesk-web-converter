// A broad nib is narrow along the writing direction and wide across it.
// Skip repeated pen-down points when estimating the tangent.
export function nibFactors(line,pressure) {
  let before=0, after=0;
  const same=(a,b)=>a[0]===b[0] && a[1]===b[1];
  return line.map((p,i)=>{
    if(i && !same(line[i-1],p)) before=i-1;
    after=Math.max(after,i);
    while(after+1<line.length && same(line[after],p)) after++;
    const [x,y]=line[before], [u,v]=line[after];
    const angle=Math.atan2(v-y,u-x);
    return pressure[i]*Math.hypot(.24*Math.cos(angle),Math.sin(angle));
  });
}

// A single continuous stroke with short transverse passes in its end zones.
// This keeps the marker editable in formats with round caps only.
export function flatMarker(line,width) {
  const lengths=[0];
  for(let i=1;i<line.length;i++) lengths.push(lengths[i-1]+Math.hypot(line[i][0]-line[i-1][0],line[i][1]-line[i-1][1]));
  const total=lengths.at(-1);
  if(!(width>0 && total>width)) return null;
  const path=[], factors=[];
  let index=1;
  function cross(distance,offset,factor) {
    while(index<line.length-1 && lengths[index]<distance) index++;
    const [x,y]=line[index-1], [u,v]=line[index];
    const len=lengths[index]-lengths[index-1], t=(distance-lengths[index-1])/len;
    path.push([x+t*(u-x)-offset*(v-y)/len,y+t*(v-y)+offset*(u-x)/len]);
    factors.push(factor);
  }
  function end(reverse) {
    for(let i=0;i<3;i++) {
      const d=(reverse ? total-.5*width : .14*width)+i*.18*width;
      const side=(i%2 ? -1 : 1)*.36*width;
      cross(d,side,.28);
      cross(d,-side,.28);
    }
  }
  end(false);
  cross(.5*width,0,1);
  for(let i=index;i<line.length && lengths[i]<total-.5*width;i++) {
    path.push(line[i]);factors.push(1);
  }
  cross(total-.5*width,0,1);
  end(true);
  return {path,factors};
}

// Keep the tape body as ink. Draw the pattern with narrow, editable strokes
// clipped to its centreline. Bound the amount of decoration for long paths.
const tapePatterns=new Set([
  'TAPE_FILL_STYLE_PURE_COLOR','TAPE_FILL_STYLE_BIAS','TAPE_FILL_STYLE_GRID',
  'TAPE_FILL_STYLE_STAR','TAPE_FILL_STYLE_DOODLE','TAPE_FILL_STYLE_JIUJIU',
]);

export function isKnownStarNoteTapePattern(pattern) {
  return tapePatterns.has(pattern);
}

export function tapePaths(ink) {
  const {points,width:w,tapePattern,tapeRect}=ink;
  if(!tapePattern || !(w>0)) return [ink];
  let base=ink;
  if(tapeRect) {
    const [l,t,r,b]=tapeRect, rows=16, h=(b-t)/rows;
    const pts=Array.from({length:rows},(_,i)=>{
      const left=[l+h/2,t+(i+.5)*h],right=[r-h/2,left[1]];
      return i%2?[right,left]:[left,right];
    }).flat();
    base={...ink,points:pts,width:h*1.08,widthFactors:undefined};
  }
  const result=[base], marks=new Set();
  if(tapePattern==='TAPE_FILL_STYLE_PURE_COLOR') return result;
  function mark(points,size,opacity) {
    // White highlighter ink disappears under opaque ink in both target apps.
    const rgb=ink.color.slice(1).match(/../g).map(h=>Math.round(parseInt(h,16)*(1-opacity)+255*opacity));
    result.push({...ink,points,width:w*size,widthFactors:undefined,color:'#'+rgb.map(n=>n.toString(16).padStart(2,'0')).join(''),opacity:1});
  }
  if(tapePattern.endsWith('_BIAS')) {
    // Intersect each x+y stripe with the union of sampled brush discs.
    const pitch=w*.47, radius=w*.46, spans=new Map();
    let budget=6000;
    if(tapeRect) {
      const [l,t,r,b]=tapeRect;
      for(let k=Math.ceil((l+t)/pitch);k*pitch<r+b && budget-->0;k++) {
        const c=k*pitch;
        spans.set(c,[[Math.max(l,c-b),Math.min(r,c-t)]]);
      }
    } else for(let i=1;i<points.length && budget>0;i++) {
      const [x,y]=points[i-1], [u,v]=points[i];
      const n=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)/(w*.12)));
      for(let j=0;j<=n && budget-->0;j++) {
        const a=x+(u-x)*j/n,b=y+(v-y)*j/n,mid=Math.round((a+b)/pitch);
        for(let d=-1;d<=1;d++) {
          const c=(mid+d)*pitch, offset=(c-a-b)/2, half=Math.sqrt(radius*radius/2-offset*offset);
          if(!(half>0)) continue;
          if(!spans.has(c)) spans.set(c,[]);
          spans.get(c).push([a+offset-half,a+offset+half]);
        }
      }
    }
    for(const [c,parts] of spans) {
      const merged=[];
      for(const pair of parts.sort((a,b)=>a[0]-b[0])) {
        const last=merged.at(-1);
        if(last && pair[0]<=last[1]) last[1]=Math.max(last[1],pair[1]);
        else merged.push(pair);
      }
      for(const [l,r] of merged) {
        if(r-l>w*.04) mark([[l,c-l],[r,c-r]],.058,.4);
        if(result.length>=256) return result;
      }
    }
    return result;
  }
  const step=w*(tapePattern.endsWith('_GRID')?.24:.48);
  let budget=3000;
  for(let i=1;i<points.length && budget>0;i++) {
    const [x,y]=points[i-1], [u,v]=points[i];
    const length=Math.hypot(u-x,v-y);
    const count=Math.ceil(length/(step*.38));
    for(let j=0;j<=count && budget-->0;j++) {
      const cx=x+(u-x)*j/(count||1),cy=y+(v-y)*j/(count||1);
      const a=Math.round(cx/step), b=Math.round(cy/step);
      const key=a+','+b;
      if(marks.has(key)) continue;
      marks.add(key);
      const px=a*step, py=b*step;
      if(tapePattern.endsWith('_JIUJIU') || tapePattern.endsWith('_STAR')) {
        if((a+b)%2) continue;
        const star=tapePattern.endsWith('_STAR');
        const vertices=star?Array.from({length:11},(_,k)=>{
          const r=k%2?.07:.15;
          return [r*Math.sin(k*Math.PI/5),-r*Math.cos(k*Math.PI/5)];
        }):[[-.19,-.08],[-.12,-.15],[0,-.09],[.12,-.15],[.19,-.08],[0,.18],[-.19,-.08],[.15,-.08],[0,.1],[-.1,0],[.08,0]];
        mark(vertices.map(([dx,dy])=>[px+dx*w,py+dy*w]),.09,.92);
      } else if(tapePattern.endsWith('_DOODLE')) {
        mark([[px-w*.06,py],[px,py-w*.05],[px+w*.06,py]],.03,.36);
      } else if(tapePattern.endsWith('_GRID')) {
        mark([[px-step/2,py],[px+step/2,py]],.025,.34);
        mark([[px,py-step/2],[px,py+step/2]],.025,.34);
      } else {
        // Adjacent diagonals meet at the boundaries of the pattern cells.
        for(const sign of [-1,1]) {
          const line=[[px,py+sign*step/2],[px+sign*step/2,py]];
          if(!tapeRect || line.every(([x,y])=>x>=tapeRect[0]&&x<=tapeRect[2]&&y>=tapeRect[1]&&y<=tapeRect[3]))
            mark(line,.055,.38);
        }
      }
      if(result.length>256) return result;
    }
  }
  return result;
}

// Notability renders a two-point tape with round caps, but a longer path
// with a vertical chisel nib. Sweep short horizontal spans as one review item.
export function reviewTape(ink) {
  const {points,width,tapeRect}=ink;
  if(tapeRect) {
    const [l,t,r,b]=tapeRect, h=(b-t)/10;
    if(!(r-l>h && h>0)) return ink;
    const path=[];
    for(let i=0;i<10;i++) {
      const y=t+(i+.5)*h;
      const left=[l+h*.1,y],right=[r-h*.1,y];
      path.push(...(i%2?[right,left]:[left,right]));
    }
    return {...ink,points:path,width:h*1.1,widthFactors:undefined};
  }
  if(points.length<3 || width<=0) return ink;
  const path=[];
  let previous;
  for(const [x,y] of points) {
    const n=previous?Math.max(1,Math.ceil(Math.hypot(x-previous[0],y-previous[1])/(width*.22))):1;
    if(path.length+2*n>16000) return ink;
    for(let i=1;i<=n;i++) {
      const u=previous?previous[0]+(x-previous[0])*i/n:x;
      const v=previous?previous[1]+(y-previous[1])*i/n:y;
      const dx=(path.length%4?-.39:.39)*width;
      path.push([u-dx,v],[u+dx,v]);
    }
    previous=[x,y];
  }
  return {...ink,points:path,width:width*.92,widthFactors:undefined};
}

import {uuid} from './wire.js';

export function sheet(size, paper = null, annotations = []) {
  if (size.length !== 2 || !size.every(n => Number.isFinite(n) && n > 0 && n <= 100000)) throw Error('页面尺寸无效');
  return {size, paper, edits: [], annotations};
}

// This is the in-memory v3 model. The web converter never serializes it as a download.
export function documentModel(name, pages, originalPdf = null) {
  if (!pages.length || pages.length > 3000) throw Error('页数须在 1 到 3000 之间');
  return {version: 3, units: 'pt', name, pages, pageOrder: pages.map((_, i) => i+1), originalPdf};
}

export function stroke(points, diameters, color, opacity, blend = false) {
  if (!points.length || points.length > 100000 || !points.every(p => p.every(n => Math.abs(n) < 1e7))) throw Error('笔迹坐标无效');
  const peak = diameters.reduce((max, n) => Math.max(max, n), 0);
  if (!diameters.every(n => n >= 0) || !(peak > 0 && peak < 100000)) throw Error('笔迹宽度无效');
  return {id: uuid(), kind: 'stroke', line: 'solid', color, opacity, blend, width: peak, points, widthFactors: diameters.map(n => n/peak)};
}
// Optional archive metadata for ordinary FreeNotes ink carried through another format.
export const freeNotesInkIndexPath='notedesk/freenotes-standard-ink.v1.json';

export function hasFreeNotesStandardWidth(ink) {
  return ink.kind==='stroke' && ink.line==='solid' && ink.opacity>=.99 && !ink.blend &&
    !ink.highlighter && !ink.tapePattern && !ink.displayWidth &&
    (ink.freeNotesToolCode===1 || ink.freeNotesStandardWidth===true) &&
    (!ink.brush || ink.brush==='standard-ink' || ink.brush==='fine-pen');
}

export function restoreFreeNotesStandardWidths(pages, bytes) {
  if (!bytes?.length || bytes.length>5_000_000) return;
  let ids;
  try { ids=JSON.parse(new TextDecoder().decode(bytes)); }
  catch { return; }
  if (!Array.isArray(ids)) return;
  const marked=new Set(ids.filter(id=>typeof id==='string' && id));
  for (const page of pages) for (const ink of page.annotations) {
    if (marked.has(ink.sourceId) && hasFreeNotesStandardWidth({...ink,freeNotesStandardWidth:true})) {
      ink.freeNotesStandardWidth=true;
    }
  }
}

export function objectFailure(page, type, reason) {
  return Object.assign(new Error((page===null?'页码未知':'第 '+page+' 页')+' · '+type+' · '+reason), {objectIssue:{page,type,reason}});
}

// Values are encoded diameters in page points, before target rendering.
export function recordInkChange(changes, page, object, original, encoded, minimum = 0) {
  const widths = item => item.points.map((_,i) => item.width * (item.widthFactors?.[i] ?? 1));
  const before = widths(original), after = widths(encoded).map(n => n<=1e-12?0:Math.max(minimum,n));
  if (before.length !== after.length || before.some((n,i) => Math.abs(n-after[i]) > 1e-8)) {
    changes.push({page,object,before,after,minimum});
  }
}

export const hexColor = n => '#' + ((n >>> 0) & 0xffffff).toString(16).padStart(6, '0');

// Recover the center and perpendicular axes of an evenly sampled ellipse.
// Check every sample so a sheared or independently edited path cannot snap.
export function sampledEllipse(points) {
  if (points.length<16 || points.length%4) return;
  const quarter=points.length/4;
  const center=points[0].map((value,axis)=>(value+points[2*quarter][axis])/2);
  const u=points[0].map((value,axis)=>value-center[axis]);
  const v=points[quarter].map((value,axis)=>value-center[axis]);
  const rx=Math.hypot(...u), ry=Math.hypot(...v);
  // Imported affine transforms can round either axis to Float32.
  if (!(rx>0 && ry>0) || Math.abs(u[0]*v[0]+u[1]*v[1])>2**-22*rx*ry) return;
  if (!points.every(([x,y],index)=>{
    const t=2*Math.PI*index/points.length, c=Math.cos(t), s=Math.sin(t);
    return Math.hypot(x-center[0]-u[0]*c-v[0]*s,y-center[1]-u[1]*c-v[1]*s)<1e-6;
  })) return;
  // Compare the ellipse independently of the starting vertex or winding.
  const axes=[u[0]**2+v[0]**2,u[0]*u[1]+v[0]*v[1],u[1]**2+v[1]**2];
  return {center,rx,ry,angle:Math.atan2(u[1],u[0])*180/Math.PI,axes};
}

// Exact native curves are sampled uniformly, but each reader can use a
// different number of samples. Recover and validate the quadratic handle.
export function sampledQuadratic(points) {
  if (points.length<3) return;
  const last=points.length-1, middle=Math.floor(last/2), t=middle/last;
  const start=points[0], end=points[last];
  const control=points[middle].map((value,axis)=>
    (value-start[axis]*(1-t)**2-end[axis]*t**2)/(2*t*(1-t)));
  if (points.every((point,index)=>{
    const t=index/last;
    return point.every((value,axis)=>Math.abs(value-(
      start[axis]*(1-t)**2+2*control[axis]*t*(1-t)+end[axis]*t**2
    ))<1e-6);
  })) return [start,control,end];
}


// The native layer renders above its PDF background. Earlier items can cross
// the boundary only when the exporter can rule out a visual conflict.
export function partitionNative(pages, canLift, {canCrossPdf, bounds}) {
  const native = [];
  const background = pages.map(page => {
    let first = page.annotations.length;
    while (first > 0 && canLift(page.annotations[first-1], page)) first--;
    if (canCrossPdf && first > 0) {
      const lifted=[], flattened=[];
      const pdfBounds=paintBoundsIndex(page.size);
      for (let i=first-1;i>=0;i--) {
        const item=page.annotations[i];
        if (canLift(item,page) && canCrossPdf(item) && !pdfBounds.overlaps(bounds(item))) lifted.push(item);
        else {
          flattened.push(item);
          pdfBounds.add(bounds(item));
        }
      }
      native.push(lifted.reverse().concat(page.annotations.slice(first)));
      return {...page,annotations:flattened.reverse()};
    }
    native.push(page.annotations.slice(first));
    return {...page, annotations:page.annotations.slice(0,first)};
  });
  return {native, background, nativeStrokes:native.reduce((total, page) => total + page.length, 0)};
}

// Runs use Unicode character offsets, including unstyled gaps between runs.
export function* styledSpans(item) {
  const chars=[...item.text];
  let at=0;
  for(const run of item.runs??[]) {
    if(!Number.isInteger(run.start) || !Number.isInteger(run.end) || run.start<at || run.end<=run.start || run.end>chars.length) throw Error('文字样式范围无效');
    if(run.start>at) yield [chars.slice(at,run.start).join(''),item];
    yield [chars.slice(run.start,run.end).join(''),{...item,...run}];
    at=run.end;
  }
  if(at<chars.length) yield [chars.slice(at).join(''),item];
}

export function displayPaths(ink) {
  if (ink.kind!=='stroke') return [ink];
  if (ink.parallelSpacing && ink.points.length === 2) {
    const [[x,y],[endX,endY]] = ink.points;
    const dx = endX-x, dy = endY-y;
    const length = Math.hypot(dx,dy);
    if (length > 0) {
      const offset = ink.parallelSpacing / (2 * length);
      const strokeWidth=ink.parallelStrokeWidth ?? Math.min(ink.width/3,ink.parallelSpacing/3);
      return [-offset,offset].map(side => ({...ink,parallelSpacing:undefined,
        points:ink.points.map(([px,py]) => [px-dy*side,py+dx*side]),
        width:strokeWidth,
      }));
    }
  }
  // NoteDesk-encoded markers have a fixed offset even at tapered tips.
  // Applying the generic 1.5 multiplier here would widen the tips on re-export.
  if (ink.sourceHighlighter==='freenotes' && ink.starMarkerScale>0) {
    const decode=diameter=>Math.max(0,2*diameter-4/ink.starMarkerScale);
    const width=decode(ink.width);
    if (width>0) return [{...ink,width,sourceHighlighter:undefined,starMarkerScale:undefined,
      widthFactors:ink.widthFactors?.map(factor=>decode(ink.width*factor)/width)}];
  }
  // FreeNotes' highlighter paints wider than the stored diameter. Calibrated
  // against the original and the corresponding stroke in the destination app.
  const width = ink.displayWidth ?? (ink.sourceHighlighter === 'freenotes' ? ink.width*1.5 : ink.width);
  return [width===ink.width ? ink : {...ink,width,sourceHighlighter:undefined}];
}

// StarNote stores snapped highlighter lines as type 40 geometry.
export function starUnderlayMarker(item) {
  return item.kind==='stroke' && item.behindContent && !item.shadow && !item.tapePattern &&
    (item.sourceType===15 && item.highlighter && item.blend ||
      item.sourceType===40 && item.starGeometry==='line');
}

export function paintBounds(item) {
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  const include=([x,y])=>{
    left=Math.min(left,x); top=Math.min(top,y);
    right=Math.max(right,x); bottom=Math.max(bottom,y);
  };
  if (item.kind==='text' || item.kind==='image') {
    const box=item.glyphBounds??item.rect;
    if (!box) return null;
    const [x,y,u,v]=box;
    const angle=(item.rotation??0)*Math.PI/180;
    const cx=(x+u)/2, cy=(y+v)/2;
    for(const [px,py] of [[x,y],[x,v],[u,y],[u,v]]) {
      include([cx+(px-cx)*Math.cos(angle)-(py-cy)*Math.sin(angle),
        cy+(px-cx)*Math.sin(angle)+(py-cy)*Math.cos(angle)]);
    }
  } else {
    for(const point of item.points??[]) include(point);
    for(const command of item.path??[]) for(const point of command.points) include(point);
    if(item.tapeRect) {
      const [x,y,u,v]=item.tapeRect;
      include([x,y]); include([u,v]);
    }
  }
  const pad=item.width??0;
  const bounds=[left-pad,top-pad,right+pad,bottom+pad];
  return bounds.every(Number.isFinite)?bounds:null;
}

export function mayOverlap(a,b) {
  return !a || !b || (a[0]<=b[2] && a[2]>=b[0] && a[1]<=b[3] && a[3]>=b[1]);
}

export function paintBoundsIndex([width,height]) {
  const divisions=32;
  const cells=new Map();
  let unknown=false, size=0;
  const cell=(coordinate,extent)=>Math.max(0,Math.min(divisions-1,Math.floor(coordinate/extent*divisions)));
  function* coveredCells([left,top,right,bottom]) {
    for(let y=cell(top,height);y<=cell(bottom,height);y++) {
      for(let x=cell(left,width);x<=cell(right,width);x++) yield y*divisions+x;
    }
  }
  return {
    add(bounds) {
      for(const box of bounds) {
        size++;
        if(!box) {unknown=true; continue;}
        for(const key of coveredCells(box)) {
          let entries=cells.get(key);
          if(!entries) cells.set(key,entries=[]);
          entries.push(box);
        }
      }
    },
    overlaps(bounds) {
      return bounds.some(box=>{
        if(!size) return false;
        if(!box || unknown) return true;
        for(const key of coveredCells(box)) {
          if(cells.get(key)?.some(other=>mayOverlap(box,other))) return true;
        }
        return false;
      });
    },
  };
}

export function dashStyle(item) {
  const pattern = item.dashPattern;
  const valid = Array.isArray(pattern) && pattern.length > 0 && pattern.length <= 256 &&
    pattern.every(n=>Number.isFinite(n) && n>=0) && pattern.some(n=>n>0);
  return {
    pattern:valid ? pattern : item.line==='dotted' ? [0.01,item.width*3] : [item.width*4,item.width*3],
    phase:Number.isFinite(item.dashPhase) && item.dashPhase>=0 ? item.dashPhase : 0,
  };
}

// Split in page coordinates and interpolate pressure at each dash boundary.
export function dashRuns(ink) {
  const {pattern,phase}=dashStyle(ink);
  const first=ink.points[0];
  if (!first) return [];
  if (ink.points.every(([x,y])=>x===first[0] && y===first[1])) {
    const factor=ink.points.reduce((max,_,i)=>Math.max(max,ink.widthFactors?.[i]??1),0);
    return [[ [...first,factor] ]];
  }
  const intervals=pattern.length%2 ? [...pattern,...pattern] : pattern;
  let index=0, offset=phase%intervals.reduce((sum,n)=>sum+n,0);
  while (index<intervals.length-1 && offset>0 && offset>=intervals[index]) {
    offset-=intervals[index++];
  }
  let remaining=Math.max(0,intervals[index]-offset);
  let run=[], runs=[], samples=0;
  const flush=()=>{if(run.length) runs.push(run); run=[];};
  const append=(a,b,t,w,v)=>{
    if (++samples>250000) throw Error('虚线分段过多');
    run.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,w+(v-w)*t]);
  };
  for(let i=1;i<ink.points.length;i++) {
    const a=ink.points[i-1], b=ink.points[i];
    const length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const w=ink.widthFactors?.[i-1]??1, v=ink.widthFactors?.[i]??1;
    if(!length) continue;
    for(let at=0;at<=length;) {
      const on=index%2===0;
      if(remaining===0) {
        if(on && !run.length && intervals[index]===0) append(a,b,at/length,w,v);
        if(on) flush();
        index=(index+1)%intervals.length;
        remaining=intervals[index];
        continue;
      }
      if(at===length) break;
      if(on && !run.length) append(a,b,at/length,w,v);
      const distance=Math.min(remaining,length-at);
      const next=at+distance;
      if(next===at) throw Error('虚线间距低于坐标精度');
      if(on) append(a,b,next/length,w,v);
      at=next;
      remaining-=distance;
      if(at===length && i<ink.points.length-1) break;
    }
  }
  flush();
  return runs;
}

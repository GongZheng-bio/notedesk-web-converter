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
export function objectFailure(page, type, reason) {
  return Object.assign(new Error((page===null?'页码未知':'第 '+page+' 页')+' · '+type+' · '+reason), {objectIssue:{page,type,reason}});
}

// Values are encoded diameters in page points, before target rendering.
export function recordInkChange(changes, page, object, original, encoded, minimum = 0) {
  const widths = item => item.points.map((_,i) => item.width * (item.widthFactors?.[i] ?? 1));
  const before = widths(original), after = widths(encoded).map(n => Math.max(minimum,n));
  if (before.length !== after.length || before.some((n,i) => Math.abs(n-after[i]) > 1e-8)) {
    changes.push({page,object,before,after,minimum});
  }
}

export const hexColor = n => '#' + ((n >>> 0) & 0xffffff).toString(16).padStart(6, '0');


// A native layer renders above its PDF background. Lift only a contiguous
// suffix so text or images never switch stacking order with lower strokes.
export function partitionNative(pages, canLift = ink => ink.kind === 'stroke' && ink.line === 'solid') {
  const native = [];
  const background = pages.map(page => {
    let first = page.annotations.length;
    while (first > 0 && canLift(page.annotations[first-1], page)) first--;
    native.push(page.annotations.slice(first));
    return {...page, annotations:page.annotations.slice(0,first)};
  });
  return {native, background, nativeStrokes:native.reduce((total, page) => total + page.length, 0)};
}

export function displayPaths(ink) {
  if (ink.kind!=='stroke') return [ink];
  if (ink.parallelSpacing && ink.points.length === 2) {
    const [[x,y],[endX,endY]] = ink.points;
    const dx = endX-x, dy = endY-y;
    const length = Math.hypot(dx,dy);
    if (length > 0) {
      const offset = ink.parallelSpacing / (2 * length);
      return [-offset,offset].map(side => ({...ink,parallelSpacing:undefined,
        points:ink.points.map(([px,py]) => [px-dy*side,py+dx*side]),
        width:Math.min(ink.width/3,ink.parallelSpacing/3),
      }));
    }
  }
  // FreeNotes' highlighter paints wider than the stored diameter. Calibrated
  // against the original and the corresponding stroke in the destination app.
  const width = ink.displayWidth ?? (ink.sourceHighlighter === 'freenotes' ? ink.width*1.5 : ink.width);
  return [width===ink.width ? ink : {...ink,width,sourceHighlighter:undefined}];
}

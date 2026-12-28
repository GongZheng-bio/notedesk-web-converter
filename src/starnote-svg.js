const decode=new TextDecoder();

// Interpret only local drawing primitives. Never load a document's SVG as
// markup or resolve external images, styles, links or attachment paths.
export async function vectorImage(bytes) {
  if (bytes.length>2000000) throw Error('StarNote SVG 资源过大');
  const unsupported=()=>Error('StarNote SVG 含有无法保留的绘图指令或属性');
  const text=decode.decode(bytes).trim();
  const document=/^<svg\b([^<>]*)>([\s\S]*)<\/svg\s*>$/.exec(text);
  if (!document) throw unsupported();
  const color=/^(?:#[0-9a-f]{3,4}|#[0-9a-f]{6}(?:[0-9a-f]{2})?|black|white|none)$/i;
  function attributes(text,allowed) {
    const result=new Map();
    const tokens=/\s+([\w-]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/y;
    const input=text.trimEnd();
    let offset=0;
    while (offset<input.length) {
      tokens.lastIndex=offset;
      const row=tokens.exec(input);
      if (!row || !allowed.includes(row[1]) || result.has(row[1])) throw unsupported();
      result.set(row[1],row[2]??row[3]);
      offset=tokens.lastIndex;
    }
    return result;
  }
  const root=attributes(document[1],['width','height','viewBox','fill','xmlns','preserveAspectRatio']);
  const parseLength=value=>{
    const match=/^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|pc|mm|cm|in)?$/i.exec(value??'');
    if (!match) throw unsupported();
    const factors={px:1,pt:96/72,pc:16,mm:96/25.4,cm:96/2.54,in:96};
    return Number(match[1])*(factors[(match[2]??'px').toLowerCase()]??1);
  };
  const parseViewBox=value=>{
    const values=[];let end=0;
    for(const match of value.matchAll(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi)) {
      const gap=value.slice(end,match.index);
      if(values.length===0?gap.trim()!=='' : !/^\s*(?:,\s*)?$/.test(gap)||(!gap&&!/^[+-]/.test(match[0]))) throw unsupported();
      values.push(Number(match[0]));end=match.index+match[0].length;
    }
    if(values.length!==4||end!==value.length||!values.every(Number.isFinite)) throw unsupported();
    return values;
  };
  const w=parseLength(root.get('width')),h=parseLength(root.get('height'));
  const viewBox=root.has('viewBox')?parseViewBox(root.get('viewBox')):null;
  if (!(w>0&&h>0&&w<=4096&&h<=4096) ||
      (root.has('viewBox') && !(viewBox[2]>0&&viewBox[3]>0)) ||
      (root.has('xmlns') && root.get('xmlns')!=='http://www.w3.org/2000/svg')) throw unsupported();
  const aspect=(root.get('preserveAspectRatio')??'xMidYMid meet').trim().split(/\s+/);
  const alignment=aspect[0]==='defer' ? aspect[1] : aspect[0];
  const mode=aspect[0]==='defer' ? aspect[2]??'meet' : aspect[1]??'meet';
  if (!['none','xMinYMin','xMidYMin','xMaxYMin','xMinYMid','xMidYMid','xMaxYMid','xMinYMax','xMidYMax','xMaxYMax'].includes(alignment)||
      !['meet','slice'].includes(mode)||aspect.length>(aspect[0]==='defer'?3:2)) throw unsupported();
  const elements=[];
  const geometryKeys={path:['d'],rect:['x','y','width','height'],circle:['cx','cy','r'],ellipse:['cx','cy','rx','ry'],
    line:['x1','y1','x2','y2'],polyline:['points'],polygon:['points']};
  const tags=/<(path|rect|circle|ellipse|line|polyline|polygon)\b([^<>]*?)\/>/g;
  const pointNumber=/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi;
  let end=0;
  for (const match of document[2].matchAll(tags)) {
    if (document[2].slice(end,match.index).trim()) throw unsupported();
    const [,tag,raw]=match;
    const attr=attributes(raw,['fill','stroke','fill-opacity','stroke-opacity','stroke-width','fill-rule','clip-rule',
      'stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset',...geometryKeys[tag]]);
    const fill=attr.get('fill')??root.get('fill')??'black', stroke=attr.get('stroke')??'none';
    const fillRule=attr.get('fill-rule')??'nonzero';
    const fillOpacity=Number(attr.get('fill-opacity')??1), strokeOpacity=Number(attr.get('stroke-opacity')??1);
    const width=Number(attr.get('stroke-width')??1);
    const cap=attr.get('stroke-linecap')??'butt', join=attr.get('stroke-linejoin')??'miter';
    const miterLimit=Number(attr.get('stroke-miterlimit')??4);
    let dash=[];
    const dashValue=attr.get('stroke-dasharray')??'none';
    if(dashValue!=='none') {
      const values=dashValue.trim().split(/[\s,]+/).map(Number);
      if(!values.length||values.some(value=>!Number.isFinite(value)||value<0)||values.every(value=>value===0)) throw unsupported();
      dash=values.length%2?values.concat(values):values;
    }
    const dashOffset=Number(attr.get('stroke-dashoffset')??0);
    if (!color.test(fill)||!color.test(stroke)||!['nonzero','evenodd'].includes(fillRule)||
        ![fillOpacity,strokeOpacity].every(n=>n>=0&&n<=1)||!Number.isFinite(width)||width<0||
        !['butt','round','square'].includes(cap)||!['miter','round','bevel'].includes(join)||
        !Number.isFinite(miterLimit)||miterLimit<1||!Number.isFinite(dashOffset)) throw unsupported();
    let geometry;
    if (tag==='path') {
      geometry=attr.get('d');
      if (!geometry?.trim()) throw unsupported();
    } else if (tag==='polyline' || tag==='polygon') {
      const points=attr.get('points')?.trim()??'';
      geometry=[];
      let offset=0;
      for (const match of points.matchAll(pointNumber)) {
        const gap=points.slice(offset,match.index);
        if (geometry.length===0 ? gap!=='' : !/^\s*(?:,\s*)?$/.test(gap) || (!gap && !/^[+-]/.test(match[0]))) throw unsupported();
        geometry.push(Number(match[0]));
        offset=match.index+match[0].length;
      }
      if (!geometry.length || geometry.length%2 || offset!==points.length || !geometry.every(Number.isFinite)) throw unsupported();
    } else {
      geometry=geometryKeys[tag].map(key=>Number(attr.get(key)??0));
      if (!geometry.every(Number.isFinite) || (tag!=='line' && geometry.slice(2).some(value=>value<0))) throw unsupported();
    }
    elements.push({tag,geometry,fill,stroke,fillRule,fillOpacity,strokeOpacity,width,cap,join,miterLimit,dash,dashOffset});
    end=match.index+match[0].length;
  }
  if (!elements.length || document[2].slice(end).trim()) throw unsupported();
  if (typeof OffscreenCanvas==='undefined'||typeof Path2D==='undefined') throw Error('当前环境不能渲染 StarNote SVG');
  const factor=Math.min(3,2400/Math.max(w,h));
  const canvas=new OffscreenCanvas(Math.ceil(w*factor),Math.ceil(h*factor)), ctx=canvas.getContext('2d');
  if(viewBox) {
    if (alignment==='none') ctx.setTransform(canvas.width/viewBox[2],0,0,canvas.height/viewBox[3],
      -viewBox[0]*canvas.width/viewBox[2],-viewBox[1]*canvas.height/viewBox[3]);
    else {
      const fit=mode==='slice'?Math.max:Math.min;
      const scale=fit(canvas.width/viewBox[2],canvas.height/viewBox[3]);
      const x=alignment.includes('xMin')?0:alignment.includes('xMax')?canvas.width-viewBox[2]*scale:(canvas.width-viewBox[2]*scale)/2;
      const y=alignment.includes('YMin')?0:alignment.includes('YMax')?canvas.height-viewBox[3]*scale:(canvas.height-viewBox[3]*scale)/2;
      ctx.setTransform(scale,0,0,scale,x-viewBox[0]*scale,y-viewBox[1]*scale);
    }
  } else ctx.scale(canvas.width/w,canvas.height/h);
  for (const {tag,geometry,fill,stroke,fillRule,fillOpacity,strokeOpacity,width,cap,join,miterLimit,dash,dashOffset} of elements) {
    const path=tag==='path'?new Path2D(geometry):new Path2D();
    if (tag==='rect') {
      if (!geometry[2] || !geometry[3]) continue;
      path.rect(...geometry);
    }
    if (tag==='circle' || tag==='ellipse') {
      const [x,y,rx,ry=rx]=geometry;
      if (!rx || !ry) continue;
      path.ellipse(x,y,rx,ry,0,0,2*Math.PI);
      path.closePath();
    }
    if (tag==='line' || tag==='polyline' || tag==='polygon') {
      path.moveTo(geometry[0],geometry[1]);
      for (let i=2;i<geometry.length;i+=2) path.lineTo(geometry[i],geometry[i+1]);
      if (tag==='polygon') path.closePath();
    }
    if (tag!=='line' && fill!=='none') {
      ctx.globalAlpha=fillOpacity;
      ctx.fillStyle=fill;
      ctx.fill(path,fillRule);
    }
    if (stroke!=='none' && width>0) {
      ctx.globalAlpha=strokeOpacity;
      ctx.strokeStyle=stroke;
      ctx.lineWidth=width;
      ctx.lineCap=cap;
      ctx.lineJoin=join;
      ctx.miterLimit=miterLimit;
      ctx.setLineDash(dash);
      ctx.lineDashOffset=dashOffset;
      ctx.stroke(path);
    }
  }
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
}


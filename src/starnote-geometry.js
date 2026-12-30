import {sampledEllipse, sampledQuadratic} from './model.js';

// Source feature bytes are reusable only while every painted member is
// unchanged. Keep the comparison independent of archive IDs and page order.
export function starGeometryAppearance(item) {
  return JSON.stringify([item.kind,item.starGeometry,item.shapeType,item.points,item.path,
    item.closed,item.width,item.widthFactors,item.line,item.dashPattern,item.dashPhase,
    item.color,item.opacity,item.fill,item.fillOpacity,item.behindContent,item.blend,
    item.shadow,item.brush,item.highlighter,item.tapePattern,item.displayWidth,item.parallelSpacing]);
}

// StarNote stores feature coordinates before the object's affine transform.
const samples = (n, fn) => Array.from({length:n+1}, (_,i)=>fn(i/n));
// Resolve StarNote's explicit dash lengths before the affine transform so
// target apps can retain each visible segment as editable ink.
function dashedPaths(points, pattern) {
  const intervals=pattern?.dashLineIntervals;
  if (!Array.isArray(intervals)||!intervals.length||!intervals.every(n=>Number.isFinite(n)&&n>0)) return [points];
  const cycle=intervals.length%2 ? [...intervals,...intervals] : intervals;
  const total=cycle.reduce((a,b)=>a+b,0);
  let phase=((pattern.phase||0)%total+total)%total, index=0;
  while(phase>=cycle[index]) {phase-=cycle[index];index=(index+1)%cycle.length;}
  let remaining=cycle[index]-phase, current=[], result=[], steps=0;
  for(let i=1;i<points.length;i++) {
    const a=points[i-1],b=points[i],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
    let at=0;
    while(at<length) {
      if(++steps>100000) throw Error('StarNote 虚线路径过多');
      const end=Math.min(length,at+remaining);
      const point=t=>a.map((v,k)=>v+(b[k]-v)*t/length);
      if(index%2===0) {if(!current.length) current.push(point(at));current.push(point(end));}
      remaining-=end-at;at=end;
      if(remaining<1e-9) {
        if(current.length) {result.push(current);current=[];}
        index=(index+1)%cycle.length;remaining=cycle[index];
      }
    }
  }
  if(current.length) result.push(current);
  return result;
}
// Brace shoulders and hooks are measured after the affine transform.
function bracePath([cusp,top,bottom],scaleX) {
  const shift=(a,v,k)=>a.map((x,i)=>x+k*v[i]);
  const unit=(a,b)=>{
    const delta=b.map((x,i)=>x-a[i]);
    const length=Math.hypot(...delta)||1;
    return delta.map(x=>x/length);
  };
  const axis=unit(top,bottom);
  const projection=shift(top,axis,axis.reduce((sum,x,i)=>sum+x*(cusp[i]-top[i]),0));
  const opening=unit(cusp,projection);
  function arm(base,sign) {
    const shoulder=shift(projection,unit(projection,base),20);
    const control=shift(base,axis,sign*8);
    const end=shift(shift(base,axis,sign*10),opening,10*scaleX);
    const hook=samples(12,t=>base.map((x,i)=>x+3*t*t*(1-t)*(control[i]-x)+t**3*(end[i]-x)));
    return [shoulder,...hook];
  }
  return [...arm(top,-1).reverse(),cusp,...arm(bottom,1)];
}
function paths(geometry, subtype, shapeType) {
  const p=geometry.coordinates, [a,b,c]=p;
  if (Array.isArray(a[0])) {
    const lines=[];
    // StarNote stores a closing edge for angle hit testing. Only the two rays are painted.
    const edges=shapeType==='angle' && geometry.type==='Polyline' && p.length===3 &&
      p[2][1].every((v,i)=>v===p[0][0][i]) ? p.slice(0,2) : p;
    for (const [start,end] of edges) {
      const last=lines.at(-1)?.at(-1);
      if (last && Math.hypot(last[0]-start[0],last[1]-start[1])<.001) lines.at(-1).push(end);
      else lines.push([start,end]);
    }
    return lines;
  }
  const [x,y]=a, dx=b[0]-x, dy=b[1]-y;
  if (['Circle','Oval','Arc'].includes(subtype)) {
    return [samples(72,t=>{
      const angle=c ? (c[0]+t*c[1])*Math.PI/180 : 2*Math.PI*t;
      return [x+dx*(1+Math.cos(angle))/2,y+dy*(1+Math.sin(angle))/2];
    })];
  }
  if (subtype==='Stadium'||subtype==='RoundRectangle') {
    const r=Math.min(dx,dy)*(subtype==='Stadium'?.5:.09);
    const line=[[b[0]-r,y+r],[b[0]-r,b[1]-r],[x+r,b[1]-r],[x+r,y+r]].flatMap(([u,v],i)=>
      samples(12,t=>[u+r*Math.cos((i-1+t)*Math.PI/2),v+r*Math.sin((i-1+t)*Math.PI/2)]));
    return [[...line,line[0]]];
  }
  if (subtype==='WaveLine') {
    const n=Math.max(1,Math.round(Math.hypot(dx,dy)/32));
    return [samples(Math.min(n*12,2048),t=>[x+t*dx,y+t*dy+4*Math.sin(t*n*2*Math.PI)])];
  }
  if (/Curve|Curvy/.test(subtype)) return [samples(64,t=>a.map((v,i)=>v*(1-t)**2+2*t*(1-t)*b[i]+t*t*c[i]))];
  return [p];
}

// StarNote desktop keeps a minimum pitch for the built-in hidden edges
// of reduced solids. Custom dashes still use local feature coordinates.
const solids=new Set(['cube','cuboid','pentagonal_prism','hexagonal_prism','triangular_prism',
  'triangular_prism_inverted','triangular_prism_right','square_pyramid','triangular_pyramid',
  'pyramid_frustum','cone','cone_frustum','cylinder','cylinder_annular','sphere','regular_sphere','hemispheroid']);

// Native features can name the coordinate format and the shape separately.
// Only known names may fall back to connecting the supplied coordinates.
const closedShapes=new Set(['Circle','Oval','Polygon','Rectangle','Square','RoundRectangle','Stadium',
  'Hexagon','Triangle','Star','Pentagon','Cylinder','Cone','Cube','Pyramid','Diamond','Parallelogram','Octagon']);
const featureTypes=new Set([...closedShapes,'LineString','MultiLineString','Polyline','MultiPoint',
  'Line','DirectionLine','BidirectionalLine','Trapezoid','IsoscelesTrapezoid','RightTrapezoid','Rhombus',
  'Arc','WaveLine','Bracket','Curve','CurvyArrow','BidirectionalCurvyArrow']);

export function drawFeatures(collection, transform, emit, parentPath=[], solid=solids.has(collection.universalShapeType)) {
  if (parentPath.length>10) throw Error('StarNote 图形嵌套过深');
  for (const [index,{geometry,properties}] of collection.features.entries()) {
    const path=[...parentPath,index+1];
    if (geometry.features) {
      drawFeatures(geometry,transform,emit,path,solid || solids.has(geometry.universalShapeType));
      continue;
    }
    const style=properties.strokeAttr;
    const fill=properties.fillAttr;
    if (!style?.enableColor && !fill?.enableColor) continue;
    const subtype=properties.subType||geometry.type;
    const unknownType=[geometry.type,subtype].findIndex(type=>!featureTypes.has(type));
    if (unknownType!==-1) {
      const type=unknownType===0?geometry.type:subtype;
      throw Error('未识别的 StarNote 子图形 '+path.join('.')+' 类型 '+(type??'（缺失）'));
    }
    if (collection.universalShapeType==='three_dimensional_coordinate' && subtype==='MultiPoint') continue;
    const explicitDash=properties.lineStyle?.dashLineIntervals?.length>0;
    const brace=subtype==='Bracket' && geometry.coordinates.length===3 && geometry.coordinates.every(q=>q.length===2);
    const lines=brace ? [bracePath(geometry.coordinates.map(transform),Math.abs(transform([1,0])[0]-transform([0,0])[0]))] : paths(geometry,subtype,collection.universalShapeType);
    if (fill?.enableColor) {
      const outline=lines[0];
      const closed=outline?.length>=4 && Math.hypot(
        outline[0][0]-outline.at(-1)[0],outline[0][1]-outline.at(-1)[1],
      )<1e-6;
      const polygon=geometry.type==='Polygon' && outline?.length>=3;
      if (lines.length!==1 || (!closed && !polygon) || !Number.isInteger(fill.color)) {
        throw Error('无法保留 StarNote 图形填充');
      }
      const solidBorder=style?.enableColor && !explicitDash && !['dashed','dotted'].includes(style.lineStyle);
      emit(outline.map(transform),solidBorder?style:{width:0},{closed:true,fillColor:fill.color});
      if (solidBorder) continue;
    }
    if (!style?.enableColor) continue;
    const pattern=properties.lineStyle;
    const pageDash=solid && explicitDash && pattern.editable===false && pattern.type===1 &&
      pattern.dashLineIntervals.length===2 && pattern.dashLineIntervals.every(n=>Math.abs(n-3*style.width)<.001);
    let dash=pattern;
    if(pageDash) {
      const a=transform([0,0]),b=transform([1,0]),c=transform([0,1]);
      const scale=Math.max(4/3,Math.sqrt(Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))));
      dash={dashLineIntervals:pattern.dashLineIntervals.map(n=>n*scale),phase:(pattern.phase||0)*scale};
    }
    const strokes=explicitDash?lines.flatMap(p=>dashedPaths(pageDash?p.map(transform):p,dash)):lines;
    for (const line of strokes) {
      const points=brace||pageDash?line:line.map(transform);
      emit(points,style,{closed:!explicitDash&&closedShapes.has(subtype),line:explicitDash?'solid':style.lineStyle==='dashed'?'dashed':style.lineStyle==='dotted'?'dotted':'solid'});
      if (/DirectionLine|directionalLine|Arrow/.test(subtype)) {
        const tip=([x,y],[u,v])=>{
          const angle=Math.atan2(v-y,u-x);
          // Sampling a curve must not shrink its arrowhead to the last segment.
          const length=Math.min(24,Math.hypot(points[0][0]-points.at(-1)[0],points[0][1]-points.at(-1)[1]));
          const wing=d=>[x+length*Math.cos(angle+d),y+length*Math.sin(angle+d)];
          emit([wing(-.48),[x,y],wing(.48)],style,{closed:false});
        };
        tip(points.at(-1),points.at(-2));
        if (subtype.startsWith('Bi')) tip(points[0],points[1]);
      }
    }
  }
}

// Both native encoders use the same transformed vertices and handles.
const starPolygons=new Set(['square','rectangle','triangle','isosceles_triangle','regular_triangle',
  'right_triangle','trapezoid','isosceles_trapezoid','right_trapezoid','parallelogram','rhombus',
  'pentagon','hexagon','octagon','star']);
export function starPrimitive(ink,transform) {
  const type=ink.sourceType===406657105?'line':ink.starGeometry;
  if(!type || ink.opacity!==1 || ink.tapePattern || ink.widthFactors?.some(n=>n!==1) ||
      (ink.line??'solid')!=='solid' || ink.blend || ink.behindContent || ink.shadow || ink.airbrush || ink.parallelSpacing || ink.path) return;
  const p=ink.points.map(transform);
  const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
  const orthogonal=(a,b,c)=>Math.abs((a[0]-b[0])*(c[0]-b[0])+(a[1]-b[1])*(c[1]-b[1]))<1e-5*dist(a,b)*dist(b,c);
  let kind,geometry,bounds=p;
  if((type==='line' && p.length===2) || (type==='curve' && p.length===65)) {
    kind='line';
    const a=p[0],b=p.at(-1);
    geometry={startPt:a,endPt:b};
    if(type==='curve') {
      const quadratic=sampledQuadratic(p);
      if (!quadratic) return;
      const [,control]=quadratic;
      geometry.controlPoint1=control;
      bounds=[a,b];
      for(const i of [0,1]) {
        const t=(a[i]-control[i])/(a[i]-2*control[i]+b[i]);
        if(t>0 && t<1) bounds.push(a.map((v,k)=>v*(1-t)**2+2*control[k]*t*(1-t)+b[k]*t*t));
      }
    }
  } else if((type==='circle'||type==='oval') && [73,129].includes(p.length) && dist(p[0],p.at(-1))<1e-5) {
    const ellipse=sampledEllipse(p.slice(0,-1));
    if(!ellipse) return;
    const {center,rx,ry}=ellipse;
    const quarter=(p.length-1)/4;
    const corner=(a,b)=>p[a].map((v,i)=>v+p[b][i]-center[i]);
    const corners=[corner(2*quarter,quarter),corner(0,quarter),corner(0,3*quarter),corner(2*quarter,3*quarter)];
    kind=Math.abs(rx-ry)<1e-5?'circle':'ellipse';
    geometry={rotatedRect:{corners}};
    const radius=center.map((v,i)=>Math.hypot(p[0][i]-v,p[quarter][i]-v));
    bounds=[-1,1].map(sign=>center.map((v,i)=>v+sign*radius[i]));
  } else if(starPolygons.has(type) && p.length>=4 && p.length<=32 && dist(p[0],p.at(-1))<1e-5) {
    const vertices=p.slice(0,-1);
    kind=vertices.length===3?'triangle':'polygon';
    if(['rectangle','square'].includes(type) && vertices.length===4 &&
        vertices.every((v,i)=>orthogonal(v,vertices[(i+1)%4],vertices[(i+2)%4]))) {
      kind=Math.abs(dist(p[0],p[1])-dist(p[1],p[2]))<1e-5?'square':'rectangle';
    }
    geometry={points:vertices,isClosed:true};
  } else return;
  return {kind,geometry,bounds};
}

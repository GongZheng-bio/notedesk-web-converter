// StarNote stores feature coordinates before the object's affine transform.
const samples = (n, fn) => Array.from({length:n+1}, (_,i)=>fn(i/n));
function paths(geometry, subtype) {
  const p=geometry.coordinates, [a,b,c]=p;
  if (Array.isArray(a[0])) {
    const lines=[];
    for (const [start,end] of p) {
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
  if (subtype==='Bracket') {
    // StarNote's bracket is a brace with a rounded center cusp. Preserve that
    // contour with a sampled cubic transition instead of a sharp polyline.
    const mid=[(a[0]+c[0])/2,(a[1]+c[1])/2], r=Math.min(18,Math.abs(dy)*.12);
    const upper=[b[0],mid[1]-r], lower=[b[0],mid[1]+r];
    const cubic=(p0,p1,p2,p3,n=12)=>samples(n,t=>{const u=1-t;return [0,1].map(i=>u**3*p0[i]+3*u*u*t*p1[i]+3*u*t*t*p2[i]+t**3*p3[i]);});
    return [[ [b[0],y],upper, ...cubic(upper,[b[0],mid[1]-r*.2],[a[0],mid[1]-r*.2],mid), ...cubic(mid,[a[0],mid[1]+r*.2],[b[0],mid[1]+r*.2],lower).slice(1),[b[0],b[1]] ]];
  }
  if (subtype==='WaveLine') {
    const n=Math.max(1,Math.round(Math.hypot(dx,dy)/32));
    return [samples(Math.min(n*12,2048),t=>[x+t*dx,y+t*dy+4*Math.sin(t*n*2*Math.PI)])];
  }
  if (/Curve|Curvy/.test(subtype)) return [samples(64,t=>a.map((v,i)=>v*(1-t)**2+2*t*(1-t)*b[i]+t*t*c[i]))];
  return [p];
}

export function drawFeatures(collection, transform, emit, depth=0) {
  if (depth>10) throw Error('StarNote 图形嵌套过深');
  for (const {geometry,properties} of collection.features) {
    if (geometry.features) {
      drawFeatures(geometry,transform,emit,depth+1);
      continue;
    }
    const style=properties.strokeAttr;
    if (!style?.enableColor) continue;
    const subtype=properties.subType||geometry.type;
    for (const line of paths(geometry,subtype)) {
      const points=line.map(transform);
      emit(points,style,{closed:['Circle','Oval','Polygon','Rectangle','Square','RoundRectangle','Stadium','Hexagon','Triangle','Star','Pentagon','Cylinder','Cone','Cube','Pyramid','Diamond','Parallelogram','Octagon'].includes(subtype),line:style.lineStyle==='dashed'?'dashed':style.lineStyle==='dotted'?'dotted':'solid'});
      if (/DirectionLine|directionalLine|Arrow/.test(subtype)) {
        const tip=([x,y],[u,v])=>{
          const angle=Math.atan2(v-y,u-x);
          const length=Math.max(6,Math.min(24,Math.hypot(x-u,y-v)*.24));
          const wing=d=>[x+length*Math.cos(angle+d),y+length*Math.sin(angle+d)];
          emit([wing(-.48),[x,y],wing(.48)],style,{closed:false});
        };
        tip(points.at(-1),points.at(-2));
        if (subtype.startsWith('Bi')) tip(points[0],points[1]);
      }
    }
  }
}

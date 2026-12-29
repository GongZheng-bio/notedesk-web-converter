// Sample the model's absolute path commands without joining separate contours.
export function sampleShapeContours(commands) {
 if(!Array.isArray(commands)||commands.length>20000)throw Error('Unsupported OneNote fill path');
 const contours=[];
 let contour, count=0;
 const add=p=>{
  if(++count>8192)throw Error('OneNote fill path has too many samples');
  contour.push(p);
 };
 for(const {code,points} of commands){
  if(!Array.isArray(points)||points.length!==({M:1,L:1,Q:2,C:3,Z:0})[code] ||
     !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))
   throw Error('Unsupported OneNote fill path command');
  if(code==='M'){contour=[];contours.push(contour);add(points[0]);continue;}
  if(!contour)throw Error('OneNote fill path is missing its start');
  if(code==='Z'){if(contour.at(-1)!==contour[0])add(contour[0]);contour=null;continue;}
  if(code==='L'){add(points[0]);continue;}
  const controls=[contour.at(-1),...points];
  const split=(c,depth)=>{
   const [x,y]=c[0], [u,v]=c.at(-1);
   const dx=u-x,dy=v-y,length2=dx*dx+dy*dy;
   const flat=c.slice(1,-1).every(([a,b])=>{
    const t=length2?Math.max(0,Math.min(1,((a-x)*dx+(b-y)*dy)/length2)):0;
    return Math.hypot(a-x-t*dx,b-y-t*dy)<=.12;
   });
   if(flat||depth===12){add(c.at(-1));return;}
   const left=[c[0]],right=[c.at(-1)];
   while(c.length>1){c=c.slice(1).map(([a,b],i)=>[(a+c[i][0])/2,(b+c[i][1])/2]);left.push(c[0]);right.push(c.at(-1));}
   split(left,depth+1);split(right.reverse(),depth+1);
  };
  split(controls,0);
 }
 return contours;
}

// Approximate the interior with vector ink. Scanlines leave concave
// cutouts open. This encoding still needs client-side rendering and eraser QA.
export function filledShapeInk(shape) {
 const {fill,fillOpacity}=shape;
 if(!/^#[0-9a-f]{6}$/i.test(fill)||!Number.isFinite(fillOpacity)||fillOpacity<=0||fillOpacity>1)throw Error('Unsupported OneNote fill geometry');
 if(!shape.path&&(!shape.closed||!Array.isArray(shape.points)))throw Error('Unsupported OneNote fill geometry');
 const contours=(shape.path ? sampleShapeContours(shape.path) : [shape.points]).filter(c=>c.length>=3);
 const points=contours.flat();
 if(points.length<3||points.length>8192||
    !points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite)))throw Error('Unsupported OneNote fill geometry');
 const top=Math.min(...points.map(p=>p[1])), bottom=Math.max(...points.map(p=>p[1]));
 const rows=Math.min(512,Math.ceil((bottom-top)/1.4));
 if(rows<1||!Number.isFinite(bottom-top))throw Error('OneNote fill has no valid height');
 const step=(bottom-top)/rows, radius=step/2;
 function spans(y){
  const xs=[];
  for(const contour of contours)for(let i=0;i<contour.length;i++){
   const [x0,y0]=contour[i], [x1,y1]=contour[(i+1)%contour.length];
   if((y0>y)!==(y1>y))xs.push([x0+(y-y0)*(x1-x0)/(y1-y0),y1>y0?1:-1]);
  }
  xs.sort((a,b)=>a[0]-b[0]);
  const spans=[];
  let winding=0,left;
  for(const [x,dir] of xs){
   const inside=shape.path?winding!==0:winding%2!==0;
   winding+=dir;
   const next=shape.path?winding!==0:winding%2!==0;
   if(!inside&&next)left=x;
   if(inside&&!next&&x>left)spans.push([left,x]);
  }
  return spans;
 }
 // A connector can cross a narrow cutout between scanlines even when
 // its midpoint is inside. Reject every boundary crossing in that strip.
 function crossesBoundary(x0,y0,x1,y1){
  const cross=(ax,ay,bx,by)=>ax*by-ay*bx;
  const dx=x1-x0,dy=y1-y0;
  for(const contour of contours)for(let i=0;i<contour.length;i++){
   const [a,b]=contour[i], [c,d]=contour[(i+1)%contour.length];
   if(Math.max(b,d)<y0||Math.min(b,d)>y1||Math.max(a,c)<Math.min(x0,x1)||Math.min(a,c)>Math.max(x0,x1))continue;
   const ex=c-a,ey=d-b;
   if(!ex&&!ey)continue;
   const det=cross(dx,dy,ex,ey);
   if(det===0){if(cross(a-x0,b-y0,dx,dy)===0)return true;continue;}
   const t=cross(a-x0,b-y0,ex,ey)/det,u=cross(a-x0,b-y0,dx,dy)/det;
   if(t>=0&&t<=1&&u>=0&&u<=1)return true;
  }
  return false;
 }
 const paths=[];
 let last;
 for(let row=0;row<rows;row++){
  const y=top+(row+.5)*step;
  const intervals=spans(y);
  let next;
  for(const [left,right] of intervals){
   if(!(right>left))continue;
   const inset=Math.min(radius,(right-left)*.45);
   const [a,b]=row%2?[right-inset,left+inset]:[left+inset,right-inset];
   // Join nearby rows of a simple interior into one continuous ink stroke.
   // Keep disconnected intervals independent rather than bridging a cutout.
   const join=last&&intervals.length===1&&Math.abs(last.x-a)<=step*2&&
    !crossesBoundary(last.x,last.y,a,y);
   const path=join?last.path:[];
   if(!join)paths.push(path);
   path.push([a,y],[b,y]);
   if(intervals.length===1)next={x:b,y,path};
  }
  last=next;
 }
 if(!paths.length)throw Error('OneNote fill has no visible interior');
 return paths.map(points=>({points,width:step,color:fill,opacity:fillOpacity}));
}

import {PDFDocument,PDFName,PDFNumber,rgb,clip,endPath,pushGraphicsState,popGraphicsState,rectangle} from './vendor/pdf-lib.mjs';
import {sheet} from './model.js';
import {keyedValues} from './objects.js';
import {copyPdfPageWithLayers} from './pdf.js';

function blankRecords(raw) {
  if(!raw) return [];
  try {
    const {value,root}=keyedValues(raw);
    return root['NS.objects'].map(ref=>{
      const dict=value(ref);
      return Object.fromEntries(dict['NS.keys'].map((key,i)=>[value(key),value(dict['NS.objects'][i])]));
    }).filter(row=>Number.isInteger(row.blankPageNo)&&row.blankHeight>0&&row.blankHeight<10000);
  } catch {return [];}
}

// Draw the same PDF form through disjoint clips. Text and ink stay separate.
export async function insertBlanks(page,gaps) {
  const [w,h]=page.size,source=page.paper.pdf.getPage(page.paper.index);
  const box=source.getMediaBox();
  const crop=source.getCropBox();
  // Embedded page forms do not include annotations or preserve a separate crop box.
  if(source.node.Annots()?.size() || Object.keys(box).some(key=>box[key]!==crop[key])) return false;
  if(source.getRotation().angle||box.x||box.y||gaps.length>100) return false;
  gaps.sort((a,b)=>a.at-b.at);
  const height=gaps.reduce((sum,g)=>sum+g.height,h);
  if(height>14000||gaps.some(g=>!(g.at>=0&&g.at<=h))) return false;
  const pdf=await PDFDocument.create(),dest=pdf.addPage([w,height]);
  // The embedded form uses the original page coordinates. Keep their
  // physical scale on the expanded page as well.
  const unitKey=PDFName.of('UserUnit');
  const unit=source.doc.context.lookup(source.node.get(unitKey));
  if (unit!==undefined) {
    if (!(unit instanceof PDFNumber) || !Number.isFinite(unit.asNumber()) || unit.asNumber()<=0) return false;
    dest.node.set(unitKey,unit);
  }
  if(source.node.Contents()) {
    const paper=await copyPdfPageWithLayers(pdf,page.paper.pdf,page.paper.index);
    const form=await pdf.embedPage(paper);
    const group=paper.node.get(PDFName.of('Group'));
    if (group) {
      await form.embed();
      pdf.context.lookup(form.ref).dict.set(PDFName.of('Group'),group);
    }
    let top=0,offset=0;
    for(const {at,height:space} of [...gaps,{at:h,height:0}]) {
      if(at>top) {
        dest.pushOperators(pushGraphicsState(),rectangle(0,height-offset-at,w,at-top),clip(),endPath());
        dest.drawPage(form,{x:0,y:height-offset-h});
        dest.pushOperators(popGraphicsState());
      }
      top=at;offset+=space;
    }
  }
  // Resolve the form before an exporter copies this page into another PDF.
  await pdf.flush();
  for(const item of page.annotations) {
    const mid=item.rect?(item.rect[1]+item.rect[3])/2:item.points?.[0]?.[1];
    const dy=gaps.reduce((n,g)=>n+(mid>=g.at?g.height:0),0);
    if(item.rect) {item.rect[1]+=dy;item.rect[3]+=dy;}
    if(item.points) item.points=item.points.map(([x,y])=>[x,y+dy]);
  }
  let offset=0;
  for(const g of gaps) {
    for(const line of g.lines) {
      const top=g.at+offset;
      page.annotations.push({...line,
        points:line.points.map(([x,y])=>[x*g.scale,top-y*g.scale]),
        width:line.width*g.scale,
        marginNoteBlankInk:true,
        marginNoteBlankSource:{blankPageNo:g.blankPageNo,points:line.points,width:line.width,
          sourcePageTop:g.at,rebuiltPageTop:top,height:g.height,scale:g.scale},
      });
    }
    offset+=g.height;
  }
  page.paper={pdf,index:0};
  page.size=[w,height];
  page.marginNoteGaps=gaps.map(({at,height})=>({at,height}));
  return true;
}

export function findBlanks(query,books) {
  const blanks=new Map();
  for(const [book,no,pos,raw] of query('SELECT ZBOOKMD5,ZSTARTPAGE,ZSTARTPOS,ZHIGHLIGHTS FROM ZBOOKNOTE WHERE ZTYPE=7 AND ZHIGHLIGHTS IS NOT NULL')) {
    const page=books.get(book)?.pages[no-1];
    if(!page||!pos) continue;
    for(const row of blankRecords(raw)) {
      const at=page.size[1]-Number(pos.split(',')[1]);
      blanks.set(book+'/'+row.blankPageNo,{page,at,height:row.blankHeight});
    }
  }
  return blanks;
}

const label=(text,x,y,w,h,size,color)=>({kind:'text',text,fontKey:'PingFangSC-Regular',fontSize:size,color,opacity:1,rect:[x,y,x+w,y+h]});
// Keep the frame and routing geometry independent of native pen smoothing.
function wrap(text,limit=22) {
  const rows=[];
  for(const paragraph of text.replace(/\*\*([^*]+)\*\*/g,'$1').split(/\r\n?|\n/)) {
    let row='',width=0;
    for(const token of paragraph.match(/[a-zA-Z0-9_]{1,16}|./gu)??[]) {
      const w=/^[ -~]+$/.test(token)?token.length*.62:1;
      if(width+w>limit&&row&&!/^[。，、！？：；）]/.test(token)) {
        rows.push(row.trimEnd());row='';width=0;
      }
      if(!row&&!token.trim()) continue;
      row+=token;width+=w;
    }
    rows.push(row);
  }
  return rows.join('\n');
}
// Only the first field holds canvas coordinates. The trailing pair describes style.
function anchor(raw) {
  const xy=typeof raw==='string'?raw.split(';',1)[0].split(','):[];
  return xy.length===2&&xy.every(n=>n.trim()&&Number.isFinite(Number(n)))?xy.map(Number):null;
}

// Keep unpositioned siblings in their original slots. Only compare anchors
// from one column, where the vertical ordering is unambiguous.
function orderColumn(nodes) {
  const fixed=nodes.filter(n=>n.anchor);
  if(fixed.length<2) return nodes;
  const x=fixed[0].anchor[0];
  if(fixed.some(n=>Math.abs(n.anchor[0]-x)>1)) return nodes;
  fixed.sort((a,b)=>a.anchor[1]-b.anchor[1]);
  let i=0;
  return nodes.map(n=>n.anchor?fixed[i++]:n);
}

export async function mindPage(nodes,{gallery=false}={}) {
  nodes.forEach((node,i)=>{node.number=i+1;node.anchor=anchor(node.mindPos);});
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const incoming=new Set(nodes.flatMap(n=>n.links));
  const placed=new Set(),edges=[],items=[];
  let bottom=30,right=0;
  function place(node,depth) {
    if(placed.has(node)) return;
    if(depth>100) throw Error('脑图层数超出限制');
    placed.add(node);
    node.x=30+depth*390;right=Math.max(right,node.x+360);
    const start=bottom;
    const children=[...new Set(node.links)].map(id=>byId.get(id)).filter(child=>child&&child!==node);
    for(const child of orderColumn(children)) {
      edges.push([node,child]);place(child,depth+1);
    }
    const title=wrap(node.title||'摘录',16),body=wrap(node.body);
    const th=title.split('\n').length*24+6,bh=body?body.split('\n').length*20+8:0;
    const h=th+bh+40+(node.pictures??[]).reduce((n,p)=>n+p.h+12,0)+node.drawings.reduce((n,d)=>n+d.h+12,0);
    bottom=Math.max(bottom,start+h+22);
    const x=node.x,y=(start+bottom-h-22)/2;
    node.mid=y+h/2;node.card=[x,y,x+330,y+h];
    node.depth=depth;
    items.push(label(title,x+12,y+9,306,th,16,'#144C6B'));
    if(body) items.push(label(body,x+12,y+9+th,306,bh,12,'#233645'));
    let dy=y+12+th+bh;
    for(const {bytes,w,h,key} of node.pictures??[]) {
      const rect=[x+14,dy,x+14+w,dy+h];
      if(key) (node.pictureRects??=new Map()).set(key,rect);
      items.push({kind:'image',bytes,rect,opacity:1});
      dy+=h+12;
    }
    for(const d of node.drawings) {
      for(const line of d.lines) {
        line.points=line.points.map(([u,v])=>[x+14+(u-d.left)*d.scale,dy+(v-d.top)*d.scale]);
        line.width*=d.scale;items.push(line);
      }
      dy+=d.h+12;
    }
    items.push(label('M'+node.number+'   '+node.ref,x+12,y+h-22,306,20,11,'#406C78'));
  }
  if(gallery) {
    for(let i=0;i<nodes.length;i+=2) {
      const start=bottom;
      place(nodes[i],0);
      if(nodes[i+1]) {
        const end=bottom;
        bottom=start;
        place(nodes[i+1],1);
        bottom=Math.max(end,bottom);
      }
    }
  } else for(const n of orderColumn(nodes.filter(n=>!incoming.has(n.id)))) place(n,0);
  for(const n of nodes) place(n,0);
  const page=sheet([right,bottom+10],null,items);
  const pdf=await PDFDocument.create(),paper=pdf.addPage(page.size);
  const point=(x,y)=>({x,y:page.size[1]-y});
  const color=rgb(.24,.46,.56);
  for(const [a,b] of edges) {
    const x=a.x+330,r=b.x,m=x+30;
    const path=[point(x,a.mid),point(m,a.mid),point(m,b.mid),point(r,b.mid)];
    for(let i=1;i<path.length;i++) paper.drawLine({start:path[i-1],end:path[i],color,thickness:1.6});
    for(const dir of [-1,1]) paper.drawLine({start:point(r-8,b.mid+dir*5),end:path[3],color,thickness:1.6});
  }
  for(const node of nodes) {
    const [x,t,,b]=node.card;
    const origin=point(x,b);
    paper.drawRectangle({...origin,width:330,height:b-t,borderColor:rgb(.62,.74,.79),borderWidth:1,
      color:node.depth<2?rgb(.94,.98,.99):rgb(1,1,1)});
    paper.drawRectangle({...origin,width:4,height:b-t,color:node.depth<2?rgb(.06,.42,.5):rgb(.41,.64,.72)});
  }
  await pdf.flush();
  page.paper={pdf,index:0};
  page.cards=nodes.map(n=>({rect:n.card,anchor:n.anchor,number:n.number}));
  page.mindLinks=edges.map(([a,b])=>[a.id,b.id]);
  return page;
}

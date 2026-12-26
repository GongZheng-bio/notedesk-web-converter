import {backplate,ruledPaper} from './starnote-art.js';
import {unzip,jsonValue} from './archive.js';
import {Wire} from './wire.js';
import {documentModel,sheet,stroke,hexColor} from './model.js';
import {drawFeatures} from './starnote-geometry.js';
import {PDFDocument,rgb} from './vendor/pdf-lib.mjs';
import {imageSize} from './image-size.js';
import {identifyNoteArchive} from './note-kind.js';

const scale=72/254;
const decode=new TextDecoder();
const json=(row,k)=>JSON.parse(row.text(k)||'{}');
const alpha=color=>(color>>>24)/255;
const rows=bytes=>new Wire(bytes).all(1).map(b=>new Wire(b));

// Version 1 point files end with a big-endian directory offset. Entries
// are UUID + offset + size. Only read ranges referenced by live records.
function pointIndex(bytes) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const end=bytes.length-4, start=view.getUint32(end);
  if (view.getUint32(0)!==1 || start<76 || start>end || (end-start)%44) throw Error('StarNote 点索引无效');
  const index=new Map();
  for (let i=start;i<end;i+=44) {
    const id=decode.decode(bytes.subarray(i,i+36));
    const pos=view.getUint32(i+36), size=view.getUint32(i+40);
    if (pos<76 || pos+size>start || size<4 || (size-4)%16 || size>1600004 || index.has(id)) throw Error('StarNote 笔迹范围无效');
    index.set(id,()=>{
      const points=[];
      for (let j=pos+4;j<pos+size;j+=16) points.push([view.getFloat32(j),view.getFloat32(j+4),view.getUint16(j+10)/32767]);
      return points;
    });
  }
  return index;
}

// Interpret only local drawing primitives. Never load a document's SVG as
// markup or resolve external images, styles, links or attachment paths.
async function vectorImage(bytes,background) {
  if (typeof OffscreenCanvas==='undefined'||typeof Path2D==='undefined'||bytes.length>2000000) return;
  const text=decode.decode(bytes);
  const attr=(s,key)=>new RegExp('\\s'+key+'="([^"]*)"').exec(s)?.[1];
  const header=text.match(/<svg\b[^>]*>/)?.[0]||'';
  const w=Number(attr(header,'width')),h=Number(attr(header,'height'));
  if (!(w>0&&h>0&&w<=4096&&h<=4096)) return;
  const factor=Math.min(3,2400/Math.max(w,h));
  const canvas=new OffscreenCanvas(Math.ceil(w*factor),Math.ceil(h*factor)), ctx=canvas.getContext('2d');
  ctx.scale(factor,factor);
  if (background) {ctx.fillStyle=background;ctx.fillRect(0,0,w,h);}
  for (const [tag] of text.replace(/<defs\b[^>]*>[\s\S]*?<\/defs>/g,'').matchAll(/<(?:path|rect)\b[^>]*>/g)) {
    const path=new Path2D(attr(tag,'d')||'');
    if (tag.startsWith('<rect')) path.rect(+attr(tag,'x')||0,+attr(tag,'y')||0,+attr(tag,'width'),+attr(tag,'height'));
    for (const key of ['fill','stroke']) {
      const value=attr(tag,key);
      if (!/^(#[0-9a-f]{3,8}|black|white)$/i.test(value||'')) continue;
      ctx.globalAlpha=Number(attr(tag,key+'-opacity')??1);
      ctx[key+'Style']=value;
      ctx.lineWidth=Number(attr(tag,'stroke-width')??1);
      ctx[key](path);
    }
  }
  return new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
}

async function paper(page,files,root,id,warnings) {
  const template=files.get(root+'template/json/'+id+'.template_json');
  if (!template) return;
  const props=jsonValue(template).properties;
  const color=props.fillAttr?.color??-1, path=props.imageAttr?.relativePath;
  if (!path && color===-1) {
    if (props.resourceAttr?.resName!=='template_empty') warnings.add('未识别的 StarNote 纸张模板');
    return;
  }
  const pdf=await PDFDocument.create(), p=pdf.addPage(page.size);
  const [width,height]=page.size;
  p.drawRectangle({width,height,color:rgb(...[16,8,0].map(n=>((color>>>n)&255)/255))});
  const resource=files.get(root+path);
  if (resource && path.endsWith('/template_cornell_wide_spacing.svg') && ruledPaper(p,resource)) {
    page.paper={pdf,index:0};
    return;
  }
  const image=resource && await vectorImage(resource);
  if (image) p.drawImage(await pdf.embedPng(image),{width,height});
  else if (path) warnings.add('部分纸张图案未能绘制');
  page.paper={pdf,index:0};
}

function table(info,[x,y,u,v],emit) {
  const {rowCount:m,colCount:n,tableAttr:attr}=info;
  if (![m,n].every(k=>Number.isInteger(k)&&k>0&&k<=500)) throw Error('StarNote 表格大小无效');
  const dx=(u-x)/n, dy=(v-y)/m;
  if (attr.rowTitleEnable) emit([[x,y+dy/2],[u,y+dy/2]],{color:0xffd2d2d2,width:dy});
  if (attr.colTitleEnable) emit([[x+dx/2,y],[x+dx/2,v]],{color:0xffd2d2d2,width:dx});
  for (let i=0;i<=m;i++) emit([[x,y+i*dy],[u,y+i*dy]]);
  for (let i=0;i<=n;i++) emit([[x+i*dx,y],[x+i*dx,v]]);
}

async function addObject(row,page,files,root,points,warnings) {
  const type=row.num(12), color=row.num(4,-16777216), box=json(row,7);
  const rect=[box.left,box.top,box.right,box.bottom];
  if (!rect.every(x=>Number.isFinite(x)&&Math.abs(x)<1e7)) throw Error('StarNote 坐标无效');
  const [a,b,c,d,e,f]=json(row,8).values??[1,0,0,0,1,0];
  const transform=([x,y])=>[a*x+b*y+c,d*x+e*y+f];
  const zoom=Math.sqrt(Math.abs(a*e-b*d));
  const target=page.annotations;
  function emit(line,style={},pressure) {
    const opts=pressure && !Array.isArray(pressure) ? pressure : {};
    const factors=Array.isArray(pressure)?pressure:null;
    if (!line.length || target.length>=100000) throw Error('StarNote 路径无效或过多');
    const width=(style.width??row.num(5,1))*scale*zoom;
    const ink=stroke(line.map(([x,y])=>[x*scale,y*scale]),line.map((_,i)=>width*(factors?.[i]??1)),
      hexColor(typeof style.color==='number'?style.color:color),alpha(typeof style.color==='number'?style.color:color));
    if(opts.closed) ink.closed=true;
    if(opts.line && opts.line!=='solid') ink.line=opts.line;
    target.push(ink);
  }
  if (type===40) {
    const collection=JSON.parse(json(row,20).featureCollection);
    drawFeatures(collection,transform,(line,style,options={})=>emit(line,style,options));
    warnings.add('几何图形按笔迹路径重建，曲线、箭头和虚线可能有差异');
  } else if ([2,5,15,39,46,47,49].includes(type)) {
    const samples=points.get(row.text(16))?.get(row.text(1))?.();
    if (!samples?.length) throw Error('StarNote 缺少笔迹点');
    emit(samples.map(transform),{},samples.map(p=>Math.min(1,Math.max(.1,p[2]))));
    if (type===39) warnings.add('胶带转为静态彩色笔迹，无法揭开');
  } else if ([19,35,41].includes(type)) {
    const path=json(row,14).relativePath?.split('/').pop();
    let bytes=files.get(root+'resource/data/'+path);
    if (!bytes) throw Error('StarNote 图片缺失');
    if (/\.svg$/i.test(path)) bytes=await vectorImage(bytes);
    if (!bytes || !imageSize(bytes)) {warnings.add('部分图片编码无法读取');return;}
    target.push({kind:'image',rect:[rect[0]*scale,rect[1]*scale,rect[2]*scale,rect[3]*scale],bytes});
    if (type===41) warnings.add('摘录转为图片，未保留跳转');
  } else if (type===16 || type===45) {
    const style=json(row,9), tag=type===45;
    const text=tag ? json(row,10).tagList.map(t=>'# '+t.content).join(' ') : row.text(10).replace(/\n$/,'');
    if (!text) return;
    if (tag) {
      const [x,y,u,v]=rect;
      target.push({kind:'image',rect:rect.map(q=>q*scale),bytes:await backplate(0xffffeb40,(u-x)/(v-y))});
      warnings.add('标签转为普通文字');
    }
    target.push({kind:'text',text,rect:rect.map(v=>v*scale),fontSize:(tag?30:style.textSize)*scale,
      fontKey:tag?'PingFangSC-Regular':style.fontFace,color:tag?'#bd9c28':hexColor(color),
      bold:!!style.textBold,italic:!!style.textItalic,underline:!!style.textUnderline,align:tag?'center':'left'});
  } else if (type===298997141) {
    target.push({kind:'image',rect:rect.map(q=>q*scale),bytes:await backplate(color)});
    warnings.add('便签底色转为独立图片，与文字分开编辑');
  } else if (type===406657105) {
    table(JSON.parse(json(row,24).repo.KEY_TABLE_INFO),rect,emit);
    warnings.add('表格按等距笔迹线重建，不保留单元格功能');
  } else warnings.add('未导入 StarNote 对象类型 '+type);
}

export {identifyNoteArchive};

export async function importStarNote(outer,name) {
  let files=outer;
  if (outer.has('extraInfo')) {
    const entries=[...outer].filter(([p])=>/^[^/]+\.note$/i.test(p));
    if (jsonValue(outer.get('extraInfo')).version!==2 || entries.length!==1) throw Error('仅支持单本 StarNote v2 档案');
    files=await unzip(entries[0][1]);
  }
  const docs=[...files.keys()].filter(p=>p.endsWith('/note/pb/note_info'));
  if (docs.length!==1) throw Error('StarNote 文档索引无效');
  const root=docs[0].slice(0,-'note/pb/note_info'.length);
  const infoBytes=new Wire(files.get(docs[0])).data(1), info=new Wire(infoBytes);
  const ids=JSON.parse(info.text(20)).pageNameList, sizes=JSON.parse(info.text(12)).pageInfoMap;
  if (!Array.isArray(ids)||!ids.length||ids.length>3000||new Set(ids).size!==ids.length) throw Error('StarNote 页序无效');
  const pages=new Map(), warnings=new Set(), recordings=[], sourceObjects=[];
  for (const id of ids) {
    const size=sizes[id];
    const page=sheet([size.width*scale,size.height*scale]);
    await paper(page,files,root,id,warnings);
    pages.set(id,page);
  }
  const points=new Map();
  for (const [path,bytes] of files) {
    if (!path.startsWith(root+'point/')||!path.endsWith('#points')) continue;
    const [id,key]=path.split('/').pop().split('#');
    if (!pages.has(id)) continue;
    if (!points.has(id)) points.set(id,new Map());
    points.get(id).set(key,pointIndex(bytes));
  }
  let budget=256*1024**2;
  const objectArchives=[...files].filter(([path])=>path.startsWith(root+'shape/')&&path.endsWith('.zip')).sort(([a],[b])=>{const pa=a.split('/').pop().split('#'),pb=b.split('/').pop().split('#');return (ids.indexOf(pa[0])-ids.indexOf(pb[0]))||((Number(pa[2])||0)-(Number(pb[2])||0))});
  for (const [path,bytes] of objectArchives) {
    if (!path.startsWith(root+'shape/')||!path.endsWith('.zip')) continue;
    const id=path.split('/').pop().split('#')[0], page=pages.get(id);
    for (const raw of (await unzip(bytes)).values()) {
      if ((budget-=raw.length)<0) throw Error('StarNote 对象数据过大');
      for (const row of rows(raw)) {
        if (row.num(15)) continue;

        if (row.data(14).length && json(row,14).type===2) {
          const audio=json(row,14), filename=audio.relativePath.split('/').pop();
          const data=files.get(root+'resource/data/'+filename);
          if (data) recordings.push({name:filename,bytes:data,title:audio.title,duration:audio.audioDuration/1000,recordedAt:row.num(2)});
          else warnings.add('StarNote 录音资源缺失');
        } else if (page) {
          const start=page.annotations.length;
          await addObject(row,page,files,root,points.get(id)??new Map(),warnings);
          const source={sourceId:row.text(1),sourceType:row.num(12),sourceGroup:row.text(13)};
          const emitted=page.annotations.slice(start);
          for(const item of emitted) Object.assign(item,source);
          sourceObjects.push({...source,pageId:id,outputs:emitted.length});
        }
        else warnings.add('存在未关联到页面的 StarNote 对象');
      }
    }
  }
  for(const page of pages.values()) {
    const backs=new Map(page.annotations.filter(a=>a.sourceGroup && a.sourceType===298997141).map(a=>[a.sourceGroup,a]));
    const moved=new Set();
    page.annotations=page.annotations.flatMap(item=>{
      if(moved.has(item)) return [];
      const back=backs.get(item.sourceGroup);
      if(item===back) backs.delete(item.sourceGroup);
      if(item.sourceType!==16 || !back) return [item];
      backs.delete(item.sourceGroup);
      moved.add(back);
      return [back,item];
    });
  }
  const model=documentModel(name,[...pages.values()]);
  model.sourceFormat='starnote';
  model.sourceObjects=sourceObjects;
  model.recordings=recordings;
  const missing=sourceObjects.filter(o=>!o.outputs).length;
  if(missing) warnings.add(missing+' 个页面对象未导入');
  if(recordings.length) warnings.add(recordings.length+' 段录音未写入目标笔记格式');
  model.warnings=[...warnings];
  return model;
}

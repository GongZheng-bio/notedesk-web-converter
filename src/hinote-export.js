import {nativePaths} from './freenotes.js';
// Experimental hinote_1.0.5 writer. Use one PDF for backgrounds, then
// native page elements and finally a PENCILENGINE layer in drawing order.
import {jsonBytes,zipCompact} from './archive.js';
import {makePdf} from './pdf.js';
import {displayPaths} from './model.js';
import {imageSize} from './image-size.js';

const id=()=>crypto.randomUUID().replaceAll('-','');
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
const gzip=async obj=>new Uint8Array(await new Response(new Blob([jsonBytes(obj)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());

function pencil(paths,width,now) {
  const scale=1000/width;
  const length=paths.reduce((n,p)=>n+184+36*p.points.length,176);
  if(length>256*1024**2) throw Error('华为笔迹文件过大');
  const bytes=new Uint8Array(length), d=new DataView(bytes.buffer);
  const u=(i,n)=>d.setUint32(i,n), f=(i,n)=>d.setFloat32(i,n);
  const uid=i=>bytes.set(id().match(/../g).map(x=>parseInt(x,16)),i);
  bytes.set(new TextEncoder().encode('PENCILENGINE'));
  u(12,76);u(16,65537);u(24,1);
  u(76,48);u(80,2);u(84,65536);u(88,length-124);uid(92);
  u(108,12);u(112,paths.length);u(116,length-164);u(120,1);u(128,1000);u(132,1000);
  let p=136;
  for(const ink of paths) {
    const n=ink.points.length, size=n*36;
    const variable=ink.widthFactors?.some(x=>x!==1);
    const pen=variable?1:(ink.blend || ink.opacity<.99)?5:2;
    u(p,48);u(p+8,65538);u(p+12,136+size);uid(p+16);
    u(p+32,68);u(p+36,48);u(p+40,116);u(p+44,size+20);
    d.setBigUint64(p+48,BigInt(now));f(p+60,n-1);u(p+64,0x01000000);u(p+68,0xffffffff);
    d.setBigUint64(p+72,BigInt(now));d.setBigUint64(p+80,BigInt(now+8*(n-1)));
    u(p+116,pen);
    for(let j=0;j<3;j++) f(p+132-4*j,parseInt(ink.color.slice(1+j*2,3+j*2),16)/255);
    f(p+136,ink.opacity??1);f(p+140,1);f(p+144,ink.width*scale/(pen===5 ? .95 : .8));
    u(p+168,n);u(p+172,36);
    p+=184;
    for(let j=0;j<n;j++,p+=36) {
      f(p,ink.points[j][0]*scale);f(p+4,ink.points[j][1]*scale);u(p+8,8*j);
      f(p+12,ink.widthFactors?.[j]??1);f(p+20,.8);
      u(p+28,j===0?4:j===n-1?5:6);
    }
  }
  u(p,40);u(p+4,3);u(p+8,65536);uid(p+16);
  return bytes;
}

// A background cannot cover an editable stroke. Flatten only the prefix
// needed to preserve stacking when a page interleaves pictures and ink.
function layers(page,editable) {
  if (editable) {
    const annotations=[],elements=[],paths=[];
    let strokeCount=0;
    for(const e of page.annotations) {
      if(e.kind==='stroke' && e.opacity!==0) {
        const pieces=nativePaths(e)?.flatMap(displayPaths);
        if(pieces?.length && pieces.every(p=>p.points.length && p.points.length<=100000)) {
          for(const piece of pieces) paths.push(piece);
          strokeCount++;
          continue;
        }
      }
      if((e.kind==='image' && e.bytes && imageSize(e.bytes) && (e.opacity??1)===1) ||
         (e.kind==='text' && e.text && e.fontSize>0 && !e.backgroundColor && !e.runs?.length &&
          !e.bold && !e.italic && !e.underline && !e.strikethrough && (e.opacity??1)===1)) elements.push(e);
      else annotations.push(e);
    }
    return {background:{...page,annotations},elements,paths,strokeCount};
  }
  const a=page.annotations;
  let i=a.length;
  while(i && a[i-1].kind==='stroke' && a[i-1].line==='solid' && a[i-1].opacity!==0) i--;
  const paths=a.slice(i).flatMap(displayPaths);
  const end=i;
  while(i) {
    const e=a[i-1];
    if(e.kind==='image' && e.bytes && imageSize(e.bytes) && (e.opacity??1)===1) i--;
    else if(e.kind==='text' && e.text && !e.runs?.length && !e.backgroundColor && !e.rotation &&
      !e.bold && !e.italic && !e.underline && !e.strikethrough && e.fontSize>0 && (e.opacity??1)===1) i--;
    else break;
  }
  return {background:{...page,annotations:a.slice(0,i)},elements:a.slice(i,end),paths,strokeCount:a.length-end};
}

export async function exportHiNote(model,{thumbnails,editableHiNote=false}={}) {
  const pages=model.pageOrder.map(n=>layers(model.pages[n-1],editableHiNote));
  // A plain PDF in source order can be embedded byte for byte. Use the
  // rebuilt page list for edited documents or notes with separate paper assets.
  const originalPdf=model.pageOrder.every((n,i)=>n===i+1) && model.pageOrder.length===model.pages.length &&
    model.pages.every(page=>!page.annotations.length && !page.edits.length) ? model.originalPdf : null;
  const pdf=await makePdf({...model,originalPdf,pages:pages.map(p=>p.background),pageOrder:pages.map((_,i)=>i+1)});
  const now=Date.now(), notesId=id(), files=[], customMdContents=[];
  const base={createTime:now,modifiedTime:now,cloudSyncState:1,isDelete:0,playbackProgress:0};
  async function asset(list,folder,name,bytes) {
    const digest=await hash(bytes);
    list.push({name,hash:digest});
    files.push(['files/'+name,bytes]);
    customMdContents.push({fileMdStr:digest,fileNameMdStr:await hash(new TextEncoder().encode(name))});
    return '/data/data/com.huawei.hinote/files/'+folder+'/'+name;
  }
  const fileList=[];
  const attachment={...base,attachType:3,id:id(),notesId,data1:'{"synDataTpye":"memonote"}',
    filePath:await asset(fileList,'importfiles',id()+'_pdf.pdf',pdf)};
  const common={background:'base1',pageColor:-1,pageOrientation:0,cloudSyncState:1,createTime:now,modifiedTime:now};
  const ratio=([w,h])=>w/h;
  const customNoteContent={...common,id:notesId,noteTitle:model.name,extendFields:'hinote_1.0.5',noteType:100,
    pageRatio:ratio(pages[0].background.size),attachment:[attachment],outLineAttachment:[],recordItemEntities:[],
    deleteTag:0,deleteTime:0,hasCover:0,isFavorite:0,isTop:0,noteIcon:'explore_3',data1:'{"originDeviceType":"tablet","isContentCover":"0"}'};
  files.push([notesId+'.jhinote',await gzip({customNoteContent,fileList})]);
  let nativeText=0,nativeImages=0,nativeStrokes=0;
  for(const [i,{background,paths,elements,strokeCount}] of pages.entries()) {
    const notePageId=id(), [w,h]=background.size, list=[];
    const page={...common,notesId,id:notePageId,pageNumber:i+1,lastPageTag:Number(i===pages.length-1),
      pageRatio:w/h,pageType:1,bkgAttachmentId:attachment.id,bkgAttachmentIndex:i,
      pageBookMarks:[],attachment:[],pageElement:[]};
    if(paths.length) {
      page.attachment.push({...base,id:id(),notesId,notePageId,attachType:0,data1:'{"synDataTpye":"memopage"}',
        filePath:await asset(list,'hwFile',notePageId+'_'+now+'.bin',pencil(paths,w,now))});
      nativeStrokes+=strokeCount;
    }
    for(const e of elements) {
      const [x,y,r,b]=e.rect, text=e.kind==='text';
      const pad=text ? .03*w : 0;
      const obj={...base,id:crypto.randomUUID(),notePageId,elementType:text?0:1,scale:1,
        positionX:(x-pad)/w,positionY:(y-pad)/h,positionZ:page.pageElement.length,
        width:(r-x+2*pad)/w,height:(b-y+2*pad)/h,angle:(e.rotation??0)*Math.PI/180,
        data1:JSON.stringify({sourceDpi:text?'400':'0',type:'0',stretchSplits:'null'})};
      if(text) {
        obj.contentText=e.text;
        const value=e.text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\n','<br/>');
        const color=/^#[a-f0-9]{6}$/i.test(e.color)?e.color.slice(1):'000000';
        obj.html='<note><element type="TEXT"><hw_font size="'+e.fontSize/(.0255*w)+'"><font color="#ff'+color+'">'+value+'</font></hw_font></element></note>';
        nativeText++;
      } else {
        obj.filePath=await asset(list,'image',id()+(e.bytes[0]===137?'.png':'.jpg'),e.bytes);
        nativeImages++;
      }
      page.pageElement.push(obj);
    }
    if(thumbnails?.[i]) page.thumbnail=await asset(list,'thumbnail',notePageId+'_'+now+'.jpg',thumbnails[i]);
    files.push(['pages/'+notePageId+'.jhinote',await gzip({customNotePageContent:page,fileList:list})]);
  }
  files.push(['custom_md.jhinote',await gzip({customMdContents})]);
  return {bytes:await zipCompact(files),nativeText,nativeImages,nativeStrokes,flattenedObjects:pages.reduce((n,p)=>n+p.background.annotations.length,0),
    warnings:[...(editableHiNote?['手写位于文字与图片上方，虚线拆分为短笔画']:[]),...(!thumbnails?['未生成华为页面缩略图']:[]),'实验格式，尚未在华为设备验证。特殊笔刷、文字与层次可能变化，请保留原件']};
}

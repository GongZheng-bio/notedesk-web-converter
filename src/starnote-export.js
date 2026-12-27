import {concat,jsonBytes,zipCompact,zipStore} from './archive.js';
import {field,uuid} from './wire.js';
import {objectFailure,recordInkChange} from './model.js';
import {PDFArray, PDFName, decodePDFRawStream} from './vendor/pdf-lib.mjs';

const units=254/72;
const json=(key,value)=>field(key,jsonBytes(value));
const message=(key,...fields)=>field(key,concat(fields));
const identifier=()=>uuid().toLowerCase();
const identity=[1,0,0,0,1,0,0,0,1];
const encoder=new TextEncoder();

function pointFile(page,key,strokes) {
  const directory=76+strokes.reduce((n,{ink})=>n+4+16*ink.points.length,0);
  const bytes=new Uint8Array(directory+44*strokes.length+4);
  const view=new DataView(bytes.buffer);
  view.setUint32(0,1);
  bytes.set(encoder.encode(page.replaceAll('-','').padEnd(36)),4);
  bytes.set(encoder.encode(key),40);
  let offset=76;
  for (const [i,{ink,id}] of strokes.entries()) {
    const size=4+16*ink.points.length;
    const entry=directory+i*44;
    bytes.set(encoder.encode(id),entry);
    view.setUint32(entry+36,offset);
    view.setUint32(entry+40,size);
    for (const [j,[x,y]] of ink.points.entries()) {
      const pos=offset+4+j*16;
      view.setFloat32(pos,x*units);
      view.setFloat32(pos+4,y*units);
      view.setUint16(pos+10,Math.round(32767*(ink.widthFactors?.[j]??1)));
    }
    offset+=size;
  }
  view.setUint32(bytes.length-4,directory);
  return bytes;
}

function inkRow({ink,id},page,key,time) {
  const color=(Math.round(255*ink.opacity)*0x1000000+parseInt(ink.color.slice(1),16))>>>0;
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  for (const [x,y] of ink.points) {
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  const radius=ink.width/2;
  const rect={left:(left-radius)*units,top:(top-radius)*units,right:(right+radius)*units,bottom:(bottom+radius)*units};
  return message(1,field(1,id),field(2,time),field(3,time),field(4,color),field(5,ink.width*units,5),
    json(7,rect),json(8,{values:identity}),json(11,{brushShape:1,maxPressure:32767,dpi:254,displayScale:1,
      directionEnabled:true,pressureSensitivity:.25,velocitySensitivity:0,alphaFactor:1,smoothLevel:.2}),
    field(12,ink.brush==='pencil'?46:2),field(16,key),
    json(17,{lineStyle:{type:0,phase:0,dashLineIntervals:[]},arrowStyle:{direction:0,arrowLenFactor:6,arrowHeight:8,halfBottomLine:5.5}}),
    field(18,page),json(19,[]),json(21,[]),field(23,color),json(24,{repo:{KEY_SHAPE_VERSION:2}}),field(27,0xffffffffffffffffn));
}

// Native note formats sometimes wrap a blank page in an empty PDF. Only
// discard that wrapper if its boxes and streams cannot contribute artwork.
function isBlankPaper({pdf,index}) {
  const page=pdf.getPage(index);
  const media=page.getMediaBox(), crop=page.getCropBox();
  if (page.getRotation().angle || Object.keys(media).some(key=>media[key]!==crop[key])) return false;
  try {
    if (page.node.Annots()?.size() || page.node.has(PDFName.of('Group'))) return false;
    const contents=page.node.Contents();
    if (!contents) return true;
    const streams=contents instanceof PDFArray ? contents.asArray() : [contents];
    const decoder=new TextDecoder();
    for (const stream of streams) {
      const text=decoder.decode(decodePDFRawStream(pdf.context.lookup(stream)).decode());
      let operands=0;
      for (const token of text.split(/\s+/)) {
        if (!token) continue;
        if ((token==='q' || token==='Q') && operands===0) continue;
        if (token==='cm' && operands===6) { operands=0; continue; }
        if (operands===6 || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(token)) return false;
        operands++;
      }
      if (operands) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function exportStarNote(model) {
  const doc=identifier(), time=Date.now(), pageInfoMap={}, pageNameList=[], files=[];
  const objectEncoding=[], widthChanges=[];
  let nativeStrokes=0;
  for (const [index,physical] of model.pageOrder.entries()) {
    const page=model.pages[physical-1], pageNumber=index+1;
    if ((page.paper && !isBlankPaper(page.paper)) || page.paperTemplate || page.edits?.length) {
      throw objectFailure(pageNumber,'PDF 底图','StarNote 实验导出尚无法保留此页面底图');
    }
    const background=page.paperBackgroundColor??'#ffffff';
    if (!/^#[0-9a-f]{6}$/i.test(background) || (page.paperBackgroundOpacity??1)!==1) {
      throw objectFailure(pageNumber,'纸张底色','StarNote 实验导出尚无法保留此纸张底色');
    }
    const paperColor=(0xff000000+parseInt(background.slice(1),16))|0;
    const id=identifier().replaceAll('-',''), key=identifier();
    pageNameList.push(id);
    pageInfoMap[id]={width:page.size[0]*units,height:page.size[1]*units,lastModifyTime:0,title:'',colorTheme:0,
      currentLayerId:0,layerList:[{opacity:1,updatedAt:time,show:true,removed:false,lock:false,status:0,id:0}]};
    files.push([doc+'/template/json/'+id+'.template_json',jsonBytes({properties:{layoutType:'LayoutResVector',
      drawOrigin:'LEFT_TOP',resourceAttr:{resName:'template_empty'},fillAttr:{enableColor:true,color:paperColor}}})]);
    const strokes=page.annotations.map((ink,i)=>{
      if (ink.kind!=='stroke' || ink.blend || ink.tapePattern || ink.behindContent || ink.texture || ink.closed ||
          (ink.line && ink.line!=='solid') ||
          (ink.brush && ink.brush!=='pencil') || ink.widthFactors?.some(f=>f<.1 || f>1)) {
        throw objectFailure(pageNumber,ink.kind,'StarNote 实验导出暂无法保留此对象的外观');
      }
      const targetObjectId=identifier();
      const width=Math.fround(ink.width*units)/units;
      const widthFactors=ink.widthFactors?.map(factor=>Math.round(factor*32767)/32767);
      recordInkChange(widthChanges,pageNumber,i+1,ink,{...ink,width,widthFactors});
      objectEncoding.push({page:pageNumber,object:i+1,sourceObjectId:ink.sourceId??ink.id??null,method:'native-layer',
        targetObjects:[{page:pageNumber,targetObjectId,kind:'stroke'}]});
      return {ink,id:targetObjectId};
    });
    if (!strokes.length) continue;
    const entry=id+'#'+key+'#'+time;
    files.push([doc+'/shape/'+entry+'.zip',zipStore([[entry,concat(strokes.map((s,i)=>inkRow(s,id,key,time+i))) ]])]);
    files.push([doc+'/point/'+id+'/'+id+'#'+key+'#points',pointFile(id,key,strokes)]);
    nativeStrokes+=strokes.length;
  }
  files.push([doc+'/note/pb/note_info',message(1,field(1,doc),field(2,time),field(3,time),field(6,'starnote'),
    json(7,{activeScene:-1}),field(8,1),json(12,{pageInfoMap}),json(14,{size:{height:0,width:0},deviceName:''}),
    json(20,{pageNameList}),json(21,{pageNameList:[]}),field(29,pageNameList[0]),field(31,1),field(37,1),
    json(44,{pageNameList:[]}),json(45,[]))]);
  const bytes=await zipCompact([['extraInfo',jsonBytes({version:2})],['Document.note',await zipCompact(files)]]);
  return {bytes,nativeStrokes,objectEncoding,widthChanges,flattenedObjects:0};
}

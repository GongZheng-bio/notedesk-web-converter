import {unzip,concat} from './archive.js';
import {documentModel,displayPaths,paintBounds,mayOverlap} from './model.js';
import {makePdf,readPdf} from './pdf.js';
import {pdfContentTokens,unpackPdfContent} from './pdf-objects.js';
import {PDFName,PDFRawStream} from './vendor/pdf-lib.mjs';
import {exportNotability,importNotability} from './notability.js';
import {compareCompanionInk} from './margin-paper-match.js';

const name=PDFName.of;
const get=(dict,key)=>dict?.lookup(name(key));
const decoder=new TextDecoder('latin1',{ignoreBOM:true});
const encoder=new TextEncoder();
const streamLimit=4*1024*1024;
const candidatesPerTrial=12;
const identityMatrix=[1,0,0,1,0,0];
const isIdentity=matrix=>matrix.length===6 && matrix.every((value,i)=>value===identityMatrix[i]);
const ordinaryOperators=new Set(('w J j M d ri i G RG K CS SC SCN ' +
  'BT ET Tc Tw Tz TL Tf Tr Ts Td TD Tm T* Tj TJ BMC BDC EMC MP DP sh').split(' '));

async function pageContent(page) {
  const stream=page.node.Contents();
  const entries=stream?.asArray?.()??(stream ? [stream] : []);
  if (!entries.length || entries.length>64) return;
  const parts=[];
  let limit=streamLimit;
  for (const entry of entries) {
    const bytes=await unpackPdfContent(page.doc.context.lookup(entry),limit);
    parts.push(bytes,Uint8Array.of(10));
    limit-=bytes.length+1;
    if (limit<=0) return;
  }
  return concat(parts);
}

function scan(bytes, resources, height, allowCompound) {
  const fills=[],forms=[],stack=[];
  let g={identity:true,normal:true,opaque:true,components:1,color:'#000000'};
  let args=[],points=[],starts=[],rect=false,clip=false,pathTransformed=false;
  for (const token of pdfContentTokens(decoder.decode(bytes))) {
    const {value:op}=token;
    if (typeof op!=='string' || op.startsWith('/') || op.startsWith('[')) {
      args.push(token);
      if (args.length>6) return;
      continue;
    }
    const values=args.map(({value})=>value);
    const [first]=values;
    const numeric=count=>values.length===count && values.every(value=>Number.isFinite(value) && Math.abs(value)<1e7);
    switch (op) {
      case 'q':
        if (stack.length>=64) return;
        stack.push({...g});
        break;
      case 'Q':
        if (!stack.length) return;
        g=stack.pop();
        break;
      case 'cm': g.identity &&= isIdentity(values); break;
      case 'gs': {
        const state=get(get(resources,'ExtGState'),first?.slice?.(1));
        if (!state || state.keys().some(key=>!['/Type','/ca','/CA','/BM'].includes(String(key)))) g.normal=false;
        else {
          g.opaque=(get(state,'ca')?.asNumber()??(g.opaque ? 1 : 0))===1;
          const blend=get(state,'BM');
          if (blend) g.normal=['/Normal','/Compatible'].includes(String(blend));
        }
        break;
      }
      case 'cs': {
        const definition=get(get(resources,'ColorSpace'),first?.slice?.(1));
        const space=String(definition??first);
        g.components=space==='/DeviceRGB' ? 3 : space==='/DeviceGray' ? 1 :
          String(definition?.lookup?.(0))==='/ICCBased' ? get(definition.lookup(1)?.dict,'N')?.asNumber() : 0;
        g.color=null;
        break;
      }
      case 'g': case 'rg': case 'k':
        g.components={g:1,rg:3,k:4}[op];
        // Falls through to the component values.
      case 'sc': case 'scn': {
        const valid=[1,3].includes(g.components) && numeric(g.components) && values.every(value=>value>=0 && value<=1);
        g.color=valid ? '#'+(g.components===1 ? [first,first,first] : values)
          .map(value=>Math.round(value*255).toString(16).padStart(2,'0')).join('') : null;
        break;
      }
      case 'Do': {
        if (values.length!==1 || typeof first!=='string' || !first.startsWith('/')) return;
        const ref=get(resources,'XObject')?.get(name(first.slice(1)));
        if (ref && g.identity && g.normal && g.opaque) forms.push({ref,operand:args[0]});
        break;
      }
      case 'm': case 'l': case 'c': case 'v': case 'y': {
        const count=op==='c'?6:op==='v'||op==='y'?4:2;
        if (!numeric(count)) return;
        if (op==='m' && starts.length<65) starts.push(points.length);
        pathTransformed ||= !g.identity;
        for (let i=0;i<count;i+=2) points.push([values[i],height-values[i+1]]);
        break;
      }
      case 're': rect=true; break;
      case 'h': break;
      case 'W': case 'W*': clip=true; break;
      case 'f': case 'F': case 'f*': case 'n': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*':
        if (op==='f' && !rect && !clip && !pathTransformed && starts.length>0 &&
            starts.length<=(allowCompound ? 63 : 2) && points.length>=8 && points.length<=(allowCompound ? 550 : 320) &&
            g.identity && g.normal && g.opaque && g.color) {
          const parts=starts.map((start,i)=>points.slice(start,starts[i+1]??points.length));
          if (starts[0]===0 && parts.every(part=>part.length>=(allowCompound && parts.length>1 ? 4 : 8) && part.length<=160)) {
            fills.push({bounds:paintBounds({points,width:0}),color:g.color,operator:token,
              parts:parts.map(part=>paintBounds({points:part,width:0}))});
          }
          if (fills.length>2000) return;
        }
        points=[];
        starts=[];
        rect=false;
        clip=false;
        pathTransformed=false;
        break;
      default: if (!ordinaryOperators.has(op)) return;
    }
    args=[];
  }
  if (stack.length || args.length || clip || points.length) return;
  return {fills,forms};
}

function candidateInk(item, sourceFormat) {
  if (sourceFormat==='starnote' && (item.sourceType!==2 || item.sourceGroup || item.behindContent)) return false;
  const geometry=item.freeNotesSnappedGeometry &&
    ((item.freeNotesStraightGeometry && item.points?.length===2) ||
      (item.freeNotesPolygon==='rectangle' && item.points?.length===5));
  const freehand=!item.freeNotesSnappedGeometry && item.points?.length>0 && item.points.length<=32;
  return item.kind==='stroke' && item.sourceId && (item.points.length===1 || geometry || freehand) &&
    item.line==='solid' && item.opacity===1 && !item.blend && !item.brush && !item.highlighter &&
    !item.tapePattern && !item.shadow && !item.displayWidth &&
    !item.originalPdfInkWidths && !item.erasureFragment && !item.freeNotesMaskedInk &&
    (freehand || (item.widthFactors?.every(factor=>factor===1)??true));
}

function measuredWidth(fill,ink) {
  if (fill.color!==ink.color || !fill.bounds) return;
  const center=paintBounds({...ink,width:0});
  const maxRadius=Math.min(8,ink.width);
  // Reject unrelated outlines before fitting pressure on long strokes.
  const radii=fill.bounds.map((edge,i)=>(edge-center[i])*(i<2?-1:1));
  if (radii.some(radius=>radius<-.025 || radius>maxRadius+.025)) return;
  if (maxRadius<.15) return;
  if (ink.widthFactors?.some(factor=>factor!==1)) {
    // The outer edges of a piecewise-linear pressure stroke occur at samples.
    // Fit a single scale for the original pressure profile before comparing pixels.
    const edges=radius=>{
      const bounds=[Infinity,Infinity,-Infinity,-Infinity];
      for (const [index,[x,y]] of ink.points.entries()) {
        const r=radius*ink.widthFactors[index];
        bounds[0]=Math.min(bounds[0],x-r); bounds[1]=Math.min(bounds[1],y-r);
        bounds[2]=Math.max(bounds[2],x+r); bounds[3]=Math.max(bounds[3],y+r);
      }
      return bounds;
    };
    const span=([l,t,r,b])=>r-l+b-t;
    const expected=span(fill.bounds);
    let low=.15,high=maxRadius;
    for (let i=0;i<16;i++) {
      const mid=(low+high)/2;
      if (span(edges(mid))<expected) low=mid;
      else high=mid;
    }
    const radius=(low+high)/2;
    if (edges(radius).every((value,i)=>Math.abs(value-fill.bounds[i])<=.025)) return radius*2;
    return;
  }
  const radius=radii.reduce((sum,value)=>sum+value,0)/4;
  if (radius>=.15 && radius<=maxRadius && radii.every(value=>Math.abs(value-radius)<=.025)) return radius*2;
}

function matchWidth(fill,ink) {
  if (fill.color!==ink.color) return;
  if (!ink.parallelSpacing) return fill.parts.length===1 ? measuredWidth(fill,ink) : undefined;
  if (fill.parts.length!==2) return;
  const paths=displayPaths(ink);
  if (paths.length!==2) return;
  // The PDF may paint the two outlines in either order. Match both endpoints
  // and both diameters before removing the shared fill operator.
  for (const first of [0,1]) {
    const a=measuredWidth({...fill,bounds:fill.parts[first]},paths[0]);
    const b=measuredWidth({...fill,bounds:fill.parts[1-first]},paths[1]);
    if (a && b && Math.abs(a-b)<.01 && Math.max(a,b)<ink.parallelSpacing) return (a+b)/2;
  }
}

async function findCandidates(page,inks,allowCompound) {
  if (!inks.length || inks.length>250) return;
  const bytes=await pageContent(page);
  if (!bytes) return;
  const resources=page.node.Resources(), height=page.getHeight();
  const root=scan(bytes,resources,height,allowCompound);
  if (!root || root.forms.length>64) return;
  const locations=[{bytes,fills:root.fills}];
  let remaining=2*streamLimit;
  for (const form of root.forms) {
    const stream=page.doc.context.lookup(form.ref);
    if (!(stream instanceof PDFRawStream) || String(get(stream.dict,'Subtype'))!=='/Form' || get(stream.dict,'OC')) continue;
    const matrix=get(stream.dict,'Matrix');
    if (matrix && !isIdentity(matrix.asArray().map((_,i)=>matrix.lookup(i).asNumber()))) continue;
    const group=get(stream.dict,'Group');
    if (group && (String(get(group,'S'))!=='/Transparency' || String(get(group,'I'))!=='true' || String(get(group,'K'))==='true')) continue;
    const commands=await unpackPdfContent(stream,Math.min(streamLimit,remaining));
    remaining-=commands.length;
    if (remaining<=0) return;
    const parsed=scan(commands,get(stream.dict,'Resources')??resources,height,allowCompound);
    if (parsed) locations.push({bytes:commands,fills:parsed.fills,form,stream});
  }
  const matches=[];
  const matchedInks=new Map(), matchedFills=new Map();
  for (const location of locations) for (const fill of location.fills) for (const ink of inks) {
    const width=allowCompound ? measuredWidth(fill,ink) : matchWidth(fill,ink);
    if (!width) continue;
    matches.push({location,fill,ink,width});
    matchedInks.set(ink.sourceId,(matchedInks.get(ink.sourceId)??0)+1);
    matchedFills.set(fill,(matchedFills.get(fill)??0)+1);
    if (matches.length>250) return;
  }
  const candidates=matches.filter(({ink,fill})=>matchedInks.get(ink.sourceId)===1 && matchedFills.get(fill)===1);
  return {bytes,candidates:candidates.filter(candidate=>candidates.every(other=>candidate===other ||
    !mayOverlap(expandedBounds(candidate.fill.bounds),expandedBounds(other.fill.bounds))))};
}

const expandedBounds=bounds=>bounds.map((edge,i)=>edge+(i<2?-1:1));

function replace(bytes,edits) {
  const parts=[];
  let offset=0;
  for (const {start,end,value} of edits.sort((a,b)=>a.start-b.start)) {
    parts.push(bytes.subarray(offset,start),encoder.encode(value));
    offset=end;
  }
  return concat([...parts,bytes.subarray(offset)]);
}

// Copy the containing page's stream and resource dictionary. An XObject may be
// shared with another invocation, page, annotation appearance or pattern.
function editPaper(page,plan,candidates) {
  const {context}=page.doc;
  const oldContents=page.node.get(name('Contents')), oldResources=page.node.get(name('Resources'));
  const locations=new Map(), rootEdits=[], registered=[];
  const register=object=>{
    const ref=context.register(object);
    registered.push(ref);
    return ref;
  };
  const resources=page.node.Resources()?.clone()??context.obj({});
  const xobjects=get(resources,'XObject')?.clone()??context.obj({});
  for (const {location,fill} of candidates) {
    if (!locations.has(location)) locations.set(location,[]);
    locations.get(location).push({...fill.operator,value:'n'});
  }
  for (const [location,edits] of locations) {
    if (!location.form) {
      rootEdits.push(...edits);
      continue;
    }
    const dict=location.stream.dict.clone();
    for (const key of ['Length','Filter','DecodeParms']) dict.delete(name(key));
    const stream=context.flateStream(replace(location.bytes,edits));
    for (const [key,value] of dict.entries()) stream.dict.set(key,value);
    let key;
    do { key=name(context.addRandomSuffix('NDInk')); } while (xobjects.has(key));
    xobjects.set(key,register(stream));
    rootEdits.push({...location.form.operand,value:String(key)});
  }
  if (candidates.some(({location})=>location.form)) resources.set(name('XObject'),xobjects);
  page.node.set(name('Resources'),resources);
  page.node.set(name('Contents'),register(context.flateStream(replace(plan.bytes,rootEdits))));
  return ()=>{
    page.node.set(name('Contents'),oldContents);
    if (oldResources) page.node.set(name('Resources'),oldResources);
    else page.node.delete(name('Resources'));
    for (const ref of registered) context.delete(ref);
  };
}

export async function restoreFreeNotesCompanionInk(model) {
  return restoreCompanionInkForNotability(model,'freenotes');
}

export async function restoreStarNoteCompanionInk(model) {
  return restoreCompanionInkForNotability(model,'starnote');
}

async function restoreCompanionInkForNotability(model,sourceFormat) {
  if (typeof OffscreenCanvas==='undefined' || !model.appearancePages?.length) return;
  let sourcePdf,sourceBytes,workingPdf;
  const restored=[];
  for (const entry of model.appearancePages) {
    if (entry.reason==='whole-document-pdf' || !entry.flattenedObjects) continue;
    const page=model.pages[entry.page-1];
    if (sourcePdf && sourcePdf!==page.paper.pdf) continue;
    const pdf=page.paper.pdf.getPage(page.paper.index);
    const media=pdf.getMediaBox(),crop=pdf.getCropBox();
    if (pdf.getRotation().angle || get(pdf.node,'UserUnit') || media.x || media.y || crop.x || crop.y ||
        crop.width!==media.width || crop.height!==media.height ||
        page.size.some((value,i)=>Math.abs(value-[media.width,media.height][i])>1e-7)) continue;
    let undo;
    try {
      const blocked=new Set(entry.objects.map(issue=>issue.sourceObjectId));
      const source=model.appearanceSourceAnnotations.get(entry.page);
      const eligible=source.filter(item=>!blocked.has(item.sourceId) && candidateInk(item,sourceFormat));
      if (!eligible.length) continue;
      sourcePdf??=page.paper.pdf;
      sourceBytes??=page.paper.originalBytes??await sourcePdf.save();
      workingPdf??=await readPdf(sourceBytes);
      const paper=workingPdf.getPage(page.paper.index);
      const plan=await findCandidates(paper,eligible,sourceFormat==='starnote');
      if (!plan?.candidates.length) continue;
      const candidates=plan.candidates.map(candidate=>({...candidate,native:{...candidate.ink,
        ...(candidate.ink.parallelSpacing ? {parallelStrokeWidth:candidate.width} : {displayWidth:candidate.width}),
        ...(sourceFormat==='freenotes' ? {freeNotesCompanionSourceWidth:candidate.ink.width} : {})}}));
      const accepted=[];
      // Isolate render work by batch. The candidate regions do not intersect.
      for (let offset=0;offset<candidates.length;offset+=candidatesPerTrial) {
        const batch=candidates.slice(offset,offset+candidatesPerTrial);
        const revert=editPaper(paper,plan,batch);
        try {
          const trial={...page,paper:{pdf:workingPdf,index:page.paper.index},linkSource:undefined,
            annotations:batch.map(candidate=>candidate.native)};
          const encoded=await exportNotability({...documentModel(model.name,[trial]),sourceFormat});
          const back=await importNotability(await unzip(encoded.bytes),model.name);
          const edited=back.pages[0];
          const expectedNativeStrokes=batch.reduce((count,candidate)=>count+
            (candidate.native.parallelSpacing ? 2 : 1),0);
          if (!edited?.paper?.originalBytes || back.pages.length!==1 || edited.annotations.length!==expectedNativeStrokes ||
              encoded.nativeCurves!==expectedNativeStrokes || encoded.nativeStrokes!==batch.length) continue;
          const rendered=await makePdf(back);
          const overlay=await makePdf(documentModel(model.name,[{...edited,paper:null,links:[],linkSource:undefined}]));
          const evidence=await compareCompanionInk(sourceBytes,page.paper.index,edited.paper.originalBytes,rendered,overlay,batch);
          for (const [index,candidate] of batch.entries()) {
            const comparison=evidence[index];
            if (!comparison) continue;
            if (comparison.rejection) {
              (entry.retainedInk??=[]).push({modelObject:source.indexOf(candidate.ink)+1,
                sourceObjectId:candidate.ink.sourceId,reason:comparison.rejection});
            } else {
              accepted.push({...candidate,evidence:comparison});
            }
          }
        } catch {
          // A failed render leaves this batch in the PDF.
        } finally {
          revert();
        }
      }
      if (!accepted.length) continue;
      undo=editPaper(paper,plan,accepted);
      restored.push({entry,page,accepted,source});
      undo=undefined;
    } catch {
      // Extraction is optional. Keep the authoritative page if it cannot be compared.
    } finally {
      undo?.();
    }
  }
  if (!restored.length) return;
  for (const page of model.pages) {
    if (page.paper?.pdf===sourcePdf) page.paper={...page.paper,pdf:workingPdf,originalBytes:undefined};
    if (page.linkSource?.pdf===sourcePdf) page.linkSource={...page.linkSource,pdf:workingPdf};
  }
  model.originalPdf=null;
  model.appearanceRetainedSources??=new WeakMap();
  for (const {entry,page,accepted,source} of restored) {
    accepted.sort((a,b)=>source.indexOf(a.ink)-source.indexOf(b.ink));
    for (const {native,ink} of accepted) model.appearanceRetainedSources.set(native,ink);
    page.annotations=accepted.map(({native})=>native);
    entry.flattenedObjects-=accepted.length;
    entry.restoredInk=accepted.map(({ink,width,evidence})=>({modelObject:source.indexOf(ink)+1,
      sourceObjectId:ink.sourceId,geometry:ink.points.length===1 ? 'dot' :
        ink.freeNotesPolygon??(ink.freeNotesStraightGeometry ? 'line' : 'freehand'),
      sourceWidth:ink.width,pdfWidth:width,
      ...(ink.parallelSpacing ? {splitNativeObjects:2,spacingPt:ink.parallelSpacing,approximation:'parallel-lines-split-into-independent-strokes'} : {}),
      ...evidence,appVerification:'not-tested'}));
  }
  const pairs=restored.reduce((sum,{accepted})=>sum+accepted.filter(({ink})=>ink.parallelSpacing).length,0);
  if (pairs) model.warnings.push(pairs+' 组双线已各拆为两条独立笔迹，未保留整体编辑关系');
  model.warnings.push(restored.reduce((sum,{accepted})=>sum+accepted.length,0)+
    ' 个笔迹对象经配套 PDF 与导出回读渲染对照，已写入 Notability 笔迹层。选择与擦除尚未在客户端验证');
}

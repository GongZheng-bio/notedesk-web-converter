import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync,inflateSync} from 'node:zlib';
import {PDFArray,PDFDocument,PDFName,degrees,rgb,decodePDFRawStream} from '../src/vendor/pdf-lib.mjs';
import {convert} from '../src/converter.js';
import {isBlankPdfContent,makePdf,readPdf,samePdfPage} from '../src/pdf.js';
import {documentModel,sheet} from '../src/model.js';
import {liftPdfObjects} from '../src/pdf-objects.js';
import {pageSize} from '../src/pdf.js';
import {crc32,unzip,zipStore} from '../src/archive.js';
import {importHiNote} from '../src/hinote.js';
import {importGoodNotes} from '../src/goodnotes.js';
import {importNotability} from '../src/notability.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';

test('PDF export does not reuse the old document bytes after replacing the paper',async()=>{
  const original=await PDFDocument.create();
  original.addPage([200,300]);
  original.addPage([200,300]);
  const originalBytes=await original.save();
  const replacement=await PDFDocument.create();
  replacement.addPage([200,300]).drawRectangle({x:10,y:20,width:30,height:40});
  const bytes=await replacement.save();
  const paper={pdf:await readPdf(bytes),index:0,originalBytes:bytes};
  const model=documentModel('Selected page',[sheet([200,300],paper)],originalBytes);
  const output=await readPdf(await makePdf(model));
  assert.equal(output.getPageCount(),1);
  assert.ok(await samePdfPage(paper,output,0));
  assert.equal(await makePdf({...model,originalPdf:bytes}),bytes);
});

test('PDF backgrounds retain 16-bit PNG samples and the embedded color profile',async()=>{
  const chunk=(type,bytes)=>{
    const record=Buffer.alloc(bytes.length+12);
    record.writeUInt32BE(bytes.length);
    record.write(type,4);
    record.set(bytes,8);
    record.writeUInt32BE(crc32(record.subarray(4,-4)),record.length-4);
    return record;
  };
  const header=Buffer.from([0,0,0,1,0,0,0,1,16,2,0,0,0]);
  const profile=Buffer.alloc(132);
  profile.writeUInt32BE(profile.length);
  profile.write('RGB ',16);
  profile.write('acsp',36);
  const row=Buffer.from([0,0x12,0x34,0x45,0x67,0x89,0xab]);
  const png=(compressed,icc=deflateSync(profile))=>Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('iCCP',Buffer.concat([Buffer.from([82,71,66,0,0]),icc])),
    chunk('IDAT',compressed.subarray(0,4)),chunk('IDAT',compressed.subarray(4)),chunk('IEND',Buffer.alloc(0))]);
  const picture={kind:'image',bytes:png(deflateSync(row)),rect:[5,5,40,40],opacity:.4};
  const model=documentModel('Image',[sheet([60,60],null,[picture])]);
  const pdf=await readPdf(await makePdf(model));
  const images=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const image=images.lookup(images.keys()[0]);
  assert.equal(image.dict.lookup(PDFName.of('BitsPerComponent')).asNumber(),16);
  const decode=image.dict.lookup(PDFName.of('DecodeParms'));
  assert.equal(decode.lookup(PDFName.of('Predictor')).asNumber(),15);
  assert.deepEqual(inflateSync(image.getContents()),row);
  const colors=image.dict.lookup(PDFName.of('ColorSpace'));
  assert.equal(colors.get(0).toString(),'/ICCBased');
  assert.deepEqual(inflateSync(colors.lookup(1).getContents()),profile);
  const page=pdf.getPage(0), contents=page.node.Contents();
  const streams=contents instanceof PDFArray ? contents.asArray().map(ref=>pdf.context.lookup(ref)) : [contents];
  const operators=streams.map(stream=>new TextDecoder().decode(decodePDFRawStream(stream).decode())).join('');
  assert.match(operators,/0 0 1 1 re\s+W\s+n\s+\/ImageOpacity-\d+ gs/);
  const states=page.node.Resources().lookup(PDFName.of('ExtGState'));
  assert.equal(states.lookup(states.keys()[0]).lookup(PDFName.of('ca')).asNumber(),.4);
  const notes=await exportFreeNotes(documentModel('High depth',[sheet([60,60],null,[{...picture,opacity:1}])]));
  assert.equal(notes.nativeImages,1);
  const companion=await PDFDocument.create();
  companion.addPage([60,60]).drawRectangle({x:5,y:20,width:35,height:35});
  const companionBytes=await companion.save();
  const preserved=await convert(new File([notes.bytes],'High depth.freenotes'),'pdf',{
    appearancePdf:new Blob([companionBytes]),
  });
  assert.equal(preserved.report.appearancePages[0].objects[0].detail,'image-high-depth');
  assert.equal(preserved.report.readbackVerification.status,'passed');
  assert.ok(await samePdfPage({pdf:await readPdf(companionBytes),index:0},await readPdf(preserved.bytes),0));
  const invalidFilter=Buffer.from(row);
  invalidFilter[0]=5;
  for (const compressed of [Buffer.from([1,2,3]),deflateSync(row.subarray(0,6)),deflateSync(invalidFilter)]) {
    picture.bytes=png(compressed);
    await assert.rejects(makePdf(model),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.type==='image' && /16 位 PNG 像素数据无法读取/.test(error.message));
  }
  const nonRgb=Buffer.from(profile);
  nonRgb.write('GRAY',16);
  for (const icc of [Buffer.from([1,2,3]),deflateSync(profile.subarray(0,131)),deflateSync(nonRgb)]) {
    picture.bytes=png(deflateSync(row),icc);
    await assert.rejects(makePdf(model),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.type==='image' && /16 位 PNG 色彩配置无法读取/.test(error.message));
  }
});

test('PDF export reports a JPEG 2000 image with a missing or truncated codestream',async()=>{
  const box=(type,payload)=>{
    const header=Buffer.alloc(8);
    header.writeUInt32BE(8+payload.length);
    header.write(type,4);
    return Buffer.concat([header,payload]);
  };
  const signature=box('jP  ',Buffer.from([13,10,135,10]));
  const dimensions=Buffer.alloc(14);
  dimensions.writeUInt32BE(2,0);
  dimensions.writeUInt32BE(3,4);
  const header=box('jp2h',box('ihdr',dimensions));
  const truncated=box('jp2c',Buffer.from([255,79,255,81,0,41]));
  for(const imageBytes of [Buffer.concat([signature,header]),Buffer.concat([signature,header,truncated])]) {
    const picture={kind:'image',bytes:imageBytes,rect:[5,5,40,40],sourceId:'image-1'};
    const model=documentModel('Truncated JPEG 2000',[sheet([60,60],null,[picture])]);
    await assert.rejects(makePdf(model),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.type==='image' && error.objectIssue?.sourceObjectId==='image-1');
  }
});

test('a re-encoded background is still the same PDF page', async()=>{
  const source=await PDFDocument.create();
  source.addPage([321,456]).drawLine({start:{x:10,y:20},end:{x:40,y:50}});
  source.addPage([321,456]);
  const original=await readPdf(await source.save());
  const edited=await readPdf(await source.save());
  const ref=edited.getPage(0).node.Contents().get(0);
  const commands=decodePDFRawStream(edited.context.lookup(ref)).decode();
  edited.context.assign(ref,edited.context.stream(commands));
  edited.getPage(1).drawText('A different page');
  const link=edited.context.register(edited.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Border:[0,0,0],Dest:[edited.getPage(1).ref,'Fit'],
  }));
  edited.getPage(0).node.set(PDFName.of('Annots'),edited.context.obj([link]));
  assert.equal(await samePdfPage({pdf:original,index:0},await readPdf(await edited.save()),0),true);

  edited.getPage(0).drawLine({start:{x:5,y:5},end:{x:50,y:50}});
  assert.equal(await samePdfPage({pdf:original,index:0},await readPdf(await edited.save()),0),false);
});

test('a re-encoded Form background is still the same PDF page',async()=>{
  const source=await PDFDocument.create();
  const page=source.addPage([321,456]);
  const ctx=source.context;
  const commands='0.2 0.3 0.4 rg 20 40 30 70 re f';
  const attributes={Type:'XObject',Subtype:'Form',BBox:[0,0,321,456],Resources:{}};
  const form=ctx.register(ctx.flateStream(commands,attributes));
  page.node.setXObject(PDFName.of('Paper'),form);
  page.node.addContentStream(ctx.register(ctx.flateStream('/Paper Do')));
  const original=await readPdf(await source.save());
  ctx.assign(form,ctx.stream(commands,attributes));
  assert.equal(await samePdfPage({pdf:original,index:0},await readPdf(await source.save()),0),true);
  ctx.assign(form,ctx.stream(commands+' 10 15 10 10 re f',attributes));
  assert.equal(await samePdfPage({pdf:original,index:0},await readPdf(await source.save()),0),false);
});

test('blank PDF detection follows named Form resources without treating unknown drawing as blank',async()=>{
  const pdf=await PDFDocument.create();
  const {context}=pdf;
  const form=(commands,resources={})=>context.register(context.flateStream(commands,{
    Type:'XObject',Subtype:'Form',BBox:[0,0,100,100],Resources:resources,
  }));
  const empty=form('% comment with f and Do\nq 1 0 0 1 0 0 cm Q');
  const nested=form('q/Em#70ty Do Q',{XObject:{Empty:empty}});
  const painted=form('10 10 20 20 re f');
  const cycle=context.nextRef();
  context.assign(cycle,context.flateStream('/Art Do',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,100,100],Resources:{XObject:{Art:cycle}},
  }));
  for (const [ref,commands] of [[empty,'/Art Do'],[nested,'q /Art Do Q'],[painted,'/Art Do'],[cycle,'/Art Do'],[empty,'/Missing Do'],[empty,'/Art Unknown']]) {
    const page=pdf.addPage([100,100]);
    page.node.setXObject(PDFName.of('Art'),ref);
    page.node.addContentStream(context.register(context.flateStream(commands)));
  }
  const readback=await readPdf(await pdf.save());
  assert.deepEqual(readback.getPages().map(isBlankPdfContent),[true,true,false,false,false,false]);
});

test('blank PDF detection tracks fill and stroke opacity across content streams',async()=>{
  const pdf=await PDFDocument.create();
  const {context}=pdf;
  for (const tail of ['', '10 10 20 20 re S', 'Q 10 10 20 20 re f']) {
    const page=pdf.addPage([100,100]);
    page.node.setExtGState(PDFName.of('TransparentFill'),context.obj({ca:0}));
    page.node.addContentStream(context.register(context.flateStream('q /TransparentFill gs')));
    page.node.addContentStream(context.register(context.flateStream('10 10 20 20 re f '+tail+(tail.startsWith('Q')?'':' Q'))));
  }
  const reopened=await readPdf(await pdf.save());
  assert.deepEqual(reopened.getPages().map(isBlankPdfContent),[true,false,false]);
});

test('PDF-backed images fail with object location when embedding would omit pages or annotations',async()=>{
  for (const annotated of [true,false]) {
    const asset=await PDFDocument.create();
    const art=asset.addPage([100,100]);
    art.drawRectangle({x:10,y:10,width:80,height:80,color:rgb(1,0,0)});
    if (annotated) {
      art.node.addAnnot(asset.context.register(asset.context.obj({
        Type:'Annot',Subtype:'Square',Rect:[20,20,40,40],C:[0,0,1],F:4,
      })));
    } else asset.addPage([100,100]);
    const image={kind:'image',sourceId:'vector-01',bytes:await asset.save(),rect:[10,10,90,90]};
    const model=documentModel('Vector asset',[sheet([120,120]),sheet([120,120],null,[image])]);
    await assert.rejects(makePdf(model),{objectIssue:{page:2,type:'image',object:1,sourceObjectId:'vector-01',
      reason:annotated?'无法保留图片：矢量图片的 PDF 包含独立批注，嵌入时无法保留批注外观':'无法保留图片：矢量图片包含多页 PDF，无法确认应显示的页面'}});
  }
});

test('PDF-backed images retain the selected annotation appearance outside page content clipping',async()=>{
  const asset=await PDFDocument.create();
  const art=asset.addPage([160,110]);
  art.drawRectangle({x:0,y:0,width:160,height:110,color:rgb(1,.8,.2)});
  art.node.addContentStream(asset.context.register(asset.context.flateStream(
    '0 0 10 10 re W n 1 0 0 1 30 0 cm')));
  const appearance=asset.context.register(asset.context.flateStream('0 0 1 rg 2 3 10 20 re f',{
    Type:'XObject',Subtype:'Form',BBox:[2,3,22,23],Matrix:[0,1,-1,0,30,5],Resources:{},
  }));
  art.node.addAnnot(asset.context.register(asset.context.obj({
    Type:'Annot',Subtype:'Stamp',F:4,Rect:[40,25,80,65],AP:{N:{Active:appearance}},AS:'Active',
  })));
  const image={kind:'image',bytes:await asset.save(),rect:[0,0,160,110]};
  const pdf=await readPdf(await makePdf(documentModel('Annotation',[sheet([160,110],null,[image])])));
  const [[,ref]]=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject')).entries();
  const form=pdf.context.lookup(ref);
  const [[appearanceName,appearanceRef]]=form.dict.lookup(PDFName.of('Resources'))
    .lookup(PDFName.of('XObject')).entries();
  const decode=stream=>new TextDecoder().decode(decodePDFRawStream(stream).decode());
  assert.match(decode(form),/0 0 10 10 re W n 1 0 0 1 30 0 cm\s+Q\s+q\s+2 0 0 2 26 11 cm/);
  assert.ok(decode(form).includes(appearanceName+' Do'));
  assert.equal(decode(pdf.context.lookup(appearanceRef)),'0 0 1 rg 2 3 10 20 re f');
});

test('PDF-backed images retain the crop, rotation and group opacity',async()=>{
  const asset=await PDFDocument.create();
  const art=asset.addPage([100,100]);
  art.drawRectangle({x:0,y:0,width:75,height:100,color:rgb(1,0,0)});
  art.drawRectangle({x:25,y:0,width:75,height:100,color:rgb(0,0,1)});
  art.setCropBox(10,20,60,40);
  art.setRotation(degrees(90));
  const image={kind:'image',bytes:await asset.save(),rect:[10,10,90,70],opacity:.5};
  const pdf=await readPdf(await makePdf(documentModel('Vector alpha',[sheet([120,120],null,[image])])));
  const resources=pdf.getPage(0).node.Resources();
  const [[stateName,state]]=resources.lookup(PDFName.of('ExtGState')).entries();
  assert.equal(Number(state.get(PDFName.of('ca')).toString()),.5);
  const [[formName,ref]]=resources.lookup(PDFName.of('XObject')).entries();
  const form=pdf.context.lookup(ref).dict;
  assert.equal(String(form.lookup(PDFName.of('BBox'))),'[ 10 20 70 60 ]');
  assert.equal(String(form.lookup(PDFName.of('Matrix'))),'[ 0 -1 1 0 -20 70 ]');
  const group=form.lookup(PDFName.of('Group'));
  assert.equal(String(group.get(PDFName.of('S'))),'/Transparency');
  assert.equal(String(group.get(PDFName.of('I'))),'true');
  const commands=streamText({pdf,index:0});
  assert.ok(commands.includes(stateName+' gs'));
  assert.ok(commands.includes(formName+' Do'));
  assert.ok(commands.includes('2 0 0 1 0 0 cm'));
});

test('PDF-backed images retain the source group color space with and without image opacity',async()=>{
  const asset=await PDFDocument.create();
  const art=asset.addPage([120,100]);
  art.drawRectangle({x:10,y:20,width:80,height:60,opacity:.5});
  art.node.set(PDFName.of('Group'),asset.context.obj({S:'Transparency',CS:'DeviceGray',I:true,K:true}));
  const bytes=await asset.save();
  const pages=[1,.5].map(opacity=>sheet([120,100],null,[{kind:'image',bytes,rect:[0,0,120,100],opacity}]));
  const reopened=await readPdf(await makePdf(documentModel('Source transparency',[...pages])));
  for (const page of reopened.getPages()) {
    const [[,ref]]=page.node.Resources().lookup(PDFName.of('XObject')).entries();
    const group=reopened.context.lookup(ref).dict.lookup(PDFName.of('Group'));
    assert.equal(String(group.get(PDFName.of('CS'))),'/DeviceGray');
    assert.equal(String(group.get(PDFName.of('I'))),'true');
    assert.equal(String(group.get(PDFName.of('K'))),'true');
  }
});

async function sample() {
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([400,300]);
  page.drawText('Edit me',{x:40,y:250,size:16});
  page.drawLine({start:{x:50,y:200},end:{x:120,y:200},thickness:3,color:rgb(0,0,1)});
  page.drawRectangle({x:20,y:25,width:20,height:30,color:rgb(1,0,0)});
  const image=pdf.context.flateStream(Uint8Array.of(255,0,0,0,255,0),{
    Type:'XObject',Subtype:'Image',ColorSpace:'DeviceRGB',BitsPerComponent:8,Width:2,Height:1});
  const key=page.node.newXObject('Photo',pdf.context.register(image));
  const append=(p,s)=>p.node.addContentStream(pdf.context.register(pdf.context.flateStream(s)));
  append(page,'q 100 0 0 50 150 100 cm '+key+' Do Q');
  for(const angle of [90,180,270]) {
    const rotated=pdf.addPage([300,400]);
    rotated.setRotation(degrees(angle));
    rotated.drawText('Turn',{x:40,y:200,size:16});
    rotated.drawLine({start:{x:50,y:250},end:{x:120,y:250},thickness:3});
    const ref=rotated.node.newXObject('Photo',pdf.context.register(image));
    append(rotated,'q 100 0 0 50 150 100 cm '+ref+' Do Q');
  }
  const clipped=pdf.addPage([400,300]);
  clipped.drawText('Keep this too',{x:40,y:200});
  append(clipped,'q 0 0 100 200 re W n Q');
  return new File([await pdf.save()],'test.pdf');
}
function streamText({pdf,index}) {
  const contents=pdf.getPage(index).node.Contents();
  return (contents.asArray?.()??[contents]).map(r=>Buffer.from(decodePDFRawStream(pdf.context.lookup(r)).decode()).toString()).join(' ');
}
for(const [target,read] of Object.entries({goodnotes:importGoodNotes,note:importNotability,freenotes:importFreeNotes})) {
  test('PDF editable opt-in and clean background: '+target,async()=>{
    const source=await sample();
    const load=async editablePdf=>read(await unzip((await convert(source,target,{editablePdf})).bytes),'test');
    const original=await load(false);
    assert.equal(original.pages[0].annotations.length,0);
    assert.match(streamText(original.pages[0].paper),/Tj/);
    const {pages}=await load(true);
    assert.deepEqual(pages.map(p=>p.annotations.length),[3,3,3,3,0]);
    const items=Object.fromEntries(pages[0].annotations.map(i=>[i.kind,i]));
    assert.equal(items.text.text,'Edit me');
    assert.equal(items.stroke.color,'#0000ff');
    assert.ok(Math.abs(items.stroke.points[0][1]-100)<.01);
    assert.deepEqual(items.image.rect.map(Math.round),[150,150,250,200]);
    const png=await (await PDFDocument.create()).embedPng(items.image.bytes);
    assert.deepEqual([png.width,png.height],[2,1]);
    const bg=streamText(pages[0].paper);
    assert.doesNotMatch(bg,/\b(Tj|Do|S)\b/);
    assert.match(bg,/\bf\b/);
    for(const [i,p] of pages.slice(1,4).entries()) {
      const {text,stroke,image}=Object.fromEntries(p.annotations.map(a=>[a.kind,a]));
      assert.equal(text.text,'Turn');
      for(const obj of [text,image]) assert.ok(Math.abs(obj.rotation-[90,180,-90][i])<.001);
      assert.deepEqual(stroke.points[0].map(Math.round),[[250,50],[250,250],[150,250]][i]);
      const [l,t,r,b]=image.rect;
      assert.deepEqual([(l+r)/2,(t+b)/2].map(Math.round),[[125,200],[100,125],[275,100]][i]);
      assert.doesNotMatch(streamText(p.paper),/(Tj|Do|S)/);
    }
    assert.match(streamText(pages.at(-1).paper),/Tj/);
  });
}

async function annotationSample() {
  const pdf=await PDFDocument.create(),c=pdf.context;
  for(const angle of [0,90,180,270]) {
    const page=pdf.addPage([400,300]);
    page.setRotation(degrees(angle));
    const marks=[
      {Subtype:'Ink',Rect:[30,30,130,90],InkList:[[40,40,60,80],[90,80,120,40]]},
      {Subtype:'Line',L:[150,50,250,50],Rect:[145,45,255,55]},
      {Subtype:'Square',Rect:[260,40,320,100]},
      {Subtype:'Circle',Rect:[330,40,390,100]},
      {Subtype:'PolyLine',Vertices:[40,120,60,150,80,120],Rect:[35,115,85,155]},
      {Subtype:'Polygon',Vertices:[150,120,170,150,190,120],Rect:[145,115,195,155]},
      {Subtype:'Square',Rect:[240,120,300,150],IC:[0,1,0]},
      {Subtype:'Ink',Rect:[10,10,20,20],InkList:[[10,10,20,20],[10]]},
    ];
    page.node.set(PDFName.of('Annots'),c.obj(marks.map(mark=>c.register(c.obj({Type:'Annot',C:[1,0,0],BS:{W:3},...mark})))));
    if(angle!==0) page.node.set(PDFName.of('Contents'),c.register(c.flateStream(angle===90?'q 0 0 100 200 re W n Q':'q 0 0 1 rg 20 200 30 30 re f Q')));
  }
  return new File([await pdf.save()],'marks.pdf');
}
async function extract(file) {
  const bytes=new Uint8Array(await file.arrayBuffer());
  const pdf=await readPdf(bytes);
  const model=documentModel('marks',pdf.getPages().map((p,index)=>sheet(pageSize(p),{pdf,index})),bytes);
  await liftPdfObjects(model,pdf);
  return model.pages;
}
test('marks on blank and clipped pages preserve unrelated content and malformed annotations',async()=>{
  const pages=await extract(await annotationSample());
  for(const p of pages) {
    const node=p.paper.pdf.getPage(p.paper.index).node;
    assert.equal(node.Annots().size(),2);
    assert.ok(node.Annots().lookup(0).has(PDFName.of('IC')));
    assert.equal(p.annotations.length,7);
  }
  assert.equal(streamText(pages[1].paper),'q 0 0 100 200 re W n Q');
  assert.equal(streamText(pages[2].paper),'q 0 0 1 rg 20 200 30 30 re f Q');
});
for(const [target,read] of Object.entries({goodnotes:importGoodNotes,note:importNotability,freenotes:importFreeNotes})) {
  test('independent annotation strokes on four rotations: '+target,async()=>{
    const file=await annotationSample(),expected=await extract(file);
    const out=await convert(file,target,{editablePdf:true});
    const {pages}=await read(await unzip(out.bytes),'marks');
    assert.equal(pages.length,4);
    for(const [i,p] of pages.entries()) {
      assert.equal(p.annotations.length,7);
      assert.deepEqual(p.annotations[0].points[0].map(Math.round),[[40,260],[40,40],[360,40],[260,360]][i]);
      for(const [j,obj] of p.annotations.entries()) {
        assert.equal(obj.kind,'stroke');
        assert.equal(obj.color,'#ff0000');
        const actual=obj.points, reference=expected[i].annotations[j].points;
        assert.equal(actual.length,reference.length);
        actual.forEach((pt,k)=>pt.forEach((v,n)=>assert.ok(Math.abs(v-reference[k][n])<2.1)));
      }
    }
  });
}
test('curved outlines and rectangles become strokes while arbitrary fills are preserved',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]);
  const fill='20 20 m 40 30 l 80 20 l 90 40 l 50 60 l 40 70 l 20 80 l 10 70 l 15 50 l f';
  page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream(
    '10 100 m 10 200 110 200 110 100 c S 120 100 m 140 180 170 100 v S 210 100 m 210 150 280 100 y S 300 100 50 70 re S '+fill)));
  const [p]=await extract(new File([await pdf.save()],'paths.pdf'));
  assert.equal(p.annotations.length,4);
  assert.ok(p.annotations[0].points.some(([x,y])=>x===60&&y===125));
  assert.deepEqual(p.annotations[3].points.at(-1),[300,200]);
  assert.ok(streamText(p.paper).includes(fill));
});

test('flipped PDF ink restores state across streams and removes paint exactly once',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([612,803.25]);
  const streams=['q 1 0 0 -1 0 803.25 cm 0.8 w 133.5 97 m 160 98 l S q 0 2 -2 0 100 50 cm',
    '10 10 m 20 10 l S Q 20 30 m 40 50 l S Q 10 20 m 30 40 l S'];
  page.node.set(PDFName.of('Contents'),pdf.context.obj(streams.map(s=>pdf.context.register(pdf.context.flateStream(s)))));
  const [p]=await extract(new File([await pdf.save()],'flip.pdf'));
  assert.deepEqual(p.annotations.map(x=>x.points[0]),[[133.5,97],[80,70],[20,30],[10,783.25]]);
  assert.deepEqual(p.annotations.map(x=>x.width),[.8,1.6,.8,1]);
  assert.doesNotMatch(streamText(p.paper),/\bS\b/);
});

test('Identity-H maps complete runs only and original layout keeps text operators',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const cmap=ctx.register(ctx.flateStream('1 beginbfrange <0001> <0002> <4e00> endbfrange 1 beginbfchar <0003> <7cd6> endbfchar'));
  const font=ctx.register(ctx.obj({Type:'Font',Subtype:'Type0',Encoding:'Identity-H',ToUnicode:cmap,DescendantFonts:[{DW:1000,W:[1,[900,900]]}]}));
  page.node.set(PDFName.of('Resources'),ctx.obj({Font:{F:font},ExtGState:{A:{CA:.42}}}));
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream('q /A gs 10 20 m 30 40 l S Q BT /F 10 Tf 1 0 0 1 40 230 Tm [<000100020003>]TJ ET BT /F 10 Tf 1 0 0 1 40 130 Tm [<0004>]TJ ET')));
  const file=new File([await pdf.save()],'cid.pdf');
  const [p]=await extract(file);
  assert.equal(p.annotations[0].opacity,.42);
  assert.equal(p.annotations[1].text,'一丁糖');
  assert.equal(p.annotations[1].fontSize,10);
  assert.doesNotMatch(streamText(p.paper),/000100020003/);
  assert.match(streamText(p.paper),/0004/);
  const out=await convert(file,'freenotes',{editablePdf:true,preservePdfText:true});
  const {pages}=await importFreeNotes(await unzip(out.bytes),'cid');
  assert.deepEqual(pages[0].annotations.map(x=>x.kind),['stroke']);
  assert.match(streamText(pages[0].paper),/000100020003/);
});

test('an Identity-H text show with an unsupported glyph width stays intact',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const cmap=ctx.register(ctx.flateStream('1 beginbfrange <0001> <0003> <4e00> endbfrange'));
  const font=ctx.register(ctx.obj({Type:'Font',Subtype:'Type0',Encoding:'Identity-H',ToUnicode:cmap,
    DescendantFonts:[{DW:1000,W:[1,[900,5000,900]]}]}));
  page.node.set(PDFName.of('Resources'),ctx.obj({Font:{F:font}}));
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    'BT /F 10 Tf 1 0 0 1 40 230 Tm [<000100020003>]TJ ET BT /F 10 Tf 1 0 0 1 40 130 Tm [<0001>]TJ ET')));
  const [restored]=await extract(new File([await pdf.save()],'mixed-width-cid.pdf'));
  assert.deepEqual(restored.annotations.map(item=>item.text),['一']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes('[<000100020003>]TJ'));
  assert.ok(!paper.includes('[<0001>]TJ'));
});

test('named device color spaces keep stroke colors and restore graphics state',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  page.node.set(PDFName.of('Resources'),ctx.obj({ColorSpace:{NotesRGB:'DeviceRGB',NotesGray:'DeviceGray'}}));
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '/NotesRGB CS 0 0.5 1 SC 3 w q /NotesGray CS 0.25 SCN 40 180 m 90 180 l S Q 40 130 m 90 130 l S')));
  const result=await convert(new File([await pdf.save()],'named-colors.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'named colors');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#404040','#0080ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes('40 180 m 90 180 l n'));
  assert.ok(paper.includes('40 130 m 90 130 l n'));
});

test('PDF ActualText stays with marked content while later ink is lifted',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const marked='/Span << /ActualText <FEFF4E2D> >> BDC 40 180 m 90 180 l S EMC';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+marked+' 0 0 1 RG 40 130 m 90 130 l S')));
  const result=await convert(new File([await pdf.save()],'marked-ink.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'marked-content-preserved-in-background'}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'marked ink');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(marked));
  assert.ok(paper.includes('40 130 m 90 130 l n'));
});

test('PDF keeps tagged tiling patterns in the background and lifts later solid ink once',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const pattern=ctx.register(ctx.flateStream('1 0 0 rg 0 0 2 2 re f',{
    Type:'Pattern',PatternType:1,PaintType:1,TilingType:1,BBox:[0,0,4,4],XStep:4,YStep:4,Resources:{},
  }));
  page.node.set(PDFName.of('Resources'),ctx.obj({Pattern:{P:pattern}}));
  const marked='/Figure << /MCID 1 >> BDC q /Pattern cs /P scn 40 130 70 80 re f Q EMC';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w 40 180 m 90 180 l S '+marked+' 0 0 1 RG 40 130 m 90 130 l S')));
  const result=await convert(new File([await pdf.save()],'tagged-pattern.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks.map(item=>item.reason),[
    'marked-content-preserved-in-background','pattern-preserved-in-background',
  ]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'tagged pattern');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(marked));
  assert.ok(paper.includes('40 180 m 90 180 l S'));
  assert.ok(paper.includes('40 130 m 90 130 l n'));
});

test('PDF Form XObjects keep earlier ink underneath and allow later ink to lift',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const form=ctx.register(ctx.flateStream('1 1 1 rg 0 0 90 90 re f',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,90,90],Matrix:[1,0,0,1,50,125],Resources:{},
  }));
  page.node.set(PDFName.of('Resources'),ctx.obj({XObject:{Cover:form}}));
  const disjoint='220 180 m 260 180 l';
  const underlay='40 180 m 90 180 l';
  const overlay='40 130 m 90 130 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+underlay+' S /Cover Do 1 0 0 RG '+disjoint+' S /Cover Do 0 0 1 RG '+overlay+' S')));
  const result=await convert(new File([await pdf.save()],'form-layering.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'form-content-preserved-in-background',formDraws:2}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'form layering');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#ff0000','#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(underlay+' S /Cover Do'));
  assert.ok(paper.includes(overlay+' n'));
  assert.ok(paper.includes(disjoint+' n'));
});

test('PDF rebuild uses Multiply for FreeNotes markers after width compensation',async()=>{
  const original=await PDFDocument.create(),page=original.addPage([200,200]);
  page.drawRectangle({x:20,y:20,width:100,height:100,color:rgb(.4,.5,.6)});
  const points=[[35,110],[95,110]];
  const marker={kind:'stroke',line:'solid',points,width:4,opacity:.5,color:'#ffcc00',sourceHighlighter:'freenotes'};
  const pen={...marker,points:[[35,90],[95,90]],sourceHighlighter:undefined};
  const second={...marker,points:[[60,100],[60,120]],opacity:.35};
  const model=documentModel('Markers',[sheet([200,200],{pdf:original,index:0},[marker,second,pen,marker])]);
  const output=await readPdf(await makePdf(model));
  const get=(dict,key)=>dict.lookup(PDFName.of(key));
  const states=get(output.getPage(0).node.Resources(),'ExtGState');
  assert.deepEqual(states.keys().map(key=>String(get(states.lookup(key),'BM'))),['/Multiply','undefined','/Multiply']);
  const forms=get(output.getPage(0).node.Resources(),'XObject');
  const group=forms.keys().map(key=>forms.lookup(key)).find(form=>String(get(get(form.dict,'Group')??output.context.obj({}),'I'))==='true');
  assert.ok(group);
  const opacity=get(get(group.dict,'Resources'),'ExtGState');
  assert.deepEqual(opacity.keys().map(key=>get(opacity.lookup(key),'ca').asNumber()),[.5,.35]);
  assert.ok(opacity.keys().every(key=>!get(opacity.lookup(key),'BM')));
});

test('PDF Multiply strokes preserve their underlay while independent later ink is lifted',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  page.node.set(PDFName.of('Resources'),ctx.obj({ExtGState:{Multiply:{BM:'Multiply'}}}));
  const overlay='q /Multiply gs 1 0 0 RG 60 150 m 60 210 l S Q';
  const independent='1 0 1 RG 220 180 m 270 180 l S';
  const underlay='0 1 0 RG 40 180 m 90 180 l S';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+independent+' '+underlay+' '+overlay+' 0 0 1 RG 40 130 m 90 130 l S')));
  const result=await convert(new File([await pdf.save()],'multiply.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'blend-mode-preserved-in-background'}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'Multiply');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#ff00ff','#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes('220 180 m 270 180 l n'));
  assert.ok(paper.includes(underlay+' '+overlay));
  assert.ok(paper.includes('40 130 m 90 130 l n'));
});

test('ICC paints stay in the PDF while later device-color ink can be lifted',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const profile=ctx.register(ctx.flateStream(new Uint8Array(128),{N:3,Alternate:'DeviceRGB'}));
  page.node.set(PDFName.of('Resources'),ctx.obj({ColorSpace:{Profile:['ICCBased',profile]}}));
  const managed='q /Perceptual ri /Profile CS 0.7 0.2 0.1 SC 40 180 m 90 180 l S Q';
  const laterFill='/Profile cs 0.2 0.3 0.4 sc 300 20 10 10 re f';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+managed+' /RelativeColorimetric ri 0 0.5 1 RG 40 130 m 90 130 l S '+laterFill)));
  const result=await convert(new File([await pdf.save()],'icc-ink.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'icc-color-preserved-in-background'}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'ICC ink');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0080ff']);
  assert.ok(streamText(restored.paper).includes(managed));
  assert.ok(streamText(restored.paper).includes(laterFill));
  assert.match(streamText(restored.paper),/RelativeColorimetric ri 0 0.5 1 RG 40 130 m 90 130 l n/);
});

test('PDF preserves implicit and explicit managed gray while lifting independent RGB ink',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  page.node.set(PDFName.of('Resources'),ctx.obj({ColorSpace:{DefaultGray:['CalGray',{WhitePoint:[.9505,1,1.089],Gamma:2.2}]}}));
  const implicit='40 180 m 90 180 l S';
  const explicit='0.5 G 40 150 m 90 150 l S';
  const rgb='0 0 1 RG 40 100 m 90 100 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream('1 J 3 w '+implicit+' '+explicit+' '+rgb+' S')));
  const result=await convert(new File([await pdf.save()],'default-gray.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'default-color-space-preserved-in-background'}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'default gray');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(implicit));
  assert.ok(paper.includes(explicit));
  assert.ok(paper.includes(rgb+' n'));
});

test('unhandled PDF color spaces are reported without changing the background',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const commands='/DeviceCMYK cs 0 1 1 0 sc 40 130 50 20 re f';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(commands)));
  const source=new File([await pdf.save()],'color-space.pdf');
  const result=await convert(source,'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'unsupported-operator',operator:'cs'}]);
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'color space');
  assert.equal(restored.annotations.length,0);
  assert.ok(streamText(restored.paper).includes(commands));
});

test('PDF character spacing persists until reset or restored by Q',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const font=ctx.register(ctx.obj({Type:'Font',Subtype:'Type1',BaseFont:'Helvetica',Encoding:'WinAnsiEncoding'}));
  page.node.set(PDFName.of('Resources'),ctx.obj({Font:{F:font}}));
  const line=(y,value)=>'BT /F 12 Tf 1 0 0 1 40 '+y+' Tm ('+value+') Tj ET';
  const commands=['q', 'BT 2 Tc /F 12 Tf 1 0 0 1 40 240 Tm (Spaced) Tj ET',
    line(210,'Inherited'),'Q',line(180,'Restored'),'80 Tz',line(150,'Scaled'),
    '100 Tz',line(120,'Reset')].join(' ');
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(commands)));
  const result=await convert(new File([await pdf.save()],'character-spacing.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'character spacing');
  assert.deepEqual(restored.annotations.map(item=>item.text),['Restored','Reset']);
  const paper=streamText(restored.paper);
  for(const value of ['Spaced','Inherited','Scaled']) assert.ok(paper.includes('('+value+') Tj'));
  for(const value of ['Restored','Reset']) assert.ok(!paper.includes('('+value+') Tj'));
});

test('PDF text extraction preserves spacing adjustments and dependent text advances',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const cmap=ctx.register(ctx.flateStream('1 beginbfrange <0001> <0004> <4e00> endbfrange'));
  const font=ctx.register(ctx.obj({Type:'Font',Subtype:'Type0',Encoding:'Identity-H',ToUnicode:cmap,
    DescendantFonts:[{DW:1000}]}));
  page.node.set(PDFName.of('Resources'),ctx.obj({Font:{F:font}}));
  const dependent='[<0001>] TJ [<0002>] TJ';
  const spaced='[<0001> -250 <0003>] TJ';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    'BT /F 10 Tf 1 0 0 1 40 230 Tm '+dependent+' 1 0 0 1 40 190 Tm '+spaced+
    ' 1 0 0 1 40 130 Tm [<0004>] TJ ET')));
  const [restored]=await extract(new File([await pdf.save()],'text-spacing.pdf'));
  assert.deepEqual(restored.annotations.map(item=>item.text),['七']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(dependent));
  assert.ok(paper.includes(spaced));
  assert.ok(!paper.includes('[<0004>] TJ'));
});

test('PDF literal TJ arrays retain their layout while later ink remains editable',async()=>{
  const pdf=await PDFDocument.create(),ctx=pdf.context;
  const font=ctx.register(ctx.obj({Type:'Font',Subtype:'Type1',BaseFont:'Helvetica',Encoding:'WinAnsiEncoding'}));
  const array=String.raw`[(A\(B\) C\134 D\]) -125 <45> (F)]`;
  const ink='20 80 m 60 80 l';
  for(const operand of [array,array.slice(0,-1)]) {
    const page=pdf.addPage([400,300]);
    page.node.set(PDFName.of('Resources'),ctx.obj({Font:{F:font}}));
    page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
      'BT /F 12 Tf 1 0 0 1 40 230 Tm '+operand+' TJ ET 2 w '+ink+' S')));
  }
  const result=await convert(new File([await pdf.save()],'literal-tj.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  const {pages:[valid,incomplete]}=await importNotability(await unzip(result.bytes),'literal TJ');
  assert.equal(valid.annotations.length,1);
  const [stroke]=valid.annotations;
  assert.equal(stroke.kind,'stroke');
  assert.deepEqual(stroke.points.map(point=>point.map(value=>+value.toFixed(5))),[[20,220],[60,220]]);
  assert.ok(Math.abs(stroke.width-2)<1e-5);
  assert.ok(streamText(valid.paper).includes(array+' TJ'));
  assert.ok(streamText(valid.paper).includes(ink+' n'));
  assert.deepEqual(incomplete.annotations,[]);
  assert.ok(streamText(incomplete.paper).includes(ink+' S'));
  assert.deepEqual(result.report.pdfContentFallbacks,[{page:2,reason:'unsupported-content'}]);
});

test('Notability editable PDF text is not duplicated over its original vector text',async()=>{
 const pdf=await PDFDocument.create(),page=pdf.addPage([300,200]);page.drawText('font sample',{x:30,y:150,size:14});const file=new File([await pdf.save()],'text.pdf');
 const out=await convert(file,'note',{editablePdf:true});const files=await unzip(out.bytes),{pages}=await importNotability(files,'text');assert.ok(pages[0].annotations.some(x=>x.kind==='text'));
 const paper=pages[0].paper, ref=paper.pdf.getPage(0).node.Contents();let all='';for(const r of ref.asArray?.()??[ref])all+=streamText({pdf:paper.pdf,index:paper.index});assert.doesNotMatch(all,/font sample/);
 assert.equal([...files.keys()].filter(k=>k.endsWith('.pdf')).length,1);
});

test('coincident ink remains in the PDF while independent annotations remain editable',async()=>{
  const pdf=await PDFDocument.create(), context=pdf.context;
  for(const variant of ['plain','clipped','appearance','control']) {
    const page=pdf.addPage([200,200]);
    const red='1 0 0 RG 2 w 20 80 m 60 80 l S';
    const original='0 0 1 rg 10 10 20 20 re f';
    const commands=variant==='clipped'?original+' q 0 0 100 100 re W n '+red+' Q':
      variant==='control'?original:original+' '+red;
    page.node.set(PDFName.of('Contents'),context.register(context.flateStream(commands)));
    const ink={Type:'Annot',Subtype:'Ink',Rect:[18,78,62,82],C:[1,0,0],BS:{W:2},F:4,InkList:[[60,80,20,80]]};
    if(variant==='appearance') ink.AP={N:context.register(context.flateStream(red,{
      Type:'XObject',Subtype:'Form',BBox:[18,78,62,82],Resources:{},
    }))};
    page.node.addAnnot(context.register(context.obj(ink)));
    page.node.addAnnot(context.register(context.obj({...ink,AP:undefined,C:[0,1,0],
      Rect:[18,118,62,122],InkList:[[20,120,60,120]],
    })));
  }
  const bytes=await pdf.save();
  const source=new File([bytes],'coincident-ink.pdf');
  const earlier=await PDFDocument.create();
  earlier.addPage([200,200]);
  const margin=new File([zipStore([['01.pdf',await earlier.save()],['02.pdf',bytes]])],'coincident-ink.marginpkg');
  for(const [input,target,read,offset] of [
    [source,'goodnotes',importGoodNotes,0], [source,'note',importNotability,0],
    [source,'freenotes',importFreeNotes,0], [source,'hinote',importHiNote,0],
    [margin,'note',importNotability,1],
  ]) {
    const out=await convert(input,target,{editablePdf:true});
    assert.deepEqual(out.report.pdfInkFallbacks.map(({page,type,paths})=>[page,type,paths]),
      [1,2,3].map(page=>[page+offset,'Ink',1]));
    const {pages:allPages}=await read(await unzip(out.bytes),'coincident-ink');
    assert.equal(allPages.length,4+offset);
    const pages=allPages.slice(offset);
    assert.deepEqual(pages.map(p=>p.annotations.map(a=>a.color)),
      [['#00ff00'],['#00ff00'],['#00ff00'],['#ff0000','#00ff00']]);
    for(const [index,page] of pages.entries()) {
      const {pdf,index:paperIndex}=page.paper;
      const annotations=pdf.getPage(paperIndex).node.Annots();
      assert.equal(annotations?.size()??0,index===3?0:1);
      assert.match(streamText(page.paper),/10 10 20 20 re f/);
      if(index<3) assert.match(streamText(page.paper),/20 80 m 60 80 l S/);
      if(index===2) assert.ok(annotations.lookup(0).has(PDFName.of('AP')));
    }
  }
});

test('retained appearance annotations keep overlapping PDF ink and earlier ink annotations underneath',async()=>{
  const pdf=await PDFDocument.create(),ctx=pdf.context,page=pdf.addPage([200,200]);
  const covered='20 80 m 80 80 l', independent='120 80 m 170 80 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w 1 0 0 RG '+covered+' S 0 0 1 RG '+independent+' S')));
  for (const [x,color] of [[20,[1,0,1]],[120,[0,1,0]]]) {
    page.node.addAnnot(ctx.register(ctx.obj({Type:'Annot',Subtype:'Ink',Rect:[x-3,87,x+53,93],
      InkList:[[x,90,x+50,90]],C:color,BS:{W:3},F:4})));
  }
  const appearance=ctx.register(ctx.flateStream('1 g 0 0 25 25 re f',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,25,25],Resources:{},
  }));
  page.node.addAnnot(ctx.register(ctx.obj({Type:'Annot',Subtype:'Square',Rect:[35,75,60,100],AP:{N:appearance},F:4})));
  const source=new File([await pdf.save()],'annotation-cover.pdf');
  for (const [target,read] of [['note',importNotability],['freenotes',importFreeNotes]]) {
    const result=await convert(source,target,{editablePdf:true});
    const {pages:[restored]}=await read(await unzip(result.bytes),'annotation cover');
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff','#00ff00']);
    assert.equal(restored.annotations[1].pdfButtStroke,true);
    assert.match(streamText(restored.paper),/20 80 m 80 80 l S/);
    assert.match(streamText(restored.paper),/120 80 m 170 80 l n/);
    const retained=restored.paper.pdf.getPage(restored.paper.index).node.Annots();
    assert.equal(retained.size(),2);
    assert.deepEqual(retained.asArray().map((_,i)=>String(retained.lookup(i).get(PDFName.of('Subtype')))),['/Ink','/Square']);
    assert.deepEqual(result.report.pdfContentFallbacks,[{page:1,reason:'objects-under-annotation-preserved-in-background'}]);
    const back=await convert(new File([result.bytes],'annotation-cover.'+target),'pdf');
    assert.match(streamText({pdf:await readPdf(back.bytes),index:0}),/0 J\s+1 j\s+120(?:\.\d+)? 90(?:\.\d+)? m/);
  }
});

test('PDF device hairlines keep earlier paint below them and allow later ink to lift',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  const under='1 0 0 RG 4 w 20 120 m 100 120 l S';
  const hairline='0 G 0 w 60 100 m 60 140 l S';
  const later='0 0 1 RG 2 w 20 65 m 100 65 l';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream('1 J '+under+' '+hairline+' '+later+' S')));
  const result=await convert(new File([await pdf.save()],'hairline.pdf'),'note',{editablePdf:true});
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'hairline');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(under+' '+hairline));
  assert.ok(paper.includes(later+' n'));
  assert.ok(result.report.pdfContentFallbacks.some(item=>item.page===1 && item.reason==='device-hairline-preserved-in-background'));
});

test('PDF keeps dashed strokes on paper while lifting independent solid ink',async()=>{
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,200]);
  const dashed='[6 3] 2 d 1 0 0 RG 2 w 20 150 m 90 150 l S';
  const commands='q '+dashed+' Q 0 0 1 RG 3 w 30 70 m 120 70 l S';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(commands)));
  const source=new File([await pdf.save()],'mixed-ink.pdf');
  const result=await convert(source,'note',{editablePdf:true});
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'mixed ink');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(restored.annotations.length,1);
  const [ink]=restored.annotations;
  assert.equal(ink.color,'#0000ff');
  assert.ok(Math.abs(ink.width-3)<0.001);
  assert.deepEqual(ink.points.map(point=>point.map(Math.round)),[[30,130],[120,130]]);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(dashed));
  assert.match(paper,/30 70 m 120 70 l n/);
});

test('later round dashed and wide strokes preserve only their overlapping underlay',async()=>{
  const pdf=await PDFDocument.create();
  const covered='1 0 0 RG 30 90 m 80 90 l';
  const independent='0 0 1 RG 135 160 m 165 160 l';
  const covers=['[4 4] 0 d 12 w 40 95 m 70 95 l S', '110 w 40 48 m 70 48 l S'];
  // The first case crosses the earlier stroke with its painted width even
  // though the centerlines are disjoint.
  for (const tag of ['','/Span BMC EMC ']) for (const cover of covers) {
    const page=pdf.addPage([200,200]);
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
      tag+'1 J 1 j 3 w '+covered+' S '+independent+' S q 0 G '+cover+' Q')));
  }
  const source=new File([await pdf.save()],'retained-strokes.pdf');
  for (const [target,read] of [['note',importNotability],['freenotes',importFreeNotes]]) {
    const output=await convert(source,target,{editablePdf:true});
    assert.equal(output.report.readbackVerification.status,'passed');
    const {pages}=await read(await unzip(output.bytes),'Retained strokes');
    assert.equal(pages.length,4);
    for (const [index,page] of pages.entries()) {
      assert.deepEqual(page.annotations.map(item=>item.color),['#0000ff']);
      const paper=streamText(page.paper);
      assert.ok(paper.includes(covered+' S'));
      assert.ok(paper.includes(independent+' n'));
      assert.ok(paper.includes(covers[index%covers.length]));
    }
  }
});

test('full-page rectangle clipping permits ink extraction while local and compound clips preserve it',async()=>{
  const pdf=await PDFDocument.create();
  for(const clip of ['0 0 200 200 re W n','0 0 90 200 re W* n','0 0 200 200 re 10 60 80 60 re W* n']) {
    const page=pdf.addPage([200,200]);
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream('q '+clip+' 0 0 1 RG 3 w 30 70 m 120 70 l S Q')));
  }
  const source=new File([await pdf.save()],'clipped-ink.pdf');
  const result=await convert(source,'note',{editablePdf:true});
  const {pages}=await importNotability(await unzip(result.bytes),'clipped ink');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(pages.map(page=>page.annotations.length),[1,0,0]);
  assert.deepEqual(pages[0].annotations[0].points.map(point=>point.map(Math.round)),[[30,130],[120,130]]);
  assert.match(streamText(pages[0].paper),/30 70 m 120 70 l n/);
  for(const page of pages.slice(1)) assert.match(streamText(page.paper),/30 70 m 120 70 l S/);
});

test('ink after a painted clipping path is lifted without changing the clip or its fill',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([400,300]),ctx=pdf.context;
  const clipped='q 30 30 90 90 re W* f 20 80 m 150 80 l S Q';
  const later='140 130 m 190 130 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+clipped+' 0 0 1 RG '+later+' S')));
  const result=await convert(new File([await pdf.save()],'painted-clip.pdf'),'note',{editablePdf:true});
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'painted clip');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  assert.ok(streamText(restored.paper).includes(clipped));
  assert.ok(streamText(restored.paper).includes(later+' n'));
});

test('rounded PDF strokes retain their paint operation through Notability readback',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream(
    'q 1 J 1 j 3 w 30 50 m 90 60 l 120 50 l S Q')));
  const out=await convert(new File([await pdf.save()],'round.pdf'),'note',{editablePdf:true});
  const {pages:[parsed]}=await importNotability(await unzip(out.bytes),'round');
  assert.equal(parsed.annotations[0].pdfRoundStroke,true);
  assert.equal(parsed.annotations[0].originalPdfInkWidths,undefined);
  const result=await convert(new File([out.bytes],'round.note'),'pdf');
  const reopened=await readPdf(result.bytes);
  const operators=streamText({pdf:reopened,index:0}).split(/\s+/);
  assert.ok(operators.includes('J'));
  assert.ok(operators.includes('j'));
  assert.equal(operators.filter(op=>op==='S').length,1);
  assert.equal(result.report.restoredPdfInkWidths,undefined);
});

test('FreeNotes preserves rounded PDF paint through a native archive and rejects a stale record',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]);
  page.node.set(PDFName.of('Contents'),pdf.context.register(pdf.context.flateStream(
    'q 1 J 1 j 3 w 30 50 m 90 60 l 120 50 l S Q')));
  const out=await convert(new File([await pdf.save()],'round.pdf'),'freenotes',{editablePdf:true});
  assert.equal(out.report.readbackVerification.status,'passed');
  const files=await unzip(out.bytes);
  const {pages:[parsed]}=await importFreeNotes(files,'round');
  assert.equal(parsed.annotations.length,1);
  assert.equal(parsed.annotations[0].pdfRoundStroke,true);
  const note=await convert(new File([out.bytes],'round.freenotes'),'note');
  const result=await convert(new File([note.bytes],'round.note'),'pdf');
  assert.match(streamText({pdf:await readPdf(result.bytes),index:0}),/\nS\n/);
  const indexPath=[...files.keys()].find(path=>path.endsWith('/pdf-ink-widths.v1.json'));
  const index=JSON.parse(new TextDecoder().decode(files.get(indexPath)));
  Object.values(index)[0].record=-1;
  files.set(indexPath,new TextEncoder().encode(JSON.stringify(index)));
  const {pages:[stale]}=await importFreeNotes(files,'round');
  assert.equal(stale.annotations.length,1);
  assert.equal(stale.annotations[0].pdfRoundStroke,undefined);
});

test('a rounded stroke can lift from inside nested rectangular clips',async()=>{
  const pdf=await PDFDocument.create(),ctx=pdf.context;
  const rect='20 20 130 130 re W n';
  const stroke='40 80 m 80 80 l';
  for(const inner of ['30 30 80 80 re W n','41 30 80 80 re W n','30 30 80 80 re 45 75 20 10 re W* n']) {
    const page=pdf.addPage([200,200]);
    page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
      'q '+rect+' q '+inner+' 1 J 3 w '+stroke+' S Q Q')));
  }
  const result=await convert(new File([await pdf.save()],'nested-clips.pdf'),'note',{editablePdf:true});
  const {pages}=await importNotability(await unzip(result.bytes),'nested clips');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(pages.map(page=>page.annotations.length),[1,0,0]);
  assert.ok(Math.abs(pages[0].annotations[0].width-3)<0.001);
  assert.deepEqual(pages[0].annotations[0].points.map(point=>point.map(Math.round)),[[40,120],[80,120]]);
  assert.ok(streamText(pages[0].paper).includes(stroke+' n'));
  for(const page of pages.slice(1)) assert.ok(streamText(page.paper).includes(stroke+' S'));
});

test('ink painted after a restored local clip can be lifted without changing clipped content',async()=>{
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,200]);
  const earlier='30 70 m 120 70 l S';
  const clipped='q 0 0 90 200 re W* n q 0 1 0 RG 30 70 m 120 70 l S Q Q';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    '1 0 0 RG 3 w '+earlier+' '+clipped+' 1 J 0 0 1 RG 30 90 m 120 90 l S')));
  const result=await convert(new File([await pdf.save()],'scoped-clip.pdf'),'note',{editablePdf:true});
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'scoped clip');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#0000ff']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(earlier+' '+clipped));
  assert.match(paper,/30 90 m 120 90 l n/);
});

for (const prefix of ['', '/Span BMC EMC ']) test('a retained grayscale PDF image keeps overlapping ink below it'+(prefix?' on tagged pages':''),async()=>{
  const pdf=await PDFDocument.create(),ctx=pdf.context;
  const image=ctx.register(ctx.flateStream(Uint8Array.of(255),{
    Type:'XObject',Subtype:'Image',Width:1,Height:1,ColorSpace:'DeviceGray',BitsPerComponent:8,
  }));
  for(const x of [50,150]) {
    const page=pdf.addPage([200,200]);
    page.node.set(PDFName.of('Resources'),ctx.obj({XObject:{Cover:image}}));
    page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
      prefix+'1 J 3 w 0 0 1 RG 30 90 m 120 90 l S q 30 0 0 20 '+x+
      ' 80 cm /Cover Do Q 1 0 0 RG 30 110 m 120 110 l S')));
  }
  const result=await convert(new File([await pdf.save()],'image-cover.pdf'),'note',{editablePdf:true});
  const {pages:[overlap,disjoint]}=await importNotability(await unzip(result.bytes),'image cover');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.pdfContentFallbacks,[
    ...(prefix ? [{page:1,reason:'marked-content-preserved-in-background'}] : []),
    {page:1,reason:'objects-under-image-preserved-in-background'},
    ...(prefix ? [{page:2,reason:'marked-content-preserved-in-background'}] : []),
  ]);
  assert.deepEqual(overlap.annotations.map(item=>item.color),['#ff0000']);
  assert.deepEqual(disjoint.annotations.map(item=>item.color),['#0000ff','#ff0000']);
  assert.ok(streamText(overlap.paper).includes('30 90 m 120 90 l S'));
  assert.ok(streamText(overlap.paper).includes('/Cover Do'));
  assert.ok(streamText(overlap.paper).includes('30 110 m 120 110 l n'));
});

test('a rectangular fill on an unclipped PDF page keeps covered ink below it',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]),ctx=pdf.context;
  const covered='0 0 1 RG 30 90 m 120 90 l S 1 g 50 80 30 20 re f';
  const later='30 110 m 120 110 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+covered+' 1 0 0 RG '+later+' S 10 10 10 10 re f')));
  const result=await convert(new File([await pdf.save()],'unclipped-cover.pdf'),'note',{editablePdf:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'unclipped cover');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#ff0000']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(covered));
  assert.ok(paper.includes(later+' n'));
});

test('a curved compound PDF fill keeps covered ink below it',async()=>{
  const pdf=await PDFDocument.create(),page=pdf.addPage([200,200]),ctx=pdf.context;
  const covered='0 0 1 RG 48 95 m 90 95 l S';
  const fill='1 g 10 10 5 5 re 50 70 m 50 120 90 120 90 70 c h f*';
  const independent='130 140 m 170 140 l';
  page.node.set(PDFName.of('Contents'),ctx.register(ctx.flateStream(
    '1 J 3 w '+covered+' '+fill+' 1 0 0 RG '+independent+' S')));
  const {bytes,report}=await convert(new File([await pdf.save()],'curved-cover.pdf'),'note',{editablePdf:true});
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.pdfContentFallbacks,[{page:1,reason:'ink-under-fill-preserved-in-background'}]);
  const {pages:[restored]}=await importNotability(await unzip(bytes),'curved cover');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#ff0000']);
  assert.ok(streamText(restored.paper).includes(covered+' '+fill));
  assert.ok(streamText(restored.paper).includes(independent+' n'));
});

test('a later PDF fill keeps covered ink in the background of a clipped page',async()=>{
  const pdf=await PDFDocument.create();
  const covered='0 0 1 RG 30 90 m 120 90 l S';
  const separate='0 1 0 RG 140 140 m 170 140 l S';
  const beneath='1 0 1 RG 100 90 m 140 90 l S';
  const cover='1 g 50 80 30 20 re f';
  for (const fill of [cover,'1 g 150 80 30 20 re f']) {
    const page=pdf.addPage([200,200]);
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
      'q 0 0 90 200 re W n 0 G 30 70 m 120 70 l S Q 1 J 3 w '+separate+' '+beneath+' '+covered+' '+fill+' 1 0 0 RG 30 110 m 120 110 l S')));
  }
  const result=await convert(new File([await pdf.save()],'covered-ink.pdf'),'note',{editablePdf:true});
  const {pages:[restored,disjoint]}=await importNotability(await unzip(result.bytes),'covered ink');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(restored.annotations.map(item=>item.color),['#00ff00','#ff0000']);
  assert.deepEqual(disjoint.annotations.map(item=>item.color),['#00ff00','#ff00ff','#0000ff','#ff0000']);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(beneath+' '+covered+' '+cover));
  assert.match(paper,/140 140 m 170 140 l n/);
  assert.ok(streamText(disjoint.paper).includes('30 90 m 120 90 l n 1 g 150 80 30 20 re f'));
  assert.match(paper,/30 110 m 120 110 l n/);
});

test('clipped pages keep flat caps and miter joins in the PDF background',async()=>{
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,200]);
  const flat='30 90 m 120 90 l S';
  const miter='30 110 m 60 130 l 120 110 l S';
  const round='30 150 m 60 170 l 120 150 l';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    'q 0 0 90 200 re W n 30 70 m 120 70 l S Q 8 w q 1 J 1 j Q '+flat+' 1 J '+miter+' 1 j '+round+' S')));
  const result=await convert(new File([await pdf.save()],'cap-and-join.pdf'),'note',{editablePdf:true});
  const {pages:[restored]}=await importNotability(await unzip(result.bytes),'cap and join');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(restored.annotations.length,1);
  assert.equal(restored.annotations[0].points.length,3);
  const paper=streamText(restored.paper);
  assert.ok(paper.includes(flat));
  assert.ok(paper.includes(miter));
  assert.ok(paper.includes(round+' n'));
});

test('clipped pages retain rounded ink whose painted outline crosses a page edge',async()=>{
  const pdf=await PDFDocument.create();
  const edgePaths=['2 80 m 50 80 l','150 80 m 198 80 l','30 2 m 120 2 l','30 198 m 120 198 l'];
  for(const edge of edgePaths) {
    const page=pdf.addPage([200,200]);
    page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
      'q 0 0 90 200 re W n 30 70 m 120 70 l S Q 8 w 1 J '+edge+' S 30 110 m 120 110 l S')));
  }
  const result=await convert(new File([await pdf.save()],'page-edge-ink.pdf'),'note',{editablePdf:true});
  const {pages}=await importNotability(await unzip(result.bytes),'page edge ink');
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(pages.length,edgePaths.length);
  for(const [index,page] of pages.entries()) {
    assert.equal(page.annotations.length,1);
    const paper=streamText(page.paper);
    assert.ok(paper.includes(edgePaths[index]+' S'));
    assert.ok(paper.includes('30 110 m 120 110 l n'));
  }
});

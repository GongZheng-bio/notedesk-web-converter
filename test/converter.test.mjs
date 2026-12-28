import {importHiNote} from '../src/hinote.js';
import {exportHiNote} from '../src/hinote-export.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,PDFName,PDFString,PDFHexString,degrees,decodePDFRawStream} from '../src/vendor/pdf-lib.mjs';
import {convert,formats,targets,sourceKind,outputName,zipDownloads} from '../src/converter.js';
import {concat,unzip,zipStore} from '../src/archive.js';
import {makePdf,readPdf,pageSize} from '../src/pdf.js';
import {documentModel,sheet,stroke} from '../src/model.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {PlistReal, readPlist, writePlist, UID} from '../src/plist.js';
import {field,Wire} from '../src/wire.js';
import {inflateSync} from 'node:zlib';
import {exportMarginNote,importMarginNote} from '../src/marginnote.js';
import {importStarNote} from '../src/starnote.js';
import {exportStarNote} from '../src/starnote-export.js';
const readers={marginpkg:importMarginNote,hinote:importHiNote,freenotes:importFreeNotes,goodnotes:importGoodNotes,note:importNotability,starnote:importStarNote};

for (const withOriginalPaper of [false,true]) test('Goodnotes to StarNote retains the tape PDF and linked '+(withOriginalPaper?'original paper':'blank paper'), async()=>{
  const ink=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const original=await PDFDocument.create();
  original.addPage([200,300]).drawRectangle({x:120,y:20,width:33,height:10});
  const source=await exportGoodNotes(documentModel('Tape QA',[
    sheet([200,300],withOriginalPaper?{pdf:original,index:0}:null,[ink]),sheet([300,200],null,[tape]),
  ]),{nativeTape:true});
  const file=new File([source.bytes],'Tape QA.goodnotes');
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]).drawLine({start:{x:20,y:270},end:{x:100,y:255}});
  const second=pdf.addPage([200,300]);
  second.setRotation(degrees(90));
  second.setCropBox(5,10,190,280);
  second.node.addContentStream(pdf.context.register(pdf.context.flateStream('q 1 0 0 1 0 0 cm 0 0 10 10 re W n Q')));
  await assert.rejects(convert(file,'starnote',{appearancePdf:new Blob([await pdf.save()])}),error=>{
    assert.deepEqual(error.report.failureObjects.map(issue=>issue.page),[2,2]);
    assert.match(error.report.error,/没有绘制内容/);
    return true;
  });
  second.drawRectangle({x:20,y:131,width:80,height:18});
  const external=pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,131,100,149],Border:[0,0,0],
    A:{S:'URI',URI:PDFString.of('https://example.org/')},
  }));
  const internal=pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,150,100,170],Border:[0,0,0],
    Dest:[pdf.getPage(0).ref,'Fit'],
  }));
  second.node.set(PDFName.of('Annots'),pdf.context.obj([external,internal]));
  const result=await convert(file,'starnote',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(result.report.pdfLayerObjects,1);
  assert.equal(result.report.pdfBackgroundObjects,1);
  assert.equal(result.report.objectEncoding.filter(({page})=>page===2).length,1);
  assert.deepEqual(result.report.pdfBackgrounds.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[1,0],[2,1]]);
  assert.equal(result.report.nativeObjects.stroke,1);
  assert.equal(result.report.appearancePages[0].page,2);
  assert.equal(result.report.appearancePages[0].objects[0].type,'Goodnotes 胶带');
  assert.deepEqual(result.report.objectEncoding.map(({page,method})=>[page,method]),
    [[1,'native-layer'],[2,'pdf-background']]);
  assert.equal(result.report.objectEncoding[1].sourceObjectId,result.report.appearancePages[0].objects[0].sourceObjectId);
  assert.equal(result.report.visualPreservation,'not-compared');
  assert.deepEqual(result.report.omittedPageLinks,[]);
  assert.deepEqual(result.report.pdfLinkTargetPagesAdded,[1]);
  const restored=await importStarNote(await unzip(result.bytes),'Tape QA');
  assert.deepEqual(restored.pages.map(({size})=>size.map(Math.round)),[[200,300],[300,200]]);
  assert.equal(restored.pages[1].annotations.length,0);
  assert.ok(restored.pages[1].paper);
  const {pdf:background,index}=restored.pages[1].paper;
  const backgroundPage=background.getPage(index);
  assert.equal(backgroundPage.getRotation().angle,90);
  assert.deepEqual(backgroundPage.getCropBox(),second.getCropBox());
  const [uriLink,pageLink]=backgroundPage.node.Annots().asArray().map(ref=>background.context.lookup(ref));
  assert.equal(uriLink.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),'https://example.org/');
  const target=restored.pages[0].paper;
  assert.equal(target.pdf,background);
  const targetPage=background.getPage(target.index);
  assert.equal(pageLink.lookup(PDFName.of('Dest')).get(0),targetPage.ref);
  const targetContent=targetPage.node.Contents().asArray().map(ref=>
    Buffer.from(decodePDFRawStream(background.context.lookup(ref)).decode()).toString()).join('');
  if (withOriginalPaper) assert.match(targetContent,/33 0 l/);
  else assert.equal(targetContent,'');
  assert.doesNotMatch(targetContent,/100 255 l/);
  const tapeContent=backgroundPage.node.Contents().asArray().map(ref=>
    Buffer.from(decodePDFRawStream(background.context.lookup(ref)).decode()).toString()).join('\n');
  assert.match(tapeContent,/80 0 l/);
  const [pen]=restored.pages[0].annotations;
  assert.equal(pen.kind,'stroke');
  assert.equal(pen.color,ink.color);
  assert.ok(Math.abs(pen.width-ink.width)<0.001);
  assert.deepEqual(pen.points.map(point=>point.map(Math.round)),ink.points);
});

test('PDF conversion reports which output pages retain the source ink',async()=>{
  const ink=stroke([[10,20],[30,40]],[2,2],'#a02020',1);
  const model=documentModel('PDF trace',[sheet([200,300]),sheet([300,200],null,[ink])]);
  const source=await exportNotability(model);
  const out=await convert(new File([source.bytes],'PDF trace.note'),'pdf');
  const pdf=await readPdf(out.bytes);
  assert.deepEqual(pdf.getPages().map(pageSize),[[200,300],[300,200]]);
  assert.equal(out.report.pdfLayerObjects,1);
  assert.equal(out.report.encodedObjects,0);
  assert.deepEqual(out.report.objectEncoding.map(({page,sourcePage,modelObject,modelKind,method})=>
    [page,sourcePage,modelObject,modelKind,method]),[[2,2,1,'stroke','pdf-background']]);
  assert.equal(out.report.visualPreservation,'not-compared');
});

test('PDF rendering failures identify the export and source pages after reordering',async()=>{
  const image={kind:'image',sourceId:'broken-image',bytes:Uint8Array.of(1),rect:[10,10,30,30]};
  const model=documentModel('Reordered errors',[sheet([200,300]),sheet([200,300],null,[image])]);
  await assert.rejects(makePdf(model,[2,1]),error=>{
    const {reason,...location}=error.objectIssue;
    assert.deepEqual(location,{page:1,type:'image',sourcePage:2,object:1,sourceObjectId:'broken-image'});
    assert.match(reason,/无法保留图片/);
    return true;
  });
  model.pages[1].annotations=[];
  model.pages[1].edits.push({});
  await assert.rejects(makePdf(model,[2]),{
    objectIssue:{page:1,type:'text',sourcePage:2,reason:'此页面含有尚未支持的文字对象'},
  });
});

test('Notability PDF fallback reports the original model object after reordering',async()=>{
  const ink=stroke([[100,100],[150,100]],[2,2],'#000000',1);
  const image={kind:'image',sourceId:'broken-image',bytes:Uint8Array.of(1),rect:[10,10,30,30]};
  const model=documentModel('Notability fallback error',[sheet([200,300]),sheet([200,300],null,[ink,image])]);
  model.pageOrder=[2,1];
  await assert.rejects(exportNotability(model),error=>{
    const {reason,...location}=error.objectIssue;
    assert.deepEqual(location,{page:1,type:'image',sourcePage:2,object:2,sourceObjectId:'broken-image'});
    assert.match(reason,/无法保留图片/);
    return true;
  });
});

test('Notability paints a translucent fallback once on each copy of a repeated page',async()=>{
  const highlighter=stroke([[20,30],[70,30]],[4,4],'#ffff00',0.4,true);
  const ink=stroke([[20,80],[70,80]],[2,2],'#000000',1);
  const model=documentModel('Repeated transparent ink',[sheet([200,300],null,[highlighter,ink])]);
  model.pageOrder=[1,1];
  const output=await exportNotability(model);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.equal(reopened.pages.length,2);
  assert.equal(output.flattenedObjects,2);
  for (const page of reopened.pages) {
    assert.equal(page.annotations.length,1);
    assert.deepEqual(page.annotations[0].points.map(point=>point.map(Math.round)),ink.points);
    const {pdf,index}=page.paper;
    const streams=pdf.getPage(index).node.Contents().asArray().map(ref=>{
      const stream=pdf.context.lookup(ref);
      return Buffer.from(stream.dict.has(PDFName.of('Filter'))?decodePDFRawStream(stream).decode():stream.getContents()).toString();
    });
    assert.equal(streams.join('\n').match(/\bDo\b/g)?.length,1);
  }
});

test('Notability preserves normal compositing for overlapping native ink',async()=>{
  const blue=stroke([[20,50],[80,50]],[8,8],'#0000ff',1);
  const yellow=stroke([[50,20],[50,80]],[8,8],'#ffff00',128/255);
  const model=documentModel('Translucent normal ink',[sheet([100,100],null,[blue,yellow])]);
  const output=await exportNotability(model);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.equal(output.nativeStrokes,2);
  assert.equal(reopened.pages[0].annotations.length,2);
  assert.deepEqual(reopened.pages[0].annotations.map(ink=>ink.blend),[false,false]);
  assert.equal(reopened.pages[0].annotations[1].opacity,128/255);
  assert.deepEqual(reopened.pages[0].annotations.map(ink=>ink.color),[blue.color,yellow.color]);
  assert.deepEqual(reopened.pages[0].annotations.map(ink=>ink.points.map(point=>point.map(Math.round))),
    [blue.points,yellow.points]);
  const second=await exportNotability(reopened);
  assert.equal(second.nativeStrokes,2);
  const reopenedAgain=await importNotability(await unzip(second.bytes),model.name);
  assert.equal(reopenedAgain.pages[0].annotations.length,2);
  assert.deepEqual(reopenedAgain.pages[0].annotations.map(ink=>ink.blend),[false,false]);
});

test('PDF export keeps links aligned on rotated pages with offset media boxes',async()=>{
  const original=await PDFDocument.create();
  const first=original.addPage([200,300]);
  first.setMediaBox(10,20,200,300);
  first.setCropBox(15,25,190,280);
  first.setRotation(degrees(90));
  const second=original.addPage([250,350]);
  second.setMediaBox(30,40,250,350);
  second.setRotation(degrees(270));
  const bytes=await original.save();
  const model=documentModel('Rotated link',original.getPages().map((page,index)=>
    sheet(pageSize(page),{pdf:original,index})),bytes);
  model.pages[0].links=[{rect:[20,30,60,90],target:1,area:[50,60,100,120]}];
  for (const factor of [1,2]) {
    const output=await readPdf(await makePdf(model,model.pageOrder,factor));
    const [source,target]=output.getPages();
    assert.equal(source.getRotation().angle,90);
    assert.equal(target.getRotation().angle,270);
    assert.deepEqual(source.getCropBox(),{x:15*factor,y:25*factor,width:190*factor,height:280*factor});
    const annot=output.context.lookup(source.node.Annots().get(0));
    const coordinates=key=>annot.lookup(PDFName.of(key)).asArray();
    assert.deepEqual(coordinates('Rect').map(n=>n.asNumber()),[40,40,100,80].map(n=>n*factor));
    const [destination,mode,...area]=coordinates('Dest');
    assert.equal(destination,target.ref);
    assert.equal(mode.toString(),'/FitR');
    assert.deepEqual(area.map(n=>n.asNumber()),[160,290,220,340].map(n=>n*factor));
  }
});

test('PDF background links target pages in the reordered output',async()=>{
  const source=await PDFDocument.create();
  const first=source.addPage([200,300]);
  const second=source.addPage([200,300]);
  const destination=[second.ref,'Fit'];
  const named=PDFHexString.fromText('章节二');
  source.catalog.set(PDFName.of('Dests'),source.context.obj({chapter:destination}));
  const leaf=source.context.register(source.context.obj({Names:[named,{D:[second.ref,'FitH',250]}]}));
  source.catalog.set(PDFName.of('Names'),source.context.obj({Dests:{Kids:[leaf]}}));
  const links=[{Dest:destination,Border:[1,2,3,[4,5]],QuadPoints:[10,40,30,40,10,20,30,20]},
    {A:{S:'GoTo',D:destination},BS:{S:'D',W:3,D:[4,5]}},{Dest:PDFName.of('chapter')},
    {A:{S:'GoTo',D:named}},{A:{S:'URI',URI:PDFString.of('https://example.com/')}}];
  for (const link of links) {
    first.node.addAnnot(source.context.register(source.context.obj({
      Type:'Annot',Subtype:'Link',Rect:[10,20,30,40],...link,
    })));
  }
  const model=documentModel('Source links',source.getPages().map((page,index)=>
    sheet(pageSize(page),{pdf:source,index})));
  const output=await readPdf(await makePdf(model,[2,1,1]));
  const [target,...linkedPages]=output.getPages();
  for (const page of linkedPages) {
    const [direct,action,legacy,tree,external]=page.node.Annots().asArray().map(ref=>output.context.lookup(ref));
    assert.equal(direct.lookup(PDFName.of('Dest')).get(0),target.ref);
    assert.equal(action.lookup(PDFName.of('A')).lookup(PDFName.of('D')).get(0),target.ref);
    assert.equal(legacy.lookup(PDFName.of('Dest')).get(0),target.ref);
    const [ref,mode,top]=tree.lookup(PDFName.of('A')).lookup(PDFName.of('D')).asArray();
    assert.equal(ref,target.ref);
    assert.equal(mode.toString(),'/FitH');
    assert.equal(top.asNumber(),250);
    assert.equal(external.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),'https://example.com/');
  }
  const subset=await readPdf(await makePdf(model,[1]));
  assert.equal(subset.getPageCount(),1);
  const annotations=subset.getPage(0).node.Annots().asArray().map(ref=>subset.context.lookup(ref));
  assert.equal(annotations.length,5);
  for (const annotation of annotations.slice(0,4)) {
    assert.equal(annotation.has(PDFName.of('Dest')),false);
    assert.equal(annotation.has(PDFName.of('A')),false);
    assert.deepEqual(annotation.lookup(PDFName.of('Rect')).asArray().map(n=>n.asNumber()),[10,20,30,40]);
  }
  assert.equal(annotations[4].lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),'https://example.com/');
  const resized=await readPdf(await makePdf(model,[2,1],2));
  const goodnotes=await convert(new File([await source.save()],'links.pdf'),'goodnotes');
  assert.equal(goodnotes.report.omittedLinks,4);
  assert.deepEqual(goodnotes.report.omittedPageLinks,[{page:1,count:4}]);
  const restored=await importGoodNotes(await unzip(goodnotes.bytes),'links');
  const paper=restored.pages[0].paper.pdf;
  const retained=paper.getPage(0).node.Annots().asArray().map(ref=>paper.context.lookup(ref));
  assert.equal(retained.length,5);
  assert.equal(retained.filter(annotation=>annotation.has(PDFName.of('A'))).length,1);
  assert.equal(retained[4].lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),'https://example.com/');

  const [resizedTarget,linkPage]=resized.getPages();
  const [direct,action,legacy]=linkPage.node.Annots().asArray().map(ref=>resized.context.lookup(ref));
  const numbers=array=>array.asArray().map(value=>value.asNumber());
  assert.deepEqual(numbers(direct.lookup(PDFName.of('Rect'))),[20,40,60,80]);
  assert.deepEqual(numbers(direct.lookup(PDFName.of('QuadPoints'))),[20,80,60,80,20,40,60,40]);
  const border=direct.lookup(PDFName.of('Border'));
  assert.deepEqual(border.asArray().slice(0,3).map(value=>value.asNumber()),[2,4,6]);
  assert.deepEqual(numbers(border.lookup(3)),[8,10]);
  const style=action.lookup(PDFName.of('BS'));
  assert.equal(style.lookup(PDFName.of('W')).asNumber(),6);
  assert.deepEqual(numbers(style.lookup(PDFName.of('D'))),[8,10]);
  assert.deepEqual(numbers(legacy.lookup(PDFName.of('Border'))),[0,0,2]);
  const namedLink=resized.context.lookup(linkPage.node.Annots().get(3));
  const [scaledRef,scaledMode,scaledTop]=namedLink.lookup(PDFName.of('A')).lookup(PDFName.of('D')).asArray();
  assert.equal(scaledRef,resizedTarget.ref);
  assert.equal(scaledMode.toString(),'/FitH');
  assert.equal(scaledTop.asNumber(),500);
});

test('PDF links to the current page follow each copy when a page is repeated',async()=>{
  const source=await PDFDocument.create();
  const first=source.addPage([200,300]);
  const second=source.addPage([320,200]);
  first.node.addAnnot(source.context.register(source.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,30,40],Dest:[first.ref,'XYZ',20,250,1],
  })));
  const model=documentModel('Repeated page links',[
    sheet(pageSize(first),{pdf:source,index:0}),sheet(pageSize(second),{pdf:source,index:1}),
  ]);
  model.pages[0].links=[{rect:[20,30,60,90],target:0,area:[50,60,100,120]}];
  model.pages[1].links=[{rect:[20,30,60,90],target:0,area:[50,60,100,120]}];
  const pdf=await readPdf(await makePdf(model,[1,2,1],2));
  const [firstCopy,otherPage,secondCopy]=pdf.getPages();
  const destinations=page=>page.node.Annots().asArray().map(ref=>
    pdf.context.lookup(ref).lookup(PDFName.of('Dest')));
  for (const copy of [firstCopy,secondCopy]) {
    const [copied,generated]=destinations(copy);
    assert.equal(copied.get(0),copy.ref);
    assert.equal(generated.get(0),copy.ref);
    assert.deepEqual(copied.asArray().slice(2).map(n=>n.asNumber()),[40,500,1]);
  }
  assert.equal(destinations(otherPage)[0].get(0),firstCopy.ref);
});

test('PDF links preserve position when a companion target has a different page origin',async()=>{
  const source=await PDFDocument.create();
  const first=source.addPage([200,300]);
  const second=source.addPage([200,300]);
  second.setMediaBox(30,40,200,300);
  first.node.addAnnot(source.context.register(source.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,30,40],Dest:[second.ref,'XYZ',50,290,1],
  })));
  const replacement={...sheet([200,300]),linkSource:{pdf:source,index:1}};
  const model=documentModel('Companion page origin',[sheet([200,300],{pdf:source,index:0}),replacement]);
  const pdf=await readPdf(await makePdf(model,[2,1],2));
  const [target,linkPage]=pdf.getPages();
  const annotation=pdf.context.lookup(linkPage.node.Annots().get(0));
  const [ref,mode,...parameters]=annotation.lookup(PDFName.of('Dest')).asArray();
  assert.equal(ref,target.ref);
  assert.equal(mode.toString(),'/XYZ');
  assert.deepEqual(parameters.map(value=>value.asNumber()),[40,500,1]);
});

function backgroundText(pdf,index) {
  const contents=pdf.getPage(index).node.Contents();
  if (!contents) return '';
  return (contents.asArray?.()??[contents]).map(ref=>
    Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString()).join(' ');
}

async function checkMatrixPaper(kind,bytes) {
  let paper;
  if(kind==='pdf') {
    const pdf=await readPdf(bytes);
    assert.deepEqual(pdf.getPages().map(pageSize),[[321,456],[234,654]]);
    paper=pdf.getPages().map((_,index)=>({pdf,index}));
  } else {
    const model=await readers[kind](await unzip(bytes),'笔记');
    assert.deepEqual(model.pages.map(page=>page.size.map(size=>Math.round(size*1e6)/1e6)),[[321,456],[234,654]]);
    paper=model.pages.map(page=>page.paper);
  }
  assert.ok(paper.every(Boolean));
  assert.doesNotMatch(backgroundText(paper[0].pdf,paper[0].index),/Tj/);
  assert.match(backgroundText(paper[1].pdf,paper[1].index),/<73656172636861626c652074657874>\s+Tj/i);
  const page=paper[1].pdf.getPage(paper[1].index);
  assert.equal(page.getRotation().angle,90);
  const {width}=page.getMediaBox();
  const crop=page.getCropBox();
  for(const [key,value] of Object.entries({x:12,y:23,width:500,height:190})) {
    assert.ok(Math.abs(crop[key]*654/width-value)<1e-5,key);
  }
  assert.ok(page.node.Resources().lookup(PDFName.of('Font')).keys().length);
}

const makeMatrixPdf=async()=>{
  const pdf=await PDFDocument.create();
  pdf.addPage([321,456]);
  const rotated=pdf.addPage([654,234]);
  rotated.setRotation(degrees(90));
  rotated.setCropBox(12,23,500,190);
  rotated.drawText('searchable text');
  return pdf.save();
};
const matrixPdf=makeMatrixPdf();
test('MarginNote rejects a missing referenced PDF even when another PDF is present',async()=>{
  const pdf=await matrixPdf;
  const files=new Map();
  for (const name of ['first','second']) {
    const {bytes}=await convert(new File([pdf],name+'.pdf'),'marginpkg');
    for (const entry of await unzip(bytes)) files.set(...entry);
  }
  const convertBackup=()=>convert(new File([zipStore([...files])],'combined.marginpkg'),'pdf');
  assert.equal((await convertBackup()).pages,4);
  assert.ok(files.delete('MN4Sample/second.pdf'));
  await assert.rejects(convertBackup(),error=>{
    assert.deepEqual(error.report.failureObjects,[{page:null,type:'MarginNote PDF 底图',
      document:'second',reason:'备份中缺少对应的 PDF 文档'}]);
    return true;
  });
});

test('MarginNote reports absent, empty and corrupt PDF resources',async()=>{
  const {bytes}=await convert(new File([await matrixPdf],'background.pdf'),'marginpkg');
  const files=await unzip(bytes);
  const path=[...files.keys()].find(name=>name.endsWith('.pdf'));
  assert.ok(path);
  for (const [payload,page,reason] of [
    [null,null,/缺少 PDF 文档/],
    [new Uint8Array(),3,/second.pdf.*文件为空/],
    [Uint8Array.of(1,2,3),3,/second.pdf.*缺少 PDF 文件头/],
  ]) {
    const damaged=new Map(files);
    if (payload===null) damaged.delete(path);
    else damaged.set('second.pdf',payload);
    await assert.rejects(convert(new File([zipStore([...damaged])],'background.marginpkg'),'pdf'),error=>{
      assert.equal(error.report.visualPreservation,'failed');
      assert.equal(error.report.readbackVerification,'not-run');
      const [issue]=error.report.failureObjects;
      assert.equal(issue.page,page);
      assert.equal(issue.type,'MarginNote PDF 底图');
      assert.match(issue.reason,reason);
      return true;
    });
  }
});
for (const [kind,label] of Object.entries({goodnotes:'Goodnotes',freenotes:'FreeNotes',note:'Notability',hinote:'华为笔记'})) {
  test(kind+' reports the page with a missing or corrupt PDF background',async()=>{
    const source=new File([await matrixPdf],'background.pdf');
    const {bytes}=await convert(source,kind);
    const files=await unzip(bytes);
    const background=[...files].find(([,data])=>new TextDecoder().decode(data.subarray(0,5))==='%PDF-')?.[0];
    assert.ok(background);
    const name=outputName(source.name,kind,new Set());
    for (const corrupt of [false,true]) {
      const damaged=new Map(files);
      if (corrupt) damaged.set(background,new Uint8Array([1,2,3]));
      else damaged.delete(background);
      await assert.rejects(convert(new File([zipStore([...damaged])],name),'pdf'),error=>{
        assert.equal(error.report.visualPreservation,'failed');
        assert.equal(error.report.readbackVerification,'not-run');
        const [issue]=error.report.failureObjects;
        assert.ok(issue.page===1 || issue.page===2);
        assert.equal(issue.type,label+' PDF 底图');
        assert.match(issue.reason,corrupt?/PDF 文件头/:/缺少/);
        return true;
      });
    }
  });
}
for(const a of Object.keys(formats)) {
  const sourceBytes=matrixPdf.then(async bytes=>a==='pdf'?bytes:(await convert(new File([bytes],'笔记.pdf'),a)).bytes);
  for(const b of targets(a)) test(a+' → '+b+' retains PDF background and page order',async()=>{
    const {bytes,pages,report}=await convert(new File([await sourceBytes],outputName('笔记.pdf',a,new Set())),b);
    assert.equal(pages,2);
    assert.equal(report.pagesWithPdfBackground,2);
    assert.deepEqual(report.readbackVerification.pdfBackgroundReferencePages,b==='pdf'?undefined:[1,2]);
    if (b!=='pdf') {
      const mappings=report.readbackVerification.pdfBackgroundMappings;
      assert.deepEqual(mappings.map(({page,sourcePage})=>[page,sourcePage]),[[1,1],[2,2]]);
      assert.ok(mappings.every(({resourcePage})=>Number.isInteger(resourcePage) && resourcePage>0));
      if (b==='goodnotes') {
        const files=await unzip(bytes);
        assert.equal(report.exportedPdfBackgroundPages,2);
        assert.equal(new Set(mappings.map(({resource})=>resource)).size,2);
        for (const [index,{resource,resourcePage}] of mappings.entries()) {
          assert.match(resource,/^attachments\//);
          assert.equal(resource,report.pdfBackgrounds[index].resource);
          assert.equal(resourcePage,1);
          assert.equal((await readPdf(files.get(resource))).getPageCount(),1);
        }
      }
      if (b==='freenotes') {
        const files=await unzip(bytes);
        const resource=mappings[0].resource;
        assert.match(resource,/^PDFs\/[^/]+\.pdf$/);
        assert.deepEqual(mappings.map(m=>[m.resource,m.resourcePage]),[[resource,1],[resource,2]]);
        assert.equal(report.exportedPdfBackgroundPages,2);
        const paper=[...files].find(([path])=>path.endsWith('/'+resource))[1];
        assert.equal((await readPdf(paper)).getPageCount(),2);
        if (a==='pdf') {
          assert.deepEqual(paper,await matrixPdf);
          assert.deepEqual(report.readbackVerification.originalPdfVerifiedPages,[1,2]);
          assert.ok(report.pdfBackgrounds.every(entry=>entry.method==='original-bytes'));
        }
      }
    }
    await checkMatrixPaper(b,bytes);
  });
}

const writers={marginpkg:exportMarginNote,hinote:exportHiNote,freenotes:exportFreeNotes,
  goodnotes:exportGoodNotes,note:exportNotability,starnote:exportStarNote};

for(const [kind,write] of Object.entries(writers)) test(kind+' same-format PDF background round trip',async()=>{
  const source=await convert(new File([await matrixPdf],'round-trip.pdf'),kind);
  const model=await readers[kind](await unzip(source.bytes),'round-trip');
  const result=await write(model);
  await checkMatrixPaper(kind,result.bytes??result);
});

test('PDF same-format PDF background round trip',async()=>{
  const source=await matrixPdf;
  const pdf=await readPdf(source);
  const model=documentModel('round-trip',pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index})),source);
  const result=await makePdf(model);
  await checkMatrixPaper('pdf',result);
  assert.deepEqual(result,source);
});

test('PDF → Huawei Notes embeds the original PDF bytes',async()=>{
  const source=await matrixPdf;
  const out=await convert(new File([source],'background.pdf'),'hinote');
  const archive=await unzip(out.bytes);
  const papers=[...archive].filter(([path])=>path.endsWith('_pdf.pdf'));
  assert.equal(papers.length,1);
  assert.deepEqual(papers[0][1],source);
});

test('PDF → StarNote reports embedded pages separately from flattened objects',async()=>{
  const source=await matrixPdf;
  const out=await convert(new File([source],'background.pdf'),'starnote');
  assert.equal(out.report.exportedPdfBackgroundPages,2);
  assert.equal(out.report.pdfLayerObjects,0);
  assert.match(out.note,/2 页带有导出的 PDF 底图 · 2 页复用原始 PDF 字节/);
  assert.doesNotMatch(out.note,/合入 PDF 底图 0 个/);
});

test('resized PDF paper is rebuilt for PDF and Huawei Notes export',async()=>{
  const source=await matrixPdf;
  const pdf=await readPdf(source);
  const model=documentModel('Resized paper',[
    sheet([321,456],{pdf,index:0}),sheet([468,1308],{pdf,index:1}),
  ],source);
  const resized=await readPdf(await makePdf(model));
  const huawei=await exportHiNote(model);
  const reopened=await importHiNote(await unzip(huawei.bytes),model.name);
  assert.deepEqual(resized.getPages().map(pageSize),[[321,456],[468,1308]]);
  for (const page of [resized.getPage(1),reopened.pages[1].paper.pdf.getPage(reopened.pages[1].paper.index)]) {
    assert.deepEqual(pageSize(page),[468,1308]);
    assert.equal(page.getRotation().angle,90);
    assert.deepEqual(page.getCropBox(),{x:24,y:46,width:1000,height:380});
  }
  const reordered=documentModel('Reordered paper',[...model.pages].reverse(),source);
  const reorderedPdf=await readPdf(await makePdf(reordered));
  assert.deepEqual(reorderedPdf.getPages().map(pageSize),[[468,1308],[321,456]]);
  assert.match(backgroundText(reorderedPdf,0),/<73656172636861626c652074657874>\s+Tj/i);
});

test('native formats preserve stroke positions and variable diameters',async()=>{
  const ink=stroke([[12,24],[31,45],[60,95]],[2,6,3],'#173a7c',1);
  const source=await exportFreeNotes(documentModel('画线',[sheet([321,456],null,[ink])]));
  for (const target of ['note','goodnotes']) {
    const out=await convert(new File([source.bytes],'画线.freenotes'),target);
    const model=await readers[target](await unzip(out.bytes),'画线');
    const [item]=model.pages[0].annotations;
    assert.equal(item.color,ink.color);
    assert.equal(item.points.length,3);
    item.points.forEach((point,i)=>point.forEach((value,j)=>assert.ok(Math.abs(value-ink.points[i][j])<1e-4)));
    item.widthFactors.forEach((factor,i)=>assert.ok(Math.abs(factor*item.width-ink.widthFactors[i]*ink.width)<1e-4));
  }
});

test('conversion summary reports source and fallback object counts', async () => {
  const ink = stroke([[12,24],[31,45]],[0.2,1],'#173a7c',1);
  const shape = {kind:'shape',shapeType:'rectangle',points:[[40,40],[80,40],[80,70],[40,70],[40,40]],rect:[40,40,80,70],width:1,color:'#000000',opacity:1,fillOpacity:0};
  const source = await exportGoodNotes(documentModel('报告',[sheet([321,456],null,[shape,ink])]));
  const result = await convert(new File([source.bytes],'报告.goodnotes'),'freenotes');
  assert.match(result.note,/转换模型对象 \d+ 个（笔迹 \d+、文本 \d+、图片 \d+、图形 \d+）/);
  assert.match(result.note,/原生对象/);
  assert.equal(result.report.unidentifiedObjects,null);
  assert.equal(result.report.appVerification,'not-tested');
  assert.equal(result.report.editing.reopenAfterEdit,'not-tested');
  assert.equal(result.report.adjustedStrokeObjects,1);
  const [change]=result.report.widthChanges;
  assert.equal(change.page,1);
  assert.equal(change.object,1);
  assert.ok(Math.abs(change.before[0]-0.2)<1e-5);
  assert.ok(change.after[0]>change.before[0]);
});

test('downloads contain external files with distinct names', async()=>{
  assert.equal(sourceKind('私有.notedesk'),null);
  await assert.rejects(convert(new File(['x'],'a.pdf'),'notedesk'),/暂不支持/);
  const used=new Set();
  const first=outputName('同名.pdf','note',used), second=outputName('同名.goodnotes','note',used);
  const star=outputName('同名.pdf','starnote',used);
  const zip=zipDownloads([first,second,star].map((name,index)=>({name,bytes:Uint8Array.of(index+1)})));
  assert.deepEqual([...await unzip(zip)].map(([name,bytes])=>[name,bytes[0]]),[
    ['同名-Notability.note',1],['同名-Notability (2).note',2],['同名-StarNote.note',3],
  ]);
});

test('Goodnotes native text preserves Unicode, frame, color and size', async () => {
  const text = {kind:'text', text:'手写笔记 😀 {校对}', rect:[12,24,170,54], fontSize:18, color:'#173a7c'};
  const encoded = await exportGoodNotes(documentModel('文字',[sheet([321,456],null,[text])]));
  assert.equal(encoded.nativeText,1);
  const decoded = await importGoodNotes(await unzip(encoded.bytes),'文字');
  const id=encoded.objectEncoding[0].targetObjects[0].targetObjectId;
  assert.deepEqual(decoded.pages[0].annotations,[{...text,opacity:1,sourceId:id,targetObjectId:id}]);
});

test('FreeNotes exports Chinese text as a native text box', async () => {
  const text = {kind:'text', text:'手写笔记 😀', rect:[12,24,170,54], fontSize:18, color:'#173a7c', rotation:12};
  const exported = await exportFreeNotes(documentModel('文字', [sheet([321,456], null, [text])]));
  assert.equal(exported.nativeText, 1);
  assert.equal(exported.nativeStrokes, 0);
  const restored = await importFreeNotes(await unzip(exported.bytes), '文字');
  const [box] = restored.pages[0].annotations;
  assert.equal(box.kind, 'text');
  assert.equal(box.text, text.text);
  assert.equal(box.color, text.color);
  assert.ok(Math.abs(box.fontSize - text.fontSize) < 0.01);
  assert.ok(Math.abs(box.rotation - text.rotation) < 0.01);
  box.rect.forEach((value,i) => assert.ok(Math.abs(value - text.rect[i]) < 0.01));
});

test('FreeNotes preserves styles across a UTF-16 surrogate pair', async () => {
  const text = {
    kind:'text', text:'甲😀乙', rect:[12,24,170,54], fontSize:18, color:'#173a7c', fontKey:'Helvetica', align:'center',
    runs:[{start:1, end:2, fontSize:22, color:'#aa3300', underline:true}],
  };
  const output = await exportFreeNotes(documentModel('富文本',[sheet([321,456],null,[text])]));
  const files = await unzip(output.bytes);
  const [box] = (await importFreeNotes(files,'富文本')).pages[0].annotations;
  assert.equal(output.nativeText, 1);
  assert.equal(box.text, text.text);
  assert.equal(box.align, 'center');
  assert.equal(box.runs.length, 1);
  assert.equal(box.runs[0].start, 1);
  assert.equal(box.runs[0].end, 2);
  assert.equal(box.runs[0].color, '#aa3300');
  assert.equal(box.runs[0].underline, true);
  assert.ok(Math.abs(box.runs[0].fontSize - 22) < 0.01);
  const [,layer] = [...files].find(([path]) => path.includes('/FNPages/') && path.endsWith('.dat'));
  const contents = new Wire(new Wire(layer).data(4)).sub(2).sub(1).sub(6).data(3);
  const objects = readPlist(contents,{preserveReals:true}).$objects;
  for (const value of objects) {
    if (value?.UIColorComponentCount) {
      for (const key of value.UIColorComponentCount === 4 ? ['UIRed','UIGreen','UIBlue','UIAlpha'] : ['UIWhite','UIAlpha']) {
        assert.ok(value[key] instanceof PlistReal, key + ' must be encoded as a real');
      }
    }
    if (value?.UIFontName) assert.ok(value.UIFontPointSize instanceof PlistReal);
  }
});

test('FreeNotes legacy grid is shared paper, separate from the page objects', async () => {
  const dashed = {...stroke([[20,80],[80,80]],[2,2],'#173a7c',1),line:'dashed'};
  const shape = {kind:'shape',points:[[20,100],[80,100]],width:1,color:'#000000',opacity:1,fillOpacity:0};
  const picture = {kind:'image',rect:[20,130,30,140],bytes:Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5sAAAAASUVORK5CYII=','base64'))};
  const caption = {kind:'text',text:'糖',fontSize:12,rect:[12,10,35,30],fontKey:'ELEYANG-Spring-Regular'};
  const grid = annotations => ({...sheet([612,803.25],null,annotations),paperTemplate:'notability-legacy-grid'});
  const model = documentModel('方格纸',[grid([caption,dashed,shape,picture]),grid([{...caption,text:'脂'}])]);
  model.pageOrder = [2,1];
  const result = await exportFreeNotes(model);
  const files = await unzip(result.bytes);
  const book = new Wire([...files].find(([name]) => name.endsWith('/document.dat'))[1]).sub(4);
  const records = book.all(1).map(data => new Wire(data));
  const paperId = records[0].sub(5).sub(5).text(5);
  assert.ok(paperId);
  assert.ok(records.every(record => record.sub(5).sub(5).text(5) === paperId && !record.data(4).length));
  assert.equal((await readPdf([...files].find(([name]) => name.endsWith('/'+paperId+'.pdf'))[1])).getPageCount(),1);
  const reopened = await importFreeNotes(files,model.name);
  assert.deepEqual(reopened.pages.map(page=>[page.paper.resource,page.paper.index]),
    [[`PDFs/${paperId}.pdf`,0],[`PDFs/${paperId}.pdf`,0]]);
  assert.deepEqual(result.pdfBackgrounds,[1,2].map(page=>({page,resource:`PDFs/${paperId}.pdf`,
    resourcePage:1,method:'rebuilt',flattenedObjects:0})));
  assert.deepEqual(reopened.pages.map(page => page.annotations.find(item=>item.kind==='text').text),['脂','糖']);
  assert.deepEqual(reopened.pages[1].annotations.find(item=>item.kind==='image').bytes,picture.bytes);
  const ink = reopened.pages[1].annotations.filter(item=>item.kind==='stroke');
  assert.deepEqual(ink.slice(0,2).map(item=>item.points),[[[20,80],[28,80]],[[34,80],[42,80]]]);
  assert.deepEqual(ink.at(-1).points.at(-1),shape.points.at(-1));
});

test('StarNote keeps dense dotted paper and locates an over-limit template', async () => {
  const dotted={...sheet([600,750]),paperTemplate:'freenotes-dotted',paperSpacing:6};
  const model=documentModel('Dense dots',[sheet([300,400]),dotted]);
  const output=await exportStarNote(model);
  const reopened=await importStarNote(await unzip(output.bytes),model.name);
  const {pdf,index}=reopened.pages[1].paper;
  const contents=pdf.getPage(index).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('\n');
  assert.equal(contents.split('\n').filter(line=>line==='f').length,12500);
  assert.equal(output.pdfBackgrounds[0].page,2);
  dotted.paperSpacing=1;
  await assert.rejects(exportStarNote(model),{objectIssue:{page:2,type:'纸张模板',
    reason:'点阵过密，无法完整保留所有纸张点位'}});
});

test('FreeNotes keeps distinct legacy grid fills in reordered pages', async () => {
  const page = (paperBackgroundColor,paperBackgroundOpacity) => ({
    ...sheet([612,803.25]),paperTemplate:'notability-legacy-grid',paperBackgroundColor,paperBackgroundOpacity,
  });
  const model=documentModel('Grid fills',[page('#ff0000',1),page('#00ff00',.5)]);
  model.pageOrder=[2,1];
  const output=await exportFreeNotes(model);
  assert.equal(output.customGrid,false);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages.map(p=>p.paper.index),[0,1]);
  for (const [index,color] of ['0 1 0 rg','1 0 0 rg'].entries()) {
    const paper=reopened.pages[index].paper;
    const node=paper.pdf.getPage(paper.index).node;
    const contents=node.Contents().asArray().map(ref=>new TextDecoder().decode(
      decodePDFRawStream(paper.pdf.context.lookup(ref)).decode())).join(' ');
    assert.ok(contents.includes(color));
    assert.ok(contents.includes('0.5 w'));
    const [[,state]]=node.Resources().lookup(PDFName.of('ExtGState')).entries();
    assert.equal(Number(state.get(PDFName.of('ca')).toString()),index===0?.5:1);
  }
});

test('Goodnotes preserves pencil and fine pen alongside ordinary ink', async () => {
  const items = ['pencil','fine-pen',undefined].map((brush,i)=>({
    ...stroke([[3,i+1],[20,i+2]],[1,1],'#167efa',1),brush,
  }));
  const output=await exportGoodNotes(documentModel('brushes',[sheet([100,100],null,items)]));
  const restored=await importGoodNotes(await unzip(output.bytes),'brushes');
  assert.deepEqual(restored.pages[0].annotations.map(a=>a.brush),items.map(a=>a.brush));
});

test('Notability to FreeNotes reports the display floor for wholly thin standard ink', async () => {
  const thin=stroke([[12,24],[28,29],[41,27]],[.4,.5,.4],'#1647a0',1);
  const wide=stroke([[12,64],[28,69],[41,67]],[.4,3,.4],'#1647a0',1);
  const source=await exportNotability(documentModel('ink',[sheet([791,755],null,[thin,wide])]));
  const output=await convert(new File([source.bytes],'ink.note'),'freenotes');
  const restored=await importFreeNotes(await unzip(output.bytes),'ink');
  const [thinOutput,wideOutput]=restored.pages[0].annotations;
  assert.deepEqual(output.report.objectEncoding.map(({targetObjects})=>targetObjects.map(({targetObjectId})=>targetObjectId)),
    [[thinOutput.targetObjectId],[wideOutput.targetObjectId]]);
  assert.ok(thinOutput.targetObjectId && wideOutput.targetObjectId && thinOutput.targetObjectId!==wideOutput.targetObjectId);
  const widths=item=>item.widthFactors.map(f=>+(item.width*f).toFixed(5));
  assert.deepEqual(widths(thinOutput),[2.1,2.1,2.1]);
  assert.deepEqual(widths(wideOutput),[.4,3,.4]);
  assert.deepEqual(output.report.widthChanges.map(change=>change.object),[1]);
  assert.equal(output.report.widthChanges[0].sourcePage,1);
  assert.ok(output.report.widthChanges[0].sourceObjectId);
  assert.equal(output.report.widthChanges[0].targetObjectId,thinOutput.targetObjectId);
  assert.equal(output.report.widthChanges[0].minimumAppliedPoints,3);
  assert.equal(output.report.widthChanges[0].rendererCompensation,false);
  assert.equal(output.report.minimumWidthStrokeObjects,1);
  assert.equal(output.report.rendererCompensatedStrokeObjects,0);
  assert.match(output.note,/1 个笔迹对象的 3 个极细采样点由 0\.400 pt 调至 2\.100 pt，详见报告/);
  assert.doesNotMatch(output.note,/线宽渲染补偿/);
  const {english}=await import('../src/language.js');
  assert.match(english(output.pages+' 页 · '+output.note),/3 very fine sample points across 1 strokes changed from 0\.400 pt to 2\.100 pt/);
  assert.doesNotMatch(english(output.pages+' 页 · '+output.note),/renderer-compensated widths/);
  assert.doesNotMatch(output.note,/渲染补偿线宽/);
  assert.deepEqual(output.report.widthChanges[0].after.map(n=>+n.toFixed(5)),widths(thinOutput));
  assert.deepEqual(output.report.widthChanges[0].before.map(n=>+n.toFixed(5)),[.4,.5,.4]);
  assert.deepEqual(output.report.widthChanges[0].calibration,{
    sourceFormat:'note',targetFormat:'freenotes',targetBrush:'standard-ink',
    canvasUnitsPerPoint:1,minimumCanvasWidth:2.1,evidence:'macos-sample-visible-and-whole-stroke-erase',
  });
});

test('FreeNotes retains both endpoints and reports the original width of a thin line shape', async () => {
  const line={kind:'shape',shapeType:'line',points:[[12,24],[41,27]],width:.4,color:'#1647a0',opacity:1};
  const model=documentModel('Moved line',[sheet([791,755],null,[line])]);
  model.sourceFormat='note';
  const output=await exportFreeNotes(model);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  const [ink]=reopened.pages[0].annotations;
  assert.deepEqual(ink.points,line.points);
  assert.equal(ink.kind,'stroke');
  assert.deepEqual(output.widthChanges[0].before,[.4,.4]);
  assert.deepEqual(output.widthChanges[0].after,[2.1,2.1]);
  assert.equal(output.approximateObjects,1);
});

test('FreeNotes keeps the original PDF layer order when the ink floor expands a thin stroke', async () => {
  const under=stroke([[12,24],[41,24]],[.4,.4],'#ff0000',1);
  const cover={...stroke([[12,25],[41,25]],[.2,.2],'#000000',1),line:'dashed'};
  const independent=stroke([[12,48],[41,48]],[.4,.4],'#1647a0',1);
  const model=documentModel('Thin ink layer order',[sheet([791,755],null,[under,cover,independent])]);
  model.sourceFormat='note';
  const output=await exportFreeNotes(model);
  const restored=await importFreeNotes(await unzip(output.bytes),model.name);
  const [ink]=restored.pages[0].annotations;
  assert.equal(restored.pages[0].annotations.length,1);
  assert.deepEqual(ink.points,independent.points);
  assert.equal(ink.color,independent.color);
  assert.equal(ink.width,2.1);
  assert.deepEqual(output.objectEncoding.map(trace=>trace.method),['pdf-background','pdf-background','native-layer']);
  assert.deepEqual(output.widthChanges.map(change=>change.object),[3]);
  const {pdf,index}=restored.pages[0].paper;
  const contents=pdf.getPage(index).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('\n');
  assert.match(contents,/1 0 0 rg[\s\S]*12 731\.2 m\s+12 730\.8 l[\s\S]*0 0 0 RG\s+0\.2 w/);
});

test('FreeNotes calibrates Goodnotes fine ink per sample in canvas units', async () => {
  const fine = {...stroke([[1,1],[2,2],[3,3]],[.1,.8,1.6],'#186aca',1),brush:'fine-pen'};
  const items = [fine,{...fine,brush:'pencil'},{...fine,brush:undefined,width:6},{...fine,opacity:.5}];
  const model = documentModel('ink',[791,1582].map(w=>sheet([w,900],null,items)));
  model.sourceFormat = 'goodnotes';
  const out = await exportFreeNotes(model);
  assert.equal(out.nativeStrokes,8);
  const {pages} = await importFreeNotes(await unzip(out.bytes),'ink');
  for (const [i,expected] of [[0,[2.26,2.4,2.8]],[1,[4.52,4.52,4.8]]]) {
    const [pen,pencil,broad,transparent] = pages[i].annotations;
    assert.equal(pen.brush,undefined);
    assert.equal(pen.color,fine.color);
    assert.equal(pen.opacity,1);
    assert.deepEqual(pen.points,fine.points);
    assert.deepEqual(pen.widthFactors.map(f=>+(pen.width*f).toFixed(3)),expected);
    assert.equal(pencil.brush,'pencil');
    assert.equal(broad.width,i===0 ? 6 : 7);
    assert.equal(transparent.brush,'fine-pen');
  }
  assert.equal(fine.brush,'fine-pen');
});

test('Unavailable appearance resources keep editable text and tape', async () => {
  const tape={...stroke([[20,10],[50,30]],[4,4],'#fedcdb',1),brush:'tape',texture:'tapeTexture1'};
  const glyph={kind:'text',text:'测',fontKey:'墨韵书法体',fontSize:18,color:'#000000',opacity:1,rect:[1,1,30,30],glyphBounds:[2,2,19,19]};
  const output=await exportGoodNotes(documentModel('fallback',[sheet([100,100],null,[glyph,tape])]),{
    appearanceFiles:['墨韵书法体.ttf','tapeTexture1.png'].map(name=>new File(['invalid'],name))
  });
  assert.equal(output.nativeText,1);
  assert.equal(output.nativeStrokes,1);
  assert.equal(output.nativeImages,0);
  assert.equal(output.warnings.filter(w=>w.includes('加载失败')).length,2);
});

test('rotated image PDF placement keeps its center fixed', async () => {
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const item={kind:'image',bytes:png,rect:[35,40,75,60],rotation:90};
  const model=documentModel('旋转图片',[sheet([120,100],null,[item])]);
  const bytes=await (await import('../src/pdf.js')).makePdf(model);
  const reopened=await readPdf(bytes);
  const page=reopened.getPage(0);
  assert.equal(page.getRotation().angle,0);
  const imageRefs=page.node.Resources().lookup((await import('../src/vendor/pdf-lib.mjs')).PDFName.of('XObject'));
  assert.ok(imageRefs);
  const raw=page.node.Contents().asArray().map(ref=>{
    const stream=reopened.context.lookup(ref);
    return stream.getContents().length ? inflateSync(stream.getContents()).toString() : '';
  }).join('\n');
  assert.match(raw,/\bDo\b/);
  assert.match(raw,/40 0 0 20 0 0 cm/);
  const matrices=raw.split('\n').filter(line=>line.endsWith(' cm')).map(line=>line.split(' ').slice(0,6).map(Number));
  const mapPoint = point => matrices.reduceRight(([x,y],[a,b,c,d,e,f])=>[a*x+c*y+e,b*x+d*y+f],point);
  for (const [point,expected] of [[[.5,.5],[55,50]],[[0,0],[45,70]],[[1,1],[65,30]]]) {
    mapPoint(point).forEach((v,i)=>assert.ok(Math.abs(v-expected[i])<1e-6));
  }
});

test('Notability keeps ink before an image, including on a reordered sheet', async()=>{
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const item={kind:'image',bytes:png,rect:[35,40,75,60],rotation:27};
  const ink=stroke([[4,6],[8,9]],[2,3],'#336699',1);
  const source=documentModel('图文',[sheet([300,400],null,[ink,item]),sheet([500,600])]);
  source.pageOrder=[2,1];
  const output=await exportNotability(source);
  assert.equal(output.nativeStrokes,1);
  assert.equal(output.nativeImages,1);
  const files=await unzip(output.bytes);
  assert.ok(files.has('图文/Images/Image 1.png'));
  const result=await importNotability(files,'图文');
  assert.equal(result.pages[0].annotations.length,0);
  const [image,line]=result.pages[1].annotations;
  assert.deepEqual(image.bytes,png);
  assert.ok(image.rect.every((v,i)=>Math.abs(v-item.rect[i])<1e-6));
  assert.ok(Math.abs(image.rotation-27)<1e-6);
  assert.equal(line.color,ink.color);
});

test('Notability keeps late StarNote under-content ink below overlapping native images', async()=>{
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes:png,rect:[30,20,70,60]};
  const marker={...stroke([[10,40],[90,40]],[8,8],'#ffcc00',0.4),behindContent:true};
  const pen=stroke([[15,40],[85,40]],[2,2],'#000000',1);
  const doc=documentModel('StarNote underlay',[sheet([120,100],null,[image,pen,marker])]);
  doc.sourceFormat='starnote';
  const output=await exportNotability(doc);
  const trace=new Map(output.objectEncoding.map(item=>[item.modelObject,item.method]));
  assert.equal(trace.get(1),'native-layer');
  assert.equal(trace.get(2),'native-layer');
  assert.equal(trace.get(3),'pdf-background');
  const reopened=await importNotability(await unzip(output.bytes),doc.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.kind),['image','stroke']);
  const {pdf}=reopened.pages[0].paper;
  const operators=pdf.context.enumerateIndirectObjects().map(([,object])=>object)
    .filter(object=>String(object.dict?.get(PDFName.of('Subtype')))==='/Form')
    .map(form=>new TextDecoder().decode(decodePDFRawStream(form).decode())).join('\n');
  assert.match(operators,/1 0\.8 0 rg/);
});

test('Notability keeps overlapping predecessors in the PDF and independent ink editable', async()=>{
  const line=(a,b,color)=>stroke([a,b],[3,3],color,1);
  const under=line([10,30],[32,30],'#ff0000');
  const crossing=line([30,30],[75,30],'#0000ff');
  const cover={kind:'shape',points:[[60,20],[85,20],[85,45],[60,45]],closed:true,
    width:1,color:'#000000',opacity:1,fill:'#ffffff',fillOpacity:1};
  const above=line([64,35],[80,35],'#00aa00');
  const unrelated=line([10,80],[90,80],'#4a3480');
  const doc=documentModel('Layer order',[sheet([120,100],null,[under,crossing,cover,above,unrelated])]);
  const output=await exportNotability(doc);
  const model=await importNotability(await unzip(output.bytes),doc.name);
  assert.equal(output.flattenedObjects,3);
  assert.equal(output.nativeStrokes,2);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.color),[above.color,unrelated.color]);
  assert.ok(model.pages[0].paper);
  assert.ok(output.warnings.some(warning=>warning.startsWith('2 个对象为保留遮挡顺序')));
});

test('Notability checks calibrated thin ink against later PDF objects before lifting it', async()=>{
  const ink=y=>stroke([[10,y],[40,y]],[0.2,0.2],'#1647a0',1);
  const cover={kind:'shape',points:[[15,30.42],[35,30.42],[35,45],[15,45]],closed:true,
    width:0.01,color:'#000000',opacity:1,fill:'#ffffff',fillOpacity:1};
  const model=documentModel('Thin ink near a shape',[sheet([610,900],null,[ink(30),cover,ink(80)])]);
  model.sourceFormat='goodnotes';
  const output=await exportNotability(model);
  assert.deepEqual(output.objectEncoding.map(({method})=>method),['pdf-background','pdf-background','native-layer']);
  assert.equal(output.flattenedObjects,2);
  assert.deepEqual(output.widthChanges.map(({object,before,after})=>({object,before,after})),
    [{object:3,before:[0.2,0.2],after:[0.5,0.5]}]);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  const [page]=reopened.pages;
  assert.ok(page.paper);
  assert.equal(page.annotations.length,1);
  assert.ok(Math.abs(page.annotations[0].points[0][1]-80)<1e-5);
  assert.ok(Math.abs(page.annotations[0].width-0.5)<1e-5);
});

test('FreeNotes reports unreadable ink and can retain its page from a companion PDF', async()=>{
  const ink=stroke([[10,10],[40,20]],[2,2],'#000000',1);
  const archive=await exportFreeNotes(documentModel('Invalid ink',[sheet([321,456],null,[ink])]));
  const files=await unzip(archive.bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  assert.ok(layer);
  files.set(layer,concat([files.get(layer),field(3,field(1,'stroke-without-path'))]));
  const file=new File([zipStore([...files])],'Invalid ink.freenotes');
  await assert.rejects(convert(file,'pdf'),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.deepEqual(error.report.failureObjects,[{
      page:1,type:'FreeNotes 笔迹',sourceObjectId:'stroke-without-path',reason:'笔迹坐标无效',
    }]);
    return true;
  });
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([321,456]);
  const appearance=async()=>({appearancePdf:new Blob([await pdf.save()])});
  await assert.rejects(convert(file,'goodnotes',await appearance()),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'stroke-without-path');
    assert.match(error.report.error,/没有绘制内容/);
    return true;
  });
  const emptyForm=pdf.context.register(pdf.context.flateStream('q Q',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,321,456],Resources:{},
  }));
  page.node.setXObject(PDFName.of('Empty'),emptyForm);
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream('/Empty Do')));
  await assert.rejects(convert(file,'goodnotes',await appearance()),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.equal(error.report.failureObjects[0].sourceObjectId,'stroke-without-path');
    assert.match(error.report.error,/没有绘制内容/);
    return true;
  });
  page.drawRectangle({x:15,y:30,width:37,height:9});
  const result=await convert(file,'goodnotes',await appearance());
  assert.equal(result.report.pdfLayerObjects,2);
  assert.equal(result.report.appearancePages[0].objects[0].sourceObjectId,'stroke-without-path');
  assert.ok(result.report.warnings.some(warning=>warning.includes('有无法解析的对象')));
  assert.ok(result.report.warnings.every(warning=>!warning.includes('因局部擦除蒙版')));
  const restored=await importGoodNotes(await unzip(result.bytes),'Invalid ink');
  assert.equal(restored.pages[0].annotations.length,0);
  const {pdf:background,index}=restored.pages[0].paper;
  const commands=background.getPage(index).node.Contents().asArray().map(ref=>
    new TextDecoder().decode(decodePDFRawStream(background.context.lookup(ref)).decode())).join('');
  assert.match(commands,/37 0 l/);
});

test('FreeNotes conversion stops before reintroducing masked ink', async()=>{
  const ink=stroke([[10,10],[40,20]],[2,2],'#000000',1);
  const archive=await exportFreeNotes(documentModel('Masked ink',[
    sheet([321,456],null,[ink]),sheet([321,456],null,[{...ink,id:crypto.randomUUID()}]),
  ]));
  const files=await unzip(archive.bytes);
  const layers=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  assert.equal(layers.length,2);
  for (const [index,layer] of layers.entries()) {
    const record=new Wire(new Wire(files.get(layer)).data(3));
    const originalInk=record.sub(2).data(1);
    const mask=index===0 ? field(5,field(2,field(1,101))) : field(5,1);
    const id='masked-stroke-'+(index+1);
    const maskedStroke=field(3,concat([field(1,id),field(2,field(1,concat([originalInk,mask])))]));
    files.set(layer,concat([files.get(layer),maskedStroke]));
  }
  await assert.rejects(importFreeNotes(files,'Masked ink'),error=>{
    assert.deepEqual(error.objectIssues.map(issue=>issue.page),[1,2]);
    return true;
  });
  await assert.rejects(convert(new File([zipStore([...files])],'Masked ink.freenotes'),'pdf'),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.equal(error.report.pages,2);
    assert.equal(error.report.editing.erase,'not-tested');
    assert.equal(error.report.editing.reopenAfterEdit,'not-tested');
    assert.match(error.report.error,/导出为包含手写的 PDF/);
    const issues=error.report.failureObjects;
    assert.deepEqual(issues.map(issue=>issue.page),[1,2]);
    assert.deepEqual(issues.map(issue=>issue.sourceObjectId),['masked-stroke-1','masked-stroke-2']);
    for (const issue of issues) {
      assert.equal(issue.type,'FreeNotes 笔迹');
      assert.match(issue.reason,/局部擦除蒙版.*原 PDF 底图无法证明/);
    }
    return true;
  });
  // Leave the second page intact to verify that its strokes still round-trip.
  files.set(layers[1],(await unzip(archive.bytes)).get(layers[1]));
  const source=new File([zipStore([...files])],'Masked ink.freenotes');
  const reference=await PDFDocument.create();
  reference.addPage([321,456]).drawLine({start:{x:10,y:446},end:{x:20,y:443}});
  reference.addPage([321,456]);
  const referenceBytes=await reference.save();
  const appearancePdf=new File([referenceBytes],'Masked ink.pdf');
  const reusedBackground=new Map(files);
  for (const key of reusedBackground.keys()) {
    if (key.includes('/PDFs/') && key.endsWith('.pdf')) reusedBackground.set(key,referenceBytes);
  }
  const wrongSource=new File([zipStore([...reusedBackground])],'Masked ink.freenotes');
  await assert.rejects(convert(wrongSource,'note',{appearancePdf}),error=>{
    assert.equal(error.report.pages,2);
    assert.equal(error.report.visualPreservation,'failed');
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.equal(error.report.failureObjects.at(-1).page,1);
    assert.match(error.report.error,/与原笔记的底图文件完全相同/);
    return true;
  });
  const resavedBackground=await readPdf(referenceBytes);
  resavedBackground.setTitle('Changed document metadata');
  const resavedBytes=await resavedBackground.save({useObjectStreams:false});
  assert.notDeepEqual(resavedBytes,referenceBytes);
  await assert.rejects(convert(wrongSource,'note',{appearancePdf:new Blob([resavedBytes])}),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.equal(error.report.failureObjects.at(-1).page,1);
    assert.match(error.report.error,/与原笔记的底图内容完全相同/);
    return true;
  });
  resavedBackground.getPage(1).drawLine({start:{x:15,y:45},end:{x:30,y:55}});
  const otherPageChanged=await resavedBackground.save();
  await assert.rejects(convert(wrongSource,'note',{appearancePdf:new Blob([otherPageChanged])}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.equal(error.report.failureObjects.at(-1).page,1);
    assert.match(error.report.error,/对应页与原底图相同/);
    return true;
  });
  const contents=page=>page.node.Contents().asArray().map(ref=>
    Buffer.from(decodePDFRawStream(page.doc.context.lookup(ref)).decode()).toString());
  const changedInk='0 0 1 RG 2 w 10 446 m 30 442 l S';
  const contentRef=resavedBackground.getPage(0).node.Contents().get(0);
  resavedBackground.context.assign(contentRef,resavedBackground.context.flateStream(changedInk));
  const changedBytes=await resavedBackground.save({useObjectStreams:false});
  const changedResult=await convert(wrongSource,'pdf',{appearancePdf:new Blob([changedBytes])});
  assert.ok(contents((await readPdf(changedResult.bytes)).getPage(0)).includes(changedInk));
  const expectedPaper=contents((await readPdf(referenceBytes)).getPage(0));
  for (const target of targets('freenotes')) {
    const result=await convert(source,target,{appearancePdf});
    assert.deepEqual(result.report.appearancePages.map(row=>row.page),[1]);
    assert.equal(result.report.appearancePages[0].flattenedObjects,2);
    assert.equal(result.report.modelObjects.stroke,1);
    assert.equal(result.report.pdfLayerObjects,['pdf','marginpkg'].includes(target)?3:2,target);
    assert.equal(result.report.visualPreservation,'not-compared',target);
    if (target==='starnote') {
      assert.deepEqual(result.report.pdfBackgrounds.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[1,2],[2,0]]);
    }
    if (target==='pdf') {
      const pdf=await readPdf(result.bytes);
      assert.equal(pdf.getPageCount(),2);
      assert.deepEqual(contents(pdf.getPage(0)),expectedPaper);
    } else {
      const reopened=await readers[target](await unzip(result.bytes),'Readback');
      assert.equal(reopened.pages.length,2);
      assert.ok(reopened.pages[0].paper);
      const {pdf,index}=reopened.pages[0].paper;
      assert.ok(expectedPaper.every(stream=>contents(pdf.getPage(index)).includes(stream)),target);
      assert.ok(reopened.pages.every(({size:[width,height]})=>Math.abs(width-321)<1e-6 && Math.abs(height-456)<1e-6),target);
      assert.equal(reopened.pages[0].annotations.length,0);
      if (target==='note') {
        const [line]=reopened.pages[1].annotations;
        assert.equal(line.points.length,ink.points.length);
        assert.ok(line.points.every(([x,y],i)=>Math.hypot(x-ink.points[i][0],y-ink.points[i][1])<1e-5));
        assert.ok(Math.abs(line.width-ink.width)<1e-6);
      }
    }
  }
  const blank=await PDFDocument.create();
  const annotated=blank.addPage([321,456]);
  annotated.node.addContentStream(blank.context.register(blank.context.flateStream('q 0 0 1 RG 2 w Q')));
  blank.addPage([321,456]);
  await assert.rejects(convert(source,'note',{appearancePdf:new Blob([await blank.save()])}),/对应页没有绘制内容/);
  const form=blank.context.register(blank.context.flateStream('1 0 0 RG 2 w 0 0 m 20 10 l S',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,20,10],Resources:{},
  }));
  const inkAnnotation=blank.context.obj({Type:'Annot',Subtype:'Ink',Rect:[10,420,30,430],AP:{N:form}});
  annotated.node.set(PDFName.of('Annots'),blank.context.obj([blank.context.register(inkAnnotation)]));
  inkAnnotation.set(PDFName.of('F'),blank.context.obj(2));
  await assert.rejects(convert(source,'note',{appearancePdf:new Blob([await blank.save()])}),/对应页没有绘制内容/);
  inkAnnotation.delete(PDFName.of('F'));
  const withAnnotation=await convert(source,'note',{appearancePdf:new Blob([await blank.save()])});
  assert.equal(withAnnotation.report.appearancePages[0].foldedAnnotations,true);
  assert.equal(withAnnotation.report.appearancePages[0].foldedAnnotationCount,1);
  const restored=await importNotability(await unzip(withAnnotation.bytes),'Annotation readback');
  const {pdf:paper,index:paperIndex}=restored.pages[0].paper;
  assert.ok(contents(paper.getPage(paperIndex)).some(stream=>stream.includes('/Annotation-') && stream.includes(' Do')));
  assert.equal(paper.getPage(paperIndex).node.Annots()?.size()??0,0);
  const link=blank.context.register(blank.context.obj({Type:'Annot',Subtype:'Link',Rect:[10,410,30,420],
    Border:[0,0,0],A:{S:'URI',URI:PDFString.of('https://example.org/')}}));
  annotated.node.Annots().push(link);
  const linked=await convert(source,'note',{appearancePdf:new Blob([await blank.save()])});
  const linkedNote=await importNotability(await unzip(linked.bytes),'Link and ink readback');
  const linkedPaper=linkedNote.pages[0].paper;
  const [linkRef]=linkedPaper.pdf.getPage(linkedPaper.index).node.Annots().asArray();
  assert.equal(linkedPaper.pdf.context.lookup(linkRef).lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),
    'https://example.org/');
  assert.equal(linked.report.appearancePages[0].foldedAnnotationCount,1);
  assert.equal(linkedNote.pages[1].annotations.length,1);
  annotated.node.Annots().push(blank.context.register(blank.context.obj({Type:'Annot',Subtype:'Link',
    Rect:[40,410,60,420],Border:[0,0,0],Dest:[blank.getPage(1).ref,'Fit']})));
  annotated.node.Annots().push(blank.context.register(blank.context.obj({Type:'Annot',Subtype:'Link',
    Rect:[70,410,90,420],Border:[0,0,0],Dest:PDFName.of('MissingDestination')})));
  annotated.node.Annots().push(blank.context.register(blank.context.obj({Type:'Annot',Subtype:'Link',
    Rect:[100,410,120,420],Border:[0,0,1],A:{S:'GoTo',D:[blank.getPage(1).ref,'XYZ',25]}})));
  const companionOnly='0 1 0 RG 20 w 10 446 m 30 442 l S';
  blank.getPage(1).node.addContentStream(blank.context.register(blank.context.flateStream(companionOnly)));
  const exportedPdf=await convert(source,'pdf',{appearancePdf:new Blob([await blank.save()])});
  assert.equal(exportedPdf.report.omittedLinks,2);
  assert.deepEqual(exportedPdf.report.omittedPageLinks,[{page:1,count:2}]);
  assert.ok(exportedPdf.report.warnings.some(warning=>warning.includes('页面跳转链接未随笔记导出')));
  const readback=await readPdf(exportedPdf.bytes);
  assert.equal(readback.getPageCount(),2);
  const [uri,jump,unresolved,malformed]=readback.getPage(0).node.Annots().asArray().map(ref=>readback.context.lookup(ref));
  assert.equal(uri.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),'https://example.org/');
  assert.equal(jump.lookup(PDFName.of('Dest')).get(0),readback.getPage(1).ref);
  assert.equal(unresolved.has(PDFName.of('Dest')),false);
  assert.equal(malformed.has(PDFName.of('A')),false);
  assert.equal(String(malformed.get(PDFName.of('Border'))),'[ 0 0 1 ]');
  assert.ok(!contents(readback.getPage(1)).includes(companionOnly));
  const exportedNote=await convert(source,'note',{appearancePdf:new Blob([await blank.save()])});
  assert.equal(exportedNote.report.omittedLinks,2);
  assert.deepEqual(exportedNote.report.omittedPageLinks,[{page:1,count:2}]);
  assert.ok(exportedNote.report.warnings.some(warning=>warning.includes('页面跳转链接未随笔记导出')));
  const reopenedNote=await importNotability(await unzip(exportedNote.bytes),'Companion link readback');
  const [firstPage,secondPage]=reopenedNote.pages;
  const notePdf=firstPage.paper.pdf;
  assert.equal(notePdf,secondPage.paper.pdf);
  const noteAnnots=notePdf.getPage(firstPage.paper.index).node.Annots();
  const remapped=notePdf.context.lookup(noteAnnots.get(1)).lookup(PDFName.of('Dest'));
  assert.equal(remapped.get(0),notePdf.getPage(secondPage.paper.index).ref);
  assert.ok(!contents(notePdf.getPage(secondPage.paper.index)).includes(companionOnly));
  assert.equal(secondPage.annotations.length,1);
  // Read the FreeNotes export through its normal import path as well.
  const exportedFreeNotes=await exportFreeNotes(linkedNote);
  assert.equal(exportedFreeNotes.omittedLinks,0);
  const sourceWithLinks=await importNotability(await unzip(exportedNote.bytes),'Companion link readback');
  const sourcePaper=sourceWithLinks.pages[0].paper;
  const sourcePdf=sourcePaper.pdf;
  sourcePdf.getPage(sourcePaper.index).node.addAnnot(sourcePdf.context.register(sourcePdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[70,410,90,420],Dest:PDFName.of('MissingDestination'),
  })));
  const output=await exportFreeNotes(sourceWithLinks);
  assert.deepEqual(output.omittedPageLinks,[{page:1,count:1}]);
  const reopenedFreeNotes=await importFreeNotes(await unzip(output.bytes),'Linked PDF readback');
  const [freeFirst,freeSecond]=reopenedFreeNotes.pages;
  const freePdf=freeFirst.paper.pdf;
  assert.equal(freePdf,freeSecond.paper.pdf);
  const freeAnnots=freePdf.getPage(freeFirst.paper.index).node.Annots();
  assert.equal(freePdf.context.lookup(freeAnnots.get(1)).lookup(PDFName.of('Dest')).get(0),
    freePdf.getPage(freeSecond.paper.index).ref);
  assert.equal(freePdf.context.lookup(freeAnnots.get(freeAnnots.size()-1)).has(PDFName.of('Dest')),false);
  for (const target of ['hinote','marginpkg']) {
    const output=await convert(source,target,{appearancePdf:new Blob([await blank.save()])});
    assert.equal(output.report.omittedLinks,2,target);
    assert.deepEqual(output.report.omittedPageLinks,[{page:1,count:2}],target);
    assert.ok(output.report.warnings.some(warning=>warning.includes('页面跳转链接未随笔记导出')),target);
    const {pages}=await readers[target](await unzip(output.bytes),'Companion link readback');
    const [first,second]=pages.map(page=>page.paper);
    const pdf=first.pdf;
    assert.equal(pdf,second.pdf,target);
    const annots=pdf.getPage(first.index).node.Annots().asArray().map(ref=>pdf.context.lookup(ref));
    assert.equal(annots[1].lookup(PDFName.of('Dest')).get(0),pdf.getPage(second.index).ref,target);
    assert.equal(annots[2].has(PDFName.of('Dest')),false,target);
    assert.equal(annots[3].has(PDFName.of('A')),false,target);
    assert.ok(!contents(pdf.getPage(second.index)).includes(companionOnly),target);
  }
  reference.removePage(1);
  await assert.rejects(convert(source,'note',{appearancePdf:new Blob([await reference.save()])}),/PDF 页数与原笔记不一致/);
});

test('A failed export reports the unrecognized source object on the companion PDF page',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const ink=stroke([[10,10],[40,20]],[2,2],'#000000',1);
  const image={kind:'image',bytes,rect:[25,25,75,75]};
  const model=documentModel('Mixed failure',[sheet([321,456],null,[ink]),sheet([321,456],null,[image])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const inkLayer=[...files.keys()].find(path=>path.includes('/FNPages/') && new Wire(files.get(path)).all(3).length);
  const imagePath=[...files.keys()].find(path=>path.includes('/Objects/Images/'));
  assert.ok(inkLayer && imagePath);
  const sourceImageId=(await importFreeNotes(files,model.name)).pages[1].annotations[0].sourceId;
  files.set(inkLayer,concat([files.get(inkLayer),field(4,field(1,'unrecognized-object'))]));
  const pdf=await PDFDocument.create();
  pdf.addPage([321,456]).drawRectangle({x:15,y:30,width:37,height:9});
  const secondPage=pdf.addPage([321,456]);
  const blankCompanion=new Blob([await pdf.save()]);
  const archiveFile=()=>new File([zipStore([...files])],'Mixed failure.freenotes');
  files.set(imagePath,Uint8Array.of(1));
  await assert.rejects(convert(archiveFile(),'starnote',{appearancePdf:blankCompanion}),({report})=>{
    assert.equal(report.status,'failed');
    assert.equal(report.appearancePages,undefined);
    assert.deepEqual(report.failureObjects.map(({page,type,sourceObjectId})=>[page,type,sourceObjectId]),
      [[1,'FreeNotes 对象','unrecognized-object'],[2,'FreeNotes 图片',sourceImageId],
        [2,'FreeNotes 手写 PDF',undefined]]);
    assert.match(report.failureObjects[1].reason,/图片头或尺寸无效/);
    return true;
  });
  files.delete(imagePath);
  const file=archiveFile();
  await assert.rejects(convert(file,'starnote'),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.deepEqual(error.report.failureObjects.map(({page,type})=>[page,type]),[[1,'FreeNotes 对象'],[2,'FreeNotes 图片']]);
    assert.equal(error.report.failureObjects[0].sourceObjectId,'unrecognized-object');
    assert.equal(error.report.failureObjects[1].sourceObjectId,sourceImageId);
    return true;
  });
  await assert.rejects(convert(file,'goodnotes',{appearancePdf:blankCompanion}),({report})=>{
    assert.deepEqual(report.failureObjects.map(({page,type})=>[page,type]),
      [[1,'FreeNotes 对象'],[2,'FreeNotes 图片'],[2,'FreeNotes 手写 PDF']]);
    assert.match(report.error,/对应页没有绘制内容/);
    return true;
  });
  secondPage.drawImage(await pdf.embedPng(bytes),{x:25,y:381,width:50,height:50});
  const appearancePdf=new Blob([await pdf.save()]);
  const withAppearance=await convert(file,'goodnotes',{appearancePdf});
  assert.deepEqual(withAppearance.report.appearancePages.map(({page})=>page),[1,2]);
  assert.deepEqual(withAppearance.report.failureObjects,[]);
  assert.deepEqual(withAppearance.report.appearancePages.flatMap(({objects})=>objects.map(({sourceObjectId})=>sourceObjectId)),
    ['unrecognized-object',sourceImageId]);
  const reopened=await importGoodNotes(await unzip(withAppearance.bytes),model.name);
  assert.deepEqual(reopened.pages.map(({size})=>size),[[321,456],[321,456]]);
  assert.ok(reopened.pages.every(page=>page.paper && !page.annotations.length));
  files.set(imagePath,bytes.subarray(0,bytes.length-12));
  await assert.rejects(convert(archiveFile(),'starnote'),({report})=>{
    const issue=report.failureObjects[1];
    assert.equal(issue.sourceObjectId,sourceImageId);
    assert.match(issue.reason,/图片数据不完整/);
    return true;
  });
  const recovered=await convert(archiveFile(),'starnote',{appearancePdf});
  assert.equal(recovered.report.appearancePages[1].objects[0].sourceObjectId,sourceImageId);
  assert.match(recovered.report.appearancePages[1].objects[0].reason,/图片数据不完整/);
  const starNote=await importStarNote(await unzip(recovered.bytes),model.name);
  assert.equal(starNote.pages.length,2);
  assert.ok(starNote.pages.every(({size:[width,height]})=>Math.abs(width-321)<1e-6 && Math.abs(height-456)<1e-6));
  assert.ok(starNote.pages.every(page=>page.paper && !page.annotations.length));
});

test('FreeNotes reports a missing image and can retain its page from a companion PDF', async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes,rect:[25,25,75,75]};
  const model=documentModel('Missing image',[
    sheet([321,456],null,[stroke([[12,20],[40,35]],[2,2],'#1740a0',1)]),
    sheet([321,456],null,[image]),
  ]);
  const archive=await exportFreeNotes(model);
  const files=await unzip(archive.bytes);
  const asset=[...files.keys()].find(path=>path.includes('/Objects/Images/') && path.endsWith('.png'));
  assert.ok(asset);
  const reimported=await importFreeNotes(files,model.name);
  assert.deepEqual(reimported.pages[1].annotations[0].bytes,bytes);
  files.delete(asset);
  const file=new File([zipStore([...files])],'Missing image.freenotes');
  await assert.rejects(convert(file,'pdf'),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.deepEqual(error.report.failureObjects,[{
      page:2,type:'FreeNotes 图片',reason:'缺少图片资源，无法确认 PDF 底图包含该图片',
      sourceObjectId:reimported.pages[1].annotations[0].sourceId,
    }]);
    return true;
  });
  const companion=await PDFDocument.create();
  companion.addPage([321,456]).drawRectangle({x:18,y:38,width:32,height:8});
  companion.addPage([321,456]);
  const imageRef=await companion.embedPng(bytes);
  companion.getPage(1).drawImage(imageRef,{x:25,y:25,width:50,height:50});
  const appearanceBytes=await companion.save();
  const result=await convert(file,'goodnotes',{appearancePdf:new Blob([appearanceBytes])});
  const [fallback]=result.report.appearancePages;
  assert.equal(fallback.page,2);
  assert.equal(fallback.flattenedObjects,1);
  assert.equal(fallback.objects[0].type,'FreeNotes 图片');
  assert.ok(fallback.objects[0].sourceObjectId);
  assert.equal(result.report.visualPreservation,'not-compared');
  const reopened=await importGoodNotes(await unzip(result.bytes),model.name);
  assert.equal(reopened.pages[1].annotations.length,0);
  const {pdf:appearance,index}=reopened.pages[1].paper;
  const contents=appearance.getPage(index).node.Contents().asArray();
  assert.ok(contents.some(ref=>Buffer.from(decodePDFRawStream(appearance.context.lookup(ref)).decode()).toString().includes(' Do')));
  assert.equal(result.report.modelObjects.stroke,1);
  assert.equal(result.report.nativeObjects.stroke,1);
  assert.equal(result.report.pdfBackgroundObjects,1);
  assert.equal(reopened.pages[0].annotations.length,1);
  assert.equal(reopened.pages[0].annotations[0].kind,'stroke');
  assert.ok(result.report.objectEncoding.some(entry=>entry.page===1 && entry.method==='native-layer'));
});

test('Notability preserves both image and ink stacking orders and image opacity', async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const line=(y,color)=>stroke([[10,y],[90,y]],[4,4],color,1);
  const image=(y,opacity=1)=>({kind:'image',bytes,rect:[25,y-10,75,y+10],opacity});
  const over=line(50,'#0000ff');
  const doc=documentModel('Media layers',[sheet([100,100],null,[
    line(15,'#aa2222'),image(15),image(50),over,line(85,'#aa2222'),image(85,.5),
  ])]);
  const output=await exportNotability(doc);
  const model=await importNotability(await unzip(output.bytes),doc.name);
  assert.equal(output.flattenedObjects,3);
  assert.equal(output.nativeImages,2);
  assert.equal(output.nativeStrokes,1);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.kind),['image','image','stroke']);
  assert.equal(model.pages[0].annotations.at(-1).color,over.color);
});

test('Notability retains ink outside a later native text box and its padding', async()=>{
  const line=(y,color)=>stroke([[25,y],[120,y]],[2,2],color,1);
  const under=line(53,'#ff0000');
  const remote=line(170,'#0000ff');
  const text={kind:'text',text:'sample',rect:[40,45,100,64],fontSize:12,color:'#000000'};
  const doc=documentModel('Text layers',[sheet([300,200],null,[under,remote,text])]);
  const output=await exportNotability(doc,{editableText:true});
  const model=await importNotability(await unzip(output.bytes),doc.name);
  assert.equal(output.flattenedObjects,1);
  assert.equal(output.nativeText,1);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.kind),['text','stroke']);
  assert.equal(model.pages[0].annotations.at(-1).color,remote.color);
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['pdf-background','native-layer','native-layer']);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.targetObjectId),
    [2,1].map(i=>output.objectEncoding[i].targetObjects[0].targetObjectId));
});

test('Notability separates both rails of a FreeNotes double line',async()=>{
  const ink={...stroke([[10,30],[80,30]],[3,3],'#ff0000',1),parallelSpacing:6};
  const out=await exportNotability(documentModel('双线',[sheet([100,100],null,[ink])]));
  assert.equal(out.nativeStrokes,1);
  assert.equal(out.nativeCurves,2);
  const model=await importNotability(await unzip(out.bytes),'双线');
  assert.deepEqual(model.pages[0].annotations.map(item=>Math.round(item.points[0][1])),[27,33]);
  const ids=out.objectEncoding[0].targetObjects.map(item=>item.targetObjectId);
  assert.equal(new Set(ids).size,2);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.targetObjectId),ids);
});

test('Notability text blocks preserve UTF-16 spans and rotated inset on a second page', async()=>{
  const text={kind:'text',text:'A🌙中B',fontSize:17,fontKey:'Georgia',align:'center',color:'#953b67',rect:[45,70,194,130],rotation:37,
    runs:[{start:1,end:3,bold:true,underline:true,italic:true,strikethrough:true,color:'#005577',fontSize:12}]};
  const doc=documentModel('富文本',[sheet([220,350]),sheet([300,450],null,[text])]);
  const out=await exportNotability(doc,{editableText:true});
  assert.equal(out.nativeText,1);
  const files=await unzip(out.bytes);
  const result=await importNotability(files,'富文本');
  assert.equal(result.pages[0].annotations.length,0);
  const [box]=result.pages[1].annotations;
  assert.equal(box.text,text.text);
  assert.equal(box.align,'center');
  assert.ok(box.rect.every((n,i)=>Math.abs(n-text.rect[i])<1e-6));
  assert.ok(Math.abs(box.rotation-37)<1e-6);
  assert.deepEqual(box.runs.map(r=>[r.start,r.end]),[[0,1],[1,3],[3,4]]);
  assert.deepEqual(box.runs[1],{...text.runs[0],fontKey:'Georgia'});
});

test('Notability web export opts into text separately from recording experiments',async()=>{
  const text={kind:'text',text:'Hello',rect:[45,70,194,130],fontSize:15,color:'#005577'};
  const original=await exportFreeNotes(documentModel('Test',[sheet([300,400],null,[text])]));
  for(const editableText of [false,true]) {
    const result=await convert(new File([original.bytes],'Test.freenotes'),'note',{editableText});
    const doc=await importNotability(await unzip(result.bytes),'Test');
    assert.equal(doc.pages[0].annotations.length,+editableText);
    if(editableText) assert.equal(doc.pages[0].annotations[0].text,text.text);
  }
});

test('Notability PDF references, page bookmarks and ink channels match the native session',async()=>{
  const pen=stroke([[5,10],[20,30]],[2,3],'#113355',1);
  const doc=documentModel('结构',[sheet([300,400],null,[pen]),{...sheet([420,560]),bookmarked:true}]);
  const files=await unzip((await exportNotability(doc)).bytes);
  const archive=readPlist(files.get('结构/Session.plist'));
  const ref=id=>archive.$objects[id.index];
  const rich=ref(ref(archive.$top.$0).richText);
  const pdf=ref(ref(rich.pdfFiles)['NS.objects'][0]);
  assert.equal(ref(pdf.$class).$classname,'PDFFile');
  assert.ok(files.has('结构/PDFs/'+ref(pdf.pdfFileName)));
  const pages=ref(rich.pageLayoutArray)['NS.objects'].map(id=>{
    const entry=ref(id);
    return Object.fromEntries(entry['NS.keys'].map((key,i)=>[ref(key),ref(entry['NS.objects'][i])]));
  });
  assert.deepEqual(pages.map(p=>p.kPageLayoutPDFPageNumberKey),[1,2]);
  assert.ok(pages.every(p=>p.kPageLayoutPDFFileKey===pdf));
  assert.deepEqual(pages.map(p=>p.kPageLayoutPageIsBookmarkedKey),[false,true]);
  const ink=ref(ref(rich['Handwriting Overlay']).SpatialHash);
  assert.equal(ink.curveUUIDs.length,16);
  assert.equal(ink.curvesforces.length,8);
  assert.equal(ink.curvesazimuthunitvector.length,16);
  assert.equal((await importNotability(files,'结构')).pages[1].bookmarked,true);
});

test('Notability imports curved control points and interpolates widths between saved samples',async()=>{
  const pen=stroke([[20,100],[100,100]],[1,3],'#113355',1);
  const model=documentModel('Curve controls',[sheet([610,800],null,[pen])]);
  const out=await exportNotability(model);
  const files=await unzip(out.bytes);
  const path='Curve controls/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvespoints?.length===32);
  const points=new DataView(ink.curvespoints.buffer,ink.curvespoints.byteOffset,ink.curvespoints.byteLength);
  points.setFloat32(12,20,true);
  points.setFloat32(20,20,true);
  files.set(path,writePlist(archive));
  const source=await importNotability(files,'Curve controls');
  source.sourceFormat='note';
  const [reopened]=source.pages[0].annotations;
  assert.equal(reopened.targetObjectId,out.objectEncoding[0].targetObjects[0].targetObjectId);
  assert.ok(reopened.points.length>2);
  const midpoint=reopened.points.findIndex(([x])=>Math.abs(x-60)<1e-5);
  assert.ok(midpoint>0);
  assert.ok(Math.abs(reopened.points[midpoint][1]-40)<1e-5);
  assert.ok(Math.abs(reopened.width*reopened.widthFactors[midpoint]-2)<1e-6);
  assert.ok(Math.abs(reopened.points[0][0]-20)<1e-5);
  assert.ok(Math.abs(reopened.points.at(-1)[0]-100)<1e-5);
  const roundtrip=await exportNotability(source);
  assert.equal(roundtrip.objectEncoding[0].targetObjects[0].nativeCurveReused,true);
  const reopenedFiles=await unzip(roundtrip.bytes);
  const targetInk=readPlist(reopenedFiles.get(path)).$objects.find(item=>item?.curvespoints?.length===32);
  for (const key of ['curvespoints','curveswidth','curvesfractionalwidths']) {
    assert.deepEqual(targetInk[key],ink[key]);
  }
  const copied=await importNotability(reopenedFiles,'Curve controls');
  assert.deepEqual(copied.pages[0].annotations[0].points,reopened.points);
  reopened.points[0][0]+=5;
  const moved=await exportNotability(source);
  assert.equal(moved.objectEncoding[0].targetObjects[0].nativeCurveReused,undefined);
});

test('empty files are rejected and large inputs reach the format reader', async () => {
  await assert.rejects(convert(new File([], 'empty.pdf'), 'note'), /文件为空/);
  for (const kind of Object.keys(formats)) {
    const reached = new Error('reader reached');
    const file = {name:'large.' + kind, size:101 * 1024 ** 2, arrayBuffer:async () => { throw reached; }};
    await assert.rejects(convert(file, targets(kind)[0]), error => error === reached);
  }
});

test('Goodnotes accepts optional schema and a single nested notebook', async () => {
  const item = {kind:'text',text:'测试',rect:[12,24,170,54],fontSize:18,color:'#173a7c'};
  const {bytes,objectEncoding} = await exportGoodNotes(documentModel('测试',[sheet([321,456],null,[item])]));
  const files = await unzip(bytes);
  const id=objectEncoding[0].targetObjects[0].targetObjectId;
  const expected = [{...item,opacity:1,sourceId:id,targetObjectId:id}];
  files.delete('schema.pb');
  assert.deepEqual((await importGoodNotes(files,'测试')).pages[0].annotations,expected);
  const nested = new Map([...files].map(([path,data])=>['导出/笔记/'+path,data]));
  nested.set('__MACOSX/index.notes.pb',new Uint8Array());
  assert.deepEqual((await importGoodNotes(nested,'测试')).pages[0].annotations,expected);
  nested.set('另一本/index.notes.pb',files.get('index.notes.pb'));
  await assert.rejects(importGoodNotes(nested,'测试'),/多个 Goodnotes/);
  for (const path of ['index.notes.pb','index.events.pb']) {
    const incomplete = new Map(files);
    incomplete.delete(path);
    await assert.rejects(importGoodNotes(incomplete,'测试'),/页面索引/);
  }
});

test('StarNote recordings and interactive tape can be selected independently',async()=>{
  const tape={...stroke([[30,30],[30,40],[30,60]],[8,8,8],'#90dedd',1),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const rect={...tape,tapeRect:[20,70,60,80],points:[[20,75],[60,75]],width:10};
  const doc=documentModel('Tape',[sheet([200,300],null,[tape,rect])]);
  doc.sourceFormat='starnote';
  const bytes=Uint8Array.of(255,243,72,196);
  doc.recordings=[{bytes,name:'clip.mp3',title:'A & B',recordedAt:1700000000000,duration:4.5}];
  for(const nativeTape of [false,true]) for(const includeRecordings of [false,true]) {
    const out=await exportNotability(doc,{nativeTape,includeRecordings});
    const files=await unzip(out.bytes), model=await importNotability(files,'Tape');
    assert.equal(model.recordings.length,+includeRecordings);
    if(includeRecordings) {
      assert.deepEqual(model.recordings[0].bytes,bytes);
      assert.match(new TextDecoder().decode(files.get('Tape/Recordings/library.plist')),/A &amp; B/);
    }
    const items=model.pages[0].annotations;
    assert.equal(items.filter(i=>i.reviewPattern===1).length,nativeTape?2:0);
    if(nativeTape) {
      assert.equal(items.length,2);
      const xs=items[0].points.map(p=>p[0]);
      assert.ok(Math.max(...xs)-Math.min(...xs)>5);
    }
  }
});

test('FreeNotes recording export reports page-link loss and rejects invalid audio',async()=>{
  const sourceBytes=Uint8Array.of(0,1,2,3,4,5);
  const recording={name:'clip.m4a',title:'Linked lecture',bytes:sourceBytes,
    recordedAt:1700000000123,duration:8.25,page:2,sourceId:'source-audio'};
  const model=documentModel('Recording metadata',[sheet([200,300]),sheet([200,300])]);
  model.recordings=[recording];

  const source=await exportNotability(model,{includeRecordings:true});
  const sourceModel=await importNotability(await unzip(source.bytes),'Recording metadata');
  assert.equal(sourceModel.recordings[0].duration,8.25);
  assert.ok(Math.abs(sourceModel.recordings[0].recordedAt-recording.recordedAt)<1000);
  assert.equal(sourceModel.recordings[0].title,recording.title);
  const sourceFiles=await unzip(source.bytes);
  const audioPath=[...sourceFiles.keys()].find(path=>path.startsWith('Recording metadata/Recordings/')&&path.endsWith('.m4a'));
  const legacyFiles=new Map(sourceFiles);
  legacyFiles.delete('Recording metadata/Recordings/library.plist');
  const legacy=await importNotability(legacyFiles,'Recording metadata');
  assert.equal(legacy.recordings.length,1);
  assert.deepEqual(legacy.recordings[0].bytes,sourceFiles.get(audioPath));
  assert.equal(legacy.recordings[0].duration,undefined);
  const corruptFiles=new Map(sourceFiles);
  corruptFiles.set('Recording metadata/Recordings/library.plist',new TextEncoder().encode('<plist><dict>unreadable'));
  const corrupt=await importNotability(corruptFiles,'Recording metadata');
  assert.equal(corrupt.recordings.length,1);
  assert.deepEqual(corrupt.recordings[0].bytes,sourceFiles.get(audioPath));
  const converted=await convert(new File([source.bytes],'Recording metadata.note'),'freenotes',{includeRecordings:true});
  assert.equal(converted.report.recordingCounts.parsed,1);
  assert.equal(converted.report.recordingCounts.exported,1);
  assert.equal(converted.report.omittedRecordings,0);
  assert.equal(converted.report.recordingEncoding[0].status,'exported');
  assert.equal(converted.report.recordingEncoding[0].pageAssociationPreserved,null);
  assert.equal(converted.report.recordingEncoding[0].timingPreserved,false);
  const convertedModel=await importFreeNotes(await unzip(converted.bytes),'Recording metadata');
  assert.equal(convertedModel.recordings.length,1);
  assert.deepEqual(convertedModel.recordings[0].bytes,recording.bytes);
  assert.equal(convertedModel.recordings[0].duration,recording.duration);
  const notabilityFiles=sourceFiles;
  const realAudio=[...notabilityFiles].find(([path])=>path.startsWith('Recording metadata/Recordings/') && path.endsWith('.m4a'))[1];
  const audioModel=documentModel('Recording metadata',[sheet([200,300]),sheet([200,300])]);
  audioModel.recordings=[{...recording,bytes:realAudio}];
  const valid=await exportFreeNotes(audioModel,{includeRecordings:true});
  const restored=await importFreeNotes(await unzip(valid.bytes),'Recording metadata');
  assert.equal(restored.recordings.length,1);
  assert.deepEqual(restored.recordings[0].bytes,realAudio);
  assert.equal(valid.recordingEncoding[0].pageAssociationPreserved,false);
  assert.equal(valid.recordingEncoding[0].timingPreserved,false);

  const invalid={...model,recordings:[{...recording,duration:0}]};
  const rejected=await exportFreeNotes(invalid,{includeRecordings:true});
  assert.equal(rejected.nativeRecordings,0);
  assert.equal(rejected.recordingEncoding[0].status,'omitted');
  assert.equal(rejected.recordingEncoding[0].reason,'录音时长或创建时间无效');
});

test('Notability keeps a solid rectangular StarNote tape in the PDF by default',async()=>{
  const pen=stroke([[20,20],[60,20]],[2,2],'#000000',1);
  const tape={...stroke([[20,75],[60,75]],[10,10],'#90dedd',1),
    tapeRect:[20,70,60,80],tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const doc=documentModel('Rectangular tape',[sheet([200,300],null,[pen,tape])]);
  doc.sourceFormat='starnote';
  const out=await exportNotability(doc);
  const reopened=await importNotability(await unzip(out.bytes),doc.name);
  assert.equal(out.nativeStrokes,1);
  assert.equal(reopened.pages[0].annotations.length,1);
  assert.equal(out.flattenedObjects,1);
  assert.equal(out.objectEncoding[1].method,'pdf-background');
  assert.match(out.objectEncoding[1].reason,/矩形边界/);
  const {pdf,index}=reopened.pages[0].paper;
  const streams=pdf.getPage(index).node.Contents().asArray().map(ref=>{
    const stream=pdf.context.lookup(ref);
    return Buffer.from(stream.dict.has(PDFName.of('Filter'))?decodePDFRawStream(stream).decode():stream.getContents()).toString();
  }).join('\n');
  assert.match(streams,/20 -230 m\s+60 -230 l\s+60 -220 l\s+20 -220 l/);
});

test('StarNote Goodnotes tape preserves separate controls without tagging adjacent pen strokes',async()=>{
  const pen=stroke([[20,20],[50,25],[55,30]],[2,2,2],'#123456',1);
  const tape={...stroke([[30,30],[40,40],[30,60]],[8,8,8],'#90dedd',1),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const rect={...tape,tapeRect:[20,70,60,76],points:[[20,73],[60,73]],width:6};
  const doc=documentModel('Tape',[sheet([200,300],null,[pen,tape,rect])]);
  doc.sourceFormat='starnote';
  for(const nativeTape of [false,true]){
    const out=await exportGoodNotes(doc,{nativeTape});
    const items=(await importGoodNotes(await unzip(out.bytes),'Tape')).pages[0].annotations;
    assert.equal(items.filter(i=>i.brush==='tape').length,nativeTape?2:0);
    assert.equal(items[0].color,pen.color);
    assert.notEqual(items[0].brush,'tape');
    const ids=out.objectEncoding.flatMap(trace=>trace.targetObjects.map(item=>item.targetObjectId));
    assert.deepEqual(ids,items.map(item=>item.targetObjectId));
    assert.equal(out.objectEncoding[1].targetObjects[0].kind,nativeTape?'tape':'stroke');
    if(nativeTape){
      assert.equal(items.length,3);
      assert.ok(items.slice(1).every(i=>i.color===tape.color));
    }else assert.ok(items.length>3);
  }
});

test('Goodnotes traces original object slots through page reorder, grid sorting and PDF fallback',async()=>{
  const ink={...stroke([[20,20],[50,25]],[.25,.5],'#123456',1),sourceId:'ink'};
  const fill={kind:'shape',sourceId:'fill',shapeType:'polygon',closed:true,
    points:[[10,10],[40,10],[20,40]],width:0,fill:'#ff0000',fillOpacity:1};
  const light={...ink,sourceId:'light',opacity:.5};
  const grid={...sheet([300,200],null,[ink,light]),paperTemplate:'notability-legacy-grid'};
  const model=documentModel('Trace',[sheet([200,300],null,[fill,ink]),grid]);
  model.pageOrder=[2,1];
  const out=await exportGoodNotes(model);
  assert.deepEqual(out.objectEncoding.map(({page,sourcePage,modelObject,sourceObjectId,method})=>
    [page,sourcePage,modelObject,sourceObjectId,method]),[
    [1,2,1,'ink','native-layer'],[1,2,2,'light','native-layer'],
    [2,1,1,'fill','pdf-background'],[2,1,2,'ink','native-layer'],
  ]);
  const read=await importGoodNotes(await unzip(out.bytes),'Trace');
  assert.deepEqual(read.pages.map(page=>page.size),[[300,200],[200,300]]);
  const [a,b,,d]=out.objectEncoding.map(trace=>trace.targetObjects[0]?.targetObjectId);
  assert.deepEqual(read.pages.map(page=>page.annotations.map(item=>item.targetObjectId)),[[b,a],[d]]);
  const rereadInk=read.pages[1].annotations[0];
  assert.deepEqual(rereadInk.points,ink.points);
  assert.deepEqual(rereadInk.widthFactors,ink.widthFactors);
  assert.equal(rereadInk.width,ink.width);
  assert.ok(read.pages[1].paper);
});

test('Goodnotes keeps native pencil separated from later PDF shapes when bounds permit',async()=>{
  const pencil=(x,y)=>({...stroke([[x,y],[x+12,y]],[.8,1.2],'#123456',1),brush:'pencil'});
  const model=documentModel('Pencil order',[sheet([200,200],null,[pencil(10,12),pencil(72,82),pencil(90,143)])]);
  const initial=await exportGoodNotes(model);
  const source=await importGoodNotes(await unzip(initial.bytes),'Pencil order');
  const items=source.pages[0].annotations;
  const fill={kind:'shape',shapeType:'polygon',closed:true,points:[[80,70],[130,70],[130,110],[80,110]],
    width:0,fill:'#ff0000',fillOpacity:1};
  items.splice(2,0,fill);
  const out=await exportGoodNotes(source);
  assert.deepEqual(out.objectEncoding.map(trace=>trace.method),
    ['native-layer','pdf-background','pdf-background','native-layer']);
  assert.match(out.objectEncoding[1].reason,/遮挡顺序/);
  assert.equal(out.flattenedObjects,2);
  const read=await importGoodNotes(await unzip(out.bytes),'Pencil order');
  assert.deepEqual(read.pages[0].annotations.map(item=>item.points),[items[0].points,items[3].points]);
  assert.ok(read.pages[0].paper);
});

test('FreeNotes keeps thin StarNote ink visible and avoids unrelated tape stickers',async()=>{
  const fine={...stroke([[10,20],[40,20]],[.1,.1],'#000000',1),sourceId:'fine'};
  const tape={...stroke([[30,30],[40,40],[30,60]],[8,8,8],'#90dedd',1),tapePattern:'TAPE_FILL_STYLE_BIAS',sourceId:'tape'};
  const rect={...tape,sourceId:'rectangle',tapeRect:[20,70,60,76],points:[[20,73],[60,73]],width:6};
  const doc=documentModel('Tape',[sheet([791,1100],null,[fine,tape,rect])]);
  doc.sourceFormat='starnote';
  for(const nativeTape of [false,true]){
    const out=await exportFreeNotes(doc,{nativeTape});
    const items=(await importFreeNotes(await unzip(out.bytes),'Tape')).pages[0].annotations;
    assert.equal(items.filter(i=>i.brush==='tape').length,nativeTape?2:0);
    assert.ok(items[0].width>=2.25);
    assert.deepEqual(out.objectEncoding.map(o=>o.sourceObjectId),['fine','tape','rectangle']);
    const encodedIds=out.objectEncoding.flatMap(o=>o.targetObjects.map(t=>t.targetObjectId));
    assert.equal(new Set(encodedIds).size,items.length);
    assert.deepEqual(new Set(encodedIds),new Set(items.map(item=>item.targetObjectId)));
    assert.equal(out.objectEncoding[1].targetObjects[0].kind,nativeTape?'tape':'stroke');
    assert.ok(nativeTape || out.objectEncoding[1].targetObjects.length>1);
    if(nativeTape){
      assert.equal(items.length,3);
      assert.ok(items.slice(1).every(i=>i.color===tape.color && !i.texture));
    }else assert.ok(items.length>3);
  }
});

test('StarNote Notability native shapes use combined order and keep review tape on its curve index',async()=>{
  const path=(starGeometry,points)=>({...stroke(points,points.map(()=>2),'#1089ac',1),starGeometry});
  const line=path('line',[[30,20],[100,25]]);
  const tape={...path(undefined,[[60,90],[70,90],[110,90]]),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const rect=path('rectangle',[[50,50],[90,50],[90,70],[50,70],[50,50]]);
  const ellipse=path('oval',Array.from({length:73},(_,i)=>[150+25*Math.cos(i*Math.PI/36),120+10*Math.sin(i*Math.PI/36)]));
  const curve=path('curve',Array.from({length:65},(_,i)=>[100+i,200+80*i/64*(1-i/64)]));
  const grid={...line,sourceType:406657105,starGeometry:undefined};
  const plain={...line,starGeometry:undefined};
  const doc=documentModel('Order',[sheet([305,400],null,[plain,line,tape,rect,ellipse]),sheet([610,800],null,[curve,plain,grid])]);
  doc.sourceFormat='starnote';
  const out=await exportNotability(doc,{nativeTape:true});
  assert.deepEqual([out.nativeStrokes,out.nativeShapes,out.nativeCurves],[3,5,3]);
  const files=await unzip(out.bytes);
  const table=readPlist(files.get('Order/Session.plist')).$objects;
  const hash=table.find(x=>x?.shapes instanceof UID);
  const shapes=readPlist(table[hash.shapes.index]);
  assert.deepEqual(shapes.indices,[1,3,4,5,7]);
  assert.deepEqual(shapes.kinds,['line','rectangle','ellipse','line','line']);
  assert.equal(shapes.shapes[3].controlPoint1[1],1040);
  assert.equal(shapes.shapes[3].rect[1][1],22);
  assert.ok(shapes.shapes.every(s=>s.uuid.length===16));
  assert.equal(new Set(shapes.shapes.map(s=>s.uuid.join())).size,5);
  const native=await importNotability(files,'Order');
  const {pages}=native;
  assert.deepEqual(pages[0].annotations.map(i=>i.shapeType??i.reviewPattern??i.kind),['stroke','line',1,'rectangle','ellipse']);
  assert.deepEqual(pages[1].annotations.map(i=>i.shapeType??i.kind),['line','stroke','line']);
  assert.equal(pages[0].annotations[3].color,'#1089ac');
  assert.equal(pages[0].annotations[3].width,2);
  assert.equal(pages[0].annotations[3].closed,true);
  assert.equal(pages[0].annotations[4].points[0][0],175);
  assert.ok(Math.abs(Math.max(...pages[1].annotations[0].points.map(p=>p[1]))-220)<.05);
  native.sourceFormat='note';
  const roundtrip=await exportNotability(native);
  assert.equal(roundtrip.nativeShapes,5);
  const reread=await importNotability(await unzip(roundtrip.bytes),'Order');
  for (const row of roundtrip.objectEncoding.filter(item=>item.modelKind==='shape')) {
    const [target]=row.targetObjects;
    assert.equal(target.nativeShapeReused,true);
    const saved=reread.pages[row.page-1].annotations.find(item=>item.targetObjectId===target.targetObjectId);
    const before=pages[row.sourcePage-1].annotations[row.modelObject-1];
    assert.equal(saved.shapeType,before.shapeType);
    assert.deepEqual(saved.points,before.points);
  }
  native.pageOrder=[2,1];
  const reordered=await exportNotability(native);
  const reorderedNote=await importNotability(await unzip(reordered.bytes),'Order');
  assert.deepEqual(reorderedNote.pages.map(page=>page.size),[pages[1].size,pages[0].size]);
  assert.equal(reordered.nativeShapes,5);
  for (const row of reordered.objectEncoding.filter(item=>item.modelKind==='shape')) {
    const [target]=row.targetObjects;
    assert.equal(target.nativeShapeReused,true);
    const saved=reorderedNote.pages[row.page-1].annotations.find(item=>item.targetObjectId===target.targetObjectId);
    const before=pages[row.sourcePage-1].annotations[row.modelObject-1];
    assert.equal(saved.shapeType,before.shapeType);
    assert.equal(saved.width,before.width);
    assert.equal(saved.points.length,before.points.length);
    assert.ok(saved.points.every(([x,y],i)=>Math.hypot(x-before.points[i][0],y-before.points[i][1])<1e-9));
  }
  native.pageOrder=[1,2];
  pages[0].annotations[1].points[0][0]+=10;
  const edited=await exportNotability(native);
  assert.equal(edited.objectEncoding[1].method,'pdf-background');
});

test('Notability imports a review tape saved in the native line shape table',async()=>{
  const line={...stroke([[30,20],[100,25]],[8,8],'#1089ac',1),starGeometry:'line'};
  const doc=documentModel('Tape Line',[sheet([610,800],null,[line])]);
  doc.sourceFormat='starnote';
  const files=await unzip((await exportNotability(doc)).bytes);
  const sessionPath='Tape Line/Session.plist';
  const archive=readPlist(files.get(sessionPath));
  const objects=archive.$objects;
  const hash=objects.find(object=>object?.shapes instanceof UID);
  const shapeTable=readPlist(objects[hash.shapes.index]);
  Object.assign(shapeTable.shapes[0].appearance,{style:6,reviewPattern:1});
  objects[hash.shapes.index]=writePlist(shapeTable);
  files.set(sessionPath,writePlist(archive));

  const {pages,warnings}=await importNotability(files,'Tape Line');
  assert.equal(pages[0].annotations.length,1);
  const [tape]=pages[0].annotations;
  assert.equal(tape.shapeType,'line');
  assert.equal(tape.reviewPattern,1);
  assert.deepEqual(tape.points,line.points);
  assert.equal(tape.width,line.width);
  assert.ok(warnings.some(warning=>warning.startsWith('1 条遮字胶带')));
});

test('FreeNotes writes StarNote snap handles alongside samples and leaves unrelated strokes alone',async()=>{
  const path=(starGeometry,points)=>({...stroke(points,points.map(()=>1),'#234567',1),starGeometry});
  const line=path('line',[[10,10],[90,20]]);
  const curve=path('curve',Array.from({length:65},(_,i)=>[100+i,200+80*i/64*(1-i/64)]));
  const ellipse=path('oval',Array.from({length:73},(_,i)=>[150-10*Math.sin(i*Math.PI/36),120+25*Math.cos(i*Math.PI/36)]));
  const triangle=path('triangle',[[10,20],[70,20],[40,80],[10,20]]);
  const rect=path('rectangle',[[110,20],[180,20],[180,70],[110,70],[110,20]]);
  const circle=path('circle',Array.from({length:73},(_,i)=>[140+8*Math.cos(i*Math.PI/36),170+8*Math.sin(i*Math.PI/36)]));
  const grid={...line,sourceType:406657105,starGeometry:undefined};
  const plain={...line,starGeometry:undefined};
  const doc=documentModel('Snap',[sheet([791,1100],null,[line,curve,ellipse,triangle,rect,circle,grid,plain])]);
  doc.sourceFormat='starnote';
  const out=await exportFreeNotes(doc);
  assert.deepEqual([out.nativeShapes,out.nativeStrokes],[7,1]);
  const files=await unzip(out.bytes);
  const paths=[...files].filter(([k])=>k.includes('/FNPages/')&&k.endsWith('.dat'))
    .flatMap(([,b])=>new Wire(b).all(3).map(a=>new Wire(a).sub(2).sub(1).sub(4)));
  assert.equal(paths.length,8);
  assert.ok(paths.every(p=>p.all(2).length>=2));
  assert.deepEqual(paths.map(p=>p.sub(4).num(1)),[1001,1002,2002,2004,2001,2003,1001,0]);
  const values=i=>{
    const bytes=paths[i].sub(4).data(2),d=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    return Array.from({length:bytes.length/8},(_,j)=>d.getFloat64(8*j,true));
  };
  assert.deepEqual(values(1),[100,200,164,200,132,240]);
  assert.deepEqual(values(2),[150,120,50,20,90]);
  assert.deepEqual(values(3).slice(-2),[40,40]);
  assert.deepEqual(values(4).slice(-2),[145,45]);
  assert.deepEqual(values(5),[140,170,8]);
  const items=(await importFreeNotes(files,'Snap')).pages[0].annotations;
  assert.equal(items.length,8);
  assert.ok(items[1].points.every((p,i)=>Math.hypot(p[0]-curve.points[i][0],p[1]-curve.points[i][1])<.001));
  assert.ok(Math.abs(items[2].points[0][1]-145)<.001);
});

test('Goodnotes uses native StarNote outlines by default and supports legacy export',async()=>{
  const path=(starGeometry,points)=>({...stroke(points,points.map(()=>1.5),'#218172',1),starGeometry});
  const triangle=path('triangle',[[20,30],[100,40],[70,80],[20,30]]);
  const oval=path('oval',Array.from({length:73},(_,i)=>[120+40*Math.cos(i*Math.PI/36),140+15*Math.sin(i*Math.PI/36)]));
  const line=path('line',[[12,40],[70,100]]);
  const doc=documentModel('Outline',[sheet([300,400],null,[triangle,line,oval])]);
  doc.sourceFormat='starnote';
  for(const opts of [{nativeGeometry:false},{}]) {
    const geometry=opts.nativeGeometry!==false;
    const out=await exportGoodNotes(doc,opts),files=await unzip(out.bytes);
    const items=(await importGoodNotes(files,doc.name)).pages[0].annotations;
    assert.equal(new Wire(files.get('schema.pb')).num(1),geometry?35:25);
    assert.equal(out.nativeShapes,geometry?2:0);
    assert.equal(out.nativeStrokes,geometry?1:3);
    assert.equal(items.length,3);
    if(geometry){
      assert.deepEqual(items.map(i=>i.shapeType??i.kind),['polygon','stroke','ellipse']);
      assert.equal(items[0].fillOpacity,0);
      assert.equal(items[0].color,triangle.color);
      assert.equal(items[0].width,triangle.width);
      assert.deepEqual(items[2].rect,[80,125,160,155]);
      assert.ok(items[0].points.every(([x,y],i)=>Math.hypot(x-triangle.points[i][0],y-triangle.points[i][1])<.001));
    }
  }
});

test('Goodnotes RTF switches encodings by font and preserves Unicode fallback',async()=>{
  const {readRtf}=await import('../src/objects.js');
  const parse=s=>readRtf(new TextEncoder().encode(s)).text;
  assert.equal(parse(String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl\f0\fnil\fcharset134 PingFangSC;\f1\fnil\fcharset0 Arial;\f2\fnil\fcharset136 PingFangHK;}\f0 \'be\'e4\'d3\'eb\'be\'e4{\f1 \'e9}{\f2 \'a4\'a4}\uc2\u20013\'d6\'d0\'be\'e4}`),'句与句é中中句');
  assert.equal(parse(String.raw`{\rtf1\ansi\ansicpg936 \'c0\'fd:24=3\'a1\'c18}`),'例:24=3×8');
});

test('Notability lifts thin Goodnotes samples without widening broad strokes or changing other sources',async()=>{
  for(const sourceFormat of ['goodnotes','note']){
    const line=ds=>stroke(ds.map((_,i)=>[10+i*10,20]),ds,'#012345',1);
    const doc=documentModel('笔宽',[sheet([610,900],null,[line([0,.2,.6]),line([.8,2])])]);
    doc.sourceFormat=sourceFormat;
    const out=await exportNotability(doc);
    assert.equal(out.nativeStrokes,2);
    const model=await importNotability(await unzip(out.bytes),'笔宽');
    const widths=model.pages[0].annotations.flatMap(a=>a.widthFactors.map(f=>+(a.width*f).toFixed(3)));
    assert.deepEqual(widths,sourceFormat==='goodnotes'?[0,.5,.7,.8,2]:[0,.2,.6,.8,2]);
    if (sourceFormat==='goodnotes') {
      const [change]=out.widthChanges;
      const restored=model.pages[0].annotations.find(item=>item.targetObjectId===change.targetObjectId);
      assert.equal(change.sourcePage,1);
      assert.ok(restored);
      assert.deepEqual(change.before,[0,.2,.6]);
      assert.equal(restored.widthFactors.length,change.after.length);
      assert.ok(change.after.every((width,index)=>Math.abs(width-restored.width*restored.widthFactors[index])<1e-6));
    } else assert.deepEqual(out.widthChanges,[]);
  }
});

test('Goodnotes full-page paragraphs follow sequence positions independently of ink count',async()=>{
  const {field,packet}=await import('../src/wire.js');
  const {concat}=await import('../src/archive.js');
  const lines=Array.from({length:30},()=>stroke([[10,10],[20,15]],[1,1],'#000000',1));
  const files=await unzip((await exportGoodNotes(documentModel('段落',[sheet([610,800],null,lines)]))).bytes);
  const path=[...files.keys()].find(k=>k.startsWith('notes/'));
  const paragraph=(i,t)=>concat([packet(field(1,'text'+i)),packet(field(12,concat([
    field(3,String.raw`{\rtf1\ansi\sl-800\fs36 ${t}}`),field(13,field(1,field(3,i)))
  ])))]);
  files.set(path,concat([files.get(path),paragraph(2,'last'),paragraph(0,'first'),paragraph(1,'')]));
  const {pages}=await importGoodNotes(files,'段落');
  const text=pages[0].annotations.filter(a=>a.kind==='text');
  assert.deepEqual(text.map(a=>a.text),['first','last']);
  assert.equal(text[1].rect[1]-text[0].rect[1],80);
  assert.ok(text[1].rect[3]<800);
});

test('Goodnotes reports brush differences once per source object and records emitted brush codes',async()=>{
  const pen=stroke([[15,20],[60,20]],[1,1],'#123456',1);
  const items=[{...pen,sourceType:2}, {...pen,brush:'pencil',sourceType:46},
    {...pen,sourceType:47,widthFactors:[.25,1]},
    {...pen,sourceType:39,tapePattern:'TAPE_FILL_STYLE_BIAS',width:8}];
  const model=documentModel('Brush report',[sheet([120,120],null,items)]);
  model.sourceFormat='starnote';
  const out=await exportGoodNotes(model);
  assert.deepEqual(out.brushChanges.map(({object,from,to})=>[object,from,to]),[
    [2,'pencil','pencil'],[3,'broad-nib','brush-1'],[4,'tape','standard-ink'],
  ]);
  const records=out.objectEncoding.flatMap(trace=>trace.targetObjects);
  assert.deepEqual(records.slice(0,3).map(target=>target.brushCode),[0,5,1]);
  assert.ok(out.objectEncoding[3].targetObjects.length>1);
  const reopened=await importGoodNotes(await unzip(out.bytes),'Brush report');
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.targetObjectId),records.map(item=>item.targetObjectId));
  assert.equal(reopened.pages[0].annotations[1].brush,'pencil');
});

test('Goodnotes puts airbrush in the PDF background and keeps later strokes native',async()=>{
  const airbrush={...stroke([[15,20],[60,20]],[14,14],'#123456',.65),airbrush:true};
  const pen=stroke([[15,60],[60,60]],[1,1],'#111111',1);
  const out=await exportGoodNotes(documentModel('Airbrush',[sheet([120,120],null,[airbrush,pen])]));
  assert.equal(out.flattenedObjects,1);
  assert.deepEqual(out.objectEncoding.map(trace=>trace.method),['pdf-background','native-layer']);
  assert.match(out.objectEncoding[0].reason,/喷枪/);
  const [page]=(await importGoodNotes(await unzip(out.bytes),'Airbrush')).pages;
  assert.ok(page.paper);
  assert.deepEqual(page.annotations.map(item=>item.points),[pen.points]);
});

test('Goodnotes pressure pencil uses the dedicated native sample stream',async()=>{
  const ink={...stroke([[5,8],[15,14],[31,12]],[1,0.6,0.1],'#000000',1),brush:'pencil'};
  const out=await exportGoodNotes(documentModel('pencil',[sheet([100,100],null,[ink])]));
  const files=await unzip(out.bytes);
  const format=Buffer.from('vuA(v)A(S(uuuuu))A(S(uuuuuuuuuuu))A(S(uu))A(v)A(S(uu))A(S(uuuu))A(u)\0');
  const data=[...files].filter(([name])=>name.startsWith('notes/')).map(([,bytes])=>Buffer.from(bytes)).find(b=>b.includes(format));
  assert.ok(data);
  const start=data.indexOf(format)+format.length;
  assert.equal(data.readUInt16LE(start),1);
  assert.equal(data.readUInt32LE(start+6),3);
  assert.ok(Math.abs(data.readFloatLE(start+6+10+24+4+40)-0.6)<1e-5);
  const [pencil]=(await importGoodNotes(files,'pencil')).pages[0].annotations;
  assert.equal(pencil.brush,'pencil');
  assert.deepEqual(pencil.points,ink.points);
  assert.equal(pencil.width,ink.width);
  pencil.widthFactors.forEach((factor,i)=>assert.ok(Math.abs(factor-ink.widthFactors[i])<1e-6));

  // Native Goodnotes can leave every pressure field at zero.
  const packet = [...files].find(([name,bytes])=>name.startsWith('notes/') && Buffer.from(bytes).includes(format));
  const stream=Buffer.from(packet[1]);
  const firstSample=start+6+10+4;
  const firstCurve=firstSample+20+4;
  for (const sample of [firstSample,firstCurve+4,firstCurve+24,firstCurve+48,firstCurve+68]) {
    stream.writeFloatLE(0,sample+16);
  }
  files.set(packet[0],stream);
  stream.writeFloatLE(-0.25,firstCurve+12);
  const native=await importGoodNotes(files,'pencil');
  const [unpressured]=native.pages[0].annotations;
  assert.equal(unpressured.width,ink.width);
  assert.deepEqual(unpressured.widthFactors,[1,1,1]);
  const roundtrip=await exportGoodNotes(native);
  const restored=await importGoodNotes(await unzip(roundtrip.bytes),'pencil');
  const [reopened]=restored.pages[0].annotations;
  assert.ok(Buffer.from(reopened.goodnotesPencil.packed).equals(unpressured.goodnotesPencil.packed));
  assert.deepEqual(reopened.points,unpressured.points);

  for (const point of unpressured.points) point[0]+=7;
  const moved=await exportGoodNotes(native);
  const [movedPencil]=(await importGoodNotes(await unzip(moved.bytes),'pencil')).pages[0].annotations;
  assert.deepEqual(movedPencil.points,unpressured.points);
});

test('FreeNotes keeps angular StarNote outlines and projected edges in individual editable paths',async()=>{
  const make=points=>({...stroke(points,points.map(()=>1),'#884400',1),sourceType:40});
  const trapezoid={...make([[10,10],[40,10],[50,30],[10,30],[10,10]]),starGeometry:'trapezoid'};
  const edge={...make([[30,50],[40,60],[20,60]]),width:5};
  const doc=documentModel('Corners',[sheet([791,1100],null,[trapezoid,edge])]);
  doc.sourceFormat='starnote';
  const out=await exportFreeNotes(doc);
  const restored=(await importFreeNotes(await unzip(out.bytes),'Corners')).pages[0].annotations;
  assert.deepEqual(out.widthChanges.map(change=>change.object),[1]);
  assert.equal(restored[1].width,5);
  assert.equal(restored.length,2);
  for(const [i,item] of [trapezoid,edge].entries()) {
    const p=restored[i].points;
    assert.equal(p.length,item.points.length*3-4);
    for(const [x,y] of item.points.slice(1,-1)) {
      const k=p.findIndex(([u,v])=>Math.hypot(x-u,y-v)<.001);
      for(const j of [k-1,k+1]) assert.ok(Math.abs(Math.hypot(p[j][0]-x,p[j][1]-y)-.15)<.001);
    }
  }
});

test('FreeNotes native tape compensates for displayed width without changing the centreline',async()=>{
  const tape={...stroke([[50,60],[70,60],[90,60]],[3,10,21],'#90dedd',1),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const doc=documentModel('Tape widths',[sheet([791,1100],null,[tape])]);
  doc.sourceFormat='starnote';
  const out=await exportFreeNotes(doc,{nativeTape:true});
  const [ink]=(await importFreeNotes(await unzip(out.bytes),'Tape widths')).pages[0].annotations;
  assert.equal(ink.brush,'tape');
  assert.deepEqual(ink.points,tape.points);
  assert.deepEqual(ink.widthFactors.map(v=>Math.round(v*ink.width*10)/10),[3,7,12.5]);
  assert.equal(tape.width,21);
});

test('FreeNotes PDF fallback retains paint order with earlier conflicting ink',async()=>{
  const lower={...stroke([[20,50],[100,50]],[3,3],'#aa0000',1),sourceId:'lower'};
  const shape={kind:'shape',shapeType:'rectangle',points:[[40,40],[80,40],[80,70],[40,70]],closed:true,
    rect:[40,40,80,70],width:1,color:'#000000',opacity:1,fill:'#334455',fillOpacity:1,sourceId:'rectangle'};
  const upper={...stroke([[30,60],[90,60]],[3,3],'#0033aa',1),sourceId:'upper'};
  const out=await exportFreeNotes(documentModel('Stacking',[sheet([320,480],null,[lower,shape,upper]),sheet([320,480],null,[lower])]),{vectorShapes:true});
  assert.equal(out.flattenedObjects,2);
  assert.deepEqual(out.objectEncoding.map(row=>[row.page,row.sourceObjectId,row.method]),[
    [1,'lower','pdf-background'],[1,'rectangle','pdf-background'],[1,'upper','native-layer'],[2,'lower','native-layer'],
  ]);
  const restored=await importFreeNotes(await unzip(out.bytes),'Stacking');
  assert.deepEqual(restored.pages.map(page=>page.annotations.map(o=>o.color)),[[upper.color],[lower.color]]);
  const paper=restored.pages[0].paper;
  const contents=paper.pdf.getPage(paper.index).node.Contents();
  const paint=contents.asArray().map(ref=>new TextDecoder().decode(decodePDFRawStream(paper.pdf.context.lookup(ref)).decode())).join('\n');
  const ink=paint.search(/0\.666666\d* 0 0 (?:rg|RG)/);
  const fill=paint.search(/0\.2 0\.266666\d* 0\.333333\d* rg/);
  assert.ok(ink>=0 && fill>ink,paint);
});

test('FreeNotes PDF fallback preserves dash arrays and phase on shapes and ink',async()=>{
  const shape={kind:'shape',points:[[20,30],[80,30],[80,60],[20,60]],closed:true,
    width:2,color:'#101010',opacity:1,fillOpacity:0,line:'dashed',dashPattern:[7,2],dashPhase:3};
  const dotted={...stroke([[20,90],[90,90]],[2,2],'#202020',1),line:'dotted',dashPattern:[0,9]};
  const out=await exportFreeNotes(documentModel('Dash',[sheet([320,480],null,[shape,dotted])]),{vectorShapes:true});
  assert.equal(out.flattenedObjects,2);
  const restored=await importFreeNotes(await unzip(out.bytes),'Dash');
  const {pdf,index}=restored.pages[0].paper;
  const contents=pdf.getPage(index).node.Contents();
  const paint=contents.asArray().map(ref=>new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join(' ');
  assert.ok(paint.includes('[7 2] 3 d'),paint);
  assert.ok(paint.includes('[0 9] 0 d'),paint);
});

test('FreeNotes embeds pressure-shaped dash outlines with interpolated cap widths',async()=>{
  const ink={...stroke([[20,90],[40,90],[60,90]],[2,6,10],'#202020',1),
    line:'dashed',dashPattern:[10,10],dashPhase:4};
  const out=await exportFreeNotes(documentModel('Pressure dash',[sheet([320,480],null,[ink])]));
  assert.equal(out.flattenedObjects,1);
  const restored=await importFreeNotes(await unzip(out.bytes),'Pressure dash');
  assert.equal(restored.pages[0].annotations.length,0);
  const {pdf,index}=restored.pages[0].paper;
  const paint=pdf.getPage(index).node.Contents().asArray().map(ref=>
    new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join(' ');
  // Caps at x=26 and x=36 border the first gap. Pressure interpolates
  // their radii to 1.6 and 2.6 from the adjacent source samples.
  assert.match(paint,/27\.6 390 m/);
  assert.match(paint,/38\.6 390 m/);
  assert.doesNotMatch(paint,/\[10 10\] 4 d/);
});

test('FreeNotes native grid round trip retains dash phase, pressure and zero-length marks',async()=>{
  const pressure={...stroke([[20,90],[40,90],[60,90]],[2,6,10],'#202020',1),
    line:'dashed',dashPattern:[10,10],dashPhase:4,sourceId:'pressure-dash'};
  const dots={...stroke([[20,120],[39,120]],[2,2],'#123456',1),line:'dotted',dashPattern:[0,9]};
  const page={...sheet([612,803.25],null,[pressure,dots]),paperTemplate:'notability-legacy-grid'};
  const out=await exportFreeNotes(documentModel('Dash QA',[page]));
  const model=await importFreeNotes(await unzip(out.bytes),'Dash QA');
  const ink=model.pages[0].annotations;
  assert.equal(out.flattenedObjects,0);
  const runs=ink.filter(item=>item.color===pressure.color);
  assert.deepEqual(runs.map(({points})=>[points[0][0],points.at(-1)[0]]),[[20,26],[36,46],[56,60]]);
  const changes=out.widthChanges.filter(change=>change.sourceObjectId==='pressure-dash');
  assert.deepEqual(changes.map(change=>change.targetObjectId),runs.map(run=>run.targetObjectId));
  assert.deepEqual(changes.map(change=>change.before.map(width=>+width.toFixed(4))),
    [[2,3.2],[5.2,6,7.2],[9.2,10]]);
  for (const [i,run] of runs.entries()) {
    assert.equal(changes[i].after.length,run.widthFactors.length);
    assert.ok(changes[i].after.every((width,j)=>Math.abs(width-run.width*run.widthFactors[j])<1e-6));
  }
  // The native grid width compensation doubles the source width plus a two-unit offset for broad strokes.
  assert.ok(Math.abs(runs[1].widthFactors[0]*runs[1].width-4.6)<1e-6);
  assert.deepEqual(ink.filter(item=>item.color===dots.color).map(({points})=>points[0][0]),[20,29,38]);
});

test('Goodnotes page keys override storage order and Cocoa boxes keep stroke separate from fill',async()=>{
  const {field:f,packet,records,floats}=await import('../src/wire.js');
  const {concat}=await import('../src/archive.js');
  const files=await unzip((await exportGoodNotes(documentModel('order',[sheet([300,400]),sheet([310,400])]))).bytes);
  const rows=records(files.get('index.notes.pb'));
  files.set('index.notes.pb',concat(rows.reverse().map(packet)));
  const box=concat([f(1,floats(10,20)),f(2,floats(180,100))]);
  const rtf='{\\rtf1\\cocoartf2822\\sl-924\\fs36 A\\\n\\fs48 B\\\n}';
  files.set(new Wire(rows[1]).text(2),concat([packet(f(1,'box')),packet(f(8,concat([
    f(2,box),f(6,rtf),f(7,floats(0,0.46,0,1)),f(8,1),f(9,floats(1,1,1,0))
  ])))]));
  const model=await importGoodNotes(files,'order');
  assert.deepEqual(model.pages.map(p=>p.size[0]),[300,310]);
  const [border,boxText]=model.pages[0].annotations;
  assert.equal(border.fillOpacity,0);
  assert.equal(border.color,'#007500');
  assert.equal(boxText.backgroundColor,undefined);
  const out=await exportFreeNotes(model);
  const [line,caption]=(await importFreeNotes(await unzip(out.bytes),'order')).pages[0].annotations;
  assert.deepEqual(line.points.map(p=>p.map(Math.round)),border.points);
  assert.equal(caption.text,'A\nB');
  assert.ok(Math.abs(caption.fontSize-18)<.001);
  assert.ok(Math.abs(caption.runs[0].fontSize-24)<.001);
  assert.ok(Math.abs(caption.lineHeight-46.2)<.001);
  assert.equal(caption.backgroundColor,undefined);
});

test('FreeNotes uses Apple fixed line height keys and gives the final line room without reducing font size',async()=>{
  const text={kind:'text',text:'首行\n\n末行',fontSize:18,lineHeight:46,rect:[30,50,350,110]};
  const model=documentModel('layout',[sheet([1582,2000],null,[text])]);
  model.sourceFormat='goodnotes';
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const layer=[...files].find(([k])=>k.includes('/FNPages/')&&k.endsWith('.dat'))[1];
  const box=new Wire(new Wire(layer).data(4)).sub(2).sub(1);
  const o=readPlist(box.sub(6).data(3)).$objects;
  assert.equal(o[10].NSMinLineHeight,23);
  assert.equal(o[10].NSMaxLineHeight,23);
  assert.equal(o[o[10].lineHeight.index],23);
  assert.equal(o[11].NSSize,9);
  assert.ok(Math.abs(box.sub(4).sub(1).num(2)-25)<1e-8);
  assert.ok(box.sub(4).sub(2).num(2)>69);
});

test('Goodnotes narrow CJK text reserves wrapped lines without reducing the font',async()=>{
  const source={kind:'text',text:'甲乙丙丁戊己',fontSize:18,lineHeight:32,rect:[20,50,57,82]};
  const model=documentModel('wrap',[sheet([791,1000],null,[source])]);
  model.sourceFormat='goodnotes';
  const out=await exportFreeNotes(model);
  const [box]=(await importFreeNotes(await unzip(out.bytes),'wrap')).pages[0].annotations;
  assert.equal(box.text,source.text);
  assert.equal(box.fontSize,18);
  assert.deepEqual(box.rect.slice(0,2),source.rect.slice(0,2));
  assert.equal(box.rect[2]-box.rect[0],44);
  assert.ok(box.rect[3]-box.rect[1]>=3*32 && box.rect[3]-box.rect[1]<3*46);
});

test('Goodnotes top edge and near-fit last character retain size and alignment',async()=>{
  const items=['left','center','right'].map((align,i)=>({kind:'text',text:'首尾',fontSize:18,lineHeight:46,positionedLine:true,align,rect:[50+100*i,0,85+100*i,46]}));
  const model=documentModel('edge',[sheet([791,1000],null,items)]);
  model.sourceFormat='goodnotes';
  const out=await exportFreeNotes(model);
  const {pages}=await importFreeNotes(await unzip(out.bytes),'edge');
  for(const [i,a] of pages[0].annotations.entries()){
    const [x,y,r]=a.rect;
    assert.ok(y>=0 && r-x>=44);
    assert.ok(a.rect[3]-y<60);
    assert.equal(x+i/2*(r-x),50+100*i+i/2*35);
    assert.equal(a.fontSize,18);
  }
});

test('Goodnotes intentional two-line narrow label fits two glyphs plus inset but not three',async()=>{
  const source={kind:'text',text:'甲乙丙',fontSize:18,lineHeight:46,rect:[20,50,57,145]};
  const model=documentModel('wrap',[sheet([791,1000],null,[source])]);
  model.sourceFormat='goodnotes';
  const out=await exportFreeNotes(model);
  const [box]=(await importFreeNotes(await unzip(out.bytes),'wrap')).pages[0].annotations;
  assert.ok(box.rect.slice(0,2).every((x,i)=>Math.abs(x-source.rect[i])<1e-8));
  const width=box.rect[2]-box.rect[0];
  assert.ok(width>=44 && width<54);
});

test('FreeNotes stores each scaled paragraph height separately for mixed Goodnotes labels',async()=>{
  const items=[[18,32],[18,46],[34,30],[18,32]].map(([fontSize,lineHeight],i)=>({
    kind:'text',text:'第一行\n末行',fontSize,lineHeight,rect:[20,200*i,350,200*i+100]
  }));
  const model=documentModel('mixed',[sheet([1582,2000],null,items)]);
  model.sourceFormat='goodnotes';
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const layer=[...files].find(([k])=>k.includes('/FNPages/')&&k.endsWith('.dat'))[1];
  const metrics=new Wire(layer).all(4).map(data=>{
    const o=readPlist(new Wire(data).sub(2).sub(1).sub(6).data(3)).$objects;
    return [o[11].NSSize,o[o[10].lineHeight.index],o[10].NSMinLineHeight,o[10].NSMaxLineHeight];
  });
  assert.deepEqual(metrics,items.map(({fontSize,lineHeight})=>[fontSize/2,lineHeight/2,lineHeight/2,lineHeight/2]));
});

test('Goodnotes mixed Latin and Chinese retain separate font faces in FreeNotes',async()=>{
  const {readRtf}=await import('../src/objects.js');
  const raw=String.raw`{\rtf1\ansi\cocoartf2822{\fonttbl\f0 Helvetica;\f1 PingFangSC-Regular;}\f0\fs36 (1)\f1\u30002?}`;
  const source=readRtf(new TextEncoder().encode(raw));
  const model=documentModel('fonts',[sheet([1582,2000],null,[{...source,rect:[20,60,200,120]}])]);
  model.sourceFormat='goodnotes';
  const [box]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'fonts')).pages[0].annotations;
  assert.equal(box.text,'(1)甲');
  assert.equal(box.fontKey,'Helvetica');
  assert.equal(box.fontSize,18);
  assert.equal(box.runs[0].start,3);
  assert.equal(box.runs[0].fontKey,'PingFangSC-Regular');
});

test('Goodnotes near-zero transform permits last-glyph padding without removing rotation',async()=>{
  const items=[-0.000003,15].map((rotation,i)=>({kind:'text',text:'一二三四五六（七八）',
    fontSize:18,lineHeight:46.2,rotation,rect:[68,108+100*i,250,155+100*i]}));
  const model=documentModel('angles',[sheet([1091,1543],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'angles');
  for(const [i,box] of pages[0].annotations.entries()){
    assert.ok(Math.abs(box.rotation-items[i].rotation)<1e-8);
    assert.ok(Math.abs(box.fontSize-18)<1e-5);
    const width=box.rect[2]-box.rect[0];
    assert.ok(i===0 ? width>=190 && width<192 : Math.abs(width-182)<1e-5);
  }
});

test('Goodnotes single heading uses its available row for ascenders and keeps font size',async()=>{
  const heading={kind:'text',text:'标题',fontSize:34,lineHeight:30,positionedLine:true,rect:[50,0,900,40.8]};
  const model=documentModel('heading',[sheet([1091,1543],null,[heading])]);
  model.sourceFormat='goodnotes';
  const [box]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'heading')).pages[0].annotations;
  assert.ok(Math.abs(box.lineHeight-40.8)<1e-5);
  assert.ok(Math.abs(box.fontSize-34)<1e-5);
  assert.equal(box.rect[1],0);
  assert.equal(heading.lineHeight,30);
});

test('Goodnotes multiline selection reserves descent only at the end and on fallback rows',async()=>{
  const items=['甲乙丙丁','①②③④'].map((chars,i)=>({kind:'text',text:[...chars].join('\n'),
    fontSize:18,lineHeight:46,rect:[50,i*300,500,i*300+186]}));
  const model=documentModel('rows',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'rows');
  const [plain,circled]=pages[0].annotations.map(a=>a.rect[3]-a.rect[1]);
  assert.ok(plain>=184 && plain<194);
  assert.ok(circled>204 && circled<214);
});

test('Goodnotes adjacent single rows avoid overlap and retain space for fallback symbols',async()=>{
  const items=['中文','英文 ABC','图形△','①序号'].map((text,i)=>({kind:'text',text,
    positionedLine:true,fontSize:18,lineHeight:46,rect:[50,100+i*46,500,146+i*46]}));
  const model=documentModel('adjacent',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'adjacent');
  const boxes=pages[0].annotations;
  assert.equal(boxes[0].rect[3],boxes[1].rect[1]);
  assert.equal(boxes[1].rect[3],boxes[2].rect[1]);
  for(const a of boxes.slice(2)) assert.ok(a.rect[3]-a.rect[1]>52);
  assert.ok(boxes.every(a=>a.fontSize===18 && a.lineHeight===46));
});

test('Goodnotes flow selection stops before a floating column only with enough room',async()=>{
  const flow={kind:'text',text:'左栏',fontSize:18,lineHeight:46,positionedLine:true,rect:[50,100,740,146]};
  const items=[flow,{...flow,text:'较长的文字需要保留原来的排版宽度',rect:[50,146,740,192]},
    {...flow,align:'center',rect:[50,192,740,238]},
    {kind:'text',text:'右栏',fontSize:18,lineHeight:46,rect:[280,70,700,285]}];
  const model=documentModel('columns',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'columns');
  const [short,long,center,right]=pages[0].annotations;
  assert.equal(short.rect[0],50);
  assert.ok(short.rect[2]+10<=right.rect[0]);
  assert.equal(long.rect[2],740);
  assert.equal(center.rect[2],740);
  assert.equal(flow.rect[2],740);
  assert.deepEqual(pages[0].annotations.map(a=>a.text),items.map(a=>a.text));
});

test('Goodnotes heading and following body line have separate click targets without shifting the baseline',async()=>{
  const row={kind:'text',positionedLine:true,lineHeight:46.1,fontSize:18};
  const items=[{...row,fontSize:34,text:'第一节',rect:[50,72,1041,118.1]},
    {...row,text:'正文',rect:[50,118.1,1041,164.2]},
    {...row,text:'下一行',rect:[50,164.2,1041,210.3]}];
  const model=documentModel('heading',[sheet([1091,1543],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'heading');
  const [heading,body,next]=pages[0].annotations;
  assert.ok(heading.rect[3]<=body.rect[1]+.001);
  assert.ok(Math.abs(body.rect[3]-next.rect[1])<.001);
  assert.ok(Math.abs(body.rect[1]+body.lineHeight-143.3)<.001);
  assert.ok(Math.abs(body.fontSize-18)<.001);
  assert.equal(items[1].lineHeight,46.1);
});

test('Goodnotes near-fit label borrows at most half a glyph from free space before an adjacent column',async()=>{
  const label={kind:'text',text:'左右两栏',fontSize:18,lineHeight:46,rect:[80,50,148,99]};
  const neighbor={...label,text:'正文',rect:[149,50,450,99]};
  const blocker={...neighbor,rect:[10,50,70,99]};
  const model=documentModel('labels',[sheet([791,960],null,[label,neighbor]),
    sheet([791,960],null,[label,neighbor,blocker]),sheet([791,960],null,[label])]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'labels');
  const [first,blocked,alone]=pages.map(p=>p.annotations[0]);
  assert.equal(first.rect[0],77);
  assert.equal(first.rect[2]-first.rect[0],80);
  assert.equal(first.fontSize,18);
  assert.equal(first.text,label.text);
  assert.equal(blocked.rect[0],80);
  assert.equal(alone.rect[0],80);
  assert.equal(label.rect[0],80);
});

test('PingFang label padding follows Latin glyph widths and preserves the neighbouring right edge',async()=>{
  const base={kind:'text',fontKey:'PingFangSC-Regular',fontSize:18,lineHeight:46};
  const items=[{...base,text:'中(x)',rect:[30,50,80,99]},
    {...base,text:'正文',rect:[81,50,700,99]},
    {...base,text:'中(W)',rect:[30,150,80,199]}];
  const model=documentModel('edges',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'edges');
  const [label,body,wide]=pages[0].annotations;
  assert.equal(label.rect[2],80);
  assert.equal(body.rect[0],85);
  assert.equal(body.rect[2],700);
  assert.ok(wide.rect[2]>84);
  assert.ok([label,body,wide].every(a=>a.fontSize===18));
});

test('Explicit Apple emoji runs do not add a fallback descent for every row',async()=>{
  const text={kind:'text',fontSize:18,lineHeight:46,fontKey:'AppleColorEmoji',text:'🔴\n🟦\n🔴',rect:[40,50,300,190]};
  const model=documentModel('emoji',[sheet([791,960],null,[text])]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'emoji');
  const [box]=pages[0].annotations;
  assert.equal(box.text,text.text);
  assert.ok(box.rect[3]-box.rect[1]>=138 && box.rect[3]-box.rect[1]<150);
});

test('Uniform multiline captions preserve measured pitch without extending into the next row',async()=>{
  const list={kind:'text',text:'• Study 学习\n• Plan 计划\n• Life 生活',fontKey:'Helvetica Neue',fontSize:24,
    rect:[100,0,285,87],goodnotesFloatingText:true,wrappingWidth:600,minFreeNotesHeight:112};
  const next={...list,text:'正文',rect:[100,106,148,135],minFreeNotesHeight:29};
  const model=documentModel('rows',[sheet([791,960],null,[list,next])]);
  model.sourceFormat='goodnotes';
  const [a,b]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'rows')).pages[0].annotations;
  assert.equal(a.lineHeight,29);
  assert.equal(a.fontSize,24);
  assert.equal(a.text,list.text);
  assert.ok(a.rect[3]-a.rect[1]>=87 && a.rect[3]<=b.rect[1]);
});

test('An oversized Goodnotes multiline title stays above the next caption',async()=>{
  const title={kind:'text',text:'Notebook\n笔记',fontKey:'Georgia',fontSize:56,
    rect:[100,0,410,126],wrappingWidth:1400,minFreeNotesHeight:172,goodnotesFloatingText:true};
  const next={kind:'text',text:'正文',rect:[100,165,150,194],fontSize:24,goodnotesFloatingText:true,wrappingWidth:600};
  const model=documentModel('title',[sheet([791,960],null,[title,next])]);
  model.sourceFormat='goodnotes';
  const [a,b]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'title')).pages[0].annotations;
  assert.equal(a.text,title.text);
  assert.equal(a.fontSize,56);
  assert.equal(a.lineHeight,63);
  assert.equal(a.rect[1],8);
  assert.ok(a.rect[2]>=410 && a.rect[2]<600);
  assert.ok(a.rect[3]-a.rect[1]>=159 && a.rect[3]<=b.rect[1]);
});

test('Georgia bold Latin heading above Han text keeps first baseline and original size',async()=>{
  const title={kind:'text',text:'Notebook\n笔记',fontKey:'Georgia',fontSize:56,bold:true,
    rect:[100,0,410,126],wrappingWidth:1400,minFreeNotesHeight:172,goodnotesFloatingText:true};
  const model=documentModel('mixed title',[sheet([791,960],null,[title,{...title,lineHeight:63,rect:[100,200,410,326]}])]);
  model.sourceFormat='goodnotes';
  const [a,b]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'mixed title')).pages[0].annotations;
  assert.equal(a.lineHeight,70);
  assert.equal(a.fontSize,56);
  assert.equal(a.text,title.text);
  assert.ok(a.rect[1]>=0 && a.rect[1]<4);
  assert.equal(b.lineHeight,63);
  assert.equal(b.rect[1],208);
});

test('A wrapped paragraph retains fractional space after the final full-width glyph',async()=>{
  const item={kind:'text',text:'字'.repeat(42)+'\n正文',fontSize:13,lineHeight:33,rect:[20,0,522,100]};
  const model=documentModel('wrap',[sheet([791,960],null,[item])]);
  model.sourceFormat='goodnotes';
  const [a]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'wrap')).pages[0].annotations;
  assert.equal(a.text,item.text);
  assert.equal(a.fontSize,13);
  assert.equal(Math.floor((a.rect[2]-a.rect[0]-6)/13),38);
});

test('Goodnotes rotated text keeps its projected corners on the page after padding',async()=>{
  const items=[30,-30,90,0].map((rotation,i)=>({kind:'text',rotation,text:'页边',fontSize:20,
    rect:[[0,0,80,24],[711,936,791,960],[400,0,480,24],[200,936,280,960]][i]}));
  const model=documentModel('corners',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'corners');
  for(const [i,a] of pages[0].annotations.entries()){
    assert.equal(a.fontSize,20);
    assert.ok(Math.abs(a.rotation-items[i].rotation)<1e-6);
    const [l,t,r,b]=a.rect, angle=a.rotation*Math.PI/180;
    for(const x of [l,r]) for(const y of [t,b]){
      const u=x-(l+r)/2,v=y-(t+b)/2;
      const px=(l+r)/2+u*Math.cos(angle)-v*Math.sin(angle);
      const py=(t+b)/2+u*Math.sin(angle)+v*Math.cos(angle);
      assert.ok(px>=-1e-6 && px<=791.000001 && py>=-1e-6 && py<=960.000001);
    }
  }
});

test('Flush edge captions borrow the missing inset without shrinking or leaving the page',async()=>{
  const items=['left','right','center'].map((align,i)=>({kind:'text',align,text:'末字',fontSize:20,
    rect:[i===1?0:751,60*i,i===1?40:791,60*i+24]}));
  const model=documentModel('flush',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'flush');
  for(const [i,a] of pages[0].annotations.entries()){
    assert.equal(a.fontSize,20);
    assert.equal(a.rect[1],60*i);
    assert.equal(a.rect[2]-a.rect[0],48);
    assert.equal(i===1?a.rect[0]:a.rect[2],i===1?0:791);
  }
});

test('Goodnotes family and weight resolve to native Georgia and Futura faces',async()=>{
  const items=[{kind:'text',text:'Notebook',fontKey:'Georgia',bold:true,fontSize:56,rect:[40,10,400,80],
    runs:[{start:4,end:8,italic:true}]},
    {kind:'text',text:'WFH',fontKey:'Futura',bold:true,fontSize:64,align:'center',rect:[310,180,481,266]}];
  const model=documentModel('faces',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'faces');
  const [title,label]=pages[0].annotations;
  assert.equal(title.fontKey,'Georgia-Bold');
  assert.equal(title.fontSize,56);
  assert.equal(title.runs[0].fontKey,'Georgia-BoldItalic');
  assert.equal(label.fontKey,'Futura-Bold');
  assert.equal(label.fontSize,64);
  assert.equal(label.align,'center');
  assert.equal(label.rect[0]+label.rect[2],791);
});

test('Goodnotes measured custom face reserves both insets against the right edge',async()=>{
  const item={kind:'text',text:'末字需要留白',fontKey:'CustomFace',fontSize:32,
    goodnotesFloatingText:true,wrappingWidth:800,rect:[876,297,1084,340]};
  const model=documentModel('custom-edge',[sheet([1091,1543],null,[item])]);
  model.sourceFormat='goodnotes';
  const [box]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'custom-edge')).pages[0].annotations;
  assert.equal(box.text,item.text);
  assert.ok(Math.abs(box.fontSize-32)<1e-6);
  assert.ok(Math.abs(box.rect[2]-1091)<1e-4);
  assert.ok(Math.abs(box.rect[2]-box.rect[0]-208-8*1091/791)<1e-4);
  // Float32 noise in a page-top label must not disable right-edge padding.
  item.rotation=-0.000003;
  item.rect=[876,0,1084,43];
  const [top]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'custom-edge')).pages[0].annotations;
  assert.ok(Math.abs(top.rotation-item.rotation)<1e-8);
  assert.ok(top.rect[1]>=-1e-5 && top.rect[2]<=1091+1e-5);
  assert.ok(Math.abs(top.rect[2]-top.rect[0]-208-8*1091/791)<1e-4);
  assert.ok(Math.abs(top.fontSize-32)<1e-6);
});

test('Goodnotes measured weekday labels ignore the large wrapping limit and keep their anchors',async()=>{
  const items=['left','center','right'].map((align,i)=>({kind:'text',text:'一二三'[i],fontKey:'Helvetica Neue',fontSize:24,
    rect:[600+60*i,100,624+60*i,129],wrappingWidth:600,align}));
  items.push({...items[0],text:'字',rect:[765,200,789,229]});
  const model=documentModel('week',[sheet([791,960],null,items)]);
  model.sourceFormat='goodnotes';
  const {pages}=await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'week');
  const boxes=pages[0].annotations;
  for(const [i,b] of boxes.entries()){
    assert.equal(b.text,items[i].text);
    assert.equal(b.fontSize,24);
    assert.ok(b.rect[2]<=791);
    if(i<3){
      assert.equal(b.rect[2]-b.rect[0],32);
      assert.equal(b.rect[0]+16*i,600+72*i);
      if(i) assert.ok(boxes[i-1].rect[2]+10<b.rect[0]);
    }
  }
});

test('A stale single-row measurement cannot clip a long Goodnotes paragraph',async()=>{
  const item={kind:'text',text:'完整的段落'.repeat(6),fontSize:20,
    rect:[20,0,120,24],wrappingWidth:160};
  const model=documentModel('paragraph',[sheet([791,960],null,[item])]);
  model.sourceFormat='goodnotes';
  const [box]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'paragraph')).pages[0].annotations;
  assert.equal(box.text,item.text);
  assert.equal(box.fontSize,20);
  assert.equal(box.rect[1],0);
  assert.ok(box.rect[3]>=4*28);
});

test('Automatic leading leaves room for mixed Helvetica and CJK punctuation',async()=>{
  const item={kind:'text',text:'Italic 斜体｜示例',fontKey:'Helvetica Neue',italic:true,fontSize:24,
    rect:[105,315,300,344],wrappingWidth:600};
  const model=documentModel('leading',[sheet([791,960],null,[item])]);
  model.sourceFormat='goodnotes';
  const [box]=(await importFreeNotes(await unzip((await exportFreeNotes(model)).bytes),'leading')).pages[0].annotations;
  assert.equal(box.fontSize,24);
  assert.equal(box.rect[1],315);
  assert.ok(box.rect[3]-315>=40 && box.rect[3]-315<48);
});

test('FreeNotes preserves StarNote underlays and translucent pen without substituting highlighter',async()=>{
  const line=(y,opacity,blend=false)=>stroke([[20,y],[70,y]],[3,3],'#cc7700',opacity,blend);
  const pen=line(20,1);
  const underlay={...line(20,.5,true),highlighter:true,behindContent:true};
  const transparentPen=line(45,.5);
  const topHighlight={...line(80,.5,true),highlighter:true};
  const model=documentModel('StarNote layers',[sheet([791,900],null,[pen,underlay,transparentPen,topHighlight])]);
  model.sourceFormat='starnote';
  const output=await exportFreeNotes(model);
  const methods=new Map(output.objectEncoding.map(row=>[row.modelObject,row.method]));
  assert.deepEqual([1,2,3,4].map(i=>methods.get(i)),['native-layer','pdf-background','pdf-background','native-layer']);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  const [page]=reopened.pages;
  assert.equal(page.annotations.length,2);
  assert.deepEqual(page.annotations[0].points,pen.points);
  assert.equal(page.annotations[1].blend,true);
  const {pdf,index}=page.paper;
  const gs=pdf.getPage(index).node.Resources().lookup(PDFName.of('ExtGState'));
  const modes=gs.entries().map(([,state])=>String(pdf.context.lookup(state).get(PDFName.of('BM'))));
  assert.deepEqual(modes,['/Multiply','undefined']);
});

test('FreeNotes keeps zero-width pressure tips while calibrating StarNote pen samples',async()=>{
  const ink={...stroke([[10,20],[20,20],[30,20],[40,20]],[0,.5,1,3],'#123456',1),width:3,widthFactors:[0,1/6,1/3,1]};
  const source=documentModel('Pressure tips',[sheet([610,900],null,[ink])]);
  source.sourceFormat='starnote';
  const output=await exportFreeNotes(source);
  const restored=await importFreeNotes(await unzip(output.bytes),'Pressure tips');
  assert.equal(restored.pages[0].annotations.length,1);
  const [actual]=restored.pages[0].annotations;
  assert.equal(actual.points[0][0],ink.points[0][0]);
  assert.equal(actual.points.at(-1)[0],ink.points.at(-1)[0]);
  const widths=actual.widthFactors.map(factor=>actual.width*factor);
  assert.equal(widths[0],0);
  assert.ok(Math.max(...widths)>2);
  assert.deepEqual(output.widthChanges[0].before,[0,.5,1,3]);
  assert.deepEqual(widths.map(n=>n.toFixed(8)),output.widthChanges[0].after.map(n=>n.toFixed(8)));
  assert.equal(output.widthChanges[0].after[0],0);
  assert.ok(output.widthChanges[0].after[1]>0);
  assert.ok(output.widthChanges[0].after[2]>1.4);
  assert.ok(output.widthChanges[0].after[3]>2.9);
});

import {importHiNote} from '../src/hinote.js';
import {exportHiNote} from '../src/hinote-export.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {english} from '../src/language.js';
import {PDFDocument,PDFName,PDFString,PDFHexString,degrees,decodePDFRawStream,rgb} from '../src/vendor/pdf-lib.mjs';
import {auditObjectTraceCoverage,convert,formats,targets,sourceKind,outputName,zipDownloads,verifyExportReadback} from '../src/converter.js';
import {directionStatus,supportMatrix,roundTripMatrix,directionReadbackEvidence} from '../src/formats.js';
import {concat,unzip,zipStore} from '../src/archive.js';
import {isBlankPdfContent,makePdf,readPdf,pageSize,samePdfPage,readPdfDocumentAttachments} from '../src/pdf.js';
import {displayPaths,documentModel,freeNotesInkIndexPath,sheet,stroke} from '../src/model.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {PlistReal, readPlist, writePlist, UID} from '../src/plist.js';
import {field,packet,pairs,real,records,Wire} from '../src/wire.js';
import {gzipSync,gunzipSync,inflateSync} from 'node:zlib';
import {exportMarginNote,importMarginNote} from '../src/marginnote.js';
import {importStarNote} from '../src/starnote.js';
import {exportStarNote} from '../src/starnote-export.js';
const readers={marginpkg:importMarginNote,hinote:importHiNote,freenotes:importFreeNotes,goodnotes:importGoodNotes,note:importNotability,starnote:importStarNote};

test('conversion direction status stays explicit until a target app is tested',()=>{
  assert.deepEqual(directionStatus('goodnotes','note'),{
    code:'implemented-unverified',label:'已实现，未完成实际软件验证',visualOnly:false,
  });
  assert.deepEqual(directionStatus('starnote','goodnotes'),{
    code:'experimental-unverified',label:'实验性实现，未完成实际软件验证',visualOnly:false,
  });
  assert.deepEqual(directionStatus('goodnotes','pdf'),{
    code:'implemented-unverified',label:'已实现，未完成实际软件验证',visualOnly:true,
  });
  assert.equal(directionStatus('goodnotes','goodnotes'),null);
  assert.equal(directionStatus('unknown','note'),null);
  assert.equal(directionStatus('note','unknown'),null);
  assert.equal(directionStatus('goodnotes','onenote'),null);
  assert.equal(directionStatus('goodnotes','onenote',{experimentalOneNote:true})?.code,'experimental-unverified');
  assert.equal(supportMatrix.length,42);
  assert.equal(roundTripMatrix.length,7);
  assert.ok(roundTripMatrix.every(item=>item.source===item.target && item.label.includes('未完成实际软件验证')));
  const evidence=[...supportMatrix,...roundTripMatrix].map(({source,target})=>directionReadbackEvidence(source,target));
  assert.equal(evidence.filter(status=>status==='sample-readback-passed').length,30);
  assert.equal(evidence.filter(status=>status==='sample-companion-pdf-passed').length,12);
  assert.equal(evidence.filter(status=>status==='sample-annotated-pdf-passed').length,7);
  assert.equal(directionReadbackEvidence('onenote','note'),null);
  assert.equal(new Set(supportMatrix.map(item=>item.source+'>'+item.target)).size,42);
  assert.ok(supportMatrix.every(item=>item.code && item.label && item.target!==item.source));
});

test('object trace coverage reports missing, duplicate, unexpected and invalid model mappings',()=>{
  const model=documentModel('Trace audit',[sheet([200,300],null,[
    {...stroke([[10,20],[30,40]],[2,2],'#123456',1),sourceId:'first'},
    {...stroke([[40,20],[60,40]],[2,2],'#654321',1),sourceId:'second'},
  ])]);
  const trace=(modelObject,sourceObjectId)=>({page:1,sourcePage:1,modelObject,sourceObjectId,modelKind:'stroke',targetObjects:[]});
  const complete=auditObjectTraceCoverage(model,[trace(1,'first'),trace(2,'second')]);
  assert.deepEqual(complete,{status:'complete',expectedModelObjects:2,tracedModelObjects:2,missing:[],duplicates:[],unexpected:[],invalid:[],identityMismatches:[]});
  const absent=auditObjectTraceCoverage(model,null);
  assert.equal(absent.status,'incomplete');
  assert.equal(absent.expectedModelObjects,2);
  assert.equal(absent.missing.length,2);
  const empty=auditObjectTraceCoverage(documentModel('Empty',[sheet([200,300])]),null);
  assert.equal(empty.status,'complete');
  assert.equal(empty.expectedModelObjects,0);
  const repeated=documentModel('Repeated page',[sheet([200,300],null,[
    {...stroke([[10,20],[30,40]],[2,2],'#123456',1),sourceId:'repeated-stroke'},
  ])]);
  repeated.pages.push(sheet([200,300],null,[repeated.pages[0].annotations[0]]));
  repeated.pageOrder=[1,1,2];
  const repeatedAudit=auditObjectTraceCoverage(repeated,[
    {...trace(1,'repeated-stroke'),page:1,sourcePage:1},
    {...trace(1,'repeated-stroke'),page:2,sourcePage:1},
    {...trace(1,'repeated-stroke'),page:3,sourcePage:2},
  ]);
  assert.equal(repeatedAudit.status,'complete');
  assert.equal(repeatedAudit.expectedModelObjects,3);
  assert.equal(repeatedAudit.tracedModelObjects,3);
  const incomplete=auditObjectTraceCoverage(model,[trace(1,'wrong-id'),trace(1,'first'),trace(3,'orphan'),
    {page:1,sourcePage:1,modelObject:null}]);
  assert.equal(incomplete.status,'incomplete');
  assert.equal(incomplete.tracedModelObjects,1);
  assert.deepEqual(incomplete.missing.map(item=>item.sourceObjectId),['second']);
  assert.deepEqual(incomplete.duplicates.map(item=>[item.sourceObjectId,item.traces]),[['first',2]]);
  assert.deepEqual(incomplete.identityMismatches.map(item=>[item.sourceObjectId,item.actualSourceObjectId]),[['first','wrong-id']]);
  assert.equal(incomplete.unexpected[0].sourceObjectId,'orphan');
  assert.equal(incomplete.invalid[0].trace,4);
});

test('Goodnotes refuses ambiguous PDF paper and can use a matching appearance PDF',async()=>{
  const size=[200,300];
  const pen=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const model=documentModel('Ambiguous PDF paper',[sheet(size,null,[pen])]);
  const files=await unzip((await exportGoodNotes(model)).bytes);
  const resource=[...files.keys()].find(name=>name.startsWith('attachments/'));
  const attachment=await PDFDocument.create();
  attachment.addPage(size).drawText('Wrong page',{x:20,y:50});
  attachment.addPage(size).drawText('Intended page',{x:20,y:50});
  const replacement=await PDFDocument.create();
  replacement.addPage(size).drawText('Intended page and ink',{x:20,y:50});
  const replacementBytes=await replacement.save();
  for (const invalid of [await attachment.save(),null]) {
    if(invalid) files.set(resource,invalid);
    else files.delete(resource);
    const source=new File([zipStore([...files])],'paper.goodnotes');
    const reason=invalid ? /多页 PDF 附件缺少已验证的页面映射/ : /缺少组件/;
    await assert.rejects(importGoodNotes(files,'strict'),reason);
    await assert.rejects(convert(source,'pdf'),({report})=>{
      const [issue]=report.failureObjects;
      assert.equal(issue.page,1);
      assert.equal(issue.type,'Goodnotes PDF 底图');
      assert.match(issue.reason,reason);
      return true;
    });
    const result=await convert(source,'note',{appearancePdf:new Blob([replacementBytes])});
    assert.equal(result.report.pdfLayerObjects,1);
    assert.equal(result.report.readbackVerification.status,'passed');
    const reopened=await importNotability(await unzip(result.bytes),'paper');
    assert.equal(reopened.pages[0].annotations.length,0);
    assert.ok(await samePdfPage(reopened.pages[0].paper,await readPdf(replacementBytes),0));
  }
});

test('Goodnotes unknown objects can use a companion PDF across output formats',async()=>{
  const pen=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const tape={...pen,tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const model=documentModel('Goodnotes fallback',[
    sheet([200,300],null,[pen]),sheet([300,200],null,[tape]),sheet([220,300],null,[tape]),
  ]);
  const files=await unzip((await exportGoodNotes(model,{nativeTape:true})).bytes);
  const sourceModel=await importGoodNotes(files,model.name);
  const tapeId=sourceModel.pages[1].annotations[0].sourceId;
  const record=bytes=>Buffer.from(bytes).includes(tapeId);
  const [path,bytes]=[...files].find(([name,bytes])=>name.startsWith('notes/') && record(bytes));
  files.set(path,concat([bytes,packet(field(1,'unknown-gn-object')),packet(field(99,field(1,'future-object')))]));
  const source=new File([zipStore([...files])],'Goodnotes fallback.goodnotes');
  const issue={page:2,type:'Goodnotes 对象 99',sourceObjectId:'unknown-gn-object'};
  const checkIssue=actual=>assert.deepEqual(Object.fromEntries(Object.keys(issue).map(key=>[key,actual[key]])),issue);
  await assert.rejects(convert(source,'freenotes'),({report})=>{
    assert.equal(report.pages,3);
    checkIssue(report.failureObjects[0]);
    assert.equal(report.readbackVerification,'not-run');
    return true;
  });
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([200,300]);
  const affected=pdf.addPage([300,200]);
  const secondTape=pdf.addPage([220,300]);
  const payload=Uint8Array.of(9,8,7);
  const stream=pdf.context.register(pdf.context.flateStream(payload,{Type:'EmbeddedFile'}));
  const spec=pdf.context.register(pdf.context.obj({Type:'Filespec',F:PDFString.of('source.txt'),EF:{F:stream}}));
  const attachment=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'FileAttachment',FS:spec,Rect:[12,34,48,70]}));
  affected.node.addAnnot(attachment);
  await assert.rejects(convert(source,'freenotes',{appearancePdf:new Blob([await pdf.save()])}),/没有绘制内容/);
  const emptyAppearance=pdf.context.register(pdf.context.flateStream('q 1 0 0 rg Q',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,65,13],Resources:{},
  }));
  affected.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Ink',Rect:[25,40,90,53],AP:{N:emptyAppearance},
  })));
  await assert.rejects(convert(source,'freenotes',{appearancePdf:new Blob([await pdf.save()])}),({report})=>{
    checkIssue(report.failureObjects[0]);
    assert.equal(report.failureObjects.at(-1).page,2);
    assert.match(report.failureObjects.at(-1).reason,/没有绘制内容/);
    return true;
  });
  affected.node.set(PDFName.of('Annots'),pdf.context.obj([attachment]));
  affected.drawRectangle({x:25,y:40,width:65,height:13});
  affected.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[25,40,90,53],Dest:[first.ref,'Fit'],
  })));
  secondTape.drawRectangle({x:25,y:40,width:65,height:13});
  await pdf.attach(payload,'companion.txt',{mimeType:'text/plain'});
  const appearancePdf=new Blob([await pdf.save()]);
  for(const target of targets('goodnotes')) {
    const {bytes,report}=await convert(source,target,{appearancePdf});
    checkIssue(report.appearancePages[0].objects[0]);
    assert.equal(report.unidentifiedObjects,1,target);
    assert.equal(report.appearancePages[0].flattenedObjects,2,target);
    assert.equal(report.modelObjects.total,3,target);
    assert.equal(report.objectTraceCoverage.status,'complete',target);
    assert.equal(report.objectTraceCoverage.tracedModelObjects,3,target);
    assert.deepEqual(report.objectEncoding.filter(({page})=>page===2).map(({method,sourceObjectId})=>
      [method,sourceObjectId]),[['pdf-background',tapeId]],target);
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.deepEqual(report.appearancePages.map(row=>row.page),[2,3],target);
    if(target==='starnote') {
      assert.equal(report.pdfBackgroundObjects,3);
      assert.equal(report.omittedLinks,0);
    }
    const model=target==='pdf' ? null : await readers[target](await unzip(bytes),'Goodnotes fallback');
    const paper=model?.pages[1].paper;
    const page=paper ? paper.pdf.getPage(paper.index) : (await readPdf(bytes)).getPage(1);
    assert.deepEqual(pageSize(page),[300,200],target);
    const filesOnPage=readPdfDocumentAttachments(page.doc,{pageAnnotations:true})
      .filter(file=>file.page===(paper?.index??1)+1);
    assert.equal(filesOnPage.length,1,target);
    assert.equal(filesOnPage[0].name,'source.txt',target);
    assert.deepEqual(filesOnPage[0].bytes,payload,target);
    assert.deepEqual(report.readbackVerification.verifiedCompanionPageAttachments,
      [{page:2,companionPage:2,name:'source.txt',size:3,companionRect:[12,130,48,166],
        outputPdfRect:[12,130,48,166],clientOpen:'not-tested'}],target);
    assert.deepEqual(report.readbackVerification.verifiedCompanionDocumentAttachments,
      [{page:2,name:'companion.txt',mimeType:'text/plain',size:3,clientOpen:'not-tested'}],target);
    const backgroundPdfs=new Set(model ? model.pages.flatMap(({paper})=>paper ? [paper.pdf] : []) : [page.doc]);
    const documentFiles=[...backgroundPdfs].flatMap(pdf=>readPdfDocumentAttachments(pdf));
    assert.deepEqual(documentFiles.map(({name,bytes})=>[name,bytes]),[['companion.txt',payload]],target);
    if (target==='pdf') {
      const damaged=await readPdf(bytes);
      const expected=documentModel('Attachment readback',damaged.getPages().map(page=>sheet(pageSize(page))));
      const documentExpectation={page:2,files:documentFiles};
      const check=async()=>verifyExportReadback(await damaged.save(),'pdf',expected.name,expected,
        undefined,undefined,[],[],[],undefined,expected,undefined,undefined,
        [{page:2,sourcePage:2,file:filesOnPage[0],sourceSize:[300,200]}],[],documentExpectation);
      const [annot]=readPdfDocumentAttachments(damaged,{pageAnnotations:true,includeAnnotation:true});
      const names=damaged.catalog.get(PDFName.of('Names'));
      damaged.catalog.delete(PDFName.of('Names'));
      await assert.rejects(check(),error=>error.objectIssue?.type==='配套 PDF 文档附件' &&
        /回读未找到内容一致的附件 companion.txt/.test(error.message));
      damaged.catalog.set(PDFName.of('Names'),names);
      annot.annotation.set(PDFName.of('Rect'),damaged.context.obj([17,34,53,70]));
      const missing=error=>error.objectIssue?.page===2 && /未在对应底图页找到附件/.test(error.message);
      await assert.rejects(check(),error=>{
        assert.match(error.message,/附件位置与预期不一致/);
        assert.deepEqual(error.objectIssue.expectedRect,[12,130,48,166]);
        assert.deepEqual(error.objectIssue.actualRect,[17,130,53,166]);
        return true;
      });
      damaged.getPage(1).node.delete(PDFName.of('Annots'));
      await assert.rejects(check(),missing);
    }
    const content=page.node.Contents().asArray().map(ref=>
      Buffer.from(decodePDFRawStream(page.doc.context.lookup(ref)).decode()).toString()).join(' ');
    assert.match(content,/65 0 l/,target);
    if (target==='starnote') {
      const destination=model.pages[0].paper;
      assert.equal(destination.pdf,paper.pdf);
      const link=page.node.Annots().asArray().map(ref=>paper.pdf.context.lookup(ref))
        .find(annotation=>annotation.get(PDFName.of('Subtype'))===PDFName.of('Link'));
      assert.equal(link.lookup(PDFName.of('Dest')).get(0),destination.pdf.getPage(destination.index).ref);
    }
    if (model && ['freenotes','note','starnote'].includes(target)) {
      assert.equal(model.pages[0].annotations.filter(item=>item.kind==='stroke').length,1,target);
      assert.equal(model.pages[1].annotations.length,0,target);
    }
  }
});

test('FreeNotes source PDF pages remain referenced as full-page fallbacks in Goodnotes readback',async()=>{
  const size=[200,300];
  const sourcePdf=await PDFDocument.create();
  sourcePdf.addPage(size).drawText('Source paper',{x:20,y:240});
  sourcePdf.addPage(size).drawRectangle({x:35,y:90,width:80,height:24,opacity:.35});
  const sourceBytes=await sourcePdf.save();
  const pen=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const source=await exportFreeNotes(documentModel('PDF fallback readback',[sheet(size,null,[pen]),sheet(size,null,[pen])]));
  const converted=await convert(new File([source.bytes],'PDF fallback readback.freenotes'),'goodnotes',{
    appearancePdf:new Blob([sourceBytes]),preserveAllPdfPages:true});
  assert.deepEqual(converted.report.appearancePages.map(page=>page.page),[1,2]);
  assert.deepEqual(converted.report.readbackVerification.packagedPdfVerifiedPages,[1,2]);
  const reopened=await importGoodNotes(await unzip(converted.bytes),'PDF fallback readback');
  assert.ok(reopened.pages.every(page=>page.paper?.pdf && page.annotations.length===0));
  const rebuilt=await makePdf(reopened);
  const actual=await readPdf(rebuilt), expected=await readPdf(sourceBytes);
  assert.equal(actual.getPageCount(),2);
  for(let page=0;page<2;page++) {
    assert.deepEqual(pageSize(actual.getPage(page)),pageSize(expected.getPage(page)));
    assert.equal(await isBlankPdfContent(actual.getPage(page)),await isBlankPdfContent(expected.getPage(page)));
  }
});

test('companion ink is drawn once while ink on untouched PDF paper can be removed after readback',{
  skip:typeof OffscreenCanvas==='undefined',
},async()=>{
  const {unchangedCompanionPages}=await import('../src/margin-paper-match.js');
  const size=[200,300];
  const paperDoc=await PDFDocument.create();
  paperDoc.addPage(size).drawRectangle({x:10,y:10,width:180,height:280,color:rgb(.96,.93,.83)});
  const paperBytes=await paperDoc.save();
  const paper={pdf:await readPdf(paperBytes),index:0,originalBytes:paperBytes};
  const pen=stroke([[30,100],[100,110],[160,90]],[2,3,2],'#2357ab',1);
  const tape={...stroke([[30,180],[120,180]],[16,16],'#eaaa36',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const model=documentModel('Companion ink',[
    sheet(size,paper,[pen,tape]),sheet(size,paper,[pen]),
  ]);
  const source=new File([(await exportGoodNotes(model,{nativeTape:true})).bytes],'Companion ink.goodnotes');
  const companionBytes=await makePdf(model);
  const companion={originalBytes:companionBytes,index:0};
  for (const target of ['goodnotes','freenotes','note']) {
    const {bytes,report}=await convert(source,target,{
      roundTrip:target==='goodnotes',appearancePdf:new Blob([companionBytes]),
    });
    const reopened=await readers[target](await unzip(bytes),model.name);
    assert.deepEqual(report.appearancePages.map(page=>page.page),[1],target);
    assert.deepEqual(reopened.pages.map(page=>page.annotations.map(item=>item.kind)),[[],['stroke']],target);
    assert.equal(report.readbackVerification.status,'passed',target);
    const checks=[{number:1,paper:companion},{number:2,paper}];
    const options={allowGoodNotesScale:true};
    const full=await makePdf(reopened);
    assert.deepEqual([...await unchangedCompanionPages(full,checks,options)],[1],target);
    const withoutNativeInk=await makePdf({...reopened,pages:reopened.pages.map(page=>({...page,annotations:[]}))});
    assert.deepEqual([...await unchangedCompanionPages(withoutNativeInk,checks,options)],[1,2],target);
  }
});

for (const rotation of [0,90,180,270]) test('StarNote preserves an incoming link to a companion rotated '+rotation+' degrees',async()=>{
  const source=await PDFDocument.create();
  const first=source.addPage([200,300]), second=source.addPage([200,300]);
  first.drawRectangle({x:20,y:30,width:40,height:10});
  const destinations=[['XYZ',50,120,1],['FitH',120],['FitBV',50],['XYZ',null,120,1],['FitBH',null]];
  const links=destinations.map(dest=>source.context.register(source.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,30,50,50],Border:[0,0,0],Dest:[second.ref,...dest],
  })));
  first.node.set(PDFName.of('Annots'),source.context.obj(links));
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),brush:'tape'};
  const model=documentModel('Incoming link',[
    sheet([200,300],{pdf:source,index:0}),sheet([200,300],{pdf:source,index:1},[tape]),
  ]);
  model.sourceFormat='goodnotes';
  const companion=await PDFDocument.create();
  companion.addPage([200,300]);
  const replacement=companion.addPage(rotation%180 ? [300,200] : [200,300]);
  replacement.setRotation(degrees(rotation));
  replacement.drawRectangle({x:20,y:30,width:90,height:10});
  const output=await exportStarNote(model,{appearancePdf:new Blob([await companion.save()])});
  assert.equal(output.omittedLinks,0);
  const {pages}=await importStarNote(await unzip(output.bytes),model.name);
  const [a,b]=pages.map(page=>page.paper);
  assert.equal(a.pdf,b.pdf);
  const annotations=a.pdf.getPage(a.index).node.Annots();
  const [x,y]={0:[50,120],90:[180,50],180:[150,180],270:[120,150]}[rotation];
  const swapped=rotation%180!==0;
  const expected=[['XYZ',x,y,1],swapped?['FitV',x]:['FitH',y],
    swapped?['FitBH',y]:['FitBV',x],swapped?['XYZ',x,null,1]:['XYZ',null,y,1],
    [swapped?'FitBV':'FitBH',null]];
  for(const [index,[mode,...values]] of expected.entries()) {
    const dest=annotations.lookup(index).lookup(PDFName.of('Dest'));
    assert.equal(dest.get(0),b.pdf.getPage(b.index).ref);
    assert.equal(dest.get(1).decodeText(),mode);
    assert.deepEqual(dest.asArray().slice(2).map(value=>value.asNumber ? Math.round(value.asNumber()) : null),values);
  }
});

test('StarNote export preserves distinct companion pages and links for repeated Goodnotes pages',async()=>{
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),brush:'tape'};
  const model=documentModel('Repeated companion',[sheet([200,300],null,[tape])]);
  model.sourceFormat='goodnotes';
  model.pageOrder=[1,1];
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([200,300]), second=pdf.addPage([200,300]);
  first.drawRectangle({x:20,y:30,width:40,height:10});
  second.drawRectangle({x:20,y:30,width:90,height:10});
  for(const [page,target] of [[first,second],[second,first]]) {
    const link=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'Link',Rect:[20,30,50,50],
      Border:[0,0,0],Dest:[target.ref,'Fit']}));
    page.node.set(PDFName.of('Annots'),pdf.context.obj([link]));
  }
  const output=await exportStarNote(model,{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(output.omittedLinks,0);
  const {pages}=await importStarNote(await unzip(output.bytes),model.name);
  assert.equal(pages.length,2);
  const [a,b]=pages.map(page=>page.paper);
  assert.equal(a.pdf,b.pdf);
  assert.notEqual(a.index,b.index);
  for(const [source,target] of [[a,b],[b,a]]) {
    const annotation=source.pdf.getPage(source.index).node.Annots().lookup(0);
    assert.equal(annotation.lookup(PDFName.of('Dest')).get(0),target.pdf.getPage(target.index).ref);
  }
});

test('Goodnotes rejects resized source paper with only a navigation link as a tape companion',async()=>{
  const paper=await PDFDocument.create();
  paper.addPage([200,300]).drawRectangle({x:10,y:20,width:70,height:30});
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const original=await exportGoodNotes(documentModel('Paper only',[
    sheet([200,300],{pdf:paper,index:0},[tape]),
  ]),{nativeTape:true});
  const source=new File([original.bytes],'Paper only.goodnotes');
  const model=await importGoodNotes(await unzip(source),'Paper only');
  const companion=await makePdf({...model,pages:model.pages.map(page=>({...page,annotations:[]}))});
  const linked=await readPdf(companion);
  const page=linked.getPage(0);
  const link=linked.context.register(linked.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,30,120,55],Border:[0,0,1],Dest:[page.ref,'Fit'],
  }));
  page.node.set(PDFName.of('Annots'),linked.context.obj([link]));
  const appearancePdf=new Blob([await linked.save()]);
  for (const target of targets('goodnotes')) await assert.rejects(convert(source,target,{appearancePdf}),error=>{
    assert.match(error.message,/对应页与原底图相同/);
    assert.equal(error.report.failureObjects[0].type,'Goodnotes 胶带');
    return true;
  },target);
});

test('Goodnotes rejects a paper-only companion scaled from a full-size template',async()=>{
  const size=[330,440];
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const generated=await exportGoodNotes(documentModel('Paper QA',[sheet(size,null,[tape])]),{nativeTape:true});
  const files=await unzip(generated.bytes);
  const paper=await PDFDocument.create();
  paper.addPage(size).drawRectangle({x:10,y:20,width:70,height:30});
  files.set([...files.keys()].find(name=>name.startsWith('attachments/')),await paper.save());
  const source=new File([zipStore([...files])],'full-size-paper.goodnotes');
  const model=await importGoodNotes(files,'Paper QA');
  const background={...model,pages:model.pages.map(page=>({...page,annotations:[]}))};
  const companion=await readPdf(await makePdf(background,[1],6/11));
  const page=companion.getPage(0);
  page.node.addAnnot(companion.context.register(companion.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,30,120,55],Dest:[page.ref,'Fit'],
  })));
  const appearancePdf=new Blob([await companion.save()]);
  for (const target of targets('goodnotes')) {
    await assert.rejects(convert(source,target,{appearancePdf}),error=>{
      assert.match(error.message,/对应页与原底图相同/);
      assert.equal(error.report.failureObjects[0].type,'Goodnotes 胶带');
      return true;
    },target);
  }
});

test('Goodnotes rejects any other original PDF page substituted for a tape page',async()=>{
  const paper=await PDFDocument.create();
  paper.addPage([200,300]).drawText('First page');
  paper.addPage([200,300]).drawText('Second page');
  paper.addPage([200,300]).drawText('Third page');
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const model=documentModel('Distinct backgrounds',[
    sheet([200,300],{pdf:paper,index:0},[tape]),sheet([200,300],{pdf:paper,index:1}),
    sheet([200,300],{pdf:paper,index:2}),
  ]);
  const {bytes}=await exportGoodNotes(model,{nativeTape:true});
  const source=new File([bytes],'Distinct backgrounds.goodnotes');
  const reopened=await importGoodNotes(await unzip(bytes),model.name);
  const backgrounds={...reopened,pages:reopened.pages.map(page=>({...page,annotations:[]}))};
  const addInkAnnotation=(pdf,index)=>{
    const appearance=pdf.context.register(pdf.context.flateStream('0 0 60 12 re f',{
      Type:'XObject',Subtype:'Form',BBox:[0,0,60,12],Resources:{},
    }));
    pdf.getPage(index).node.addAnnot(pdf.context.register(pdf.context.obj({
      Type:'Annot',Subtype:'Ink',Rect:[12,18,72,30],AP:{N:appearance},
    })));
  };
  const companion=await readPdf(await makePdf(backgrounds,[1,2,3],6/11));
  addInkAnnotation(companion,0);
  const appearancePdf=new Blob([await companion.save()]);
  const swappedWithInk=await readPdf(await makePdf(backgrounds,[3,2,1],6/11));
  addInkAnnotation(swappedWithInk,0);
  const wrongAppearancePdf=new Blob([await swappedWithInk.save()]);
  const flattenedPdf=async order=>{
    const pdf=await readPdf(await makePdf(backgrounds,order,6/11));
    const stream=pdf.context.flateStream('q 0 0 0 rg 12 18 60 12 re f Q');
    pdf.getPage(0).node.addContentStream(pdf.context.register(stream));
    return new Blob([await pdf.save()]);
  };
  const wrongFlattenedPdf=await flattenedPdf([3,2,1]);
  const correctFlattenedPdf=await flattenedPdf([1,2,3]);
  const swappedDestinations=await readPdf(await makePdf(backgrounds,[1,3,2],6/11));
  addInkAnnotation(swappedDestinations,0);
  const wrongDestinationsPdf=new Blob([await swappedDestinations.save()]);
  for (const target of targets('goodnotes')) {
    await assert.rejects(convert(source,target,{appearancePdf:wrongDestinationsPdf}),error=>{
      assert.equal(error.objectIssue?.page,2);
      assert.match(error.message,/第 3 页的底图相同，请核对页序/);
      return true;
    },target);
    for (const order of [[2,1,3],[3,2,1]]) {
      const swapped=await makePdf(backgrounds,order,6/11);
      await assert.rejects(convert(source,target,{appearancePdf:new Blob([swapped])}),error=>{
        assert.equal(error.objectIssue?.page,1);
        assert.ok(error.message.includes('第 '+order[0]+' 页的底图相同，请核对页序'));
        return true;
      },target);
    }
    for (const wrong of [wrongAppearancePdf,wrongFlattenedPdf]) await assert.rejects(convert(source,target,{appearancePdf:wrong}),error=>{
      assert.equal(error.objectIssue?.page,1);
      assert.match(error.message,/第 3 页的底图相同，请核对页序/);
      return true;
    },target);
    const {report}=await convert(source,target,{appearancePdf});
    assert.deepEqual(report.appearancePages.map(page=>page.page),[1]);
    assert.equal(report.appearancePages[0].foldedAnnotationCount,1);
    assert.equal(report.readbackVerification.status,'passed');
    const flattened=await convert(source,target,{appearancePdf:correctFlattenedPdf});
    assert.deepEqual(flattened.report.appearancePages.map(page=>page.page),[1]);
    assert.equal(flattened.report.readbackVerification.status,'passed');
  }
});

test('Goodnotes rejects a rebuilt companion with the wrong background text',async()=>{
  const size=[321,456];
  const lines=[['Mangrove roots shelter young fish near the coast','Tides carry sediment toward the sheltered estuary'],
    ['Ancient glaciers carved deep valleys beneath granite cliffs','Meltwater collects in the lakes below the mountain']];
  const makePaper=async(order,annotated=false)=>{
    const pdf=await PDFDocument.create();
    for (const index of order) {
      const page=pdf.addPage(size);
      lines[index].forEach((line,row)=>page.drawText(line,{x:15,y:390-row*30,size:10}));
      if (annotated) page.drawRectangle({x:25,y:180,width:60,height:12,color:rgb(.8,.4,.1)});
    }
    return pdf;
  };
  const paper=await makePaper([0,1]);
  const tape={...stroke([[25,270],[85,270]],[12,12],'#cc661a',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const ink=stroke([[20,80],[60,85]],[2,2],'#123456',1);
  const {bytes}=await exportGoodNotes(documentModel('Rebuilt paper',[
    sheet(size,{pdf:paper,index:0},[tape]),sheet(size,{pdf:paper,index:1},[ink]),
  ]),{nativeTape:true});
  const source=new File([bytes],'Rebuilt paper.goodnotes');
  const companion=async order=>new Blob([await (await makePaper(order,true)).save()]);
  const wrong=await companion([1,0]);
  const correct=await companion([0,1]);
  for (const [target,read] of [['note',importNotability],['starnote',importStarNote]]) {
    await assert.rejects(convert(source,target,{appearancePdf:wrong}),error=>
      error.objectIssue?.page===1 && error.objectIssue?.matchedSourcePage===2 &&
      error.objectIssue?.pageIdentityMethod==='unique-normalized-pdf-text',target);
    const result=await convert(source,target,{appearancePdf:correct});
    assert.equal(result.report.readbackVerification.status,'passed',target);
    assert.deepEqual(result.report.companionPdfVerification.pageOrderEvidence,
      [{page:1,method:'unique-text-and-baseline-match'}],target);
    const {pages}=await read(await unzip(result.bytes),'Rebuilt paper');
    assert.equal(pages.length,2,target);
    assert.ok(pages[0].paper,target);
    assert.equal(pages[0].annotations.length,0,target);
    assert.equal(pages[1].annotations.filter(item=>item.kind==='stroke').length,1,target);
  }
});

test('Goodnotes companion PDF accepts native PDF units and retains the other page ink',async()=>{
  const ink=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const tape={...ink,tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const output=await exportGoodNotes(documentModel('Native companion units',[
    sheet([330,440],null,[ink]),sheet([440,330],null,[tape]),
  ]),{nativeTape:true});
  const source=new File([output.bytes],'native-units.goodnotes');
  const pdf=await PDFDocument.create();
  pdf.addPage([180,240]);
  pdf.addPage([240,180]).drawRectangle({x:12,y:18,width:60,height:12});
  const appearancePdf=new Blob([await pdf.save()]);
  for (const target of ['note','starnote']) {
    const result=await convert(source,target,{appearancePdf});
    const reopened=await readers[target](await unzip(result.bytes),'native units');
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.deepEqual(result.report.appearancePages.map(page=>page.page),[2]);
    assert.deepEqual(reopened.pages.map(page=>page.annotations.length),[1,0]);
    assert.ok(reopened.pages[0].annotations[0].points.every((point,index)=>
      point.every((value,axis)=>Math.abs(value-ink.points[index][axis])<0.001)));
    assert.ok(reopened.pages[1].size.every((value,axis)=>Math.abs(value-[440,330][axis])<0.001));
  }
  const standalone=await convert(source,'pdf',{appearancePdf});
  const reopenedPdf=await readPdf(standalone.bytes);
  assert.deepEqual(reopenedPdf.getPages().map(page=>pageSize(page).map(Math.round)),[[180,240],[240,180]]);
  assert.deepEqual(standalone.report.appearancePages.map(page=>page.page),[2]);
  assert.equal(standalone.report.readbackVerification.status,'passed');
  pdf.getPage(1).setWidth(230);
  for (const target of ['note','starnote']) {
    await assert.rejects(convert(source,target,{appearancePdf:new Blob([await pdf.save()])}),/页面尺寸或方向/);
  }
});

test('StarNote renders fixed-line-height text while retaining independent ink',{
  skip:typeof OffscreenCanvas==='undefined',
},async()=>{
  const ink=stroke([[20,130],[100,145]],[2,3],'#2357ab',1);
  const text={kind:'text',text:'First line'+String.fromCharCode(10)+'Second line',fontKey:'Helvetica',
    fontSize:14,lineHeight:25,rect:[20,20,180,90],color:'#213547'};
  const model=documentModel('Fixed line height',[sheet([200,200],null,[ink,text])]);
  model.sourceFormat='goodnotes';
  const result=await exportStarNote(model);
  const reopened=await importStarNote(await unzip(result.bytes),model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.kind),['stroke']);
  assert.match(result.objectEncoding[1].reason,/固定行高/);
  assert.equal(result.objectEncoding[1].method,'pdf-layer');
  assert.equal(isBlankPdfContent(reopened.pages[0].paper.pdf.getPage(reopened.pages[0].paper.index)),false);
  const pdf=await PDFDocument.create();
  pdf.addPage([200,200]).drawText('Source appearance',{x:20,y:160});
  const companion=await exportStarNote(model,{appearancePdf:new Blob([await pdf.save()])});
  assert.deepEqual(companion.appearancePages.map(page=>page.page),[1]);
});

test('Goodnotes to StarNote keeps centered text and ink native while using the companion for rotated text',async()=>{
  const ink=stroke([[20,30],[100,45]],[2,3],'#2357ab',1);
  const text={kind:'text',text:'Sample',fontKey:'Helvetica Neue',fontSize:14,rect:[20,30,150,70],
    color:'#213547',opacity:1,rotation:15};
  const source=await exportGoodNotes(documentModel('Text QA',[
    sheet([200,300],null,[ink,{...text,align:'center',rotation:0}]),sheet([300,200],null,[text]),
  ]));
  const file=new File([source.bytes],'Text QA.goodnotes');
  await assert.rejects(convert(file,'starnote'),/配套 PDF/);
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]);
  pdf.addPage([300,200]).drawText('Sample',{x:20,y:130,rotate:degrees(15)});
  const result=await convert(file,'starnote',{appearancePdf:new Blob([await pdf.save()])});
  const reopened=await importStarNote(await unzip(result.bytes),'Text QA');
  assert.deepEqual(reopened.pages.map(page=>page.annotations.length),[2,0]);
  const [reopenedInk,caption]=reopened.pages[0].annotations;
  assert.equal(reopenedInk.kind,'stroke');
  assert.equal(caption.align,'center');
  assert.equal(caption.text,text.text);
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.appearancePages.map(item=>[item.page,item.objects[0].type]),[[2,'text']]);
  assert.match(result.report.appearancePages[0].objects[0].reason,/文本框的旋转/);
  assert.equal(result.report.pdfBackgroundObjects,1);
});

test('Goodnotes rejects a tape companion with no visible changes to the source paper across targets',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const size=[300,220];
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawRectangle({x:20,y:140,width:60,height:10,color:rgb(0,.2,.7)});
  const tape={...stroke([[20,60],[100,60]],[18,18],'#ff9f49',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const source=await exportGoodNotes(documentModel('Invisible changes',[sheet(size,{pdf,index:0},[tape])]),{nativeTape:true});
  const file=new File([source.bytes],'Invisible changes.goodnotes');
  const reopened=await importGoodNotes(await unzip(source.bytes),'Invisible changes');
  const companion=await readPdf(reopened.pages[0].paper.originalBytes);
  companion.getPage(0).drawRectangle({x:500,y:500,width:20,height:20});
  const invisible=new Blob([await companion.save()]);
  const resized=await PDFDocument.create();
  resized.addPage(size).drawRectangle({x:20,y:140,width:60,height:10,color:rgb(0,.2,.7)});
  resized.getPage(0).drawRectangle({x:500,y:500,width:20,height:20});
  const resizedInvisible=new Blob([await resized.save()]);
  const annotated=await readPdf(reopened.pages[0].paper.originalBytes);
  const scale=annotated.getPage(0).getWidth()/size[0];
  annotated.getPage(0).drawRectangle({x:20*scale,y:151*scale,width:80*scale,height:18*scale,color:rgb(1,.62,.29)});
  const visible=new Blob([await annotated.save()]);
  for (const target of ['goodnotes',...targets('goodnotes')]) {
    const options={roundTrip:target==='goodnotes'};
    await assert.rejects(convert(file,target,{...options,appearancePdf:invisible}),error=>
      error.objectIssue?.page===1 && /渲染后与原底图相同/.test(error.message),target);
    await assert.rejects(convert(file,target,{...options,appearancePdf:resizedInvisible}),error=>
      error.objectIssue?.page===1 && /渲染后与原底图相同/.test(error.message),target);
    const result=await convert(file,target,{...options,appearancePdf:visible});
    assert.deepEqual(result.report.appearancePages.map(page=>page.page),[1],target);
    assert.equal(result.report.pdfBackgroundObjects,1,target);
  }
});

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
  // The companion export rounds the destination's page dimensions slightly.
  pdf.addPage([200.2,299.8]).drawLine({start:{x:20,y:270},end:{x:100,y:255}});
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
    Dest:[pdf.getPage(0).ref,'XYZ',100.1,149.9,1],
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
  assert.deepEqual(result.report.objectEncoding.map(({fidelityGrade,conversionMethod,archiveReadback,visualComparison,targetAppVerification,editing})=>
    [fidelityGrade,conversionMethod,archiveReadback,visualComparison,targetAppVerification,editing]),[
      ['U','native-archive-object','native-records-matched','not-compared','not-tested',{select:'not-tested',move:'not-tested',erase:'not-tested',continueEditing:'not-tested'}],
      ['U','pdf-visual-background','pdf-background-reference-matched','not-compared','not-tested',{select:'not-tested',move:'not-tested',erase:'not-tested',continueEditing:'not-tested'}],
    ]);
  assert.equal(result.report.visualPreservation,'not-compared');
  assert.deepEqual(result.report.objectTraceCoverage,{status:'complete',expectedModelObjects:2,
    tracedModelObjects:2,missing:[],duplicates:[],unexpected:[],invalid:[],identityMismatches:[]});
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
  const destination=pageLink.lookup(PDFName.of('Dest'));
  assert.equal(destination.get(0),targetPage.ref);
  assert.ok(Math.abs(destination.get(2).asNumber()-100)<1e-7);
  assert.ok(Math.abs(destination.get(3).asNumber()-150)<1e-7);
  const targetContent=targetPage.node.Contents().asArray().map(ref=>
    Buffer.from(decodePDFRawStream(background.context.lookup(ref)).decode()).toString()).join('');
  if (withOriginalPaper) assert.match(targetContent,/33 0 l/);
  else assert.ok(isBlankPdfContent(targetPage));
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
  assert.deepEqual(out.report.objectEncoding.map(({fidelityGrade,archiveReadback,visualComparison,targetAppVerification})=>
    [fidelityGrade,archiveReadback,visualComparison,targetAppVerification]),
    [['U','pdf-page-structure-only','not-compared','not-tested']]);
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

test('FreeNotes compresses large native ink layers and retains their samples on readback',async()=>{
  const points=Array.from({length:1600},(_,i)=>[10+i/10,30+(i%7)/10]);
  const ink=stroke(points,points.map((_,i)=>1+(i%3)/4),'#2357ab',1);
  const doc=documentModel('Compact native ink',[sheet([791,900],null,[ink])]);
  const out=await exportFreeNotes(doc);
  const files=await unzip(out.bytes);
  assert.ok(out.bytes.length<zipStore([...files]).length*0.8);
  const {strokeComparison}=await verifyExportReadback(out.bytes,'freenotes',doc.name,doc,out.objectEncoding,out.pdfBackgrounds);
  assert.equal(strokeComparison.comparedPoints,points.length);
  assert.ok(strokeComparison.maxPositionDeltaPt<1e-9);
  assert.ok(strokeComparison.maxWidthDeltaPt<1e-9);
});

test('FreeNotes paints PDF fallback once when repeating a source page',async()=>{
  const pen=stroke([[20,80],[70,80]],[2,2],'#000000',1);
  const fallback={...stroke([[20,30],[70,30]],[8,8],'#0044ff',.45),airbrush:true};
  const model=documentModel('Repeated FreeNotes page',[sheet([200,300],null,[fallback,pen]),sheet([250,200])]);
  model.pageOrder=[1,2,1];
  const output=await exportFreeNotes(model);
  const restored=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(restored.pages.map(page=>page.annotations.length),[1,0,1]);
  for (const slot of [0,2]) {
    const {pdf,index}=restored.pages[slot].paper;
    assert.equal(index,slot);
    const streams=pdf.getPage(index).node.Contents().asArray().map(ref=>{
      const stream=pdf.context.lookup(ref);
      return new TextDecoder().decode(decodePDFRawStream(stream).decode());
    });
    assert.equal(streams.join('\n').match(/\bDo\b/g)?.length,1);
  }
  assert.equal(output.flattenedObjects,2);
  assert.deepEqual(output.pdfBackgrounds.map(page=>page.flattenedObjects),[1,0,1]);
  await verifyExportReadback(output.bytes,'freenotes',model.name,model,output.objectEncoding,output.pdfBackgrounds);
});

test('StarNote serializes highlighters with their dedicated native pen type',async()=>{
  const highlighter={...stroke([[20,35],[80,35]],[6,6],'#f3d72c',.45,true),highlighter:true};
  const pen=stroke([[20,65],[80,65]],[2,2],'#174a9a',1);
  const pencil={...stroke([[20,85],[80,85]],[2,1],'#525252',1),brush:'pencil'};
  const source=documentModel('StarNote brush codes',[sheet([100,100],null,[highlighter,pen,pencil])]);
  const output=await exportStarNote(source);
  const files=await unzip(output.bytes);
  const shapeArchive=[...files].find(([path])=>path.includes('/shape/')&&path.endsWith('.zip'))[1];
  const records=await unzip(shapeArchive);
  const rows=new Wire([...records.values()][0]).all(1).map(raw=>new Wire(raw));
  assert.deepEqual(rows.map(row=>row.num(12)),[15,2,46]);
  assert.deepEqual(output.objectEncoding.map(trace=>trace.targetObjects[0].brushCode),[15,2,46]);
  await verifyExportReadback(output.bytes,'starnote',source.name,source,output.objectEncoding,output.pdfBackgrounds);
  const recordsWithWrongBrush=structuredClone(output.objectEncoding);
  recordsWithWrongBrush[2].targetObjects[0].brushCode=2;
  await assert.rejects(verifyExportReadback(output.bytes,'starnote',source.name,source,recordsWithWrongBrush,output.pdfBackgrounds),error=>
    error.objectIssues.some(issue=>issue.page===1 && issue.expectedBrushCode===2 && issue.actualBrushCode===46 &&
      issue.targetObjectId===output.objectEncoding[2].targetObjects[0].targetObjectId));
  const reopened=await importStarNote(files,source.name);
  assert.equal(reopened.pages[0].annotations[0].highlighter,true);
  assert.equal(reopened.pages[0].annotations[0].blend,true);
  assert.equal(reopened.pages[0].annotations[1].highlighter,undefined);
  assert.equal(reopened.pages[0].annotations[2].brush,'pencil');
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
  const sharedRect=source.context.register(source.context.obj([10,20,30,40]));
  for (const link of links) {
    first.node.addAnnot(source.context.register(source.context.obj({
      Type:'Annot',Subtype:'Link',Rect:sharedRect,...link,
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
  assert.deepEqual(goodnotes.report.omittedLinkDetails,[1,2,3,4].map(annotation=>({
    page:1,sourcePage:1,annotation,pdfTargetPage:2,reason:'destination-outside-exported-pdf',
  })));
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
  assert.deepEqual(numbers(action.lookup(PDFName.of('Rect'))),[20,40,60,80]);
  for (const annotation of retained) {
    const rect=numbers(annotation.lookup(PDFName.of('Rect')));
    assert.ok(rect.every((value,index)=>Math.abs(value-[10,20,30,40][index]*6/11)<1e-8));
  }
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

test('FreeNotes preserves a one-point template margin when exporting to Notability',async()=>{
  const size=[595,842];
  const ink=stroke([[20,30],[80,90]],[1,2],'#123456',1);
  const shortPdf=await PDFDocument.create();
  shortPdf.addPage([595,841]).drawLine({start:{x:10,y:130},end:{x:500,y:130}});
  const shortBytes=await shortPdf.save();
  const page={...sheet(size,null,[ink]),paperTemplate:'notability-legacy-grid'};
  const archive=await exportFreeNotes(documentModel('Short template',[page]));
  const files=await unzip(archive.bytes);
  const asset=[...files.keys()].find(key=>key.includes('/PDFs/') && key.endsWith('.pdf'));
  files.set(asset,shortBytes);
  const source=new File([zipStore([...files])],'Short template.freenotes');
  const pdfOutput=await convert(source,'pdf');
  assert.deepEqual(pdfOutput.report.readbackVerification.pdfPageGeometryVerifiedPages,[1]);
  const sourceModel=await importFreeNotes(files,'Short template');
  const changed=await readPdf(pdfOutput.bytes);
  changed.getPage(0).setCropBox(0,1,595,842);
  await assert.rejects(verifyExportReadback(await changed.save(),'pdf',sourceModel.name,sourceModel),/裁切框或旋转不一致/);
  const output=await convert(source,'note');
  const [restored]=(await importNotability(await unzip(output.bytes),'Short template')).pages;
  assert.deepEqual(restored.size,size);
  assert.equal(restored.annotations.length,1);
  const restoredInk=restored.annotations[0];
  assert.equal(restoredInk.points.length,ink.points.length);
  for (const [i,[x,y]] of ink.points.entries()) {
    assert.ok(Math.hypot(restoredInk.points[i][0]-x,restoredInk.points[i][1]-y)<1e-5);
  }
  shortPdf.getPage(0).setSize(...size);
  const expected=await readPdf(await shortPdf.save());
  assert.ok(await samePdfPage({pdf:expected,index:0},restored.paper.pdf,restored.paper.index));
  files.set(asset,await shortPdf.save());
  const control=await convert(new File([zipStore([...files])],source.name),'note');
  const [controlPage]=(await importNotability(await unzip(control.bytes),'Short template')).pages;
  assert.equal(restoredInk.width,controlPage.annotations[0].width);
  assert.deepEqual(restoredInk.widthFactors,controlPage.annotations[0].widthFactors);

  const managed=await readPdf(shortBytes);
  const managedPage=managed.getPage(0);
  const name=PDFName.of;
  const profile=managed.context.register(managed.context.stream(new Uint8Array(),{N:3,Alternate:'DeviceRGB'}));
  managedPage.node.Resources().set(name('ColorSpace'),managed.context.obj({Template:['ICCBased',profile]}));
  const commands=managed.context.flateStream('/Template CS 0.5 0.5 0.5 SC 10 130 m 500 130 l S');
  managedPage.node.set(name('Contents'),managed.context.register(commands));
  files.set(asset,await managed.save());
  const isolated=await convert(new File([zipStore([...files])],source.name),'note');
  const [isolatedPage]=(await importNotability(await unzip(isolated.bytes),'Short template')).pages;
  const background=isolatedPage.paper.pdf.getPage(isolatedPage.paper.index);
  const form=background.node.Resources().lookup(name('XObject')).lookup(name('Paper'));
  assert.equal(String(form.dict.lookup(name('Group')).get(name('S'))),'/Transparency');
  assert.deepEqual(decodePDFRawStream(form).decode(),decodePDFRawStream(commands).decode());
  assert.deepEqual(isolatedPage.annotations.map(item=>item.points),[restoredInk.points]);

  const attached=await exportFreeNotes(documentModel('Attached PDF',[sheet([595,841],
    {pdf:await readPdf(shortBytes),index:0,originalBytes:shortBytes},[ink])]));
  const [attachmentPage]=(await importFreeNotes(await unzip(attached.bytes),'Attached PDF')).pages;
  assert.deepEqual(attachmentPage.size,[595,841]);
  assert.equal(attachmentPage.paper.preserveTemplateScale,undefined);
});
test('MarginNote rejects a missing referenced PDF even when another PDF is present',async()=>{
  const pdf=await matrixPdf;
  const files=new Map();
  for (const name of ['first','second']) {
    const {bytes,companionPdf,report}=await convert(new File([pdf],name+'.pdf'),'marginpkg');
    const archive=await unzip(bytes);
    assert.ok(archive.has(name+'.marginnotes'));
    assert.deepEqual(companionPdf,archive.get('MN4Sample/'+name+'.pdf'));
    assert.equal((await readPdf(companionPdf)).getPageCount(),2);
    assert.ok(report.warnings.some(warning=>warning.includes('重新链接源文件')));
    for (const entry of archive) files.set(...entry);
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
      assert.equal(error.report.modelObjects,null);
      assert.equal(error.report.nativeObjects,null);
      assert.equal(error.report.encodedObjects,null);
      assert.equal(error.report.pdfBackgroundObjects,null);
      assert.equal(error.report.partlyFlattenedObjects,null);
      assert.equal(error.report.approximateObjects,null);
      assert.equal(error.report.widthChanges,null);
      assert.equal(error.report.brushChanges,null);
      assert.equal(error.report.appVerification,'not-tested');
      const [issue]=error.report.failureObjects;
      assert.equal(issue.page,page);
      assert.equal(issue.type,'MarginNote PDF 底图');
      assert.match(issue.reason,reason);
      return true;
    });
  }
});

test('failed archive readback retains completed conversion counts and marks unrun checks',async()=>{
  const {failedConversionReport}=await import('../src/converter.js');
  const state={source:'hinote',target:'note',pages:1,readbackVerification:'failed',
    modelObjects:{stroke:1,text:0,image:0,shape:0,total:1},nativeObjects:{stroke:1,text:0,image:0,shape:0,total:1},
    encodedObjects:1,pdfBackgroundObjects:2,partlyFlattenedObjects:0,approximateObjects:1,widthChanges:[],adjustedStrokeObjects:0,
    brushChanges:[],brushMappingObjects:0,fontSubstitutions:0};
  const report=failedConversionReport(state,new Error('Export readback failed'));
  const expected={
    modelObjects:state.modelObjects,nativeObjects:state.nativeObjects,encodedObjects:1,pdfBackgroundObjects:2,
    partlyFlattenedObjects:0,approximateObjects:1,widthChanges:[],adjustedStrokeObjects:0,brushChanges:[],brushMappingObjects:0,fontSubstitutions:0,
  };
  for(const [key,value] of Object.entries(expected)) assert.deepEqual(report[key],value,key);
  assert.equal(report.readbackVerification.status,'failed');
  assert.equal(report.appVerification,'not-tested');
});

test('failed reports retain conversion diagnostics collected before the failure',async()=>{
  const {failedConversionReport}=await import('../src/converter.js');
  const state={source:'freenotes',target:'note',pages:2,modelObjects:{stroke:1,text:1,image:0,shape:0,total:2},
    objectTraceCoverage:{status:'complete',expectedModelObjects:2,tracedModelObjects:2},
    widthQuantization:[{page:1,object:1,before:0.2,after:0.25}],
    widthChangeOutput:{nativeObjects:1,pdfBackgroundObjects:0,partlyFlattenedObjects:0,unclassifiedObjects:0},
    recordingCounts:{parsed:1,exported:0,omittedAtImport:0},
    attachmentCounts:{parsed:1,media:0,exportedMedia:0,omitted:1,omittedMedia:0},
    fontVerification:{status:'client-not-tested',sourceTextObjects:1,pdfBackgroundTextObjects:1,
      fallbackReasons:[{reason:'legacy-glyph',objects:1}]},
    warnings:['第 1 页使用 PDF 底图'],failureObjects:[]};
  const report=failedConversionReport(state,new Error('无法写入目标文件'));
  for (const key of ['objectTraceCoverage','widthQuantization','widthChangeOutput','recordingCounts',
    'attachmentCounts','fontVerification','warnings']) assert.deepEqual(report[key],state[key],key);
  assert.equal(report.status,'failed');
});

test('failed reports retain appearance and link diagnostics collected before the failure',async()=>{
  const {failedConversionReport}=await import('../src/converter.js');
  const state={source:'goodnotes',target:'starnote',pages:2,appearancePages:[{page:2,objects:[{page:2,type:'Goodnotes 胶带',reason:'外观无法确认'}]}],
    sourceAppearanceIssues:{pages:[2],objects:1},omittedLinks:3};
  const report=failedConversionReport(state,new Error('无法继续转换'));
  assert.deepEqual(report.appearancePages,state.appearancePages);
  assert.deepEqual(report.sourceAppearanceIssues,state.sourceAppearanceIssues);
  assert.equal(report.omittedLinks,3);
  assert.equal(report.failureObjects.length,1);
  assert.equal(report.failureObjects[0].page,2);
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
    assert.equal(report.objectTraceCoverage.status,'complete',a+' → '+b);
    assert.equal(report.objectTraceCoverage.expectedModelObjects,report.modelObjects.total,a+' → '+b);
    assert.equal(report.objectTraceCoverage.tracedModelObjects,report.objectTraceCoverage.expectedModelObjects,a+' → '+b);
    assert.equal(report.pagesWithPdfBackground,2);
    assert.deepEqual(report.readbackVerification.pdfBackgroundReferencePages,b==='pdf'?undefined:[1,2]);
    if (b!=='pdf') {
      const mappings=report.readbackVerification.pdfBackgroundMappings;
      assert.deepEqual(mappings.map(({page,sourcePage})=>[page,sourcePage]),[[1,1],[2,2]]);
      assert.ok(mappings.every(({resourcePage})=>Number.isInteger(resourcePage) && resourcePage>0));
      if (['note','hinote','marginpkg'].includes(b)) {
        const [first,second]=mappings;
        assert.ok(first.resource?.endsWith('.pdf'));
        assert.equal(second.resource,first.resource);
        assert.deepEqual(mappings.map(({resourcePage})=>resourcePage),[1,2]);
        assert.equal(report.exportedPdfBackgroundPages,2);
        if (a==='pdf') assert.deepEqual(report.readbackVerification.originalPdfVerifiedPages,[1,2]);
      }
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

test('Goodnotes same-format round trip retains native tape with its original path and fields',async()=>{
  const tape={...stroke([[20,30],[100,35]],[12,12],'#885533',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const fixture=await exportGoodNotes(documentModel('Tape',[sheet([200,300],null,[tape])]),{nativeTape:true});
  const file=new File([fixture.bytes],'Tape.goodnotes');
  const [before]=(await importGoodNotes(await unzip(fixture.bytes),'Tape')).pages[0].annotations;
  const {bytes,report}=await convert(file,'goodnotes',{roundTrip:true});
  const [after]=(await importGoodNotes(await unzip(bytes),'Tape')).pages[0].annotations;
  assert.equal(report.readbackVerification.matchedNativeObjectKinds.tape,1);
  assert.equal(report.objectEncoding[0].targetObjects[0].nativeBrushReused,true);
  assert.deepEqual(after.goodnotesTapeFields,before.goodnotesTapeFields);
  assert.deepEqual(after.points,before.points);
  assert.equal(after.width,before.width);
  await assert.rejects(convert(file,'note'),/Goodnotes 胶带.*配套 PDF/);
  const files=await unzip(fixture.bytes);
  const pagePath=[...files.keys()].find(path=>path.startsWith('notes/'));
  const [header,record]=records(files.get(pagePath));
  const native=new Wire(record).sub(7);
  // A tape marker must take precedence over an inconsistent pencil tool code.
  const mixed=concat([field(1,native.text(1)),field(3,5),
    ...[2,4,6,7,9,15,20].flatMap(key=>native.all(key).map(data=>field(key,data))),field(21,24)]);
  files.set(pagePath,concat([packet(header),packet(field(7,mixed))]));
  const mixedFile=new File([zipStore([...files])],'Mixed brush.goodnotes');
  await assert.rejects(convert(mixedFile,'note'),error=>{
    assert.equal(error.report.failureObjects[0].page,1);
    assert.equal(error.report.failureObjects[0].type,'Goodnotes 胶带');
    assert.equal(error.report.failureObjects[0].sourceObjectId,before.sourceId);
    return true;
  });
});

test('Goodnotes retains a translucent native fill above overlapping tape',async()=>{
  const tape={...stroke([[20,30],[100,35]],[12,12],'#885533',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const fixture=await exportGoodNotes(documentModel('Fill and tape',[sheet([200,300],null,[tape])]),{nativeTape:true});
  const files=await unzip(fixture.bytes);
  const pagePath=[...files.keys()].find(path=>path.startsWith('notes/'));
  const rows=records(files.get(pagePath));
  const id='00000000-0000-4000-8000-000000000009';
  const point=([x,y])=>pairs(x,y);
  const vertices=[[24,20],[80,20],[80,50],[24,50]];
  const geometry=field(1,concat(vertices.map(xy=>field(1,point(xy)))));
  const box=concat([field(1,point(vertices[0])),field(2,point([56,30]))]);
  const fill=concat([real(1,.2),real(2,.4),real(3,.8),real(4,.25)]);
  rows.push(field(1,id),field(9,concat([field(1,id),field(2,box),field(4,geometry),field(7,fill),field(18,24)])));
  files.set(pagePath,concat(rows.map(packet)));
  const {bytes,report}=await convert(new File([zipStore([...files])],'Fill and tape.goodnotes'),'goodnotes',{roundTrip:true});
  const [page]=(await importGoodNotes(await unzip(bytes),'Fill and tape')).pages;
  assert.deepEqual(page.annotations.map(item=>item.brush??item.kind),['tape','shape']);
  assert.deepEqual(page.annotations[1].points,vertices);
  assert.equal(page.annotations[1].fillOpacity,.25);
  assert.equal(report.nativeObjects.shape,1);
  assert.equal(report.nativeObjects.tape,1);
  assert.equal(report.pdfBackgroundObjects,0);
  const source=await importGoodNotes(files,'Fill and tape');
  const exported=await unzip(bytes);
  const exportedPath=[...exported.keys()].find(path=>path.startsWith('notes/'));
  const exportedRows=records(exported.get(exportedPath));
  const shapeRecord=exportedRows.findIndex((row,index)=>index%2===1 && new Wire(row).data(9).length);
  assert.notEqual(shapeRecord,-1);
  const shape=new Wire(exportedRows[shapeRecord]).sub(9);
  const tampered=concat([field(1,shape.text(1)),...shape.all(2).map(data=>field(2,data)),
    field(4,shape.data(4)),field(7,concat([real(1,.2),real(2,.4),real(3,.8),real(4,.5)])),
    field(15,shape.data(15)),field(18,24)]);
  exportedRows[shapeRecord]=field(9,tampered);
  exported.set(exportedPath,concat(exportedRows.map(packet)));
  await assert.rejects(verifyExportReadback(zipStore([...exported]),'goodnotes',source.name,source,
    report.objectEncoding,report.pdfBackgrounds),error=>{
    assert.equal(error.objectIssues.length,1);
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.sourceObjectId,id);
    assert.equal(issue.targetObjectId,shape.text(1));
    assert.match(issue.reason,/填色图形的原生字段与源记录不一致/);
    return true;
  });
});

for(const kind of Object.keys(writers)) test(kind+' same-format PDF background round trip',async()=>{
  const source=await convert(new File([await matrixPdf],'round-trip.pdf'),kind);
  const file=new File([source.bytes],outputName('round-trip.pdf',kind,new Set()));
  assert.ok(!targets(kind).includes(kind));
  const result=await convert(file,kind,{roundTrip:true});
  assert.equal(result.report.source,kind);
  assert.equal(result.report.directionStatus.label.includes('未完成实际软件验证'),true);
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.objectTraceCoverage.status,'complete');
  await checkMatrixPaper(kind,result.bytes);
});

for(const [kind,write] of Object.entries({...writers,pdf:model=>makePdf(model)})) {
  const ink=stroke([[18,24],[72,61],[121,44]],[.7,2.4,1.1],'#294f8a',.82);
  const label={kind:'text',sourceId:'trace-label',text:'Trace QA',rect:[18,80,118,106],fontKey:'Arial',fontSize:14,
    color:'#18324a',opacity:1,align:'left'};
  const sourceModel=documentModel('Trace coverage',[sheet([200,280],null,[ink,label])]);
  const native=await write(sourceModel);
  const sourceBytes=native.bytes??native;
  const sourceKindName=kind==='pdf'?'pdf':kind;
  for(const target of targets(sourceKindName)) test(kind+' → '+target+' traces every nonempty model object',async()=>{
    const reopened=await convert(new File([sourceBytes],outputName('Trace coverage',sourceKindName,new Set())),target);
    assert.equal(reopened.report.objectTraceCoverage.status,'complete',kind+' → '+target);
    assert.equal(reopened.report.objectTraceCoverage.expectedModelObjects,reopened.report.modelObjects.total,kind+' → '+target);
    assert.equal(reopened.report.objectTraceCoverage.tracedModelObjects,reopened.report.modelObjects.total,kind+' → '+target);
    assert.deepEqual(reopened.report.objectTraceCoverage.missing,[],kind+' → '+target);
    assert.deepEqual(reopened.report.objectTraceCoverage.duplicates,[],kind+' → '+target);
    assert.deepEqual(reopened.report.objectTraceCoverage.unexpected,[],kind+' → '+target);
    assert.deepEqual(reopened.report.objectTraceCoverage.invalid,[],kind+' → '+target);
    assert.deepEqual(reopened.report.objectTraceCoverage.identityMismatches,[],kind+' → '+target);
  });
}

for (const kind of ['note','hinote']) test(kind+' → PDF preserves a complete original background',async()=>{
  const original=await matrixPdf;
  const source=await convert(new File([original],'round-trip.pdf'),kind);
  const output=await convert(new File([source.bytes],'round-trip.'+kind),'pdf');
  assert.deepEqual(output.bytes,original);
});

test('original PDF reuse requires every original page in its original position',async()=>{
  const {originalPdfForPages}=await import('../src/pdf.js');
  const pdf=await readPdf(await matrixPdf);
  const bytes=await matrixPdf;
  const full=pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index,originalBytes:bytes}));
  assert.deepEqual(originalPdfForPages(full),bytes);
  assert.equal(originalPdfForPages([full[1]]),null);
  assert.equal(originalPdfForPages([full[1],full[0]]),null);
  assert.equal(originalPdfForPages([full[0],full[0]]),null);
});

test('PDF same-format PDF background round trip',async()=>{
  const source=await matrixPdf;
  const file=new File([source],'round-trip.pdf');
  await assert.rejects(convert(file,'pdf'),/暂不支持此转换方向/);
  const {bytes,report,note}=await convert(file,'pdf',{roundTrip:true});
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.pdfByteVerification,{reference:'source-pdf',status:'identical'});
  assert.equal(report.appVerification,'not-tested');
  assert.match(note,/导出 PDF 与输入 PDF 字节一致/);
  await checkMatrixPaper('pdf',bytes);
  assert.deepEqual(bytes,source);
});

test('PDF document and page attachments survive a rebuild and notebook archive conversion',async()=>{
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([200,300]);
  first.drawText('Page');
  first.drawLine({start:{x:20,y:20},end:{x:80,y:70},thickness:2});
  const page=pdf.addPage([200,300]);
  page.setRotation(degrees(90));
  const payload=Uint8Array.of(9,8,7);
  await pdf.attach(payload,'资料.txt',{mimeType:'text/plain'});
  const pagePayload=Uint8Array.of(4,5,6);
  const stream=pdf.context.register(pdf.context.flateStream(pagePayload,{Type:'EmbeddedFile'}));
  const spec=pdf.context.register(pdf.context.obj({Type:'Filespec',F:PDFString.of('page.txt'),EF:{F:stream}}));
  const annotation=pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'FileAttachment',FS:spec,Rect:[12,34,48,70]}));
  page.node.addAnnot(annotation);
  const file=new File([await pdf.save()],'attachments.pdf');
  const rebuilt=await convert(file,'pdf',{roundTrip:true,editablePdf:true});
  assert.equal(rebuilt.report.readbackVerification.verifiedPdfDocumentAttachments,1);
  assert.equal(rebuilt.report.readbackVerification.verifiedPdfPageAttachments,1);
  for (const target of ['goodnotes','starnote','hinote','marginpkg']) {
    for (const editablePdf of [false,true]) {
      const {bytes,report}=await convert(file,target,{editablePdf});
      assert.deepEqual(report.embeddedFileCounts,{parsed:2,exported:2,omitted:0},target);
      assert.ok(report.embeddedFiles.every(item=>item.storage==='pdf-background-attachment' &&
        item.clientVisible==='unverified'),target);
      assert.deepEqual(report.readbackVerification.verifiedPdfBackgroundAttachments.map(item=>[item.page,item.scope]),
        [[1,'document'],[2,'page']],target);
      const papers=[];
      for (const data of (await unzip(bytes)).values()) {
        if (new TextDecoder().decode(data.subarray(0,5))==='%PDF-') papers.push(await readPdf(data));
      }
      const documentFiles=papers.flatMap(paper=>readPdfDocumentAttachments(paper));
      const pageFiles=papers.flatMap(paper=>readPdfDocumentAttachments(paper,{pageAnnotations:true}));
      assert.equal(documentFiles.length,1,target);
      assert.equal(pageFiles.length,1,target);
      assert.deepEqual(documentFiles[0].bytes,payload,target);
      assert.deepEqual(pageFiles[0].bytes,pagePayload,target);
      const suffix=target==='starnote' ? 'note' : target;
      const roundTrip=await convert(new File([bytes],'attachments.'+suffix),'pdf');
      const restored=await readPdf(roundTrip.bytes);
      const restoredDocuments=readPdfDocumentAttachments(restored);
      const restoredPages=readPdfDocumentAttachments(restored,{pageAnnotations:true});
      assert.equal(restoredDocuments.length,1,target);
      assert.equal(restoredPages.length,1,target);
      assert.deepEqual(restoredDocuments[0].bytes,payload,target);
      assert.deepEqual(restoredPages[0].bytes,pagePayload,target);
      assert.equal(restoredPages[0].page,2,target);
      assert.ok(restoredPages[0].rect.every((value,axis)=>Math.abs(value-[34,12,70,48][axis])<0.02),target);
      assert.equal(roundTrip.report.embeddedFileCounts.exported,2,target);
      if (!editablePdf) {
        const notebook=new File([bytes],'attachments.'+suffix);
        for (const next of [...targets(target).filter(format=>format!=='pdf'),target]) {
          const direction=target+' → '+next;
          const converted=await convert(notebook,next,{roundTrip:target===next});
          assert.deepEqual(converted.report.readbackVerification.verifiedBackgroundDocumentAttachments,
            [{page:1,name:'资料.txt',mimeType:'text/plain',size:3,clientOpen:'not-tested'}],direction);
          const roundTrip=await convert(new File([converted.bytes],outputName(notebook.name,next,new Set())),'pdf');
          const reopened=await readPdf(roundTrip.bytes);
          assert.deepEqual(readPdfDocumentAttachments(reopened).map(file=>file.bytes),[payload],direction);
          assert.deepEqual(readPdfDocumentAttachments(reopened,{pageAnnotations:true}).map(file=>[file.page,file.bytes]),
            [[2,pagePayload]],direction);
        }
      }
    }
  }
  for(const target of ['note','freenotes']) {
    const {bytes,report}=await convert(file,target);
    assert.equal(report.readbackVerification.verifiedAttachments,2,target);
    assert.equal(report.embeddedFiles[0].sourceScope,'document',target);
    const {embeddedFiles:[attachment,pageAttachment]}=await readers[target](await unzip(bytes),'attachments');
    assert.equal(attachment.page,1,target);
    assert.equal(attachment.name,'资料.txt',target);
    assert.equal(attachment.mimeType,'text/plain',target);
    assert.deepEqual(attachment.bytes,payload,target);
    assert.equal(pageAttachment.page,2,target);
    assert.deepEqual(pageAttachment.rect,[34,12,70,48],target);
    assert.deepEqual(pageAttachment.bytes,pagePayload,target);
    const roundTrip=await convert(new File([bytes],target==='note'?'attachments.note':'attachments.freenotes'),'pdf');
    assert.equal(roundTrip.report.readbackVerification.verifiedAttachments,2,target);
    assert.equal(roundTrip.report.embeddedFileCounts.exported,2,target);
    const restoredPdf=await readPdf(roundTrip.bytes);
    assert.equal(restoredPdf.getPage(1).node.Annots().size(),1,target);

    const edited=await unzip(bytes);
    const manifest=[...edited.keys()].find(path=>path.endsWith('/Attachments/manifest.json'));
    const rows=JSON.parse(new TextDecoder().decode(edited.get(manifest)));
    const moved=rows.find(row=>row.page===2);
    assert.deepEqual(moved.originalPdfRect,[34,12,70,48],target);
    moved.rect=[50,25,86,61];
    edited.set(manifest,new TextEncoder().encode(JSON.stringify(rows)));
    const movedPdf=await convert(new File([zipStore([...edited])],target==='note'?'moved.note':'moved.freenotes'),'pdf');
    assert.equal(movedPdf.report.readbackVerification.verifiedAttachments,2,target);
    const movedPage=(await readPdf(movedPdf.bytes)).getPage(1);
    assert.equal(movedPage.node.Annots().size(),1,target);
    assert.equal(String(movedPage.node.Annots().lookup(0).get(PDFName.of('Rect'))),'[ 25 50 61 86 ]',target);
  }
});

test('FreeNotes PDF appearance fallback keeps attachments through Notability round trip',async()=>{
  const size=[200,300];
  const pen=stroke([[20,25],[70,45]],[2,2],'#123456',1);
  const sourceModel=documentModel('Fallback attachments',[
    sheet(size,null,[{...stroke([[15,20],[60,30]],[2,3],'#345678',1),brush:'tape'}]),
    sheet(size,null,[pen]),
  ]);
  sourceModel.pages[0].embeddedFiles=[{page:1,name:'source.txt',mimeType:'text/plain',
    bytes:Uint8Array.of(1,3,5,7),rect:[0,0,36,36],documentAttachment:true}];
  sourceModel.pages[1].embeddedFiles=[{page:2,name:'page.txt',mimeType:'text/plain',
    bytes:Uint8Array.of(2,4,6,8),rect:[12,18,48,54]}];
  const files=await unzip((await exportFreeNotes(sourceModel)).bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/')&&path.endsWith('.dat'));
  const packet=files.get(layer);
  const page=new Wire(packet),row=new Wire(page.data(3)),object=new Wire(row.data(2));
  const ink=new Wire(object.data(1)),style=new Wire(ink.data(2));
  const replace=(wire,key,bytes)=>concat([...wire.fields].flatMap(([id,values])=>
    (id===key?[bytes]:values).map(value=>field(id,value))));
  files.set(layer,replace(page,3,replace(row,2,replace(object,1,replace(ink,2,
    concat([ink.data(2),field(5,'fixture-pattern')]))))));
  const input=new File([zipStore([...files])],'fallback-attachments.freenotes');
  const companion=await PDFDocument.create();
  companion.addPage(size).drawText('Unsupported patterned tape appearance',{x:15,y:250});
  companion.addPage(size).drawText('Page with editable ink',{x:15,y:250});
  await companion.attach(Uint8Array.of(1,3,5,7),'source.txt',{mimeType:'text/plain'});
  await companion.attach(Uint8Array.of(9,8,7),'source.txt',{mimeType:'text/plain'});
  await companion.attach(Uint8Array.of(6,5),'companion.bin',{mimeType:'application/octet-stream'});
  const {bytes,report}=await convert(input,'note',{appearancePdf:new Blob([await companion.save()])});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.readbackVerification.verifiedAttachments,2);
  assert.equal(report.appearancePages[0].page,1);
  const restored=await importNotability(await unzip(bytes),'Fallback attachments');
  assert.deepEqual(restored.pages[0].annotations,[]);
  assert.equal(restored.pages[1].annotations[0].kind,'stroke');
  assert.deepEqual(restored.embeddedFiles.map(item=>[item.page,item.name,item.rect]),[
    [1,'source.txt',[0,0,36,36]],[2,'page.txt',[12,18,48,54]],
  ]);
  assert.deepEqual(restored.embeddedFiles.map(item=>[...item.bytes]),[[1,3,5,7],[2,4,6,8]]);
  const attachments=pdf=>readPdfDocumentAttachments(pdf).map(({name,mimeType,bytes})=>[name,mimeType,[...bytes]]).sort();
  const expected=[['companion.bin','application/octet-stream',[6,5]],
    ['source.txt','text/plain',[1,3,5,7]],['source.txt','text/plain',[9,8,7]]];
  assert.deepEqual(attachments(restored.pages[0].paper.pdf),expected);
  assert.deepEqual(report.readbackVerification.verifiedCompanionDocumentAttachments.map(({name,clientOpen})=>
    [name,clientOpen]).sort(),expected.map(([name])=>[name,'not-tested']));
  const roundTrip=await convert(new File([bytes],'fallback-attachments.note'),'pdf');
  assert.equal(roundTrip.report.readbackVerification.verifiedAttachments,2);
  const pdf=await readPdf(roundTrip.bytes);
  assert.deepEqual(attachments(pdf),expected);
  assert.equal(pdf.getPage(1).node.Annots().size(),1);
});

test('rebuilt PDFs give same-named document attachments distinct lookup keys',async()=>{
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]).drawText('Page',{x:20,y:250});
  for (const [name,byte] of [['资料.txt',1],['资料.txt',2],['资料.txt (2)',3]]) {
    await pdf.attach(Uint8Array.of(byte),name,{mimeType:'text/plain'});
  }
  const source=new File([await pdf.save()],'same-names.pdf');
  const notebook=await convert(source,'note');
  const outputs=[await convert(source,'pdf',{roundTrip:true,editablePdf:true}),
    await convert(new File([notebook.bytes],'same-names.note'),'pdf')];
  for (const {bytes} of outputs) {
    const restored=await readPdf(bytes);
    const key=PDFName.of;
    const entries=restored.catalog.lookup(key('Names')).lookup(key('EmbeddedFiles')).lookup(key('Names'));
    const actual=[];
    for (let index=0;index<entries.size();index+=2) {
      const spec=entries.lookup(index+1);
      const data=decodePDFRawStream(spec.lookup(key('EF')).lookup(key('F'))).decode();
      actual.push([entries.lookup(index).decodeText(),spec.lookup(key('UF')).decodeText(),data[0]]);
    }
    assert.deepEqual(actual,[['资料.txt','资料.txt',1],['资料.txt (2)','资料.txt (2)',3],['资料.txt (3)','资料.txt',2]]);
  }
});

test('PDF readback rejects changed original bytes even when page sizes agree',async()=>{
  const original=await PDFDocument.create();
  original.addPage([300,400]).drawText('First');
  original.addPage([300,400]).drawText('Second');
  const bytes=await original.save();
  const pdf=await readPdf(bytes);
  const model=documentModel('Exact PDF',pdf.getPages().map((page,index)=>
    sheet(pageSize(page),{pdf,index,originalBytes:bytes})),bytes);
  for (const change of [
    pdf=>{const first=pdf.getPage(0); pdf.removePage(0); pdf.addPage(first);},
    pdf=>pdf.getPage(0).setRotation(degrees(180)),
    pdf=>pdf.getPage(0).setCropBox(12,15,270,350),
  ]) {
    const altered=await readPdf(bytes);
    change(altered);
    await assert.rejects(verifyExportReadback(await altered.save(),'pdf',model.name,model),/原始 PDF 字节不一致/);
  }
});

test('rebuilt PDF readback checks scaled crop origin and rotation independently of size',async()=>{
  const original=await PDFDocument.create();
  const source=original.addPage([300,400]);
  source.setCropBox(10,20,270,340);
  source.setTrimBox(15,25,250,320);
  source.setBleedBox(12,22,265,335);
  source.setArtBox(17,30,240,310);
  source.setRotation(degrees(270));
  source.drawText('Background');
  const paper=await readPdf(await original.save());
  const model=documentModel('Scaled PDF',[sheet([800,600],{pdf:paper,index:0})]);
  const bytes=await makePdf(model);
  const ok=await verifyExportReadback(bytes,'pdf',model.name,model);
  assert.deepEqual(ok.pdfPageGeometryVerifiedPages,[1]);
  for (const change of [
    pdf=>pdf.getPage(0).setCropBox(21,40,540,680),
    pdf=>pdf.getPage(0).setTrimBox(31,50,500,640),
    pdf=>pdf.getPage(0).setBleedBox(25,44,530,670),
    pdf=>pdf.getPage(0).setArtBox(35,60,480,620),
    pdf=>pdf.getPage(0).setRotation(degrees(90)),
  ]) {
    const altered=await readPdf(bytes);
    change(altered);
    await assert.rejects(verifyExportReadback(await altered.save(),'pdf',model.name,model),error=>{
      assert.equal(error.objectIssue?.page,1);
      assert.match(error.message,/裁切框或旋转不一致/);
      return true;
    });
  }
});

test('PDF export remaps nested outlines when pages are reordered or excluded',async()=>{
  const {makePdfWithLinkReport}=await import('../src/pdf.js');
  const source=await PDFDocument.create();
  const [first,second,third]=Array.from({length:3},()=>source.addPage([200,300]));
  const {context}=source, name=PDFName.of;
  const root=context.obj({Type:'Outlines',Count:2});
  const rootRef=context.register(root);
  const chapter=context.obj({Parent:rootRef,Title:PDFHexString.fromText('章节'),Count:-1,Dest:[first.ref,'Fit']});
  const chapterRef=context.register(chapter);
  const sectionRef=context.register(context.obj({Parent:chapterRef,Title:PDFHexString.fromText('小节'),
    A:{S:'GoTo',D:name('section')}}));
  const thirdRef=context.register(context.obj({Parent:rootRef,Title:PDFHexString.fromText('附录'),
    Prev:chapterRef,Dest:[third.ref,'Fit']}));
  root.set(name('First'),chapterRef);
  root.set(name('Last'),thirdRef);
  chapter.set(name('First'),sectionRef);
  chapter.set(name('Last'),sectionRef);
  chapter.set(name('Next'),thirdRef);
  source.catalog.set(name('Outlines'),rootRef);
  source.catalog.set(name('Dests'),context.obj({section:[second.ref,'XYZ',20,250,1]}));
  const bytes=await source.save();
  const pdf=await readPdf(bytes);
  const model=documentModel('Outline QA',pdf.getPages().map((page,index)=>
    sheet(index===1 ? [400,600] : pageSize(page),{pdf,index})));

  const output=await makePdfWithLinkReport(model,[2,1],{writePageBookmarks:true});
  const restored=await readPdf(output.bytes);
  const rebuiltRoot=restored.catalog.lookup(name('Outlines'));
  const rebuiltChapter=rebuiltRoot.lookup(name('First'));
  const rebuiltSection=rebuiltChapter.lookup(name('First'));
  assert.equal(rebuiltRoot.get(name('First')),rebuiltRoot.get(name('Last')));
  assert.equal(rebuiltChapter.lookup(name('Title')).decodeText(),'章节');
  assert.equal(rebuiltChapter.lookup(name('Count')).asNumber(),-1);
  assert.equal(rebuiltChapter.lookup(name('Dest')).get(0),restored.getPage(1).ref);
  assert.equal(rebuiltSection.lookup(name('Title')).decodeText(),'小节');
  const destination=rebuiltSection.lookup(name('Dest'));
  assert.equal(destination.get(0),restored.getPage(0).ref);
  assert.equal(destination.get(1).toString(),'/XYZ');
  assert.deepEqual(destination.asArray().slice(2).map(value=>value.asNumber()),[40,500,1]);
  assert.equal(output.omittedPdfOutlines,1);

  // Native ink forces the public conversion path to rebuild the embedded PDF.
  const notebook=documentModel('Outline QA',pdf.getPages().map((page,index)=>sheet(pageSize(page),
    {pdf,index,originalBytes:bytes},index===0 ? [stroke([[20,20],[60,60]],[2,2],'#000000',1)] : [])),bytes);
  const note=await exportNotability(notebook);
  const converted=await convert(new File([note.bytes],'outline.note'),'pdf');
  const exported=await readPdf(converted.bytes);
  const exportedChapter=exported.catalog.lookup(name('Outlines')).lookup(name('First'));
  assert.equal(exportedChapter.lookup(name('First')).lookup(name('Dest')).get(0),exported.getPage(1).ref);
  assert.equal(exportedChapter.lookup(name('Next')).lookup(name('Dest')).get(0),exported.getPage(2).ref);
  assert.equal(converted.report.omittedPdfOutlines,undefined);

  notebook.pageOrder=[2,1];
  const rebuiltNote=await exportNotability(notebook);
  assert.equal(rebuiltNote.pdfBackgrounds[0].method,'rebuilt');
  assert.equal(rebuiltNote.omittedPdfOutlines,1);
  const reopenedNote=await importNotability(await unzip(rebuiltNote.bytes),'Outline QA');
  const rebuiltPaper=reopenedNote.pages[0].paper.pdf;
  const embeddedChapter=rebuiltPaper.catalog.lookup(name('Outlines')).lookup(name('First'));
  assert.equal(embeddedChapter.lookup(name('Dest')).get(0),rebuiltPaper.getPage(1).ref);
  assert.equal(embeddedChapter.lookup(name('First')).lookup(name('Dest')).get(0),rebuiltPaper.getPage(0).ref);
  assert.equal(reopenedNote.pages[1].annotations.filter(item=>item.kind==='stroke').length,1);

  const goodnotes=await convert(new File([output.bytes],'Outline QA.pdf'),'goodnotes');
  assert.equal(goodnotes.report.omittedPdfOutlines,2);
  const reopenedGoodnotes=await importGoodNotes(await unzip(goodnotes.bytes),'Outline QA');
  for (const {paper} of reopenedGoodnotes.pages) {
    const chapter=paper.pdf.catalog.lookup(name('Outlines')).lookup(name('First'));
    const entry=chapter.has(name('Dest')) ? chapter : chapter.lookup(name('First'));
    assert.equal(entry.lookup(name('Dest')).get(0),paper.pdf.getPage(paper.index).ref);
  }

  for (const [target,write] of Object.entries({freenotes:exportFreeNotes,hinote:exportHiNote,marginpkg:exportMarginNote,starnote:exportStarNote})) {
    const output=await write(notebook);
    assert.equal(output.omittedPdfOutlines,1,target);
    const restored=await readers[target](await unzip(output.bytes),'Outline QA',{linkedPdf:true});
    const [{paper:firstPaper},{paper:secondPaper}]=restored.pages;
    assert.equal(firstPaper.pdf,secondPaper.pdf,target);
    const chapter=firstPaper.pdf.catalog.lookup(name('Outlines')).lookup(name('First'));
    assert.equal(chapter.lookup(name('Dest')).get(0),secondPaper.pdf.getPage(secondPaper.index).ref,target);
    assert.equal(chapter.lookup(name('First')).lookup(name('Dest')).get(0),firstPaper.pdf.getPage(firstPaper.index).ref,target);
  }
});

test('Huawei PDF navigation follows source pages through reordering, repetition and exclusion',async()=>{
  const rect=[10,20,30,40], area=[50,60,100,120];
  const pages=Array.from({length:3},()=>sheet([200,300]));
  pages[0].links=[{rect,target:1,area}];
  pages[1].links=[{rect,target:1,area},{rect,target:0,area},{rect,target:2,area}];
  const model=documentModel('Reordered Huawei links',pages);
  model.pageOrder=[2,1,2];
  const output=await exportHiNote(model);
  const restored=await importHiNote(await unzip(output.bytes),'Reordered Huawei links');
  const pdfPages=restored.pages.map(({paper})=>paper.pdf.getPage(paper.index));
  assert.equal(pdfPages.length,3);
  assert.deepEqual(output.omittedPageLinks,[{page:1,count:1},{page:3,count:1}]);
  const expected=[[0,1],[0],[2,1]];
  for (const [index,page] of pdfPages.entries()) {
    const destinations=page.node.Annots().asArray().map(ref=>page.doc.context.lookup(ref).lookup(PDFName.of('Dest')));
    assert.deepEqual(destinations.map(dest=>dest.get(0)),expected[index].map(target=>pdfPages[target].ref));
    for (const dest of destinations) {
      assert.equal(dest.get(1).toString(),'/FitR');
      assert.deepEqual(dest.asArray().slice(2).map(value=>value.asNumber()),[50,180,100,240]);
    }
  }
});

test('rebuilt PDF readback rejects a swap of two same-size pages with different content',async()=>{
  const {makePdfWithLinkReport}=await import('../src/pdf.js');
  const source=await PDFDocument.create();
  const firstPage=source.addPage([300,400]);
  firstPage.drawText('First');
  const image=await source.embedPng(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  firstPage.drawImage(image,{x:24,y:32,width:48,height:48});
  const appearance=source.context.register(source.context.flateStream('0 0 20 20 re f',{
    Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{},
  }));
  firstPage.node.addAnnot(source.context.register(source.context.obj({
    Type:'Annot',Subtype:'Square',Rect:[20,30,40,50],AP:{N:appearance},
  })));
  source.addPage([300,400]).drawText('Second');
  const pdf=await readPdf(await source.save());
  const model=documentModel('Same-size PDF',pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index})));
  const {bytes,pdfPageRecords}=await makePdfWithLinkReport(model,model.pageOrder,{verifyPages:true});
  const verify=bytes=>verifyExportReadback(bytes,'pdf',model.name,model,undefined,undefined,
    [],[],[],undefined,model,pdfPageRecords);
  assert.deepEqual((await verify(bytes)).pdfPageRecordVerifiedPages,[1,2]);
  const swapped=await readPdf(bytes);
  const first=swapped.getPage(0);
  swapped.removePage(0);
  swapped.addPage(first);
  await assert.rejects(verify(await swapped.save()),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.match(error.message,/页序或内容流引用不一致/);
    return true;
  });
  const changed=await readPdf(bytes);
  const key=PDFName.of('Contents');
  changed.getPage(0).node.set(key,changed.getPage(1).node.get(key));
  await assert.rejects(verify(await changed.save()),/页序或内容流引用不一致/);
  const overwritten=await readPdf(bytes);
  const contentRef=overwritten.getPage(0).node.Contents().get(0);
  overwritten.context.assign(contentRef,overwritten.context.flateStream('0 0 40 40 re f'));
  await assert.rejects(verify(await overwritten.save()),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.match(error.message,/回读内容流与导出前的内容不一致/);
    return true;
  });
  for (const category of ['Font','XObject']) {
    const modified=await readPdf(bytes);
    const resources=modified.getPage(0).node.Resources().lookup(PDFName.of(category));
    const object=resources.lookup(resources.keys()[0]);
    if (category==='Font') object.set(PDFName.of('BaseFont'),PDFName.of('Courier'));
    else object.contents=Uint8Array.from(object.getContents(),(byte,index)=>index===0 ? byte^1 : byte);
    await assert.rejects(verify(await modified.save()),error=>{
      assert.equal(error.objectIssue?.page,1,category);
      assert.match(error.message,/回读页面的绘制资源与导出前的内容不一致/,category);
      return true;
    });
  }
  for (const [field,value] of Object.entries({CropBox:[10,20,290,380],Rotate:180,UserUnit:2,
    Group:{S:'Transparency',I:true,CS:'DeviceRGB'}})) {
    const modified=await readPdf(bytes);
    modified.getPage(0).node.set(PDFName.of(field),modified.context.obj(value));
    await assert.rejects(verify(await modified.save()),error=>{
      assert.equal(error.objectIssue?.page,1,field);
      assert.match(error.message,/裁切、旋转、单位或透明度组/,field);
      return true;
    });
  }
  for (const change of ['remove','move','replace appearance']) {
    const modified=await readPdf(bytes);
    const page=modified.getPage(0), annotations=page.node.Annots();
    const annotation=annotations.lookup(0);
    if (change==='remove') annotations.remove(0);
    else if (change==='move') annotation.set(PDFName.of('Rect'),modified.context.obj([25,30,45,50]));
    else {
      const ref=annotation.lookup(PDFName.of('AP')).get(PDFName.of('N'));
      modified.context.assign(ref,modified.context.flateStream('0 0 20 20 re S',{
        Type:'XObject',Subtype:'Form',BBox:[0,0,20,20],Resources:{},
      }));
    }
    await assert.rejects(verify(await modified.save()),error=>{
      assert.equal(error.objectIssue?.page,1,change);
      assert.equal(error.objectIssue?.type,'PDF 批注',change);
      return true;
    });
  }
});

test('rebuilt PDF readback rejects changed internal and external link destinations',async()=>{
  const {makePdfWithLinkReport}=await import('../src/pdf.js');
  const first=sheet([200,300]), second=sheet([200,300]);
  first.links=[{rect:[10,20,30,40],target:1,area:[50,60,100,120]},
    {rect:[10,50,30,70],url:'https://example.com/original'}];
  const model=documentModel('Link destinations',[first,second]);
  const {bytes,pdfPageRecords}=await makePdfWithLinkReport(model,model.pageOrder,{verifyPages:true});
  const verify=bytes=>verifyExportReadback(bytes,'pdf',model.name,model,undefined,undefined,
    [],[],[],undefined,model,pdfPageRecords);
  assert.deepEqual((await verify(bytes)).pdfPageRecordVerifiedPages,[1,2]);
  for (const change of ['page','coordinates','url']) {
    const pdf=await readPdf(bytes);
    const links=pdf.getPage(0).node.Annots();
    if (change==='url') links.lookup(1).lookup(PDFName.of('A')).set(PDFName.of('URI'),PDFString.of('https://example.com/changed'));
    else links.lookup(0).set(PDFName.of('Dest'),pdf.context.obj([
      pdf.getPage(change==='page'?0:1).ref,'FitR',51,180,100,240,
    ]));
    await assert.rejects(verify(await pdf.save()),error=>{
      assert.equal(error.objectIssue?.page,1,change);
      assert.equal(error.objectIssue?.type,'PDF 链接',change);
      return true;
    });
  }
});

test('StarNote preserves notebook link destinations across PDF resources, reordering and repeated pages',async()=>{
  const source=await PDFDocument.create();
  const original=source.addPage([200,300]);
  original.drawRectangle({x:10,y:20,width:45,height:50});
  const sibling=source.addPage([180,250]);
  original.node.addAnnot(source.context.register(source.context.obj({Type:'Annot',Subtype:'Link',
    Rect:[1,2,3,4],Dest:[sibling.ref,'Fit']})));
  const originalBytes=await source.save();
  const pdf=await readPdf(originalBytes);
  const first=sheet([200,300],{pdf,index:0,originalBytes});
  const second=sheet([240,150],null,[stroke([[10,15],[40,25]],[2,2],'#123456',1)]);
  first.links=[
    {rect:[10,20,30,40],target:1,area:[50,60,100,120]},
    {rect:[10,50,30,70],target:0,area:[0,0,80,90]},
    {rect:[10,80,30,100],url:'https://example.com/link'},
    {rect:[10,110,30,130],target:3,area:[0,0,10,10]},
  ];
  const model=documentModel('StarNote notebook links',[first,second,
    sheet([180,250],{pdf,index:1,originalBytes}),sheet([150,240])]);
  model.pageOrder=[2,1,3,1];
  const output=await exportStarNote(model);
  assert.deepEqual(output.omittedPageLinks,[{page:2,count:1},{page:4,count:1}]);
  assert.deepEqual(output.omittedLinkDetails.map(({page,annotation,notebookTargetPage,reason})=>
    [page,annotation,notebookTargetPage,reason]),[[2,4,4,'no-exportable-destination'],[4,4,4,'no-exportable-destination']]);
  const {pages}=await importStarNote(await unzip(output.bytes),model.name);
  assert.deepEqual(pages.map(page=>page.size),[[240,150],[200,300],[180,250],[200,300]]);
  assert.ok(pages.every(page=>page.paper.pdf===pages[0].paper.pdf));
  assert.equal(pages[0].annotations.length,1);
  const embedded=pages[0].paper.pdf;
  for (const index of [1,3]) {
    const links=embedded.getPage(pages[index].paper.index).node.Annots();
    assert.equal(links.size(),4);
    const jump=links.lookup(1);
    const toPage=outputIndex=>embedded.getPage(pages[outputIndex].paper.index).ref;
    assert.equal(links.lookup(0).lookup(PDFName.of('Dest')).get(0),toPage(2));
    assert.equal(jump.lookup(PDFName.of('Dest')).get(0),toPage(0));
    assert.equal(String(jump.lookup(PDFName.of('Rect'))),'[ 10 260 30 280 ]');
    assert.equal(links.lookup(2).lookup(PDFName.of('Dest')).get(0),toPage(index));
    assert.equal(links.lookup(3).lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),
      'https://example.com/link');
  }
});

test('readback fails when an exported source PDF background has no mapping',async()=>{
  const source=await matrixPdf;
  const file=new File([source],'background.pdf');
  const modelOutput=await convert(file,'hinote');
  const model=(await importHiNote(await unzip(modelOutput.bytes),'background')).pages;
  const sourceModel=documentModel('background',model,source);
  await assert.rejects(verifyExportReadback(modelOutput.bytes,'hinote','background',sourceModel,
    modelOutput.report.objectEncoding,undefined),error=>{
    assert.deepEqual(error.objectIssues,[1,2].map(page=>({page,sourcePage:page,type:'PDF 底图',
      reason:'导出计划缺少 PDF 底图的资源和页码映射'})));
    return true;
  });
});

test('readback fails when a generated PDF object background has no resource mapping',async()=>{
  const model=documentModel('Generated background',[sheet([120,160],null,[
    {...stroke([[20,30],[80,90]],[2,2],'#123456',1),airbrush:true},
  ])]);
  const output=await exportNotability(model);
  assert.equal(output.objectEncoding[0].method,'pdf-background');
  assert.equal(output.pdfBackgrounds.length,1);
  await assert.rejects(verifyExportReadback(output.bytes,'note',model.name,model,output.objectEncoding,undefined),error=>{
    assert.deepEqual(error.objectIssues,[{page:1,sourcePage:1,type:'PDF 底图',
      reason:'导出计划缺少 PDF 底图的资源和页码映射'}]);
    return true;
  });
});

test('Notability readback rejects a replaced rebuilt PDF at the same resource and page',async()=>{
  const source=await PDFDocument.create();
  source.addPage([200,300]).drawRectangle({x:20,y:30,width:40,height:50});
  const model=documentModel('Rebuilt background',[sheet([200,300],{pdf:source,index:0})]);
  const output=await exportNotability(model);
  const verify=(bytes,pdfResources=output.pdfResources)=>verifyExportReadback(bytes,'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds,[],[],[],pdfResources);
  assert.deepEqual((await verify(output.bytes)).packagedPdfVerifiedPages,[1]);
  await assert.rejects(verify(output.bytes,new Map()),error=>
    error.objectIssues?.[0].page===1 && /缺少 PDF 底图打包前的资源字节/.test(error.message));
  const files=await unzip(output.bytes);
  const replacement=await PDFDocument.create();
  replacement.addPage([200,300]).drawRectangle({x:90,y:100,width:20,height:30});
  files.set(output.pdfBackgrounds[0].resource,await replacement.save());
  await assert.rejects(verify(zipStore([...files])),error=>
    error.objectIssues?.[0].page===1 && /打包前生成的内容不一致/.test(error.message));
});

for (const [target,write] of [['goodnotes',exportGoodNotes],['freenotes',exportFreeNotes],
  ['note',exportNotability],['starnote',exportStarNote]]) test(target+' readback rejects a drawn PDF background added to a plain page',async()=>{
  const size=[200,300];
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawRectangle({x:20,y:30,width:40,height:50});
  const paper={pdf,index:0};
  const model=documentModel('Paper and plain page',[sheet(size,paper),sheet(size)]);
  const planned=await write(model);
  const verify=bytes=>verifyExportReadback(bytes,target,model.name,model,
    planned.objectEncoding,planned.pdfBackgrounds,[],[],[],planned.pdfResources);
  const hasBlankPlaceholder=['freenotes','note'].includes(target);
  assert.deepEqual((await verify(planned.bytes)).packagedPdfVerifiedPages,hasBlankPlaceholder ? [1,2] : [1]);
  const unexpected=await write({...model,pages:[model.pages[0],sheet(size,paper)]});
  await assert.rejects(verify(unexpected.bytes),error=>{
    if (hasBlankPlaceholder) {
      assert.ok(error.objectIssues.some(issue=>issue.type==='PDF 底图' && /资源或页码|打包前生成的内容/.test(issue.reason)));
      return true;
    }
    assert.deepEqual(error.objectIssues,[{page:2,sourcePage:2,type:'PDF 底图',
      reason:'导出回读发现未计划的 PDF 底图页引用'}]);
    return true;
  });
});

for (const [target,write] of [['goodnotes',exportGoodNotes],['freenotes',exportFreeNotes],
  ['note',exportNotability]]) test(target+' readback rejects changes to crop, rotation or page units',async()=>{
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([220,320]);
  page.setMediaBox(10,20,220,320);
  page.setCropBox(23,36,190,283);
  page.node.set(PDFName.of('UserUnit'),pdf.context.obj(2));
  page.drawRectangle({x:32,y:65,width:48,height:18});
  const bytes=await pdf.save();
  const input=new File([bytes],'Geometry.pdf');
  const {report}=await convert(input,target);
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.readbackVerification.pdfPageGeometryVerifiedPages,[1]);
  const model=documentModel('Geometry',[sheet([220,320],{pdf,index:0})]);
  model.sourceFormat='starnote';
  for (const change of [p=>p.setRotation(degrees(180)),p=>p.setCropBox(31,36,190,283),
    p=>p.node.delete(PDFName.of('UserUnit'))]) {
    const changed=await readPdf(bytes);
    change(changed.getPage(0));
    const output=await write({...model,pages:[sheet([220,320],{pdf:changed,index:0})]});
    await assert.rejects(verifyExportReadback(output.bytes,target,model.name,model,
      output.objectEncoding,output.pdfBackgrounds,[],[],[],output.pdfResources),
    error=>error.objectIssue?.page===1 && error.objectIssue.sourcePage===1 && /裁切框或旋转/.test(error.message));
  }
});

test('PDF → Huawei Notes embeds the original PDF bytes',async()=>{
  const source=await matrixPdf;
  const out=await convert(new File([source],'background.pdf'),'hinote');
  const archive=await unzip(out.bytes);
  const papers=[...archive].filter(([path])=>path.endsWith('_pdf.pdf'));
  assert.equal(papers.length,1);
  assert.deepEqual(papers[0][1],source);
  assert.deepEqual(out.report.readbackVerification.originalPdfVerifiedPages,[1,2]);
  assert.deepEqual(out.report.pdfBackgrounds.map(item=>[item.resource,item.resourcePage,item.method]),
    [[papers[0][0],1,'original-bytes'],[papers[0][0],2,'original-bytes']]);
});

test('readback rejects blank PDF output for a source page with drawing content',async()=>{
  const source=await PDFDocument.create();
  source.addPage([200,300]).drawRectangle({x:20,y:30,width:40,height:50});
  const original=await readPdf(await source.save());
  const model=documentModel('Background drawing',[sheet([200,300],{pdf:original,index:0})]);
  const blank=await PDFDocument.create();
  blank.addPage([200,300]);
  await assert.rejects(verifyExportReadback(await blank.save(),'pdf',model.name,model),error=>{
    assert.deepEqual(error.objectIssues,[{page:1,sourcePage:1,type:'PDF 底图',
      reason:'源 PDF 底图含有绘制内容，但导出回读的对应页为空'}]);
    return true;
  });
  const result=await verifyExportReadback(await makePdf(model),'pdf',model.name,model);
  assert.equal(result.status,'passed');
});

test('readback rejects blank PDF content when a flattened object is expected',async()=>{
  const size=[200,300];
  const marker={...stroke([[20,30],[80,90]],[2,2],'#123456',1),airbrush:true};
  const model=documentModel('Generated background drawing',[sheet(size,null,[marker]),sheet(size)]);
  const output=await exportNotability(model);
  const blank=await PDFDocument.create();
  blank.addPage(size);
  blank.addPage(size);
  const blankBytes=await blank.save();
  const files=await unzip(output.bytes);
  const resource=output.pdfBackgrounds[0].resource;
  assert.ok(files.has(resource));
  files.set(resource,blankBytes);
  const reason='导出计划要求将对象写入 PDF 底图，但导出回读的对应页为空';
  const check=error=>{
    assert.deepEqual(error.objectIssues,[{page:1,sourcePage:1,type:'PDF 底图',reason}]);
    return true;
  };
  await assert.rejects(verifyExportReadback(zipStore([...files]),'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds),check);
  await assert.rejects(verifyExportReadback(blankBytes,'pdf',model.name,model,output.objectEncoding),check);
  const result=await verifyExportReadback(output.bytes,'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds);
  assert.equal(result.status,'passed');
});

test('PDF readback permits empty text boxes and preserves their visible backgrounds',async()=>{
  const size=[200,300];
  const empty={kind:'text',text:'',rect:[20,30,100,60]};
  const colored={...empty,backgroundColor:'#ffee66'};
  const model=documentModel('Text box backgrounds',[sheet(size,null,[empty]),sheet(size,null,[colored])]);
  const output=await exportNotability(model);
  const restored=await importNotability(await unzip(output.bytes),model.name);
  assert.deepEqual(restored.pages.map(({paper})=>isBlankPdfContent(paper.pdf.getPage(paper.index))),[true,false]);
  assert.equal((await verifyExportReadback(output.bytes,'note',model.name,model,output.objectEncoding,output.pdfBackgrounds)).status,'passed');
  const blank=await PDFDocument.create();
  blank.addPage(size);
  blank.addPage(size);
  await assert.rejects(verifyExportReadback(await blank.save(),'pdf',model.name,model,output.objectEncoding),error=>{
    assert.deepEqual(error.objectIssues.map(({page})=>page),[2]);
    return true;
  });
});

test('Huawei readback rejects a wrong PDF page reference even when both pages have the same size',async()=>{
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]);
  pdf.addPage([200,300]).drawRectangle({x:20,y:30,width:40,height:50});
  const model=documentModel('Paper references',pdf.getPages().map((page,index)=>sheet(pageSize(page),{pdf,index})));
  const output=await exportHiNote(model);
  const files=await unzip(output.bytes);
  for (const [path,bytes] of files) {
    if (!path.startsWith('pages/')) continue;
    const record=JSON.parse(gunzipSync(bytes));
    if (record.customNotePageContent.pageNumber!==2) continue;
    record.customNotePageContent.bkgAttachmentIndex=0;
    files.set(path,gzipSync(JSON.stringify(record)));
  }
  await assert.rejects(verifyExportReadback(zipStore([...files]),'hinote',model.name,model,
    output.objectEncoding,output.pdfBackgrounds),error=>{
    assert.deepEqual(error.objectIssues,[{page:2,sourcePage:2,type:'PDF 底图',
      reason:'导出回读的 PDF 底图资源或页码与导出计划不一致'}]);
    return true;
  });
});

test('PDF → StarNote reports embedded pages separately from flattened objects',async()=>{
  const source=await matrixPdf;
  const out=await convert(new File([source],'background.pdf'),'starnote');
  assert.equal(out.report.exportedPdfBackgroundPages,2);
  assert.equal(out.report.pdfLayerObjects,0);
  assert.match(out.note,/2 页带有导出的 PDF 底图 · 2 页复用原始 PDF 字节/);
  assert.doesNotMatch(out.note,/合入 PDF 底图 0 个/);
});

test('export readback fails with page and object identity when a tracked native image is missing',async()=>{
  const image={kind:'image',sourceId:'image-source-id',bytes:Uint8Array.from(Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64')),
    rect:[12,20,42,50]};
  const model=documentModel('Missing image',[sheet([100,100],null,[image])]);
  const output=await exportGoodNotes(model);
  const trace=output.objectEncoding[0];
  const target=trace.targetObjects[0];
  const verify=plan=>verifyExportReadback(output.bytes,'goodnotes','Missing image',model,plan,[]);
  const unexpected={page:1,kind:'image',targetObjectId:target.targetObjectId,
    reason:'导出回读发现转换计划中没有的对象'};
  await assert.rejects(verify([{...trace,targetObjects:[{...target,targetObjectId:'missing-target-id'}]}]),error=>{
    assert.deepEqual(error.objectIssues,[{page:1,kind:'image',type:'图片',sourceObjectId:'image-source-id',
      targetObjectId:'missing-target-id',modelObject:1,direct:true,reason:'未在导出笔记的对应页回读到此对象'},unexpected]);
    return true;
  });
  await assert.rejects(verify([]),error=>{
    assert.deepEqual(error.objectIssues,[unexpected]);
    return true;
  });
  await assert.rejects(verify([trace,trace]),error=>{
    assert.equal(error.objectIssues.length,1);
    assert.equal(error.objectIssues[0].targetObjectId,target.targetObjectId);
    assert.match(error.objectIssues[0].reason,/多个导出记录指向同一个回读对象/);
    return true;
  });
});

test('export readback rejects a missing target ID or a stroke trace pointing at text',async()=>{
  const ink={...stroke([[5,10],[25,15]],[1,2],'#123456',1),sourceId:'pen-source'};
  const label={kind:'text',text:'QA',rect:[10,35,55,60],fontSize:14,color:'#202020'};
  const model=documentModel('Readback identity',[sheet([100,120],null,[ink,label])]);
  const output=await exportGoodNotes(model);
  const [penTrace,textTrace]=output.objectEncoding;
  for (const [targetObjectId,reason] of [
    [undefined,/缺少目标对象 ID/],
    [textTrace.targetObjects[0].targetObjectId,/类型与导出记录不一致/],
  ]) {
    const trace={...penTrace,targetObjects:[{...penTrace.targetObjects[0],targetObjectId}]};
    await assert.rejects(verifyExportReadback(output.bytes,'goodnotes',model.name,model,
      [trace,textTrace],output.pdfBackgrounds),error=>{
      const [issue]=error.objectIssues;
      assert.equal(issue.page,1);
      assert.equal(issue.sourceObjectId,'pen-source');
      assert.match(issue.reason,reason);
      return true;
    });
  }
});

test('export readback compares text and image layout properties for matched native objects',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes,rect:[20,50,60,90],opacity:.8};
  const model=documentModel('Object property audit',[sheet([100,120],null,[image])]);
  const output=await exportGoodNotes(model);
  const restored=await importGoodNotes(await unzip(output.bytes),model.name);
  assert.equal(output.objectEncoding[0].method,'pdf-background');
  assert.equal(output.objectEncoding[0].reason,'Goodnotes 图片原生记录无法保留透明度，已合入 PDF 底图');
  assert.equal(output.flattenedObjects,1);

  const text={kind:'text',text:'编辑属性\n第二行',rect:[10,20,80,80],fontSize:14,color:'#202020',align:'left',lineHeight:25.35};
  const textModel=documentModel('Text property audit',[sheet([100,120],null,[text])]);
  const textOutput=await exportGoodNotes(textModel);
  const textResult=await verifyExportReadback(textOutput.bytes,'goodnotes',textModel.name,textModel,
    textOutput.objectEncoding,textOutput.pdfBackgrounds);
  assert.equal(textResult.nativeObjectComparison.compared,1);
  assert.deepEqual(textResult.nativeObjectComparison.attributeDifferences,[]);

  const fractional={...text,rect:[512.000029,530.000029,550.125029,563.125029]};
  const fractionalModel=documentModel('Float32 text frame',[sheet([600,800],null,[fractional])]);
  const fractionalOutput=await exportGoodNotes(fractionalModel);
  const verifyFrame=async()=>(await verifyExportReadback(fractionalOutput.bytes,'goodnotes',fractionalModel.name,
    fractionalModel,fractionalOutput.objectEncoding,fractionalOutput.pdfBackgrounds)).nativeObjectComparison;
  const roundedFrame=await verifyFrame();
  assert.deepEqual(roundedFrame.attributeDifferences,[]);
  assert.equal(roundedFrame.textFramePrecision.length,1);
  assert.equal(roundedFrame.textFramePrecision[0].encoding,'float32-origin-and-size');
  fractional.rect=fractional.rect.map((value,index)=>index%2===0 ? value+.001 : value);
  const shiftedFrame=await verifyFrame();
  assert.deepEqual(shiftedFrame.textFramePrecision,[]);
  assert.equal(shiftedFrame.attributeDifferences[0].property,'rect');

  const opaque={kind:'image',bytes,rect:[20,50,60,90],opacity:1};
  const changedText={kind:'text',text:'原始文本',rect:[10,15,80,36],fontSize:14,color:'#202020'};
  const changedModel=documentModel('Changed properties',[sheet([100,120],null,[changedText,opaque])]);
  const changedOutput=await exportGoodNotes(changedModel);
  opaque.rect=[20+1e-10,50,60,90];
  const roundedResult=await verifyExportReadback(changedOutput.bytes,'goodnotes',changedModel.name,changedModel,
    changedOutput.objectEncoding,changedOutput.pdfBackgrounds);
  assert.deepEqual(roundedResult.nativeObjectComparison.attributeDifferences,[]);
  changedText.text='改写后的文本';
  changedText.rect=[11,15,81,36];
  changedText.fontSize=16;
  changedText.letterSpacing=1.5;
  changedText.wrappingWidth=100;
  changedText.backgroundColor='#ffcc00';
  opaque.rect=[21,50,61,90];
  opaque.opacity=.7;
  opaque.bytes=Uint8Array.from([...bytes].reverse());
  const changedResult=await verifyExportReadback(changedOutput.bytes,'goodnotes',changedModel.name,changedModel,
    changedOutput.objectEncoding,changedOutput.pdfBackgrounds);
  assert.deepEqual(changedResult.nativeObjectComparison.attributeDifferences.map(item=>[item.kind,item.property]),
    [['text','text'],['text','rect'],['text','fontSize'],['text','letterSpacing'],['text','wrappingWidth'],
      ['text','backgroundColor'],['image','rect'],['image','opacity'],['image','bytes']]);
});

test('StarNote readback rejects changed characters in a matched native text box',async()=>{
  const caption={kind:'text',text:'中文 😀\nSecond line ',rect:[10,20,180,90],fontKey:'Arial',fontSize:14};
  const model=documentModel('StarNote text content',[sheet([200,300],null,[caption])]);
  const output=await exportStarNote(model);
  const verify=source=>verifyExportReadback(output.bytes,'starnote',source.name,source,
    output.objectEncoding,output.pdfBackgrounds);
  assert.equal((await verify(model)).status,'passed');
  const changed={...caption,text:caption.text.replace('中','英')};
  await assert.rejects(verify({...model,pages:[sheet([200,300],null,[changed])]}),error=>{
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.targetObjectId,output.objectEncoding[0].targetObjects[0].targetObjectId);
    assert.equal(issue.expectedCharacters,issue.actualCharacters);
    assert.match(issue.reason,/StarNote 回读的原生文字内容与源对象不一致/);
    return true;
  });
});

test('conversion summary surfaces native object and pressure readback differences',async()=>{
  const {readbackDifferenceDetails}=await import('../src/converter.js');
  assert.deepEqual(readbackDifferenceDetails({
    strokeComparison:{attributeDifferences:[{},{}],pressureDifferences:[{},{}]},
    nativeObjectComparison:{attributeDifferences:[{kind:'text'},{kind:'image'},{kind:'image'}]},
  }),[
    '回读发现 2 项笔迹属性差异，详见报告',
    '回读发现 2 项逐点压感差异或无法一一比较的笔迹，详见报告',
    '回读发现 3 项文本或图片属性差异（文本 1、图片 2），详见报告',
  ]);
  assert.deepEqual(readbackDifferenceDetails({strokeComparison:{attributeDifferences:[],pressureDifferences:[]},
    nativeObjectComparison:{attributeDifferences:[]}}),[]);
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

test('width change output classification follows native and PDF object traces',async()=>{
  const {classifyWidthChangeOutput}=await import('../src/converter.js');
  const target=targetObjectId=>({targetObjectId});
  const traces=[
    {page:1,modelObject:1,method:'native-layer',targetObjects:[target('native-1')]},
    {page:1,modelObject:2,method:'pdf-background',targetObjects:[]},
    {page:2,modelObject:1,method:'pdf-layer',targetObjects:[]},
    {page:2,modelObject:2,method:'pdf-background',targetObjects:[target('native-1')]},
    {page:3,modelObject:1,method:'pdf-background+native-card',targetObjects:[target('mixed-card')]},
  ];
  const changes=[
    {page:1,object:1,targetObjectId:'native-1'},
    {page:1,object:2},
    {page:2,object:1},
    {page:2,object:2,targetObjectId:'native-1'},
    {page:2,object:3,targetObjectId:'missing'},
    {page:3,object:1,targetObjectId:'mixed-card'},
    {page:3,object:2,targetObjectId:'native-1'},
  ];
  const result=classifyWidthChangeOutput(changes,traces);
  assert.deepEqual(result.changes.map(change=>change.output),
    ['native','pdf-background','pdf-background','partly-pdf-background','unclassified','partly-pdf-background','unclassified']);
  assert.deepEqual(result.counts,{nativeObjects:1,pdfBackgroundObjects:2,partlyPdfBackgroundObjects:2,unclassifiedObjects:2});
  const {english}=await import('../src/language.js');
  assert.equal(english('1 页 · 线宽调整对象去向：原生 1 个，PDF 底图 2 个，原生与底图混合 3 个，无法分类 4 个'),
    '1 page · Width change output. Native 1 objects, PDF background 2 objects, mixed native and PDF background 3 objects, unclassified 4 objects.');
});

test('conversion report separates native width changes from PDF background objects',async()=>{
  const ink=stroke([[10,30],[40,30]],[0.2,0.2],'#173a7c',1);
  const source=await exportGoodNotes(documentModel('Width output layer',[sheet([200,120],null,[ink])]));
  const output=await convert(new File([source.bytes],'Width output layer.goodnotes'),'note');
  assert.equal(output.report.widthChanges.length,1);
  assert.equal(output.report.widthChanges[0].output,'native');
  assert.deepEqual(output.report.widthChangeOutput,{nativeObjects:1,pdfBackgroundObjects:0,partlyPdfBackgroundObjects:0,unclassifiedObjects:0});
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

test('FreeNotes reports a malformed text record with its page and object type',async()=>{
  const files=await unzip((await exportFreeNotes(documentModel('damaged text',[
    sheet([321,456],null,[{kind:'text',text:'可见文字',fontSize:18,rect:[10,20,120,45]}]),
  ]))).bytes);
  const layerPath=[...files.keys()].find(path=>path.includes('/FNPages/')&&path.endsWith('.dat'));
  files.set(layerPath,concat([files.get(layerPath),field(6,Uint8Array.of(0xff))]));
  await assert.rejects(importFreeNotes(files,'damaged text'),error=>{
    assert.equal(error.objectIssue.page,1);
    assert.equal(error.objectIssue.type,'FreeNotes 文本');
    assert.match(error.objectIssue.reason,/整数溢出|索引已截断/);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([321,456]).drawText('Original rendered text',{x:20,y:300});
  const preserved=await importFreeNotes(files,'damaged text',{appearancePdf:await readPdf(await pdf.save())});
  assert.equal(preserved.pages[0].annotations.length,0);
  assert.ok(preserved.pages[0].paper?.pdf);
  assert.deepEqual(preserved.appearancePages[0].objects.map(({page,type})=>[page,type]),[[1,'FreeNotes 文本']]);
});

test('FreeNotes to Notability uses the companion PDF for legacy glyphs and retains ink on other pages',async()=>{
  const size=[321,456];
  const pen=stroke([[10,20],[40,30]],[2,2],'#123456',1);
  const paper=await PDFDocument.create();
  const [paperFirst,paperSecond]=[paper.addPage(size),paper.addPage(size)];
  paperFirst.drawText('Original paper',{x:20,y:300});
  paperSecond.node.addAnnot(paper.context.register(paper.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,30,50,50],Border:[0,0,0],Dest:[paperFirst.ref,'XYZ',40,300,1],
  })));
  const files=await unzip((await exportFreeNotes(documentModel('Legacy glyph',[
    sheet(size,{pdf:paper,index:0},[pen]),sheet(size,{pdf:paper,index:1},[pen]),
  ]))).bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/')&&path.endsWith('.dat'));
  const glyph=concat([field(2,'A'),real(3,18),field(5,'CustomFace'),real(6,30),real(7,15),
    field(8,concat([field(1,pairs(15,12)),field(2,pairs(12,18))]))]);
  files.set(layer,concat([files.get(layer),field(6,concat([field(1,'glyph-a'),field(2,field(1,glyph))]))]));
  const input=new File([zipStore([...files])],'legacy.freenotes');
  await assert.rejects(convert(input,'note'),error=>error.report?.failureObjects.some(item=>
    item.type==='FreeNotes 文本' && item.fontKey==='CustomFace'));
  const pdf=await PDFDocument.create();
  const [firstAppearance,secondAppearance]=[pdf.addPage(size),pdf.addPage(size)];
  firstAppearance.drawText('Original A',{x:15,y:420});
  secondAppearance.drawText('Unaffected page',{x:15,y:420});
  firstAppearance.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[20,30,50,50],Border:[0,0,0],Dest:[secondAppearance.ref,'XYZ',60,350,1],
  })));
  const result=await convert(input,'note',{appearancePdf:new File([await pdf.save()],'companion.pdf')});
  assert.equal(result.report.appearancePages.length,1);
  assert.equal(result.report.appearancePages[0].page,1);
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.nativeObjects.stroke,1);
  assert.equal(result.report.pdfLayerObjects,2);
  const glyphReport=result.report.fontVerification;
  assert.equal(glyphReport.pdfBackgroundTextObjects,1);
  assert.deepEqual(glyphReport.fallbackReasons,[{reason:'legacy-glyph',objects:1,fonts:['CustomFace']}]);
  assert.ok(glyphReport.objects.some(item=>item.page===1 && item.representation==='legacy-glyph' &&
    item.output==='pdf-background' && /legacy glyph appearance/.test(item.reason)));
  assert.equal(result.report.unidentifiedObjects,0);
  assert.deepEqual(result.report.sourceAppearanceIssues,{unrecognizedRecords:0,unsupportedAppearances:1,
    unreadableRecords:0,unknownCountPages:[]});
  const reopened=await importNotability(await unzip(result.bytes), 'legacy');
  assert.equal(reopened.pages[0].annotations.length,0);
  assert.equal(reopened.pages[1].annotations[0].color,pen.color);
  assert.equal(result.report.omittedLinks,0);
  const [firstPaper,secondPaper]=reopened.pages.map(page=>page.paper.pdf.getPage(page.paper.index));
  for (const [from,to,coordinates] of [[firstPaper,secondPaper,[60,350,1]],[secondPaper,firstPaper,[40,300,1]]]) {
    const destination=from.node.Annots().lookup(0).lookup(PDFName.of('Dest'));
    assert.equal(destination.get(0),to.ref);
    assert.equal(destination.get(1).toString(),'/XYZ');
    assert.deepEqual(destination.asArray().slice(2).map(value=>value.asNumber()),coordinates);
  }
  const gridFiles=new Map(files);
  const manifestPath=[...gridFiles.keys()].find(path=>path.endsWith('.frnote/document.dat'));
  const [first,...rest]=new Wire(gridFiles.get(manifestPath)).sub(4).all(1);
  const gridStyle=field(5,field(3,concat([field(1,2),real(2,5)])));
  const entry=new Wire(first);
  const gridEntry=concat([field(1,entry.text(1)),gridStyle,...entry.all(6).map(raw=>field(6,raw))]);
  gridFiles.set(manifestPath,field(4,concat([gridEntry,...rest].map(raw=>field(1,raw)))));
  const gridModel=await importFreeNotes(gridFiles,'Legacy glyph');
  assert.equal(gridModel.pages[0].paperTemplate,'freenotes-grid');
  const gridPdf=await makePdf({...gridModel,pages:gridModel.pages.map(page=>({...page,annotations:[]}))});
  await assert.rejects(convert(new File([zipStore([...gridFiles])],'legacy-grid.freenotes'),'note',
    {appearancePdf:new Blob([gridPdf])}),error=>/对应页与原底图相同/.test(error.message) &&
      error.report.failureObjects.some(item=>item.page===1 && item.fontKey==='CustomFace'));
  files.set(layer,concat([files.get(layer),field(6,Uint8Array.of(0xff))]));
  const mixedInput=new File([zipStore([...files])],'legacy.freenotes');
  const mixed=await convert(mixedInput,'note',{appearancePdf:new File([await pdf.save()],'companion.pdf')});
  const [page]=mixed.report.appearancePages;
  assert.equal(page.page,1);
  assert.equal(page.objects.length,2);
  assert.equal(page.objects.filter(item=>item.fontKey==='CustomFace').length,1);
  assert.equal(page.flattenedObjects,3);
  assert.deepEqual(mixed.report.sourceAppearanceIssues,{unrecognizedRecords:0,unsupportedAppearances:1,
    unreadableRecords:1,unknownCountPages:[]});
  assert.deepEqual(page.parsedObjects.map(item=>[item.object,item.kind]),[[1,'text'],[2,'stroke']]);
  assert.equal(page.parsedObjects[0].sourceObjectId,'glyph-a');
  assert.equal(mixed.report.nativeObjects.stroke,1);

  // An unreadable source object triggers the same companion-page replacement
  // in every writer, even when the writer supports the legacy glyph itself.
  const appearancePdf=new Blob([await pdf.save()]);
  for (const target of ['hinote','marginpkg','starnote','pdf','goodnotes']) {
    const output=await convert(mixedInput,target,{appearancePdf});
    assert.deepEqual(output.report.appearancePages.map(item=>item.page),[1],target);
    if (target==='goodnotes') {
      assert.equal(output.report.omittedLinks,2);
      assert.deepEqual(output.report.omittedPageLinks,[{page:1,count:1},{page:2,count:1}]);
      continue;
    }
    assert.equal(output.report.omittedLinks,0,target);
    const pages=target==='pdf' ? (await readPdf(output.bytes)).getPages() :
      (await readers[target](await unzip(output.bytes),target,{linkedPdf:true})).pages.map(({paper})=>paper.pdf.getPage(paper.index));
    assert.equal(pages.length,2,target);
    for (const [index,coords] of [[0,[60,350,1]],[1,[40,300,1]]]) {
      const dest=pages[index].node.Annots()?.lookup(0)?.lookup(PDFName.of('Dest'));
      assert.equal(dest?.get(0),pages[1-index].ref,target);
      assert.equal(dest.get(1).toString(),'/XYZ',target);
      assert.deepEqual(dest.asArray().slice(2).map(value=>value.asNumber()),coords,target);
    }
  }
});

test('FreeNotes export preserves companion text, patterned tape and highlighter appearance on affected pages',async()=>{
  const size=[200,300];
  const pen=stroke([[15,20],[60,30]],[2,3],'#345678',1);
  const tape={...pen,brush:'tape'};
  const marker={...pen,opacity:.5,highlighter:true};
  const text={kind:'text',text:'Original layout',fontSize:15,fontKey:'Helvetica',rect:[20,20,160,45]};
  const files=await unzip((await exportFreeNotes(documentModel('Pattern',[sheet(size,null,[tape]),
    sheet(size,null,[text]),sheet(size,null,[marker]),sheet(size,null,[pen])]))).bytes);
  const patterned=packet=>{
    const page=new Wire(packet), row=new Wire(page.data(3)), object=new Wire(row.data(2));
    const ink=new Wire(object.data(1)),style=new Wire(ink.data(2));
    if (style.num(1)!==4) return packet;
    const replace=(wire,key,bytes)=>concat([...wire.fields].flatMap(([id,values])=>
      (id===key?[bytes]:values).map(value=>field(id,value))));
    return replace(page,3,replace(row,2,replace(object,1,replace(ink,2,
      concat([ink.data(2),field(5,'fixture-pattern')])))));
  };
  for (const [path,bytes] of files) {
    if (path.includes('/FNPages/') && path.endsWith('.dat')) files.set(path,patterned(bytes));
  }
  const source=new File([zipStore([...files])],'Pattern.freenotes');
  const roundTrip=await convert(source,'freenotes',{roundTrip:true});
  const sourceModel=await importFreeNotes(files,'Pattern',{reuseTapeStyle:true});
  const reopened=await importFreeNotes(await unzip(roundTrip.bytes),'Pattern',{reuseTapeStyle:true});
  const [actualTape]=reopened.pages[0].annotations;
  assert.equal(actualTape.texture,'fixture-pattern');
  assert.deepEqual(actualTape.freeNotesTapeStyle,sourceModel.pages[0].annotations[0].freeNotesTapeStyle);
  assert.equal(roundTrip.report.objectEncoding[0].targetObjects[0].nativeTapeStyleReused,true);
  for (const target of ['pdf','goodnotes','note','starnote','hinote','marginpkg']) await assert.rejects(convert(source,target),error=>{
    assert.equal(error.report.failureObjects[0].page,1);
    assert.equal(error.report.failureObjects[0].type,'FreeNotes 印花胶带');
    assert.match(error.message,/配套 PDF/);
    return true;
  },target);
  const reference=await PDFDocument.create();
  for(const value of ['Pattern appearance','Original layout','Highlighter appearance','Unrelated companion page']) reference.addPage(size).drawText(value);
  const referenceBytes=await reference.save();
  const {bytes,report}=await convert(source,'pdf',{appearancePdf:new Blob([referenceBytes])});
  assert.deepEqual(report.appearancePages.map(row=>row.page),[1,2,3]);
  assert.equal(report.appearancePages[2].objects[0].type,'FreeNotes 荧光笔');
  assert.equal(report.objectTraceCoverage.status,'complete');
  const result=await readPdf(bytes), original=await readPdf(referenceBytes);
  for(const index of [0,1,2]) assert.ok(await samePdfPage({pdf:original,index},result,index));
  assert.ok(!await samePdfPage({pdf:original,index:3},result,3));
  const goodnotesPaper=await readPdf(await makePdf(documentModel('Pattern',[
    sheet(size,{pdf:original,index:0}),
  ]),[1],6/11));
  for (const target of ['goodnotes','note','starnote','hinote','marginpkg']) {
    const converted=await convert(source,target,{appearancePdf:new Blob([referenceBytes])});
    assert.equal(converted.report.readbackVerification.status,'passed',target);
    const fallback=converted.report.appearancePages.find(page=>page.page===1);
    assert.ok(fallback?.objects.some(issue=>issue.type==='FreeNotes 印花胶带'),target);
    const restored=await readers[target](await unzip(converted.bytes),'Pattern');
    const {paper}=restored.pages[0];
    assert.ok(await samePdfPage({pdf:target==='goodnotes' ? goodnotesPaper : original,index:0},paper.pdf,paper.index),target);
    assert.equal(restored.pages[0].annotations.length,0,target);
    if (target==='note') {
      assert.deepEqual(converted.report.appearancePages.map(row=>row.page),[1,2,3]);
      const highlighter=converted.report.appearancePages[2];
      assert.equal(highlighter.objects[0].type,'FreeNotes 荧光笔');
      assert.equal(highlighter.flattenedObjects,1);
      const page=restored.pages[2];
      assert.ok(await samePdfPage({pdf:original,index:2},page.paper.pdf,page.paper.index));
      assert.equal(page.annotations.length,0);
    }
    if (target!=='marginpkg') {
      const [stroke]=restored.pages[3].annotations;
      assert.equal(stroke.kind,'stroke',target);
      assert.ok(Math.abs(stroke.points[0][0]-pen.points[0][0])<0.1,target);
      assert.ok(Math.abs(stroke.points[0][1]-pen.points[0][1])<0.1,target);
    }
  }
});

test('FreeNotes whole-notebook PDF preserves populated and blank pages without native overlays',async()=>{
  const size=[321,456];
  const pen=stroke([[10,20],[40,30]],[2,2],'#123456',1);
  const input=new File([(await exportFreeNotes(documentModel('PDF appearance',[
    sheet(size,null,[pen]),sheet(size),
  ]))).bytes],'visual.freenotes');
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawText('Original appearance',{x:15,y:420});
  pdf.addPage(size);
  const documentPayload=Uint8Array.of(2,7,1,8);
  await pdf.attach(documentPayload,'whole-document.txt',{mimeType:'text/plain'});
  const original=await pdf.save();
  const appearancePdf=new Blob([original]);
  const direct=await convert(input,'pdf',{appearancePdf,preserveAllPdfPages:true});
  assert.deepEqual(direct.bytes,original);
  assert.equal(direct.report.readbackVerification.status,'passed');
  assert.deepEqual(direct.report.readbackVerification.companionPageRendering,[1,2].map(page=>({
    sourcePage:page,page,result:typeof OffscreenCanvas==='undefined' ? 'not-compared' : 'pixel-match',
    ...(typeof OffscreenCanvas==='undefined' ? {} : {renderDpi:144,changedPixels:0}),
  })));
  assert.deepEqual(direct.report.pdfByteVerification,{reference:'companion-pdf',status:'identical'});
  const expectedAttachment=[{page:1,name:'whole-document.txt',mimeType:'text/plain',size:4,clientOpen:'not-tested'}];
  assert.deepEqual(direct.report.readbackVerification.verifiedCompanionDocumentAttachments,expectedAttachment);
  assert.deepEqual(direct.report.companionPdfVerification,{
    sourcePageOrder:'not-confirmed',sourceObjectAppearance:'not-compared',replacementPages:[1,2],
    pageOrderEvidence:[],uncheckedPageOrder:[1,2],
  });
  assert.match(direct.note,/请对照原笔记核实配套 PDF 的页序及批注/);
  assert.deepEqual(direct.report.appearancePages.map(page=>page.backgroundOrderCheck),
    ['no-comparable-background','no-comparable-background']);
  assert.match(direct.note,/第 1、2 页无法通过底图区分或确认页序/);
  assert.equal(direct.report.visualPreservation,'not-compared');
  assert.equal(direct.report.appVerification,'not-tested');
  assert.match(direct.note,/导出 PDF 与配套 PDF 字节一致/);
  await assert.rejects(convert(input,'note',{preserveAllPdfPages:true}),/需要添加/);
  const {bytes,report,note}=await convert(input,'note',{appearancePdf,preserveAllPdfPages:true});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.pdfPageContentMode,'background-only');
  assert.match(note,/页面内容随 PDF 底图保留，原有文字、图片和笔迹无法在目标笔记中单独编辑/);
  assert.equal(report.pdfLayerObjects,1);
  assert.deepEqual(report.appearancePages.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[1,1],[2,0]]);
  const reopened=await importNotability(await unzip(bytes),'visual');
  assert.deepEqual(reopened.pages.map(page=>page.annotations.length),[0,0]);
  assert.deepEqual(reopened.pages[0].paper.originalBytes,original);
  assert.deepEqual(report.readbackVerification.verifiedCompanionDocumentAttachments,expectedAttachment);
  const payload=Uint8Array.of(3,5,8);
  const stream=pdf.context.register(pdf.context.flateStream(payload,{Type:'EmbeddedFile'}));
  const spec=pdf.context.register(pdf.context.obj({Type:'Filespec',F:PDFString.of('scaled.txt'),EF:{F:stream}}));
  pdf.getPage(0).node.addAnnot(pdf.context.register(pdf.context.obj({Type:'Annot',Subtype:'FileAttachment',
    FS:spec,Rect:[11,22,44,66]})));
  const scaled=await convert(input,'goodnotes',{appearancePdf:new Blob([await pdf.save()]),preserveAllPdfPages:true});
  const [attachment]=scaled.report.readbackVerification.verifiedCompanionPageAttachments;
  assert.deepEqual(attachment.companionRect,[11,390,44,434]);
  assert.ok(attachment.outputPdfRect.every((value,index)=>Math.abs(value-attachment.companionRect[index]*6/11)<1e-8));
  const reopenedGoodnotes=await importGoodNotes(await unzip(scaled.bytes),'visual');
  const paper=reopenedGoodnotes.pages[0].paper;
  assert.ok(pageSize(paper.pdf.getPage(paper.index)).every((value,index)=>Math.abs(value-size[index]*6/11)<1e-8));
  assert.deepEqual(readPdfDocumentAttachments(paper.pdf,{pageAnnotations:true})[0].bytes,payload);
  assert.deepEqual(readPdfDocumentAttachments(paper.pdf).map(file=>file.bytes),[documentPayload]);
  const blank=await PDFDocument.create();
  blank.addPage(size);
  blank.addPage(size);
  await assert.rejects(convert(input,'note',{appearancePdf:new Blob([await blank.save()]),preserveAllPdfPages:true}),/没有绘制内容/);
});

test('FreeNotes uses the supplied PDF for highlighted text without flattening other pages',async()=>{
  const size=[321,456];
  const caption={kind:'text',text:'Marked text',fontSize:18,rect:[20,25,175,65],fontKey:'Helvetica',
    runs:[{start:0,end:6,highlightColor:'#ffff00'}]};
  const pen=stroke([[20,80],[65,80]],[3,3],'#123456',1);
  const source=await exportFreeNotes(documentModel('Highlighted text',[
    sheet(size,null,[caption]),sheet(size,null,[pen]),
  ]));
  const input=new File([source.bytes],'highlighted.freenotes');
  const pdf=await PDFDocument.create();
  const markedPage=pdf.addPage(size);
  markedPage.drawRectangle({x:20,y:412,width:60,height:21,color:rgb(1,1,0)});
  markedPage.drawText('Marked text',{x:20,y:415,size:18});
  pdf.addPage(size);
  const appearancePdf=new File([await pdf.save()],'companion.pdf');
  const expected={pdf:await readPdf(new Uint8Array(await appearancePdf.arrayBuffer())),index:0};
  for (const target of ['note','starnote','hinote','pdf']) {
    const {bytes,report}=await convert(input,target,{appearancePdf,editableText:true});
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.deepEqual(report.appearancePages.map(page=>page.page),[1],target);
    assert.equal(report.appearancePages[0].objects[0].detail,'character-highlight',target);
    if (target==='pdf') {
      assert.ok(await samePdfPage(expected,await readPdf(bytes),0));
    } else {
      const restored=await readers[target](await unzip(bytes),'Highlighted text');
      const [first,second]=restored.pages;
      assert.ok(await samePdfPage(expected,first.paper.pdf,first.paper.index),target);
      assert.equal(first.annotations.length,0,target);
      assert.equal(second.annotations[0].kind,'stroke',target);
    }
  }
  const native=await convert(input,'goodnotes',{appearancePdf});
  assert.equal(native.report.nativeObjects.text,1);
  const restored=await importGoodNotes(await unzip(native.bytes),'Highlighted text');
  assert.equal(restored.pages[0].annotations.find(item=>item.kind==='text').highlightColor,'#ffff00');

  const files=await unzip(source.bytes);
  const manifestPath=[...files.keys()].find(path=>path.endsWith('.frnote/document.dat'));
  const manifest=files.get(manifestPath);
  const entries=new Wire(manifest).sub(4).all(1);
  const gridStyle=field(5,field(3,concat([field(1,2),real(2,5)])));
  const firstEntry=new Wire(entries[0]);
  const newEntries=[concat([field(1,firstEntry.text(1)),gridStyle,...firstEntry.all(6).map(layer=>field(6,layer))]),...entries.slice(1)];
  files.set(manifestPath,field(4,concat(newEntries.map(entry=>field(1,entry)))));
  const gridModel=await importFreeNotes(files,'Grid');
  assert.equal(gridModel.pages[0].paperTemplate,'freenotes-grid');
  const blankGrid=await makePdf({...gridModel,pages:gridModel.pages.map(page=>({...page,annotations:[]}))});
  const gridInput=new File([zipStore([...files])],'grid.freenotes');
  for (const target of ['note','starnote','hinote','pdf']) {
    await assert.rejects(convert(gridInput,target,{appearancePdf:new Blob([blankGrid])}),error=>{
      assert.match(error.message,/对应页与原底图相同/);
      assert.ok(error.report.failureObjects.some(item=>item.page===1 && item.detail==='character-highlight'));
      return true;
    },target);
  }
});

test('FreeNotes rejects an adjacent original PDF page substituted for a text page',async()=>{
  const size=[321,456];
  const original=await PDFDocument.create();
  original.addPage(size).drawText('First page');
  original.addPage(size).drawText('Second page');
  original.addPage(size).drawText('Third page');
  const text={kind:'text',text:'Page header',fontSize:18,fontKey:'Helvetica',rect:[20,1,175,40]};
  const model=documentModel('Distinct FreeNotes backgrounds',[
    sheet(size,{pdf:original,index:0},[text]),sheet(size,{pdf:original,index:1}),sheet(size,{pdf:original,index:2}),
  ]);
  const {bytes}=await exportFreeNotes(model);
  const source=new File([bytes],'Distinct backgrounds.freenotes');
  const paper={...model,pages:model.pages.map(page=>({...page,annotations:[]}))};
  const swapped=await makePdf(paper,[2,1,3]);
  await assert.rejects(convert(source,'note',{appearancePdf:new Blob([swapped])}),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.match(error.message,/第 2 页的底图相同，请核对页序/);
    return true;
  });
  const companion=async order=>{
    const pdf=await readPdf(await makePdf(paper,order));
    pdf.getPage(0).node.addContentStream(pdf.context.register(pdf.context.flateStream('q 20 416 155 18 re f Q')));
    return new Blob([await pdf.save()]);
  };
  await assert.rejects(convert(source,'note',{appearancePdf:await companion([1,3,2])}),error=>{
    assert.equal(error.objectIssue?.page,2);
    assert.match(error.message,/第 3 页的底图相同，请核对页序/);
    return true;
  });
  const {report}=await convert(source,'note',{appearancePdf:await companion([1,2,3])});
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.appearancePages.map(({page})=>page),[1]);
});

test('FreeNotes checks page identity after companion PDF streams are rebuilt',async()=>{
  const size=[321,456];
  const paragraphs=[
    ['Mangrove roots shelter young fish near the coast','Tides carry sediment toward the sheltered estuary'],
    ['Ancient glaciers carved deep valleys beneath granite cliffs','Meltwater collects in the lakes below the mountain'],
  ];
  const makePaper=async(order,annotated=false)=>{
    const doc=await PDFDocument.create();
    for (const index of order) {
      const page=doc.addPage(size);
      paragraphs[index].forEach((line,row)=>page.drawText(line,{x:15,y:390-row*30,size:10}));
      if (annotated) page.drawText('Extra handwriting appearance',{x:15,y:220,size:12});
    }
    return doc;
  };
  const paper=await makePaper([0,1]);
  const captions=paragraphs.map((_,index)=>sheet(size,{pdf:paper,index},[
    {kind:'text',text:'Handwriting appearance',fontKey:'CustomFace',fontSize:16,rect:[15,220,220,250]},
  ]));
  const source=await exportFreeNotes(documentModel('Companion identity',captions));
  const file=new File([source.bytes],'Companion identity.freenotes');
  for (const order of [[1,0],[1,1]]) {
    const pdf=await makePaper(order,true);
    await assert.rejects(convert(file,'note',{appearancePdf:new Blob([await pdf.save()])}),error=>
      error.objectIssue?.page===1 && error.objectIssue?.matchedSourcePage===2 &&
      error.objectIssue?.pageIdentityMethod==='unique-normalized-pdf-text');
  }
  const pdf=await makePaper([0,1],true);
  const result=await convert(file,'note',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.deepEqual(result.report.appearancePages.map(page=>page.backgroundOrderCheck),
    ['unique-text-and-baseline-match','unique-text-and-baseline-match']);
  assert.deepEqual(result.report.companionPdfVerification.uncheckedPageOrder,[]);
  assert.equal(result.report.companionPdfVerification.sourcePageOrder,'all-replacement-pages-matched');
  assert.deepEqual(result.report.companionPdfVerification.pageOrderEvidence.map(entry=>entry.page),[1,2]);
});

test('FreeNotes detects swapped companion pages using unique note text without a PDF background',async()=>{
  const size=[321,456];
  const labels=[['Northern lighthouse','Quiet sandy harbor','Weathered wooden dock'],
    ['Mountain observatory','Frozen alpine basin','Steep granite ridge']];
  const source=await exportFreeNotes(documentModel('Text identity',labels.map(lines=>sheet(size,null,
    lines.map((text,row)=>({kind:'text',text,fontKey:'CustomFace',fontSize:16,
      rect:[15,40+35*row,250,66+35*row]}))))));
  const file=new File([source.bytes],'Text identity.freenotes');
  const companion=async order=>{
    const doc=await PDFDocument.create();
    for(const index of order) {
      const page=doc.addPage(size);
      labels[index].forEach((text,row)=>page.drawText(text,{x:15,y:400-35*row,size:16}));
    }
    return new Blob([await doc.save()]);
  };
  const good=await convert(file,'note',{appearancePdf:await companion([0,1])});
  assert.equal(good.report.readbackVerification.status,'passed');
  assert.deepEqual(good.report.appearancePages.map(page=>page.matchedTextObjects),[3,3]);
  assert.deepEqual(good.report.companionPdfVerification.pageOrderEvidence.map(entry=>entry.method),
    ['unique-note-text-objects','unique-note-text-objects']);
  for(const order of [[1,0],[1,1]]) {
    const appearancePdf=await companion(order);
    await assert.rejects(convert(file,'note',{appearancePdf}),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.matchedSourcePage===2 && error.objectIssue?.pageIdentityMethod==='unique-note-text-objects');
  }
});

test('FreeNotes checks ink on swapped companion pages while accepting repeated blank pages',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('Canvas unavailable');
  const size=[321,456];
  const pages=[35,175].map(x=>sheet(size,null,[40,85,130].map(y=>
    stroke([[x,y],[x+38,y+11]],[2,2],'#123456',1))));
  pages.push(sheet(size),sheet(size));
  const model=documentModel('Ink identity',pages);
  const source=await exportFreeNotes(model);
  const file=new File([source.bytes],'Ink identity.freenotes');
  const run=async order=>convert(file,'note',{
    preserveAllPdfPages:true,appearancePdf:new Blob([await makePdf(model,order)]),
  });
  const {report,note}=await run([1,2,3,4]);
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.companionPdfVerification.pageOrderEvidence,[1,2].map(page=>
    ({page,method:'unique-rendered-ink-paths'})));
  assert.deepEqual(report.companionPdfVerification.uncheckedPageOrder,[3,4]);
  assert.equal(report.companionPdfVerification.sourcePageOrder,'partially-matched');
  assert.match(note,/2 \/ 4 个替换页已匹配源页.*待核对页序：第 3、4 页/);
  const {english}=await import('../src/language.js');
  assert.match(english('4 页 · '+note),/Matched 2 of 4 replacement pages.*pages 3, 4/);
  for (const order of [[2,1,3,4],[2,2,3,4]]) {
    await assert.rejects(run(order),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.matchedSourcePage===2 && error.objectIssue?.matchedInkObjects===3);
  }
});

test('Goodnotes and FreeNotes reject companions with conflicting image and ink evidence',async t=>{
  if (typeof createImageBitmap!=='function' || typeof OffscreenCanvas==='undefined') return t.skip('Image decoding unavailable');
  const size=[330,440];
  const canvas=new OffscreenCanvas(120,80), context=canvas.getContext('2d');
  context.fillStyle='#b02518';
  context.fillRect(0,0,120,80);
  context.fillStyle='#12a655';
  context.fillRect(0,0,60,80);
  const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
  const image={kind:'image',bytes,rect:[25,50,145,130]};
  const ink=[70,100,130].map(y=>stroke([[175,y],[210,y+8],[260,y]],[3,3,3],'#123456',1));
  const tape={...stroke([[25,225],[85,225]],[12,12],'#cc661a',1),tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const pages=[sheet(size,null,[image,tape]),sheet(size,null,ink)];
  const model=documentModel('Conflicting page identity',pages);
  const [goodnotes,freenotes]=await Promise.all([exportGoodNotes(model,{nativeTape:true}),exportFreeNotes(model)]);
  const reopened=await importGoodNotes(await unzip(goodnotes.bytes),model.name);
  const correct=new Blob([await makePdf(reopened,[1,2])]);
  const mixed=documentModel(model.name,[sheet(size,null,[...pages[0].annotations,...ink]),sheet(size,null,ink)]);
  const wrongGoodnotes=new Blob([await makePdf({...reopened,pages:[
    {...reopened.pages[0],annotations:[...reopened.pages[0].annotations,...reopened.pages[1].annotations]},reopened.pages[1],
  ]},[1,2])]);
  const wrongFreeNotes=new Blob([await makePdf(mixed)]);
  const original=new File([goodnotes.bytes],'Conflicting page identity.goodnotes');
  for(const target of ['note','starnote']) {
    const result=await convert(original,target,{appearancePdf:correct});
    assert.equal(result.report.readbackVerification.status,'passed',target);
    assert.deepEqual(result.report.companionPdfVerification.pageOrderEvidence,[{page:1,method:'unique-rendered-image'}]);
    await assert.rejects(convert(original,target,{appearancePdf:wrongGoodnotes}),error=>
      error.objectIssue?.page===1 && error.objectIssue.conflictingSourcePages?.image===1 &&
      error.objectIssue.conflictingSourcePages?.ink===2,target);
  }
  const freeFile=new File([freenotes.bytes],'Conflicting page identity.freenotes');
  await assert.rejects(convert(freeFile,'note',{appearancePdf:wrongFreeNotes,preserveAllPdfPages:true}),error=>
    error.objectIssue?.page===1 && error.objectIssue.conflictingSourcePages?.image===1 &&
    error.objectIssue.conflictingSourcePages?.ink===2);
});

test('FreeNotes detects a displaced image-only companion page',async t=>{
  if (typeof createImageBitmap!=='function' || typeof OffscreenCanvas==='undefined') return t.skip('Image decoding unavailable');
  const size=[321,456];
  const pages=[];
  for (const colors of [['#b02518','#12a655'],['#215ba6','#f3b444']]) {
    const canvas=new OffscreenCanvas(120,80);
    const context=canvas.getContext('2d');
    context.fillStyle=colors[0];
    context.fillRect(0,0,120,80);
    context.fillStyle=colors[1];
    context.fillRect(0,0,60,80);
    const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
    pages.push(sheet(size,null,[{kind:'image',bytes,rect:[40,55,160,135]}]));
  }
  const model=documentModel('Image page identity',pages);
  const source=await exportFreeNotes(model);
  const file=new File([source.bytes],'Image page identity.freenotes');
  const run=async order=>convert(file,'note',{
    preserveAllPdfPages:true,appearancePdf:new Blob([await makePdf(model,order)]),
  });
  const {bytes,report}=await run([1,2]);
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.companionPdfVerification.pageOrderEvidence,[1,2].map(page=>
    ({page,method:'unique-rendered-image'})));
  const restored=await importNotability(await unzip(bytes),'Image page identity');
  assert.equal(restored.pages.length,2);
  assert.ok(restored.pages.every(page=>page.paper && !page.annotations.length));
  for (const order of [[2,1],[2,2]]) {
    await assert.rejects(run(order),error=>error.objectIssue?.page===1 &&
      error.objectIssue?.matchedSourcePage===2 && error.objectIssue?.pageIdentityMethod==='unique-rendered-image');
  }
});

test('FreeNotes to Notability uses the source PDF for a later page header image',async()=>{
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const size=[300,400];
  const image={kind:'image',bytes:png,rect:[40,1,120,70]};
  const model=documentModel('Header images',[sheet(size,null,[image]),sheet(size,null,[image])]);
  const source=await exportFreeNotes(model);
  const reference=await PDFDocument.create();
  reference.addPage(size);
  const second=reference.addPage(size);
  second.drawRectangle({x:40,y:330,width:80,height:69,color:rgb(.1,.2,.3)});
  const file=new File([source.bytes],'headers.freenotes');
  const pdfBytes=await reference.save();
  const {bytes,report}=await convert(file,'note',{appearancePdf:new Blob([pdfBytes])});
  assert.equal(report.nativeObjects.image,1);
  assert.equal(report.pdfBackgroundObjects,1);
  assert.deepEqual(report.appearancePages.map(page=>[page.page,page.objects[0].detail]),[[2,'image-page-origin']]);
  const {pages}=await importNotability(await unzip(bytes),'Header images');
  assert.equal(pages[0].annotations[0].kind,'image');
  assert.equal(pages[1].annotations.length,0);
  assert.ok(await samePdfPage({pdf:await readPdf(pdfBytes),index:1},pages[1].paper.pdf,pages[1].paper.index));
});

test('FreeNotes to Notability keeps safe text native when other pages need their original PDF appearance',async()=>{
  const size=[321,456];
  const text={kind:'text',text:'Editable text',fontSize:18,fontKey:'Helvetica',rect:[20,25,175,65]};
  const header={...text,text:'Page header',rect:[20,1,175,40]};
  const tinted={...text,text:'Tinted text',backgroundColor:'#ffee66'};
  const pen=stroke([[20,80],[65,80]],[3,3],'#123456',1);
  const source=await exportFreeNotes(documentModel('Mixed text',[
    sheet(size,null,[header,pen]),sheet(size,null,[text,pen]),sheet(size,null,[tinted]),
  ]));
  const companion=await PDFDocument.create();
  const headerPage=companion.addPage(size);
  headerPage.drawText(header.text,{x:20,y:435,size:18});
  const textPage=companion.addPage(size);
  textPage.drawText(text.text,{x:20,y:410,size:18});
  for (const page of [headerPage,textPage]) {
    page.drawLine({start:{x:20,y:376},end:{x:65,y:376},thickness:3,color:rgb(18/255,52/255,86/255)});
  }
  const tintedPage=companion.addPage(size);
  tintedPage.drawRectangle({x:20,y:391,width:155,height:40,color:rgb(1,.93,.4)});
  tintedPage.drawText(tinted.text,{x:20,y:410,size:18});
  const pdfBytes=await companion.save();
  const appearancePdf=new Blob([pdfBytes]);
  const {bytes,report}=await convert(new File([source.bytes],'mixed.freenotes'),'note',{appearancePdf,editableText:true});
  assert.deepEqual(report.appearancePages.map(page=>[page.page,page.objects[0].detail]),
    [[1,'text-page-origin'],[3,'text-background']]);
  assert.deepEqual(report.modelObjects,{text:3,stroke:2,image:0,shape:0,total:5});
  assert.equal(report.objectTraceCoverage.tracedModelObjects,5);
  assert.equal(report.objectTraceCoverage.status,'complete');
  assert.equal(report.pdfBackgroundObjects,3);
  for (const page of report.appearancePages) {
    const traces=report.objectEncoding.filter(trace=>trace.page===page.page);
    assert.deepEqual(traces.map(trace=>[trace.modelObject,trace.modelKind,trace.sourceObjectId]),
      page.parsedObjects.map(item=>[item.object,item.kind,item.sourceObjectId]));
    assert.ok(traces.every(trace=>trace.method==='pdf-background' && !trace.targetObjects.length));
  }
  assert.equal(report.nativeObjects.text,1);
  assert.equal(report.nativeObjects.stroke,1);
  assert.deepEqual(report.fontVerification.fallbackReasons,[
    {reason:'page-origin',objects:1,fonts:['Helvetica']},{reason:'other-pdf-fallback',objects:1,fonts:['Helvetica']},
  ]);
  assert.deepEqual(report.readbackVerification.packagedPdfVerifiedPages,[1,2,3]);
  const expected=await readPdf(pdfBytes);
  const restored=await importNotability(await unzip(bytes),'Mixed text');
  for (const index of [0,2]) {
    const {paper,annotations}=restored.pages[index];
    assert.equal(annotations.length,0);
    assert.ok(await samePdfPage({pdf:expected,index},paper.pdf,paper.index));
  }
  const [box]=restored.pages[1].annotations.filter(item=>item.kind==='text');
  assert.equal(box.text,text.text);
  assert.equal(box.fontKey,text.fontKey);
  assert.ok(Math.abs(box.fontSize-text.fontSize)<1e-6);
  assert.ok(box.rect.every((value,index)=>Math.abs(value-text.rect[index])<1e-6));
  assert.equal(restored.pages[1].annotations.filter(item=>item.kind==='stroke').length,1);
});

test('FreeNotes round trip keeps the full-page text layer behind ordinary objects',async()=>{
  const size=[300,420];
  const pdf=await PDFDocument.create();
  const [cover,paper]=[pdf.addPage(size),pdf.addPage(size)];
  cover.drawText('Cover',{x:20,y:300});
  paper.drawText('Second page background',{x:20,y:300});
  const paperBytes=await pdf.save();
  const text={kind:'text',text:'中文 test ✨',fontKey:'Helvetica',fontSize:17,rect:[10,20,280,380],
    runs:[{start:3,end:7,fontKey:'Georgia',fontSize:19,bold:true}]};
  const ink=stroke([[20,40],[35,50]],[2,3],'#123456',1);
  const files=await unzip((await exportFreeNotes(documentModel('Full-page text',[
    sheet(size,{pdf,index:0,originalBytes:paperBytes}),sheet(size,{pdf,index:1,originalBytes:paperBytes},[text,ink]),
  ]))).bytes);
  const manifestPath=[...files.keys()].find(name=>name.endsWith('/document.dat'));
  const root=manifestPath.slice(0,-'document.dat'.length);
  const [first,second]=new Wire(files.get(manifestPath)).sub(4).all(1);
  const entry=new Wire(second);
  const layerPath=root+'FNPages/'+entry.text(6)+'.dat';
  const layer=new Wire(files.get(layerPath));
  files.set(layerPath,concat([field(1,layer.data(1)),field(2,layer.data(2)),field(3,layer.data(3))]));
  const textLayerId='full-page-text-layer';
  files.set(root+'FNPagesFullScreenText/'+textLayerId+'.dat',concat([
    field(1,textLayerId),field(2,entry.data(1)),field(3,layer.data(4)),
  ]));
  files.set(manifestPath,field(4,concat([field(1,first),field(1,concat([second,field(9,textLayerId)]))])));

  const before=await importFreeNotes(files,'Full-page text');
  const {bytes,report}=await convert(new File([zipStore([...files])],'full-page.freenotes'),'freenotes',{roundTrip:true});
  const outputFiles=await unzip(bytes);
  const after=await importFreeNotes(outputFiles,'Full-page text');
  assert.equal(report.readbackVerification.verifiedFreeNotesFullPageTexts,1);
  assert.equal(after.pages.length,2);
  assert.equal(after.pages[0].annotations.length,0);
  assert.deepEqual(after.pages[1].annotations.map(item=>item.kind),['text','stroke']);
  const [original]=before.pages[1].annotations;
  const [restored]=after.pages[1].annotations;
  assert.ok(restored.freeNotesFullPageText);
  assert.equal(restored.text,original.text);
  assert.deepEqual(restored.runs,original.runs);
  assert.deepEqual(restored.rect,original.rect);
  const expectedPaper=await readPdf(paperBytes);
  for (const [index,page] of after.pages.entries()) {
    assert.ok(await samePdfPage({pdf:expectedPaper,index},page.paper.pdf,page.paper.index));
  }

  // Keep the text object and its ID intact, but move it to the ordinary layer.
  // Readback must reject the loss of the full-page editing representation.
  const outputManifest=[...outputFiles.keys()].find(name=>name.endsWith('/document.dat'));
  const outputRoot=outputManifest.slice(0,-'document.dat'.length);
  const [outputFirst,outputSecond]=new Wire(outputFiles.get(outputManifest)).sub(4).all(1);
  const outputEntry=new Wire(outputSecond);
  const outputLayerPath=outputRoot+'FNPages/'+outputEntry.text(6)+'.dat';
  const outputTextPath=outputRoot+'FNPagesFullScreenText/'+outputEntry.text(9)+'.dat';
  const outputText=new Wire(outputFiles.get(outputTextPath)).data(3);
  outputFiles.set(outputLayerPath,concat([outputFiles.get(outputLayerPath),field(4,outputText)]));
  outputFiles.delete(outputTextPath);
  const ordinaryPage=concat([field(1,outputEntry.data(1)),field(2,outputEntry.num(2)),
    field(3,outputEntry.num(3)),field(4,outputEntry.data(4)),field(6,outputEntry.data(6)),field(11,outputEntry.data(11))]);
  outputFiles.set(outputManifest,field(4,concat([field(1,outputFirst),field(1,ordinaryPage)])));
  await assert.rejects(verifyExportReadback(zipStore([...outputFiles]),'freenotes','Full-page text',before,
    report.objectEncoding,report.pdfBackgrounds),error=>{
    assert.ok(error.objectIssues?.some(issue=>issue.page===2 && /原生全文文本层/.test(issue.reason)),error.message);
    return true;
  });
});

test('FreeNotes reports a corrupt object layer and retains its PDF page',async()=>{
  const files=await unzip((await exportFreeNotes(documentModel('damaged layer',[
    sheet([791,1123.6635514018692],null,[stroke([[10,20],[40,30]],[2,2],'#123456',1)])],
  ))).bytes);
  const documentPath=[...files.keys()].find(path=>path.endsWith('.frnote/document.dat'));
  const root=documentPath.slice(0,-'document.dat'.length);
  const page=new Wire(new Wire(files.get(documentPath)).sub(4).data(1));
  const layerName=new TextDecoder().decode(page.all(6)[0]);
  files.set(root+'FNPages/'+layerName+'.dat',Uint8Array.of(0xff));
  await assert.rejects(importFreeNotes(files,'damaged layer'),error=>{
    assert.equal(error.objectIssue.page,1);
    assert.equal(error.objectIssue.type,'FreeNotes 对象层');
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([791,1123.6635514018692]).drawText('Layer appearance',{x:20,y:300});
  const preserved=await importFreeNotes(files,'damaged layer',{appearancePdf:await readPdf(await pdf.save())});
  assert.equal(preserved.pages[0].annotations.length,0);
  assert.ok(preserved.pages[0].paper?.pdf);
  assert.deepEqual(preserved.appearancePages[0].objects.map(({page,type})=>[page,type]),[[1,'FreeNotes 对象层']]);
  assert.equal(preserved.appearancePages[0].objectCountKnown,false);
  assert.equal(preserved.appearancePages[0].flattenedObjects,null);
  const output=await convert(new File([zipStore([...files])],'damaged layer.freenotes'),'goodnotes',
    {appearancePdf:new Blob([await pdf.save()])});
  assert.equal(output.report.pdfBackgroundObjects,null);
  assert.equal(output.report.unidentifiedObjects,null);
  assert.deepEqual(output.report.sourceAppearanceIssues,{unrecognizedRecords:0,unsupportedAppearances:0,
    unreadableRecords:0,unknownCountPages:[1]});
  assert.equal(output.report.appearancePages[0].objectCountKnown,false);
  assert.equal(output.report.appearancePages[0].flattenedObjects,null);
  assert.ok(output.report.warnings.some(warning=>warning.includes('无法解析的对象')));
});

test('FreeNotes retains a page when an object layer contains an unknown field',async()=>{
  const files=await unzip((await exportFreeNotes(documentModel('unknown layer field',[
    sheet([321,456],null,[stroke([[10,20],[40,30]],[2,2],'#123456',1)])],
  ))).bytes);
  const documentPath=[...files.keys()].find(path=>path.endsWith('.frnote/document.dat'));
  const root=documentPath.slice(0,-'document.dat'.length);
  const page=new Wire(new Wire(files.get(documentPath)).sub(4).data(1));
  const layerPath=root+'FNPages/'+new TextDecoder().decode(page.all(6)[0])+'.dat';
  files.set(layerPath,concat([files.get(layerPath),field(99,field(1,'new-visible-object'))]));
  await assert.rejects(importFreeNotes(files,'unknown layer field'),error=>{
    assert.equal(error.objectIssue.page,1);
    assert.equal(error.objectIssue.type,'FreeNotes 对象层');
    assert.match(error.objectIssue.reason,/暂未识别的字段 99/);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([321,456]).drawText('Unknown field appearance',{x:20,y:300});
  const preserved=await importFreeNotes(files,'unknown layer field',{appearancePdf:await readPdf(await pdf.save())});
  assert.ok(preserved.pages[0].paper?.pdf);
  assert.equal(preserved.pages[0].annotations.length,0);
  assert.equal(preserved.appearancePages[0].objectCountKnown,false);
  assert.match(preserved.appearancePages[0].objects[0].reason,/字段 99/);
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

test('FreeNotes keeps translucent Notability lines and filled shapes on the PDF below foreground ink', async () => {
  const size=[612,803.25];
  const line={kind:'shape',shapeType:'line',points:[[50,80],[130,80]],width:20,
    color:'#00733b',opacity:.42,fillOpacity:0,line:'solid'};
  const pen=stroke([[60,90],[110,70]],[2,4],'#1647a0',1);
  const rectangle={...line,shapeType:'rectangle',points:[[60,65],[130,65],[130,95],[60,95]],
    width:3,closed:true,fill:'#e1d426',fillOpacity:.35};
  const model=documentModel('Translucent shapes',[{...sheet(size,null,[line,rectangle,pen]),paperTemplate:'notability-legacy-grid'}]);
  model.sourceFormat='note';
  const result=await exportFreeNotes(model);
  const reopened=await importFreeNotes(await unzip(result.bytes),model.name);
  assert.equal(result.customGrid,false);
  assert.deepEqual(result.objectEncoding.map(item=>item.method),['pdf-background','pdf-background','native-layer']);
  assert.match(result.objectEncoding[0].reason,/平端/);
  assert.match(result.objectEncoding[1].reason,/半透明填色图形/);
  assert.equal(result.pdfBackgrounds[0].flattenedObjects,2);
  const [page]=reopened.pages;
  const expected=await readPdf(await makePdf({...model,pages:[{...model.pages[0],annotations:[line,rectangle]}]}));
  assert.ok(await samePdfPage({pdf:expected,index:0},page.paper.pdf,page.paper.index));
  assert.equal(page.annotations.length,1);
  assert.ok(page.annotations[0].points.every((point,index)=>point.every((value,axis)=>
    Math.abs(value-pen.points[index][axis])<.001)));
  assert.ok(page.annotations[0].widthFactors.every((value,index)=>
    Math.abs(value*page.annotations[0].width-pen.width*pen.widthFactors[index])<.001));
});

test('FreeNotes keeps Notability ink outside a diagonal PDF line editable', async () => {
  const line={kind:'shape',shapeType:'line',points:[[30,30],[200,200]],width:18,
    color:'#00733b',opacity:.42,fillOpacity:0,line:'solid'};
  const separate=stroke([[50,168],[78,170]],[2,4],'#1647a0',1);
  const crossing=stroke([[95,100],[145,145],[190,103]],[2,4,2],'#ab1234',1);
  const nearCrossing=stroke([[159,126],[160,129]],[3,3],'#845307',1);
  const model={...documentModel('Diagonal overlap',[sheet([320,480],null,[separate,nearCrossing,crossing,line])]),sourceFormat:'note'};
  const result=await exportFreeNotes(model);
  assert.deepEqual(result.objectEncoding.map(item=>item.method),['native-layer','pdf-background','pdf-background','pdf-background']);
  const [page]=(await importFreeNotes(await unzip(result.bytes),model.name)).pages;
  assert.deepEqual(page.annotations.map(item=>item.color),[separate.color]);
  const [ink]=page.annotations;
  assert.equal(ink.points.length,separate.points.length);
  ink.points.forEach((point,i)=>assert.ok(point.every((value,axis)=>Math.abs(value-separate.points[i][axis])<1e-6)));
  assert.ok(ink.widthFactors.every((factor,i)=>Math.abs(ink.width*factor-separate.width*separate.widthFactors[i])<1e-6));
  const expected=await readPdf(await makePdf({...model,pages:[{...model.pages[0],annotations:[nearCrossing,crossing,line]}]}));
  assert.ok(await samePdfPage({pdf:expected,index:0},page.paper.pdf,page.paper.index));
});

test('StarNote keeps dense dotted paper and locates an over-limit template', async () => {
  const dotted={...sheet([600,750]),paperTemplate:'freenotes-dotted',paperSpacing:6};
  const model=documentModel('Dense dots',[sheet([300,400]),dotted]);
  const output=await exportStarNote(model);
  const reopened=await importStarNote(await unzip(output.bytes),model.name);
  const {pdf,index}=reopened.pages[1].paper;
  const contents=pdf.getPage(index).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('\n');
  assert.equal(contents.split('\n').filter(line=>line==='B').length,12500);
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

test('FreeNotes PDF reconstruction restores original widths only for matching archive records', async () => {
  const pen=stroke([[20,30],[40,32],[60,30]],[.5,0,.9],'#123456',1);
  const model={...documentModel('Thin ink',[sheet([1560,900],null,[pen])]),sourceFormat:'marginpkg'};
  const output=await exportFreeNotes(model);
  const files=await unzip(output.bytes);
  const {pages:[page]}=await importFreeNotes(files,'Thin ink');
  assert.equal(page.annotations.length,1);
  assert.ok(page.annotations[0].width>4);
  assert.deepEqual(page.annotations[0].originalPdfInkWidths,[.5,0,.9]);
  const restored=await convert(new File([output.bytes],'Thin ink.freenotes'),'pdf');
  const [widths]=restored.report.restoredPdfInkWidths;
  assert.equal(widths.page,1);
  assert.equal(widths.sourceObjectId,page.annotations[0].sourceId);
  assert.deepEqual(widths.after,[.5,0,.9]);
  assert.ok(widths.before[0]>4);
  assert.match(restored.note,/PDF 已按原始逐点线宽重建 1 条笔迹/);
  const expected={...page,annotations:[{...pen,points:page.annotations[0].points}]};
  const expectedPdf=await readPdf(await makePdf(documentModel('Thin ink',[expected])));
  assert.ok(await samePdfPage({pdf:expectedPdf,index:0},await readPdf(restored.bytes),0));
  const indexPath=[...files.keys()].find(path=>path.endsWith('/pdf-ink-widths.v1.json'));
  const index=JSON.parse(new TextDecoder().decode(files.get(indexPath)));
  Object.values(index)[0].record=-1;
  files.set(indexPath,new TextEncoder().encode(JSON.stringify(index)));
  const {pages:[stale]}=await importFreeNotes(files,'Thin ink');
  assert.equal(stale.annotations[0].originalPdfInkWidths,undefined);
  assert.equal(stale.annotations[0].width,page.annotations[0].width);
  const staleResult=await convert(new File([zipStore([...files])],'Thin ink.freenotes'),'pdf');
  assert.equal(staleResult.report.restoredPdfInkWidths,undefined);
});

test('Notability restores original PDF ink widths only while native curve data matches', async () => {
  const pen=stroke([[20,30],[40,32],[60,30]],[.15,0,.21],'#123456',1);
  const source=await exportGoodNotes(documentModel('Notability thin ink',[sheet([300,200],null,[pen])]));
  const {bytes}=await convert(new File([source.bytes],'Notability thin ink.goodnotes'),'note');
  const files=await unzip(bytes);
  const {pages:[page]}=await importNotability(files,'Notability thin ink');
  const [actual]=page.annotations;
  assert.ok(actual.width>.21);
  assert.equal(actual.originalPdfInkWidths[1],0);
  assert.ok(Math.abs(actual.originalPdfInkWidths[0]-.15)<1e-7);
  const resaved=await convert(new File([bytes],'Notability thin ink.note'),'note',{roundTrip:true});
  const [resavedPage]=(await importNotability(await unzip(resaved.bytes),'Resaved thin ink')).pages;
  assert.deepEqual(resavedPage.annotations[0].originalPdfInkWidths,actual.originalPdfInkWidths);
  assert.equal(resaved.report.objectEncoding[0].targetObjects[0].nativeCurveReused,true);
  const result=await convert(new File([bytes],'Notability thin ink.note'),'pdf');
  const [restored]=result.report.restoredPdfInkWidths;
  assert.deepEqual(restored.after,actual.originalPdfInkWidths);
  assert.equal(restored.sourceObjectId,actual.sourceId);
  assert.ok(restored.before[0]>restored.after[0]);
  const expected={...page,annotations:[{...pen,points:actual.points,width:restored.after[2],
    widthFactors:restored.after.map(width=>width/restored.after[2])}]};
  const expectedPdf=await readPdf(await makePdf(documentModel('Notability thin ink',[expected])));
  assert.ok(await samePdfPage({pdf:expectedPdf,index:0},await readPdf(result.bytes),0));
  const sessionPath=[...files.keys()].find(path=>path.endsWith('/Session.plist'));
  const archive=readPlist(files.get(sessionPath));
  const hash=archive.$objects.find(object=>object?.curveUUIDs?.length===16);
  new DataView(hash.curveswidth.buffer,hash.curveswidth.byteOffset,hash.curveswidth.byteLength).setFloat32(0,1,true);
  files.set(sessionPath,writePlist(archive));
  const edited=await convert(new File([zipStore([...files])],'Notability thin ink.note'),'pdf');
  assert.equal(edited.report.restoredPdfInkWidths,undefined);
});

test('Notability readback rejects missing or modified original ink widths',async()=>{
  const pen=stroke([[20,30],[40,32],[60,30]],[.15,0,.21],'#123456',1);
  const model=documentModel('Fine ink verification',[sheet([430,450],null,[pen])]);
  model.sourceFormat='goodnotes';
  const output=await exportNotability(model);
  const verify=bytes=>verifyExportReadback(bytes,'note',model.name,model,output.objectEncoding,
    output.pdfBackgrounds,[],[],output.widthChanges,output.pdfResources,model,undefined,output.pathPlans,
    [],[],undefined,[],undefined,output.pdfInkWidthPlans);
  assert.equal((await verify(output.bytes)).verifiedOriginalInkWidths,1);
  const files=await unzip(output.bytes);
  const path=[...files.keys()].find(name=>name.endsWith('/notedesk/pdf-ink-widths.v1.json'));
  const index=JSON.parse(new TextDecoder().decode(files.get(path)));
  const [{targetObjectId}]=output.objectEncoding[0].targetObjects;
  const expectFailure=()=>assert.rejects(verify(zipStore([...files])),error=>{
    assert.ok(error.objectIssues.some(issue=>issue.page===1 && issue.targetObjectId===targetObjectId &&
      issue.reason.includes('原始逐点线宽')));
    return true;
  });
  files.delete(path);
  await expectFailure();
  index[targetObjectId].widths[0]+=.01;
  files.set(path,new TextEncoder().encode(JSON.stringify(index)));
  await expectFailure();
});

test('Original thin-ink widths survive native note conversion chains', async () => {
  const pens=[
    stroke([[20,30],[60,35],[100,30]],[.15,0,.21],'#123456',1),
    stroke([[20,70],[60,75],[100,70]],[3,4,3],'#963541',1),
  ];
  const {bytes}=await exportGoodNotes(documentModel('Thin ink across formats',[sheet([300,200],null,pens)]));
  for (const chain of [['freenotes','note'],['note','freenotes'],['note','note'],['freenotes','freenotes'],
    ['note','goodnotes'],['freenotes','goodnotes'],['note','goodnotes','freenotes'],
    ['note','hinote'],['freenotes','hinote','note']]) {
    let file=new File([bytes],'Thin ink across formats.goodnotes');
    for (const [index,target] of chain.entries()) {
      const out=await convert(file,target,{roundTrip:file.name.endsWith('.'+target)});
      assert.equal(out.report.readbackVerification.status,'passed',chain.join(' → '));
      assert.equal(out.report.readbackVerification.verifiedOriginalInkWidths,1,
        chain.slice(0,index+1).join(' → '));
      file=new File([out.bytes],'Thin ink across formats.'+target);
    }
    const read=readers[chain.at(-1)];
    const {pages:[page]}=await read(await unzip(file),'Thin ink across formats');
    assert.equal(page.annotations.length,pens.length,chain.join(' → '));
    for (const [i,ink] of page.annotations.entries()) {
      assert.equal(ink.color,pens[i].color);
      assert.equal(ink.points.length,pens[i].points.length);
      ink.points.forEach((point,j)=>assert.ok(point.every((v,k)=>Math.abs(v-pens[i].points[j][k])<1e-4),chain.join(' → ')));
    }
    const pdf=await convert(file,'pdf');
    const [restored]=pdf.report.restoredPdfInkWidths;
    assert.equal(pdf.report.restoredPdfInkWidths.length,1);
    assert.equal(restored.sourceObjectId,page.annotations[0].sourceId);
    assert.equal(restored.after[1],0);
    assert.ok(Math.abs(restored.after[0]-.15)<1e-7);
    assert.ok(Math.abs(restored.after[2]-.21)<1e-7);
    assert.equal((await readPdf(pdf.bytes)).getPageCount(),1);
    if (chain.at(-1)==='hinote') {
      const archive=await unzip(file);
      const path=[...archive.keys()].find(path=>path.endsWith('.bin'));
      const data=archive.get(path);
      const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
      const widthOffset=136+144;
      view.setFloat32(widthOffset,view.getFloat32(widthOffset)*2);
      const changed=new File([zipStore([...archive])],'Edited.hinote');
      const reopened=await importHiNote(await unzip(changed),'Edited');
      assert.equal(reopened.pages[0].annotations[0].originalPdfInkWidths,undefined);
      assert.ok(reopened.pages[0].annotations[0].width>page.annotations[0].width);
      assert.equal((await convert(changed,'pdf')).report.restoredPdfInkWidths,undefined);
    }
    if (chain.at(-1)==='goodnotes') {
      const archive=await unzip(file);
      const path=[...archive.keys()].find(path=>path.startsWith('notes/'));
      const [header,body,...other]=records(archive.get(path));
      const ink=new Wire(body).data(7);
      const moved=field(7,concat([field(6,pairs(3,0)),ink]));
      archive.set(path,concat([header,moved,...other].map(packet)));
      const changed=new File([zipStore([...archive])],'Edited.goodnotes');
      const reopened=await importGoodNotes(await unzip(changed),'Edited');
      assert.equal(reopened.pages[0].annotations[0].originalPdfInkWidths,undefined);
      assert.ok(Math.abs(reopened.pages[0].annotations[0].points[0][0]-23)<1e-4);
      assert.equal((await convert(changed,'pdf')).report.restoredPdfInkWidths,undefined);
    }
  }
});

test('StarNote preserves original fine widths for native ink and invalidates them on point edits',async()=>{
  const pen=stroke([[20,30],[60,35],[100,30]],[.15,.03,.21],'#123456',1);
  const source=await exportGoodNotes(documentModel('Fine ink',[sheet([430,450],null,[pen])]));
  const note=await convert(new File([source.bytes],'Fine ink.goodnotes'),'note');
  const encoded=await convert(new File([note.bytes],'Fine ink.note'),'starnote');
  const file=new File([encoded.bytes],'Fine ink-StarNote.note');
  const archive=await unzip(file);
  const [ink]=(await importStarNote(archive,'Fine ink')).pages[0].annotations;
  assert.equal(encoded.report.readbackVerification.status,'passed');
  assert.equal(encoded.report.readbackVerification.verifiedOriginalInkWidths,1);
  assert.equal(encoded.report.nativeObjects.stroke,1);
  assert.equal(encoded.report.objectEncoding[0].targetObjects[0].brushCode,2);
  assert.equal(ink.color,pen.color);
  assert.equal(ink.points.length,pen.points.length);
  ink.points.forEach((point,i)=>assert.ok(point.every((v,k)=>Math.abs(v-pen.points[i][k])<1e-4)));
  assert.ok(ink.width>.21);
  const back=await convert(file,'note');
  const returned=await unzip(back.bytes);
  const [reopened]=(await importNotability(returned,'Fine ink')).pages[0].annotations;
  assert.deepEqual(reopened.originalPdfInkWidths,ink.originalPdfInkWidths);
  const indexPath=[...returned.keys()].find(path=>path.endsWith('/notedesk/pdf-ink-widths.v1.json'));
  const index=JSON.parse(new TextDecoder().decode(returned.get(indexPath)));
  index[reopened.sourceId].scale*=1.001;
  returned.set(indexPath,new TextEncoder().encode(JSON.stringify(index)));
  const [rescaled]=(await importNotability(returned,'Fine ink')).pages[0].annotations;
  assert.equal(rescaled.originalPdfInkWidths,undefined);
  const pdf=await convert(file,'pdf');
  const [restored]=pdf.report.restoredPdfInkWidths;
  assert.equal(restored.sourceObjectId,ink.sourceId);
  restored.after.forEach((width,i)=>assert.ok(Math.abs(width-pen.width*pen.widthFactors[i])<1e-7));
  const huawei=await convert(file,'hinote');
  const [huaweiPage]=(await importHiNote(await unzip(huawei.bytes),'Fine ink')).pages;
  assert.equal(huaweiPage.annotations.length,1);
  const [sampled]=huaweiPage.annotations;
  assert.ok(sampled.points.length>ink.points.length);
  assert.equal(huawei.report.readbackVerification.verifiedOriginalInkWidths,1);
  assert.equal(sampled.originalPdfInkWidths.length,sampled.points.length);
  const [start,middle,end]=ink.points;
  sampled.points.forEach(([x,y],i)=>{
    const segment=x<=middle[0] ? 0 : 1;
    const [a,b]=segment===0 ? [start,middle] : [middle,end];
    const t=(x-a[0])/(b[0]-a[0]);
    const interpolate=values=>values[segment]+(values[segment+1]-values[segment])*t;
    assert.ok(Math.abs(y-(a[1]+(b[1]-a[1])*t))<1e-4);
    assert.ok(Math.abs(sampled.originalPdfInkWidths[i]-interpolate(ink.originalPdfInkWidths))<1e-6);
    assert.ok(Math.abs(sampled.width*sampled.widthFactors[i]-ink.width*interpolate(ink.widthFactors))<1e-6);
  });
  const huaweiPdf=await convert(new File([huawei.bytes],'Fine ink.hinote'),'pdf');
  assert.deepEqual(huaweiPdf.report.restoredPdfInkWidths[0].after,sampled.originalPdfInkWidths);
  const path=[...archive.keys()].find(path=>path.endsWith('#points'));
  const data=archive.get(path);
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  view.setFloat32(80,view.getFloat32(80)+1);
  const changed=new File([zipStore([...archive])],'Edited-StarNote.note');
  const [edited]=(await importStarNote(await unzip(changed),'Edited')).pages[0].annotations;
  assert.notEqual(edited.points[0][0],ink.points[0][0]);
  assert.equal(edited.originalPdfInkWidths,undefined);
  assert.equal((await convert(changed,'pdf')).report.restoredPdfInkWidths,undefined);
});

test('StarNote keeps a zero-width pressure sample in the PDF while preserving independent ink', async () => {
  const size=[300,200];
  const tapered=stroke([[20,30],[60,35],[100,30]],[.15,0,.21],'#123456',1);
  const ordinary=stroke([[20,80],[60,85],[100,80]],[2,3,2],'#963541',1);
  const source=await exportFreeNotes(documentModel('Zero pressure',[sheet(size,null,[tapered,ordinary])]));
  const file=new File([source.bytes],'Zero pressure.freenotes');
  const [original]=(await importFreeNotes(await unzip(file),'Zero pressure')).pages;
  assert.equal(original.annotations[0].widthFactors[1],0);
  const {bytes,report}=await convert(file,'starnote');
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.pdfBackgroundObjects,1);
  assert.match(report.objectEncoding[0].reason,/低于 StarNote 当前可回读的压感范围/);
  const [page]=(await importStarNote(await unzip(bytes),'Zero pressure')).pages;
  assert.equal(page.annotations.length,1);
  assert.equal(page.annotations[0].color,ordinary.color);
  const expected=await readPdf(await makePdf(documentModel('Expected',[
    {...original,annotations:[original.annotations[0]]},
  ])));
  assert.ok(await samePdfPage({pdf:expected,index:0},page.paper.pdf,page.paper.index));
});

test('StarNote preserves nearby ink and keeps genuinely overlapping ink under a PDF stroke', async () => {
  const size=[300,200];
  const nearby=stroke([[20,49],[100,49]],[3,3],'#963541',1);
  const crossing=stroke([[45,24],[45,40]],[1,1],'#007355',1);
  const tapered=stroke([[20,30],[60,35],[100,30]],[3,0,4],'#123456',1);
  const name='Pressure stacking';
  const source=await exportFreeNotes(documentModel(name,[sheet(size,null,[nearby,crossing,tapered])]));
  const file=new File([source.bytes],name+'.freenotes');
  const [original]=(await importFreeNotes(await unzip(file),name)).pages;
  const {bytes,report}=await convert(file,'starnote');
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.objectEncoding.map(trace=>trace.method),['native-layer','pdf-layer','pdf-layer']);
  assert.equal(report.objectEncoding[1].overlappingModelObject,3);
  const [page]=(await importStarNote(await unzip(bytes),name)).pages;
  assert.equal(page.annotations.length,1);
  assert.equal(page.annotations[0].color,nearby.color);
  const expected=await readPdf(await makePdf(documentModel(name,[
    {...original,annotations:original.annotations.slice(1)},
  ])));
  assert.ok(await samePdfPage({pdf:expected,index:0},page.paper.pdf,page.paper.index));
});

test('FreeNotes restores original widths on extra samples inserted along thin strokes', async () => {
  const {widthFactors,...pen}=stroke([[20,30],[120,40],[220,30]],[.15,.15,.15],'#123456',1);
  const model={...documentModel('Resampled thin ink',[sheet([300,200],null,[pen])]),sourceFormat:'goodnotes'};
  const {bytes}=await exportFreeNotes(model);
  const {pages:[page]}=await importFreeNotes(await unzip(bytes),model.name);
  const [actual]=page.annotations;
  assert.ok(actual.points.length>pen.points.length);
  assert.ok(actual.width>.8);
  assert.deepEqual(actual.originalPdfInkWidths,actual.points.map(()=>.15));
  const pdf=await convert(new File([bytes],'Resampled thin ink.freenotes'),'pdf');
  assert.deepEqual(pdf.report.restoredPdfInkWidths[0].after,actual.originalPdfInkWidths);
});

test('FreeNotes preserves source pressure when inserting samples around a sharp corner', async () => {
  const points=[[20,30],[120,30],[120,130]];
  const widths=[.05,.10,.20];
  const pen={...stroke(points,widths,'#123456',1),sourceType:40};
  const model={...documentModel('Thin corner',[sheet([791,755],null,[pen])]),sourceFormat:'starnote'};
  const {bytes}=await exportFreeNotes(model);
  const [actual]=(await importFreeNotes(await unzip(bytes),model.name)).pages[0].annotations;
  assert.equal(actual.points.length,5);
  const round=values=>values.map(width=>+width.toFixed(6));
  assert.deepEqual(round(actual.originalPdfInkWidths),[.05,.099925,.1,.10015,.2]);
  const pdf=await convert(new File([bytes],'Thin corner.freenotes'),'pdf');
  assert.equal(pdf.report.readbackVerification.status,'passed');
  assert.deepEqual(round(pdf.report.restoredPdfInkWidths[0].after),round(actual.originalPdfInkWidths));
});

test('FreeNotes preserves original widths when the index exceeds five megabytes', async () => {
  const count=20000;
  const points=Array.from({length:count},(_,i)=>[20+i/100,30+i%2]);
  const widths=points.map((_,i)=>.512345678901234+i/1000000);
  const pen=stroke(points,widths,'#123456',1);
  const pages=Array.from({length:14},()=>sheet([1560,900],null,[pen]));
  const model={...documentModel('Large width index',pages),sourceFormat:'marginpkg'};
  const {bytes}=await exportFreeNotes(model);
  const files=await unzip(bytes);
  const chunks=[...files].filter(([path])=>path.includes('/pdf-ink-widths.v1'));
  assert.equal(chunks.length,2);
  assert.ok(chunks.reduce((sum,[,chunk])=>sum+chunk.length,0)>5_000_000);
  assert.ok(chunks.every(([,chunk])=>chunk.length<=5_000_000));
  const restored=await importFreeNotes(files,model.name);
  assert.equal(restored.pages.length,pages.length);
  for (const page of restored.pages) {
    assert.equal(page.annotations.length,1);
    const [ink]=page.annotations;
    assert.equal(ink.points.length,count);
    assert.ok(Math.abs(ink.points.at(-1)[0]-points.at(-1)[0])<1e-8);
    assert.ok(ink.width>4);
    assert.equal(ink.originalPdfInkWidths.length,count);
    for (let i=0;i<count;i++) assert.ok(Math.abs(ink.originalPdfInkWidths[i]-widths[i])<1e-12);
  }
});

test('Notability to FreeNotes reports the display floor for wholly thin standard ink', async () => {
  const thin=stroke([[12,24],[28,29],[41,27]],[.4,.5,.4],'#1647a0',1);
  const wide=stroke([[12,64],[28,69],[41,67]],[.4,3,.4],'#1647a0',1);
  const nearFloor=stroke([[12,104],[28,109],[41,107]],[2.04,2.05,2.06],'#1647a0',1);
  const source=await exportNotability(documentModel('ink',[sheet([791,755],null,[thin,wide,nearFloor])]));
  const output=await convert(new File([source.bytes],'ink.note'),'freenotes');
  const restored=await importFreeNotes(await unzip(output.bytes),'ink');
  const [thinOutput,wideOutput,nearFloorOutput]=restored.pages[0].annotations;
  assert.deepEqual(output.report.objectEncoding.map(({targetObjects})=>targetObjects.map(({targetObjectId})=>targetObjectId)),
    [[thinOutput.targetObjectId],[wideOutput.targetObjectId],[nearFloorOutput.targetObjectId]]);
  assert.ok(thinOutput.targetObjectId && wideOutput.targetObjectId && thinOutput.targetObjectId!==wideOutput.targetObjectId);
  const widths=item=>item.widthFactors.map(f=>+(item.width*f).toFixed(5));
  assert.deepEqual(widths(thinOutput),[2,2,2]);
  assert.deepEqual(widths(wideOutput),[.4,3,.4]);
  assert.deepEqual(widths(nearFloorOutput),[2.04,2.05,2.06]);
  assert.ok(nearFloorOutput.points.every((point,index)=>point.every((value,axis)=>
    Math.abs(value-nearFloor.points[index][axis])<1e-5)));
  assert.deepEqual(output.report.widthChanges.map(change=>change.object),[1]);
  assert.equal(output.report.widthChanges[0].sourcePage,1);
  assert.ok(output.report.widthChanges[0].sourceObjectId);
  assert.equal(output.report.widthChanges[0].targetObjectId,thinOutput.targetObjectId);
  assert.equal(output.report.widthChanges[0].minimumAppliedPoints,3);
  assert.equal(output.report.widthChanges[0].pressureVariationFlattenedByMinimum,true);
  assert.equal(output.report.pressureVariationFlattenedStrokeObjects,1);
  assert.match(output.note,/因最小线宽限制丢失了粗细变化/);
  assert.equal(output.report.widthChanges[0].rendererCompensation,false);
  assert.equal(output.report.minimumWidthStrokeObjects,1);
  assert.equal(output.report.rendererCompensatedStrokeObjects,0);
  assert.match(output.note,/1 个笔迹对象的 3 个极细采样点由 0\.400–0\.500 pt 调至 2\.000 pt，详见报告/);
  assert.doesNotMatch(output.note,/线宽渲染补偿/);
  const {english}=await import('../src/language.js');
  assert.match(english(output.pages+' 页 · '+output.note),/3 very fine sample points across 1 strokes changed from 0\.400–0\.500 pt to 2\.000 pt/);
  assert.doesNotMatch(english(output.pages+' 页 · '+output.note),/renderer-compensated widths/);
  assert.doesNotMatch(output.note,/渲染补偿线宽/);
  assert.deepEqual(output.report.widthChanges[0].after.map(n=>+n.toFixed(5)),widths(thinOutput));
  assert.deepEqual(output.report.widthChanges[0].before.map(n=>+n.toFixed(5)),[.4,.5,.4]);
  assert.deepEqual(output.report.widthChanges[0].calibration,{
    sourceFormat:'note',targetFormat:'freenotes',targetBrush:'standard-ink',
    canvasUnitsPerPoint:1,minimumCanvasWidth:2,evidence:'macos-freenotes-sample-visible-and-whole-stroke-erase',
  });
  const input=await importNotability(await unzip(source.bytes),'ink');
  const [change]=output.report.widthChanges;
  await assert.rejects(verifyExportReadback(output.bytes,'freenotes','ink',input,
    output.report.objectEncoding,output.report.pdfBackgrounds,[],[],[{...change,after:[2,2.1,2]}]),error=>{
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.targetObjectId,thinOutput.targetObjectId);
    assert.equal(issue.sample,2);
    assert.equal(issue.expected,2.1);
    assert.equal(issue.actual,2);
    assert.match(issue.reason,/最小线宽调整计划不一致/);
    return true;
  });
});

test('Notability to FreeNotes measures thin pressure samples without counting zero-width tips', async () => {
  const samples=[[0,.4,0],[0,.4,.6,0],[0,.4,3,0],[0,2.1,3,0]];
  const strokes=samples.map((widths,row)=>stroke(
    widths.map((_,index)=>[20+20*index,50+60*row+index]),widths,'#1647a0',1));
  const source=await exportNotability(documentModel('Pressure audit',[sheet([791,755],null,strokes)]));
  const result=await convert(new File([source.bytes],'Pressure audit.note'),'freenotes');
  const [{annotations}]=(await importFreeNotes(await unzip(result.bytes),'Pressure audit')).pages;
  const round=values=>values.map(value=>+value.toFixed(5));
  assert.deepEqual(annotations.map(item=>round(item.widthFactors.map(factor=>item.width*factor))),
    [[0,2,0],[0,2,2,0],samples[2],samples[3]]);
  const changes=result.report.widthChanges;
  assert.deepEqual(changes.map(change=>round(change.before)),samples.slice(0,2));
  assert.deepEqual(changes.map(change=>change.after),[[0,2,0],[0,2,2,0]]);
  assert.deepEqual(changes.map(change=>change.minimumAppliedPoints),[1,2]);
  assert.deepEqual(changes.map(change=>Boolean(change.pressureVariationFlattenedByMinimum)),[false,true]);
  assert.deepEqual(changes.map(change=>change.targetObjectId),annotations.slice(0,2).map(item=>item.targetObjectId));
  assert.equal(result.report.readbackVerification.strokeComparison.comparedEncodedWidthPoints,15);
  assert.ok(result.report.readbackVerification.strokeComparison.maxPositionDeltaPt<.0001);
  assert.match(result.note,/2 个笔迹对象的 3 个极细采样点由 0\.400–0\.600 pt 调至 2\.000 pt/);
});

test('Notability to FreeNotes reports when distinct native ink widths collapse to the same floor', async () => {
  const strokes=[.4,.7,2.05].map((width,index)=>stroke(
    [[12,24+40*index],[28,29+40*index],[41,27+40*index]], [width,width,width], '#1647a0',1));
  const note=await exportNotability(documentModel('Width groups',[sheet([791,755],null,strokes)]));
  const result=await convert(new File([note.bytes],'Width groups.note'),'freenotes');
  const restored=await importFreeNotes(await unzip(result.bytes),'Width groups');
  assert.deepEqual(restored.pages[0].annotations.map(item=>+item.width.toFixed(3)),[2,2,2.05]);
  const [group]=result.report.equalizedMinimumWidths;
  assert.equal(result.report.equalizedMinimumWidths.length,1);
  assert.equal(group.page,1);
  assert.equal(group.outputWidth,2);
  assert.deepEqual(group.strokes.map(item=>[item.object,+item.sourcePeak.toFixed(3),item.targetObjectId]),
    [[1,.4,restored.pages[0].annotations[0].targetObjectId],[2,.7,restored.pages[0].annotations[1].targetObjectId]]);
  assert.match(result.note,/1 组笔迹原本的最大线宽不同，调整后最大线宽相同/);
  const {english}=await import('../src/language.js');
  assert.match(english(result.pages+' 页 · '+result.note),/share a peak width after adjustment/);
});

test('Notability to FreeNotes retains opaque straight lines and polygon outlines as native geometry', async () => {
  const outline=(starGeometry,points)=>({...stroke(points,points.map(()=>3),'#1647a0',1),starGeometry});
  const shapes=[outline('line',[[15,30],[120,50]]),
    outline('triangle',[[30,70],[115,80],[60,126],[30,70]]),
    outline('rectangle',[[20,145],[120,145],[120,190],[20,190],[20,145]])];
  const model=documentModel('Native outlines',[sheet([612,803.25],null,shapes)]);
  model.sourceFormat='starnote';
  const source=await exportNotability(model);
  assert.equal(source.nativeShapes,3);
  const result=await convert(new File([source.bytes],'Native outlines.note'),'freenotes');
  const restored=await importFreeNotes(await unzip(result.bytes),model.name);
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.nativeObjects.shape,3);
  const comparison=result.report.readbackVerification.shapeComparison;
  assert.equal(comparison?.geometryMismatches,0);
  assert.equal(comparison?.attributeMismatches,0);
  const outlines=restored.pages[0].annotations;
  assert.deepEqual(outlines.map(a=>a.freeNotesStraightGeometry?'line':a.freeNotesPolygon),['line','triangle','rectangle']);
  for (const [i,outline] of outlines.entries()) {
    assert.ok(Math.abs(outline.width-shapes[i].width)<1e-5);
    assert.equal(outline.color,shapes[i].color);
    assert.ok(shapes[i].points.every((point,j)=>point.every((v,k)=>Math.abs(v-outline.points[j][k])<.001)));
  }
  const repeated=await convert(new File([result.bytes],'Native outlines.freenotes'),'freenotes',{roundTrip:true});
  assert.equal(repeated.report.readbackVerification.status,'passed');
  assert.equal(repeated.report.nativeObjects.shape,3);
  const returned=await convert(new File([result.bytes],'Native outlines.freenotes'),'note');
  const returnedModel=await importNotability(await unzip(returned.bytes),model.name);
  assert.deepEqual(returnedModel.pages[0].annotations.map(item=>item.shapeType),['line','triangle','rectangle']);
  assert.equal(returned.report.nativeObjects.shape,3);
  assert.equal(returned.report.readbackVerification.shapeComparison.comparedRecords,3);
  assert.equal(returned.report.readbackVerification.shapeComparison.geometryMismatches,0);
  assert.equal(returned.report.readbackVerification.shapeComparison.attributeMismatches,0);
});

test('Notability to FreeNotes retains circles and rotated ellipses across native sampling rates', async () => {
  const ellipse=(rx,ry,angle)=>{
    const c=Math.cos(angle),s=Math.sin(angle);
    const points=Array.from({length:73},(_,i)=>{
      const t=i*Math.PI/36,x=rx*Math.cos(t),y=ry*Math.sin(t);
      return [100+c*x-s*y,140+s*x+c*y];
    });
    return {...stroke(points,points.map(()=>3),'#1647a0',1),starGeometry:'oval'};
  };
  const model=documentModel('Oval outlines',[sheet([612,803.25],null,[ellipse(20,20,0)]),
    sheet([612,803.25],null,[ellipse(35,18,.4)])]);
  model.sourceFormat='starnote';
  const source=await exportNotability(model);
  assert.equal(source.nativeShapes,2);
  const result=await convert(new File([source.bytes],'Oval outlines.note'),'freenotes');
  const comparison=result.report.readbackVerification.shapeComparison;
  assert.equal(comparison.comparedRecords,2);
  assert.equal(comparison.geometryMismatches,0);
  assert.equal(comparison.attributeMismatches,0);
  const restored=await importFreeNotes(await unzip(result.bytes),model.name);
  assert.deepEqual(restored.pages.map(p=>p.annotations[0].freeNotesCurveType),[2003,2002]);
  assert.ok(restored.pages.every(p=>p.annotations[0].closed && p.annotations[0].points.length===129));
  const repeated=await convert(new File([result.bytes],'Oval outlines.freenotes'),'freenotes',{roundTrip:true});
  assert.equal(repeated.report.readbackVerification.status,'passed');
  assert.equal(repeated.report.nativeObjects.shape,2);
  const repeatedModel=await importFreeNotes(await unzip(repeated.bytes),model.name);
  assert.deepEqual(repeatedModel.pages.map(p=>p.annotations[0].freeNotesCurveType),[2003,2002]);
  const returned=await convert(new File([result.bytes],'Oval outlines.freenotes'),'note');
  const returnedModel=await importNotability(await unzip(returned.bytes),model.name);
  assert.deepEqual(returnedModel.pages.map(p=>p.annotations[0].shapeType),['circle','ellipse']);
  assert.equal(returned.report.nativeObjects.shape,2);
  assert.equal(returned.report.readbackVerification.shapeComparison.comparedRecords,2);
  assert.equal(returned.report.readbackVerification.shapeComparison.geometryMismatches,0);
  assert.equal(returned.report.readbackVerification.shapeComparison.attributeMismatches,0);
  for (const [i,page] of repeatedModel.pages.entries()) {
    const points=page.annotations[0].points;
    const expected=restored.pages[i].annotations[0].points;
    assert.equal(points.length,expected.length);
    for (const [j,[x,y]] of points.entries()) {
      assert.ok(Math.hypot(x-expected[j][0],y-expected[j][1])<1e-6);
    }
  }
});

test('Notability to FreeNotes keeps the endpoints on both sides of a thin erasure gap', async () => {
  const left=stroke([[30,80],[89.75,90]],[.2,.2],'#1647a0',1);
  const right=stroke([[111.75,87.5],[178,80]],[.185,.14],'#1647a0',1);
  const source=await exportNotability(documentModel('Erasure gap',[sheet([612,643],null,[left,right])]));
  const input=new File([source.bytes],'erasure-gap.note');
  const {bytes,report}=await convert(input,'freenotes');
  const restored=await importFreeNotes(await unzip(bytes),'Erasure gap');
  const [first,second]=restored.pages[0].annotations;
  assert.equal(restored.pages[0].annotations.length,2);
  assert.equal(first.points.length,2);
  assert.equal(second.points.length,2);
  assert.ok(second.points[0][0]-first.points[1][0]>21.99);
  assert.equal(report.readbackVerification.strokeComparison.comparedPoints,4);
  assert.ok(report.readbackVerification.strokeComparison.maxPositionDeltaPt<1e-6);
  assert.ok(report.readbackVerification.strokeComparison.maxEncodedWidthDeltaPt<1e-6);
  assert.deepEqual(report.widthChanges.map(change=>change.before.map(width=>+width.toFixed(3))),
    [[.2,.2],[.185,.14]]);
  assert.deepEqual(report.widthChanges.map(change=>change.targetObjectId),[first.targetObjectId,second.targetObjectId]);
  assert.equal(report.appVerification,'not-tested');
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
  assert.deepEqual(output.widthChanges[0].after,[2,2]);
  assert.equal(output.approximateObjects,1);

  const tapered={...line,widthFactors:[0,1]};
  const encoded=await exportFreeNotes({...model,pages:[sheet([791,755],null,[tapered])]});
  const [taperedInk]=(await importFreeNotes(await unzip(encoded.bytes),model.name)).pages[0].annotations;
  assert.deepEqual(taperedInk.points,line.points);
  assert.deepEqual(taperedInk.widthFactors,[0,1]);
  assert.deepEqual(encoded.widthChanges[0].before,[0,.4]);
  assert.deepEqual(encoded.widthChanges[0].after,[0,2]);
  assert.equal(encoded.widthChanges[0].minimumAppliedPoints,1);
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
  assert.equal(ink.width,2);
  assert.deepEqual(output.objectEncoding.map(trace=>trace.method),['pdf-background','pdf-background','native-layer']);
  assert.deepEqual(output.widthChanges.map(change=>change.object),[3]);
  const {pdf,index}=restored.pages[0].paper;
  const contents=pdf.getPage(index).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('\n');
  assert.match(contents,/1 0 0 rg[\s\S]*12 731\.2 m\s+12 730\.8 l[\s\S]*0 0 0 RG\s+0\.2 w/);
});

test('FreeNotes keeps distant ink editable on pages with many PDF objects', async () => {
  const ink=Array.from({length:340},(_,i)=>stroke([[20,40+i],[45,40+i]],[2,2],'#1647a0',1));
  const fallback=Array.from({length:310},(_,i)=>({
    ...stroke([[650,40+i],[675,40+i]],[1,1],'#000000',1),line:'dashed',
  }));
  const model=documentModel('Dense page',[sheet([791,900],null,[...ink,...fallback])]);
  model.sourceFormat='note';
  const output=await exportFreeNotes(model);
  const [page]=(await importFreeNotes(await unzip(output.bytes),model.name)).pages;
  assert.equal(output.flattenedObjects,fallback.length);
  assert.deepEqual(page.annotations.map(item=>item.points),ink.map(item=>item.points));
  assert.equal(page.annotations[0].width,ink[0].width);
  assert.ok(page.paper?.pdf);
});

test('FreeNotes calibrates Goodnotes fine ink per sample in canvas units', async () => {
  const fine = {...stroke([[1,1],[2,2],[3,3]],[.1,.8,1.6],'#186aca',1),brush:'fine-pen'};
  const items = [fine,{...fine,brush:'pencil'},{...fine,brush:undefined,width:6},{...fine,opacity:.5}];
  const model = documentModel('ink',[791,1582].map(w=>sheet([w,900],null,items)));
  model.sourceFormat = 'goodnotes';
  const out = await exportFreeNotes(model);
  assert.equal(out.nativeStrokes,8);
  const {pages} = await importFreeNotes(await unzip(out.bytes),'ink');
  for (const [i,expected] of [[0,[2.131,2.4,2.8]],[1,[4.231,4.446,4.8]]]) {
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

test('PDF text raster dimensions are stable after a StarNote round trip', {
  skip:typeof OffscreenCanvas==='undefined',
}, async () => {
  const label={kind:'text',text:'ABC',rect:[822,39,1128,69],fontKey:'Helvetica',fontSize:12};
  const model=documentModel('Text raster dimensions',[sheet([1560,100],null,[label])]);
  const exported=await exportStarNote(model);
  const reopened=await importStarNote(await unzip(exported.bytes),model.name);
  assert.equal(reopened.pages[0].annotations[0].text,label.text);
  for (const input of [model,reopened]) {
    const pdf=await readPdf(await makePdf(input));
    const images=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
    assert.equal(images.keys().length,1);
    const {dict}=images.lookup(images.keys()[0]);
    assert.equal(dict.lookup(PDFName.of('Width')).asNumber(),612);
    assert.equal(dict.lookup(PDFName.of('Height')).asNumber(),60);
  }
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

test('Notability preserves later page boundary images in the PDF at their original position',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image=(sourceId,rect)=>({kind:'image',bytes,rect,sourceId});
  const model=documentModel('Page boundary images',[
    sheet([400,500],null,[image('first',[15,0,35,20])]),
    sheet([610,500],null,[image('edge',[15,0,35,20]),image('near',[45,2,65,22]),image('safe',[75,5,95,25])]),
  ]);
  const output=await exportNotability(model);
  assert.deepEqual(output.objectEncoding.map(({sourceObjectId,method})=>[sourceObjectId,method]),[
    ['first','native-layer'],['edge','pdf-background'],['near','pdf-background'],['safe','native-layer'],
  ]);
  assert.match(output.objectEncoding[2].reason,/按原位置/);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages.map(page=>page.annotations.length),[1,1]);
  assert.ok(reopened.pages[1].annotations[0].rect.every((value,i)=>Math.abs(value-[75,5,95,25][i])<1e-6));
  const paper=reopened.pages[1].paper;
  const page=paper.pdf.getPage(paper.index);
  const streams=page.node.Contents().asArray().map(ref=>decodePDFRawStream(paper.pdf.context.lookup(ref)).decode());
  const drawing=streams.map(bytes=>new TextDecoder().decode(bytes)).join(' ');
  assert.match(drawing,/1 0 0 1 15 480 cm/);
  assert.match(drawing,/1 0 0 1 45 478 cm/);
});

for (const sourceFormat of ['starnote','goodnotes']) test('Notability keeps late '+sourceFormat+' under-content ink below overlapping native images', async()=>{
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes:png,rect:[30,20,70,60]};
  const marker={...stroke([[10,40],[90,40]],[8,8],'#ffcc00',0.4,true),behindContent:true,highlighter:true};
  const pen=stroke([[15,40],[85,40]],[2,2],'#000000',1);
  const doc=documentModel('StarNote underlay',[sheet([120,100],null,[image,pen,marker])]);
  doc.sourceFormat=sourceFormat;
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

test('Notability keeps airbrush softness in the PDF and independent ordinary ink native',async()=>{
  const spray={...stroke([[15,20],[60,20]],[14,14],'#123456',.65),airbrush:true};
  const pen=stroke([[15,80],[60,80]],[2,3],'#3164a0',1);
  const model=documentModel('Airbrush and ink',[sheet([120,120],null,[spray,pen])]);
  const output=await exportNotability(model);
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['pdf-background','native-layer']);
  assert.equal(output.pdfBackgrounds[0].flattenedObjects,1);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.color),[pen.color]);
  const {pdf,index}=reopened.pages[0].paper;
  assert.ok(pdf.getPage(index).node.Contents().size()>0);
  const forms=pdf.context.enumerateIndirectObjects().filter(([,object])=>
    String(object.dict?.get(PDFName.of('Subtype')))==='/Form');
  assert.ok(forms.length>=5);
  const readback=await verifyExportReadback(output.bytes,'note',model.name,model,output.objectEncoding,output.pdfBackgrounds);
  assert.equal(readback.strokeComparison.comparedRecords,1);
  assert.ok(readback.strokeComparison.maxPositionDeltaPt<.0001);
  assert.ok(readback.strokeComparison.maxWidthDeltaPt<.0001);
  assert.deepEqual(readback.strokeComparison.pressureDifferences,[]);
});

test('Notability keeps overlapping predecessors in the PDF and independent ink editable', async()=>{
  const line=(a,b,color)=>stroke([a,b],[3,3],color,1);
  const under=line([10,30],[32,30],'#ff0000');
  const crossing=line([30,30],[75,30],'#0000ff');
  const cover={kind:'shape',points:[[60,20],[85,20],[85,45],[60,45]],closed:true,
    width:1,color:'#000000',opacity:1,fill:'#ffffff',fillOpacity:1,line:'dashed'};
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

test('Notability keeps thin ink beside PDF text editable and preserves actual overlaps', async ()=>{
  const pen=(x,color)=>stroke([[x,45],[110,45],[140,45]],[.05,.05,.05],color,1);
  const beside=pen(75,'#1647a0');
  const overlapping=pen(50,'#991122');
  const label={kind:'text',text:'Thin ink',rect:[8,37,68,53],fontSize:12,
    color:'#000000',backgroundColor:'#ffffff',backgroundOpacity:1};
  const overflow={...label,text:'WWWWWWWWWW',rect:[8,29,40,53]};
  const model=documentModel('Ink beside labels',[
    sheet([430,450],null,[beside,label]),
    sheet([430,450],null,[overlapping,label]),
    sheet([430,450],null,[beside,overflow]),
  ]);
  model.sourceFormat='goodnotes';
  const input=await exportGoodNotes(model);
  const {bytes,report}=await convert(new File([input.bytes],'Ink beside labels.goodnotes'),'note');
  assert.equal(report.readbackVerification.status,'passed');
  const clipped=typeof OffscreenCanvas!=='undefined';
  assert.deepEqual(report.objectEncoding.map(record=>record.method),[
    'native-layer','pdf-background','pdf-background','pdf-background',
    clipped?'native-layer':'pdf-background','pdf-background',
  ]);
  const reopened=await importNotability(await unzip(bytes),model.name);
  assert.deepEqual(reopened.pages.map(page=>page.annotations.map(ink=>ink.color)),
    [[beside.color],[],clipped?[beside.color]:[]]);
  assert.ok(reopened.pages.every(page=>page.paper));
});

test('Notability checks original PDF ink widths before moving an overlapping stroke above the background',async()=>{
  const pen=(y,width,color)=>stroke([[20,y],[45,y],[70,y]],[width,width,width],color,1);
  const earlier=pen(45,.2,'#1647a0');
  const wide={...pen(50,.2,'#991122'),originalPdfInkWidths:[2,14,2]};
  const cover={kind:'shape',points:[[64,49],[74,49],[74,60],[64,60]],closed:true,line:'dashed',
    width:1,color:'#000000',opacity:1,fill:'#ffffff',fillOpacity:1};
  const independent=pen(85,1,'#167040');
  const model=documentModel('Original PDF ink width',[sheet([120,120],null,[earlier,wide,cover,independent])]);
  const output=await exportNotability(model);
  assert.deepEqual(output.objectEncoding.map(({method})=>method),
    ['pdf-background','pdf-background','pdf-background','native-layer']);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  const [page]=reopened.pages;
  assert.deepEqual(page.annotations.map(item=>item.targetObjectId),
    [output.objectEncoding[3].targetObjects[0].targetObjectId]);
  const expected=await readPdf(await makePdf({...model,pages:[{...model.pages[0],
    annotations:[earlier,wide,cover]}]}));
  assert.ok(await samePdfPage(page.paper,expected,0));
  const readback=await verifyExportReadback(output.bytes,'note',model.name,model,output.objectEncoding,output.pdfBackgrounds);
  assert.equal(readback.status,'passed');
  assert.equal(readback.strokeComparison.comparedPoints,3);
  assert.ok(readback.strokeComparison.maxPositionDeltaPt<.0001);
  assert.ok(readback.strokeComparison.maxWidthDeltaPt<.0001);
});

test('Notability keeps earlier ink below the sharp corner of a PDF shape',async()=>{
  const covered=stroke([[59,50],[65,50]],[1,1],'#1647a0',1);
  const corner={kind:'shape',points:[[20,44],[50,50],[20,56]],width:4,color:'#000000',opacity:1};
  const independent=stroke([[59,85],[65,85]],[1,1],'#1647a0',1);
  const model=documentModel('Sharp PDF corner',[sheet([120,120],null,[covered,corner,independent])]);
  const output=await exportNotability(model);
  assert.deepEqual(output.objectEncoding.map(({method})=>method),
    ['pdf-background','pdf-background','native-layer']);
  const {pages:[page]}=await importNotability(await unzip(output.bytes),model.name);
  assert.equal(page.annotations.length,1);
  assert.equal(page.annotations[0].targetObjectId,output.objectEncoding[2].targetObjects[0].targetObjectId);
  const expected=await readPdf(await makePdf({...model,pages:[{...model.pages[0],annotations:[covered,corner]}]}));
  assert.ok(await samePdfPage(page.paper,expected,0));
});

test('Notability keeps independent ink native on pages with many PDF objects', async()=>{
  const pens=Array.from({length:400},(_,i)=>stroke([[20,30+i],[40,30+i]],[1,1],'#1647a0',1));
  const dashed=Array.from({length:300},(_,i)=>({
    ...stroke([[350,30+i],[380,30+i]],[1,1],'#991122',1),line:'dashed',
  }));
  const model=documentModel('Dense page',[sheet([600,800],null,[...pens,...dashed])]);
  const output=await exportNotability(model);
  assert.equal(output.nativeStrokes,pens.length);
  assert.equal(output.flattenedObjects,dashed.length);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.equal(reopened.pages[0].annotations.length,pens.length);
  const result=await verifyExportReadback(output.bytes,'note',model.name,model,output.objectEncoding,output.pdfBackgrounds);
  assert.equal(result.status,'passed');
  assert.ok(result.strokeComparison.maxPositionDeltaPt<.001);
  assert.ok(result.strokeComparison.maxWidthDeltaPt<.001);
});

test('Notability checks calibrated thin ink against later PDF objects before lifting it', async()=>{
  const ink=y=>stroke([[10,y],[40,y]],[0.2,0.2],'#1647a0',1);
  const cover={kind:'shape',points:[[15,30.42],[35,30.42],[35,45],[15,45]],closed:true,
    width:0.01,color:'#000000',opacity:1,fill:'#ffffff',fillOpacity:1,line:'dashed'};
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

test('Notability keeps edge ink on its output page in reordered mixed-size notes',async()=>{
  const sizes=[[610,800.00001],[915,1200.00001],[450,600.12501]];
  const pages=sizes.map(([width,height])=>sheet([width,height],null,[0,height-0.000001].map(y=>
    stroke([[10,y],[40,y]],[1,1],'#1647a0',1))));
  const model=documentModel('Page edge',pages);
  model.pageOrder=[3,1,2,1];
  const output=await exportNotability(model);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  assert.equal(reopened.pages.length,4);
  for(const [index,page] of reopened.pages.entries()) {
    const source=pages[model.pageOrder[index]-1];
    assert.deepEqual(page.size,source.size);
    assert.equal(page.annotations.length,2);
    for (const [object,ink] of page.annotations.entries()) {
      const trace=output.objectEncoding.find(t=>t.page===index+1 && t.modelObject===object+1);
      assert.equal(ink.targetObjectId,trace.targetObjects[0].targetObjectId);
      assert.ok(Math.abs(ink.points[0][1]-source.annotations[object].points[0][1])<.001);
    }
  }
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

test('FreeNotes rejects unrecognized geometry rather than exporting its raw gesture',async()=>{
  const ink=stroke([[10,10],[40,20]],[2,2],'#000000',1);
  const model=documentModel('Unknown snap',[sheet([321,456],null,[{...ink,goodnotesStraight:true}])]);
  const output=await exportFreeNotes(model);
  const files=await unzip(output.bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  // Rebuild only the length-delimited envelopes. Keep other fields and wire types intact.
  const replaceField=(bytes,key,transform)=>{
    const old=new Wire(bytes).data(key);
    assert.ok(old.length);
    const at=old.byteOffset-bytes.byteOffset;
    const prefix=field(key,old).length-old.length;
    return concat([bytes.subarray(0,at-prefix),field(key,transform(old)),bytes.subarray(at+old.length)]);
  };
  const changeGeometry=bytes=>concat([field(1,9901),field(2,new Wire(bytes).data(2)),field(3,2,1)]);
  const changePath=bytes=>replaceField(bytes,4,changeGeometry);
  const changeInk=bytes=>replaceField(bytes,4,changePath);
  files.set(layer,replaceField(files.get(layer),3,record=>replaceField(record,2,wrapper=>replaceField(wrapper,1,changeInk))));
  const file=new File([zipStore([...files])],'Unknown snap.freenotes');
  await assert.rejects(convert(file,'pdf'),error=>{
    assert.deepEqual(error.report.failureObjects,[{
      page:1,type:'FreeNotes 图形',sourceObjectId:output.objectEncoding[0].targetObjects[0].targetObjectId,
      reason:'无法读取吸附图形的原生几何记录（类型 9901）',
    }]);
    return true;
  });
  const reference=await PDFDocument.create();
  reference.addPage([321,456]).drawRectangle({x:15,y:30,width:37,height:9});
  const result=await convert(file,'goodnotes',{appearancePdf:new Blob([await reference.save()])});
  assert.equal(result.report.appearancePages[0].objects[0].type,'FreeNotes 图形');
  const [page]=(await importGoodNotes(await unzip(result.bytes),model.name)).pages;
  assert.ok(page.paper);
  assert.equal(page.annotations.length,0);
});

test('FreeNotes experimental erasure clips between samples and preserves pressure on readback',async()=>{
  const source=documentModel('Partial erase',[sheet([791,900],null,[
    stroke([[10,20],[90,20]],[2,4],'#345678',1),
  ])]);
  const files=await unzip((await exportFreeNotes(source)).bytes);
  const [layer]=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const record=new Wire(new Wire(files.get(layer)).data(3));
  const wrapper=record.sub(2),maskPath=concat([[50,10],[50,30]].map(([x,y])=>
    field(2,concat([field(1,pairs(x,y)),field(3,pairs(10,10))]))));
  const mask=field(5,concat([field(2,field(1,101)),field(4,maskPath)]));
  const masked=field(3,concat([field(1,'partial-erase'),
    field(2,field(1,concat([wrapper.data(1),mask])))]));
  files.set(layer,concat([files.get(layer),masked]));
  await assert.rejects(importFreeNotes(files,source.name),/无法保留局部擦除蒙版/);
  const roundTrip=await convert(new File([zipStore([...files])],'Partial erase.freenotes'),
    'freenotes',{roundTrip:true});
  assert.equal(roundTrip.report.readbackVerification.verifiedNativeErasureRecords,1);
  const roundTripFiles=await unzip(roundTrip.bytes);
  const native=await importFreeNotes(roundTripFiles,source.name,{reuseErasure:true});
  assert.equal(native.pages[0].annotations.length,2);
  const nativeInk=new Wire(native.pages[0].annotations[1].freeNotesMaskedInk);
  assert.deepEqual(nativeInk.all(5),new Wire(mask).all(5));
  const recovered=await importFreeNotes(files,source.name,{recoverErasedInk:true});
  const [untouched,...fragments]=recovered.pages[0].annotations;
  const recoveredRoundTrip=await importFreeNotes(roundTripFiles,source.name,{recoverErasedInk:true});
  const geometry=({points,width,widthFactors})=>({points,width,widthFactors});
  assert.deepEqual(recoveredRoundTrip.pages[0].annotations.map(geometry),
    recovered.pages[0].annotations.map(geometry));
  const [outputLayer]=[...roundTripFiles.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  // Re-encode only the enclosing length-delimited records so the masked stroke
  // keeps its ID and geometry when the eraser data is removed.
  const replace=(bytes,oldField,newField)=>{
    const at=Buffer.from(bytes).indexOf(oldField);
    assert.ok(at>=0);
    return concat([bytes.subarray(0,at),newField,bytes.subarray(at+oldField.length)]);
  };
  const pageBytes=roundTripFiles.get(outputLayer);
  const [,row]=new Wire(pageBytes).all(3);
  const wrapped=new Wire(row).data(2), ink=new Wire(wrapped).data(1);
  const unmasked=replace(ink,mask,new Uint8Array());
  const updatedWrapper=replace(wrapped,field(1,ink),field(1,unmasked));
  const updatedRow=replace(row,field(2,wrapped),field(2,updatedWrapper));
  const missingMaskFiles=new Map(roundTripFiles);
  missingMaskFiles.set(outputLayer,replace(pageBytes,field(3,row),field(3,updatedRow)));
  const originalNative=await importFreeNotes(files,source.name,{reuseErasure:true});
  await assert.rejects(verifyExportReadback(zipStore([...missingMaskFiles]),'freenotes',source.name,
    originalNative,roundTrip.report.objectEncoding,roundTrip.report.pdfBackgrounds),error=>{
    assert.equal(error.objectIssues[0].page,1);
    assert.equal(error.objectIssues[0].sourceObjectId,'partial-erase',JSON.stringify(error.objectIssues));
    assert.match(error.objectIssues[0].reason,/原生擦除笔迹与源记录不一致/);
    return true;
  });
  assert.deepEqual(untouched.points,source.pages[0].annotations[0].points);
  assert.equal(fragments.length,2);
  assert.equal(recovered.erasureRecovery.objects[0].remainingSamples,4);
  const boundary=[(50-5-1+10/80)/(1+1/80),(50+5+1-10/80)/(1-1/80)];
  assert.ok(Math.abs(fragments[0].points.at(-1)[0]-boundary[0])<1e-8);
  assert.ok(Math.abs(fragments[1].points[0][0]-boundary[1])<1e-8);
  if(process.env.ONENOTE_BLANK_SCHEMA){
    const {readFile}=await import('node:fs/promises');
    const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
    const {importOneNote}=await import('../src/onenote.js');
    const out=writeOneNoteSectionCandidate(recovered,{blank:await readFile(process.env.ONENOTE_BLANK_SCHEMA),
      paper:[null],experimentalPressure:true});
    const [page]=importOneNote(out.bytes).pages;
    assert.equal(page.backgroundImages,undefined);
    assert.equal(page.annotations.length,3);
    assert.deepEqual(out.report.recoveredInk.map(o=>[o.sourceObjectId,o.fragment,o.strokeCount]),
      [['partial-erase',1,1],['partial-erase',2,1]]);
    assert.ok(Math.abs(page.annotations[1].points.at(-1)[0]-boundary[0])<.015);
    assert.ok(Math.abs(page.annotations[2].points[0][0]-boundary[1])<.015);
  }
  const file=new File([zipStore([...files])],'Partial erase.freenotes');
  for (const [invalidMask,reason] of [
    [field(5,concat([field(2,field(1,101)),field(4,maskPath),field(4,maskPath)])),/重复字段/],
    [field(5,concat([field(2,field(1,101)),field(4,maskPath),field(9,1)])),/未知字段/],
  ]) {
    const invalidFiles=new Map(files);
    const originalLayer=files.get(layer).subarray(0,files.get(layer).length-masked.length);
    invalidFiles.set(layer,concat([originalLayer,field(3,concat([field(1,'partial-erase'),
      field(2,field(1,concat([wrapper.data(1),invalidMask])))]))]));
    const invalid=new File([zipStore([...invalidFiles])],file.name);
    await assert.rejects(convert(invalid,'goodnotes',{recoverErasedInk:true}),error=>{
      assert.equal(error.report.failureObjects[0].sourceObjectId,'partial-erase');
      assert.match(error.report.failureObjects[0].reason,reason);
      return true;
    });
  }
  const converted=await convert(file,'goodnotes',{recoverErasedInk:true});
  assert.equal(converted.report.erasureRecovery.maskedStrokes,1);
  const invalidSample=field(2,concat([field(1,pairs(NaN,20)),field(3,pairs(2,2))]));
  const invalidInk=concat([field(2,wrapper.sub(1).data(2)),
    field(4,concat([wrapper.sub(1).data(4),invalidSample])),mask]);
  const invalidFiles=new Map(files);
  invalidFiles.set(layer,field(3,concat([field(1,'invalid-erased-stroke'),field(2,field(1,invalidInk))])));
  await assert.rejects(convert(new File([zipStore([...invalidFiles])],file.name),'goodnotes',{recoverErasedInk:true}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'invalid-erased-stroke');
    assert.match(error.report.failureObjects[0].reason,/原始笔迹采样点含无效坐标/);
    return true;
  });
  const traces=converted.report.objectEncoding.filter(trace=>trace.erasureFragment);
  assert.deepEqual(traces.map(trace=>trace.erasureFragment),[1,2].map(index=>({sourceObjectId:'partial-erase',index,count:2})));
  assert.ok(traces.every(trace=>trace.targetObjects.length===1));
  assert.deepEqual(converted.report.erasureRecovery.outputCounts,{native:2,pdfBackground:0,partlyPdfBackground:0,unclassified:0});
  assert.deepEqual(converted.report.erasureRecovery.outputFragments.map(({page,sourceObjectId,index,count,output,targetObjectIds})=>
    ({page,sourceObjectId,index,count,output,targetObjectIds})),
  traces.map(trace=>({page:trace.page,...trace.erasureFragment,output:'native',
    targetObjectIds:trace.targetObjects.map(target=>target.targetObjectId)})));
  const reference=await PDFDocument.create();
  reference.addPage([791,900]).drawRectangle({x:15,y:30,width:37,height:9});
  const fallback=await convert(file,'goodnotes',{recoverErasedInk:true,preserveAllPdfPages:true,
    appearancePdf:new Blob([await reference.save()])});
  assert.equal(fallback.report.erasureRecovery,undefined);
  assert.equal(fallback.report.appearancePages[0].page,1);
  const reopened=await importGoodNotes(await unzip(converted.bytes),source.name);
  for(const [index,fragment] of fragments.entries()) {
    const actual=reopened.pages[0].annotations[index+1];
    assert.equal(actual.points.length,fragment.points.length);
    for(const [sample,[x,y]] of fragment.points.entries()) {
      assert.ok(Math.hypot(x-actual.points[sample][0],y-actual.points[sample][1])<1e-5);
      assert.ok(Math.abs(fragment.width*fragment.widthFactors[sample]-actual.width*actual.widthFactors[sample])<1e-5);
    }
  }
});

test('FreeNotes clips ink against a widening eraser without expanding the narrow end',async()=>{
  const pen=stroke([[10,20],[90,20]],[2,2],'#345678',1);
  const model=documentModel('Variable eraser',[sheet([791,900],null,[pen])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const ink=new Wire(files.get(layer)).sub(3).sub(2).data(1);
  const maskPath=concat([[50,10,2],[50,30,10]].map(([x,y,width])=>
    field(2,concat([field(1,pairs(x,y)),field(3,pairs(width,width))]))));
  const mask=field(5,concat([field(2,field(1,101)),field(4,maskPath)]));
  files.set(layer,field(3,concat([field(1,'variable-eraser'),field(2,field(1,concat([ink,mask])))])));
  const file=new File([zipStore([...files])],'Variable eraser.freenotes');
  const {bytes,report}=await convert(file,'goodnotes',{recoverErasedInk:true});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.erasureRecovery.outputCounts.native,2);
  const [page]=(await importGoodNotes(await unzip(bytes),model.name)).pages;
  const [left,right]=page.annotations;
  // The combined radius at y=20 is 4 and the eraser radius slope is 0.2.
  const halfGap=4/Math.sqrt(1-.2**2);
  assert.ok(Math.abs(left.points.at(-1)[0]-(50-halfGap))<1e-5);
  assert.ok(Math.abs(right.points[0][0]-(50+halfGap))<1e-5);
  assert.ok(page.annotations.every(fragment=>fragment.color===pen.color && Math.abs(fragment.width-2)<1e-6));
});

test('FreeNotes masked highlighters require source PDF appearance',async()=>{
  const ink={...stroke([[10,20],[90,20]],[8,8],'#ffff00',0.5),highlighter:true};
  const model=documentModel('Masked highlighter',[sheet([791,900],null,[ink])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const [layer]=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const record=new Wire(files.get(layer)).sub(3), nativeInk=record.sub(2).data(1);
  assert.equal(record.sub(2).sub(1).sub(2).num(1),2);
  const point=field(2,concat([field(1,pairs(50,20)),field(3,pairs(10,10))]));
  const mask=field(5,concat([field(2,field(1,101)),field(4,point)]));
  files.set(layer,field(3,concat([field(1,'masked-highlighter'),field(2,field(1,concat([nativeInk,mask])))])));
  const file=new File([zipStore([...files])],'Masked highlighter.freenotes');
  await assert.rejects(convert(file,'goodnotes',{recoverErasedInk:true}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-highlighter');
    assert.match(error.report.failureObjects[0].reason,/擦除外观，工具码 2/);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([791,900]).drawRectangle({x:10,y:876,width:30,height:8});
  const result=await convert(file,'goodnotes',{recoverErasedInk:true,appearancePdf:new Blob([await pdf.save()])});
  assert.equal(result.report.pdfBackgroundObjects,1);
  assert.equal(result.report.readbackVerification.status,'passed');
});

test('FreeNotes keeps a narrow eraser cut in the source PDF instead of removing a thick stroke segment',async()=>{
  const size=[791,900];
  const pen=stroke([[10,20],[90,20]],[16,20],'#345678',1);
  const model=documentModel('Narrow erasure',[sheet(size,null,[pen])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const [layer]=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const ink=new Wire(files.get(layer)).sub(3).sub(2).data(1);
  const sample=(x,y,width)=>field(2,concat([field(1,pairs(x,y)),field(3,pairs(width,width))]));
  const masked=(y,diameter)=>{
    const mask=field(5,concat([field(2,field(1,101)),field(4,sample(50,y,diameter))]));
    files.set(layer,field(3,concat([field(1,'narrow-mask'),field(2,field(1,concat([ink,mask])))])));
    return new File([zipStore([...files])],'Narrow erasure.freenotes');
  };
  const options={recoverErasedInk:true};
  const source=masked(20,5);
  const checkIssue=issue=>{
    assert.equal(issue.page,1);
    assert.equal(issue.sourceObjectId,'narrow-mask');
    assert.match(issue.reason,/橡皮宽度不足以擦穿笔迹/);
  };
  await assert.rejects(convert(source,'goodnotes',options),error=>{
    checkIssue(error.report.failureObjects[0]);
    return true;
  });
  const untouched=await convert(masked(45,5),'goodnotes',options);
  assert.equal(untouched.report.erasureRecovery.outputCounts.native,1);
  const [a]= (await importGoodNotes(await unzip(untouched.bytes),model.name)).pages[0].annotations;
  assert.deepEqual(a.points,pen.points);
  const pdf=await PDFDocument.create();
  const page=pdf.addPage(size);
  page.drawRectangle({x:10,y:870,width:80,height:20,color:rgb(.2,.34,.47)});
  page.drawEllipse({x:50,y:880,xScale:2.5,yScale:2.5,color:rgb(1,1,1)});
  const appearancePdf=new Blob([await pdf.save()]);
  const result=await convert(source,'goodnotes',{...options,appearancePdf});
  assert.equal(result.report.pdfBackgroundObjects,1);
  assert.equal(result.report.readbackVerification.status,'passed');
  checkIssue(result.report.appearancePages[0].objects[0]);
  const [reopened]=(await importGoodNotes(await unzip(result.bytes),model.name)).pages;
  assert.equal(reopened.annotations.length,0);
  assert.deepEqual(reopened.size,size);
  const [comparison]=result.report.readbackVerification.companionPageRendering;
  assert.equal(comparison.result,typeof OffscreenCanvas==='undefined' ? 'not-compared' : 'pixel-match');
});

test('FreeNotes keeps masked dashes in the companion PDF when their spacing cannot be reconstructed',async()=>{
  const size=[791,900];
  const pen=stroke([[10,20],[90,20]],[2,2],'#345678',1);
  const files=await unzip((await exportFreeNotes(documentModel('Masked dash',[sheet(size,null,[pen])]))).bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const ink=new Wire(files.get(layer)).sub(3).sub(2).sub(1);
  const style=concat([ink.data(2),field(3,2)]);
  const point=field(2,concat([field(1,pairs(50,20)),field(3,pairs(10,10))]));
  const mask=field(5,concat([field(2,field(1,101)),field(4,point)]));
  const native=concat([field(1,'masked-dash'),field(2,style),field(3,ink.data(3)),field(4,ink.data(4)),mask]);
  files.set(layer,field(3,concat([field(1,'masked-dash'),field(2,field(1,native))])));
  const file=new File([zipStore([...files])],'Masked dash.freenotes');
  const checkIssue=issue=>{
    assert.equal(issue.page,1);
    assert.equal(issue.type,'FreeNotes 笔迹');
    assert.equal(issue.sourceObjectId,'masked-dash');
    assert.match(issue.reason,/虚线或点线的间距和擦除缺口无法可靠重建/);
  };
  await assert.rejects(convert(file,'goodnotes',{recoverErasedInk:true}),error=>{
    checkIssue(error.report.failureObjects[0]);
    return true;
  });
  const pdf=await PDFDocument.create(), page=pdf.addPage(size);
  for (const x of [10,16,22,28,34,62,68,74,80,86]) page.drawRectangle({x,y:879,width:3,height:2});
  const {bytes,report}=await convert(file,'goodnotes',{recoverErasedInk:true,appearancePdf:new Blob([await pdf.save()])});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.pdfBackgroundObjects,1);
  assert.equal(report.erasureRecovery,undefined);
  checkIssue(report.appearancePages[0].objects[0]);
  const [reopened]=(await importGoodNotes(await unzip(bytes),'Masked dash')).pages;
  assert.ok(reopened.paper);
  assert.equal(reopened.annotations.length,0);
});

test('FreeNotes recovers erasure on independent pages while preserving a mixed page in the supplied PDF',async()=>{
  const pen=stroke([[10,20],[90,20]],[2,2],'#345678',1);
  const marker={...stroke([[10,40],[90,40]],[8,8],'#ffff00',0.5),highlighter:true};
  const model=documentModel('Mixed erasure',[sheet([791,900],null,[pen]),sheet([791,900],null,[pen,marker])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const layers=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const maskPoints=concat([[50,10],[50,50]].map(([x,y])=>
    field(2,concat([field(1,pairs(x,y)),field(3,pairs(10,10))]))));
  const mask=field(5,concat([field(2,field(1,101)),field(4,maskPoints)]));
  for (const path of layers) {
    const rows=new Wire(files.get(path)).all(3);
    files.set(path,concat(rows.map((row,index)=>{
      const original=new Wire(row).sub(2).data(1);
      return field(3,concat([field(1,'masked-'+rows.length+'-'+index),
        field(2,field(1,concat([original,mask])))]));
    })));
  }
  const pdf=await PDFDocument.create();
  for (let i=0;i<2;i++) {
    const page=pdf.addPage([791,900]);
    for (const [x,width] of [[10,34],[56,34]]) page.drawRectangle({x,y:879,width,height:2});
    if (i===1) for (const [x,width] of [[10,31],[59,31]]) page.drawRectangle({x,y:856,width,height:8});
  }
  const file=new File([zipStore([...files])],'Mixed erasure.freenotes');
  const appearancePdf=new Blob([await pdf.save()]);
  const fallback=await convert(file,'goodnotes',{appearancePdf});
  assert.deepEqual(fallback.report.appearancePages.map(page=>page.page),[1,2]);
  assert.equal(fallback.report.erasureRecovery,undefined);
  const result=await convert(file,'goodnotes',{recoverErasedInk:true,appearancePdf});
  const {report}=result;
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.appearancePages.map(page=>page.page),[2]);
  assert.equal(report.appearancePages[0].flattenedObjects,2);
  assert.equal(report.pdfBackgroundObjects,2);
  assert.equal(report.objectTraceCoverage.status,'complete');
  assert.equal(report.erasureRecovery.maskedStrokes,1);
  assert.deepEqual(report.erasureRecovery.outputFragments.map(({page,output})=>[page,output]),[[1,'native'],[1,'native']]);
  const {pages}=await importGoodNotes(await unzip(result.bytes),model.name);
  assert.deepEqual(pages.map(page=>page.annotations.length),[2,0]);
  assert.ok(pages[1].paper);
  assert.ok(pages[0].annotations[0].points.at(-1)[0]<45);
  assert.ok(pages[0].annotations[1].points[0][0]>55);
  for (const fragment of pages[0].annotations) {
    assert.equal(fragment.color,pen.color);
    assert.ok(Math.abs(fragment.width-pen.width)<1e-5);
  }
});

test('FreeNotes erasure retains an untouched dot and rejects a partially clipped dot',async()=>{
  const dot=stroke([[50,20],[50,20]],[4,4],'#345678',1);
  const model=documentModel('Masked dot',[sheet([791,900],null,[dot])]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const [layer]=[...files.keys()].filter(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const record=new Wire(files.get(layer)).sub(3), original=record.sub(2).data(1);
  const maskedFile=x=>{
    const maskPoint=field(2,concat([field(1,pairs(x,20)),field(3,pairs(10,10))]));
    const mask=field(5,concat([field(2,field(1,101)),field(4,maskPoint)]));
    files.set(layer,field(3,concat([field(1,'masked-dot'),field(2,field(1,concat([original,mask])))])));
    return new File([zipStore([...files])],'Masked dot.freenotes');
  };
  const options={recoverErasedInk:true};
  const retained=await convert(maskedFile(65),'goodnotes',options);
  assert.equal(retained.report.erasureRecovery.objects[0].remainingFragments,1);
  const [actual]=(await importGoodNotes(await unzip(retained.bytes),model.name)).pages[0].annotations;
  assert.deepEqual(actual.points,dot.points);
  assert.ok(Math.abs(actual.width-dot.width)<1e-6);
  const erased=await convert(maskedFile(50),'goodnotes',options);
  assert.equal(erased.report.erasureRecovery.fullyErasedStrokes,1);
  await assert.rejects(convert(maskedFile(54),'goodnotes',options),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-dot');
    assert.match(error.report.failureObjects[0].reason,/局部擦除的点状笔迹/);
    return true;
  });
});

test('FreeNotes rejects companion changes that do not paint on the notebook page',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const size=[321,456];
  const paper=await PDFDocument.create();
  paper.addPage(size).drawRectangle({x:25,y:350,width:100,height:20,color:rgb(.1,.4,.7)});
  const paperBytes=await paper.save();
  const ink={...stroke([[20,80],[90,80]],[2,2],'#000000',1),sourceId:'ink-original'};
  const source=await exportFreeNotes(documentModel('Visible companion',[
    sheet(size,{pdf:paper,index:0,originalBytes:paperBytes},[ink]),
  ]));
  const files=await unzip(source.bytes);
  const layer=[...files.keys()].find(path=>path.includes('/FNPages/') && path.endsWith('.dat'));
  files.set(layer,concat([files.get(layer),field(3,field(1,'missing-path'))]));
  const input=new File([zipStore([...files])],'Visible companion.freenotes');
  const companion=await readPdf(paperBytes);
  companion.getPage(0).drawRectangle({x:400,y:500,width:20,height:20});
  const invisible=await companion.save();
  await assert.rejects(convert(input,'note',{appearancePdf:new Blob([invisible])}),error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.equal(error.report.failureObjects[0].sourceObjectId,'missing-path');
    assert.equal(error.report.failureObjects.at(-1).page,1);
    assert.match(error.message,/渲染后与原底图相同/);
    return true;
  });
  const visible=await readPdf(invisible);
  visible.getPage(0).drawRectangle({x:20,y:375,width:70,height:2});
  const reference=await visible.save();
  const result=await convert(input,'note',{appearancePdf:new Blob([reference])});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.pdfBackgroundObjects,2);
  const reopened=await importNotability(await unzip(result.bytes),'Visible companion');
  assert.ok(await samePdfPage(reopened.pages[0].paper,await readPdf(reference),0));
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

  // A template can store its PDF in different units from the notebook.
  const templateArchive=await exportFreeNotes(documentModel('Template paper',[ink,ink].map(item=>({
    ...sheet([321,456],null,[item]),paperTemplate:'notability-legacy-grid',
  }))));
  const templateFiles=await unzip(templateArchive.bytes);
  const templateLayer=[...templateFiles.keys()].find(key=>key.includes('/FNPages/') && key.endsWith('.dat'));
  const originalLayer=templateFiles.get(templateLayer);
  const originalInk=new Wire(originalLayer).sub(3).sub(2).data(1);
  const masked=field(3,concat([field(1,'masked-stroke-1'),field(2,field(1,concat([originalInk,field(5,1)])))]));
  const smallerPaper=await PDFDocument.create();
  smallerPaper.addPage([160.5,228]).drawRectangle({x:12,y:24,width:30,height:40});
  smallerPaper.addPage([160.5,228]);
  const smallerBytes=await smallerPaper.save();
  const paperAsset=[...templateFiles.keys()].find(key=>key.includes('/PDFs/') && key.endsWith('.pdf'));
  templateFiles.set(paperAsset,smallerBytes);
  const cleanModel=await importFreeNotes(templateFiles,'Scaled paper');
  assert.deepEqual(cleanModel.pages.map(page=>page.size),[[321,456],[321,456]]);
  assert.deepEqual(pageSize(cleanModel.pages[0].paper.pdf.getPage(0)),[160.5,228]);
  const scaledReference=await makePdf({...cleanModel,pages:cleanModel.pages.map(page=>({...page,annotations:[]}))});
  templateFiles.set(templateLayer,concat([originalLayer,masked]));
  const scaledSource=new File([zipStore([...templateFiles])],'Scaled paper.freenotes');
  await assert.rejects(convert(scaledSource,'note',{appearancePdf:new Blob([scaledReference])}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.match(error.message,/对应页与原底图相同/);
    return true;
  });

  // A PDF editor can recompress an embedded page Form without adding the
  // missing appearance. The parsed mask must still be reported on failure.
  const formBackground=await PDFDocument.create();
  const formPage=formBackground.addPage([321,456]);
  formBackground.addPage([321,456]);
  const formContext=formBackground.context;
  const formPaint='1 0 0 rg 10 10 20 30 re f';
  const formDict={Type:'XObject',Subtype:'Form',BBox:[0,0,321,456],Resources:{}};
  const paperForm=formContext.register(formContext.flateStream(formPaint,formDict));
  formPage.node.setXObject(PDFName.of('Paper'),paperForm);
  formPage.node.addContentStream(formContext.register(formContext.flateStream('/Paper Do')));
  const formPaperBytes=await formBackground.save();
  const formSource=new File([zipStore([...files].map(([key,bytes])=>[
    key,key.includes('/PDFs/') && key.endsWith('.pdf') ? formPaperBytes : bytes,
  ]))],'Masked ink with Form paper.freenotes');
  formContext.assign(paperForm,formContext.stream(formPaint,formDict));
  await assert.rejects(convert(formSource,'note',{appearancePdf:new Blob([await formBackground.save()])}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.match(error.report.error,/对应页与原底图相同/);
    return true;
  });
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
  // The affected page still only contains the source paper, but a PDF tool
  // re-encoded its content stream while changing a different page.
  const firstRef=resavedBackground.getPage(0).node.Contents().get(0);
  const unchangedCommands=contents(resavedBackground.getPage(0))[0];
  resavedBackground.context.assign(firstRef,resavedBackground.context.stream(unchangedCommands));
  await assert.rejects(convert(wrongSource,'note',{appearancePdf:new Blob([await resavedBackground.save()])}),error=>{
    assert.equal(error.report.failureObjects[0].sourceObjectId,'masked-stroke-1');
    assert.match(error.report.error,/对应页与原底图相同/);
    return true;
  });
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
    assert.equal(result.report.modelObjects.stroke,2);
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
  assert.deepEqual(exportedPdf.report.omittedLinkDetails,[3,4].map(annotation=>({
    page:1,annotation,pdfTargetPage:null,reason:'unresolved-destination',
  })));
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
  assert.deepEqual(exportedNote.report.omittedLinkDetails,exportedPdf.report.omittedLinkDetails);
  const exportedStar=await convert(source,'starnote',{appearancePdf:new Blob([await blank.save()])});
  assert.equal(exportedStar.report.readbackVerification.status,'passed');
  assert.deepEqual(exportedStar.report.omittedLinkDetails,exportedPdf.report.omittedLinkDetails);
  const [starFirst,starSecond]=(await importStarNote(await unzip(exportedStar.bytes),'Companion link readback')).pages;
  const starPaper=starFirst.paper.pdf;
  const starJump=starPaper.getPage(starFirst.paper.index).node.Annots().lookup(1).lookup(PDFName.of('Dest'));
  assert.equal(starPaper,starSecond.paper.pdf);
  assert.equal(starJump.get(0),starPaper.getPage(starSecond.paper.index).ref);
  assert.equal(starSecond.annotations.length,1);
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
  // This fixture edits the parsed PDF directly, invalidating the cached source bytes.
  sourceWithLinks.originalPdf=null;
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
  for (const target of ['hinote','marginpkg','starnote']) {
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
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzdgHAAIBAUxaRT2pAAAAAElFTkSuQmCC','base64'));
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
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQzdgHAAIBAUxaRT2pAAAAAElFTkSuQmCC','base64'));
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

test('FreeNotes preserves translucent native images in its PDF layer',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes,rect:[20,30,60,70],opacity:.4,rotation:18};
  const pen=stroke([[10,90],[90,90]],[3,3],'#184a88',1);
  const model=documentModel('FreeNotes image alpha',[sheet([100,120],null,[image,pen])]);
  const output=await exportFreeNotes(model);
  assert.equal(output.objectEncoding[0].method,'pdf-background');
  assert.equal(output.objectEncoding[0].reason,'FreeNotes 原生图片对象无法保留透明度，已合入 PDF 底图');
  assert.equal(output.objectEncoding[1].method,'native-layer');
  assert.equal(output.flattenedObjects,1);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.kind),['stroke']);
  assert.ok(reopened.pages[0].paper?.pdf);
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

test('Notability reports FreeNotes highlighter display width per sample',async()=>{
  const highlighter={...stroke([[10,20],[25,20],[40,20]],[2,0,4],'#ffcc00',.4),
    highlighter:true,sourceHighlighter:'freenotes'};
  const model=documentModel('Highlighter width',[sheet([100,100],null,[highlighter])]);
  model.sourceFormat='freenotes';
  const output=await exportNotability(model);
  const [change]=output.widthChanges;
  assert.equal(change.rendererCompensation,true);
  assert.deepEqual(change.before,[2,0,4]);
  assert.deepEqual(change.after,[3,0,6]);
  const reopened=await importNotability(await unzip(output.bytes),model.name);
  const [ink]=reopened.pages[0].annotations;
  assert.equal(ink.notabilityCurveStyle,4);
  assert.equal(ink.blend,true);
  assert.equal(ink.freeNotesMarkerCompositing,true);
  assert.equal(ink.sourceHighlighter,undefined);
  assert.equal(change.targetObjectId,ink.targetObjectId);
  assert.deepEqual(ink.widthFactors.map(factor=>+(factor*ink.width).toFixed(6)),change.after);
  const verified=await verifyExportReadback(output.bytes,'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds,[],[],output.widthChanges);
  assert.ok(Math.abs(verified.strokeComparison.maxWidthDeltaPt-2)<1e-6);
  assert.ok(verified.strokeComparison.maxEncodedWidthDeltaPt<1e-6);
  assert.deepEqual(verified.strokeComparison.encodedWidthDifferences,[]);
  const wrongPlan=[{...change,after:[3,0,5]}];
  const mismatched=await verifyExportReadback(output.bytes,'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds,[],[],wrongPlan);
  const [difference]=mismatched.strokeComparison.encodedWidthDifferences;
  assert.equal(difference.page,1);
  assert.equal(difference.targetObjectId,ink.targetObjectId);
  assert.equal(difference.sample,3);
  assert.equal(difference.expected,5);
  assert.ok(Math.abs(difference.actual-6)<1e-6);
  const highlighterDifference=verified.strokeComparison.attributeDifferences.find(item=>item.property==='highlighter');
  assert.equal(highlighterDifference?.before,true);
  assert.equal(highlighterDifference?.after,false);
});

test('Notability round trips preserve marker compositing without scaling widths again',async()=>{
  const marker={...stroke([[10,20],[25,20]],[2,4],'#ffcc00',.4),highlighter:true,sourceHighlighter:'freenotes'};
  const other={...stroke([[15,10],[15,30]],[2,2],'#cc8800',.5,true),notabilityBlendedCurve:true};
  const original=await exportNotability(documentModel('Markers',[sheet([100,100],null,[marker,marker,other])]));
  const input=new File([original.bytes],'Markers.note');
  const roundTrip=await convert(input,'note',{roundTrip:true});
  const files=await unzip(roundTrip.bytes);
  const {pages:[page]}=await importNotability(files,'Markers');
  assert.deepEqual(page.annotations.map(ink=>ink.freeNotesMarkerCompositing),[true,true,undefined]);
  assert.deepEqual(page.annotations.map(ink=>Math.round(ink.width)),[6,6,2]);
  const result=await convert(new File([roundTrip.bytes],'Returned.note'),'pdf');
  const pdf=await readPdf(result.bytes);
  const forms=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  assert.equal(forms.keys().filter(key=>String(forms.lookup(key).dict.lookup(PDFName.of('Group'))?.lookup(PDFName.of('I')))==='true').length,1);
  const index=[...files.keys()].find(key=>key.endsWith('/freenotes-marker-curves.v1.json'));
  assert.ok(index);
  files.delete(index);
  const {pages:[legacy]}=await importNotability(files,'Markers');
  assert.ok(legacy.annotations.every(ink=>ink.blend && !ink.freeNotesMarkerCompositing));
});

test('Notability separates both rails of a FreeNotes double line',async()=>{
  const ink={...stroke([[10,30],[80,30]],[3,3],'#ff0000',1),parallelSpacing:6,
    freeNotesSnappedGeometry:true,freeNotesStraightGeometry:true,freeNotesToolCode:1};
  const source=documentModel('双线',[sheet([100,100],null,[ink])]);
  source.sourceFormat='freenotes';
  const out=await exportNotability(source);
  assert.equal(out.nativeStrokes,1);
  assert.equal(out.nativeCurves,2);
  assert.equal(out.nativeShapes,0);
  const model=await importNotability(await unzip(out.bytes),'双线');
  assert.deepEqual(model.pages[0].annotations.map(item=>Math.round(item.points[0][1])),[27,33]);
  const ids=out.objectEncoding[0].targetObjects.map(item=>item.targetObjectId);
  assert.equal(new Set(ids).size,2);
  assert.deepEqual(model.pages[0].annotations.map(item=>item.targetObjectId),ids);
  const readback=await verifyExportReadback(out.bytes,'note','双线',source,out.objectEncoding,out.pdfBackgrounds);
  assert.equal(readback.strokeComparison.uncomparedRecords,2);
  assert.equal(readback.strokeComparison.pressureDifferences.length,1);
  assert.match(readback.strokeComparison.pressureDifferences[0].reason,/拆成多个目标对象/);
});

test('Notability preserves a FreeNotes double line in PDF when a rail crosses the page boundary', async()=>{
  const doubleLine={...stroke([[10,1],[80,1]],[3,3],'#ff0000',1),parallelSpacing:6};
  const pen=stroke([[10,30],[80,30]],[2,2],'#336699',1);
  const source=documentModel('Double line at page boundary',[sheet([100,100]),sheet([100,100],null,[doubleLine,pen])]);
  source.sourceFormat='freenotes';
  const output=await exportNotability(source);
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['pdf-background','native-layer']);
  assert.match(output.objectEncoding[0].reason,/超出本页/);
  const reopened=await importNotability(await unzip(output.bytes),source.name);
  assert.equal(reopened.pages[0].annotations.length,0);
  assert.deepEqual(reopened.pages[1].annotations.map(item=>item.color),[pen.color]);
  const readback=await verifyExportReadback(output.bytes,'note',source.name,source,output.objectEncoding,output.pdfBackgrounds);
  assert.equal(readback.status,'passed');
  assert.ok(readback.strokeComparison.maxPositionDeltaPt<.001);
  assert.ok(readback.strokeComparison.maxWidthDeltaPt<.001);
});

test('Notability text blocks preserve UTF-16 spans and rotated inset on a second page', async()=>{
  const text={kind:'text',text:'A🌙中B',fontSize:17,fontKey:'Georgia',align:'center',color:'#953b67',rect:[45,70,194,130],rotation:37,
    runs:[{start:1,end:3,bold:true,underline:true,italic:true,strikethrough:true,color:'#005577',fontSize:12}]};
  const doc=documentModel('富文本',[sheet([220,350]),sheet([300,450],null,[text])]);
  const out=await exportNotability(doc,{editableText:true});
  assert.equal(out.nativeText,1);
  assert.deepEqual(out.objectEncoding[0].textFonts,{encoded:['Georgia'],usedDefault:false,clientRendering:'not-tested'});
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

test('Notability preserves text opacity and keeps the leading run color separate from the box default',async()=>{
  const base={kind:'text',text:'中🌙B',rect:[25,45,170,98],fontKey:'Georgia',fontSize:17,color:'#203040',opacity:.6};
  const rich={...base,runs:[{start:0,end:2,color:'#b33333',opacity:.25}]};
  const plain={...base,rect:[25,105,170,158]};
  const model=documentModel('Text paint',[sheet([300,400],null,[rich,plain])]);
  const output=await exportNotability(model,{editableText:true});
  const restored=await importNotability(await unzip(output.bytes),model.name);
  const [richBox,plainBox]=restored.pages[0].annotations;
  assert.equal(richBox.color,base.color);
  assert.equal(richBox.opacity,base.opacity);
  assert.deepEqual(richBox.runs.map(run=>[run.start,run.end,run.color,run.opacity??richBox.opacity]),
    [[0,2,'#b33333',.25],[2,3,base.color,.6]]);
  assert.equal(plainBox.color,base.color);
  assert.equal(plainBox.opacity,base.opacity);
});

test('Notability text readback distinguishes effective character styles and planned frame padding',async()=>{
  const text={kind:'text',sourceType:16,text:'中🌙B',rect:[25,45,170,98],fontKey:'Georgia',fontSize:17,color:'#203040',
    runs:[{start:0,end:2,color:'#b33333',opacity:.25}]};
  const model=documentModel('Text layout',[sheet([300,400],null,[text])]);
  const output=await exportNotability(model,{editableText:true});
  const check=async()=>(await verifyExportReadback(output.bytes,'note',model.name,model,
    output.objectEncoding,output.pdfBackgrounds,[],[],[],output.pdfResources)).nativeObjectComparison;
  const verified=await check();
  assert.deepEqual(verified.attributeDifferences,[]);
  assert.ok(verified.textStyleEncodingDifferences.some(change=>change.property==='runs'));
  assert.equal(verified.textContainerPadding.length,1);
  assert.equal(verified.textContainerPadding[0].clientWrapping,'not-tested');
  text.runs[0].end=1;
  text.rect=[24,45,170,98];
  const changed=await check();
  assert.deepEqual(changed.textContainerPadding,[]);
  const [rect,style]=changed.attributeDifferences;
  assert.equal(rect.property,'rect');
  assert.equal(style.property,'effectiveTextStyle');
  assert.deepEqual([style.start,style.end],[1,2]);
  assert.deepEqual(style.changes,[
    {property:'color',before:'#203040',after:'#b33333'},
    {property:'opacity',before:1,after:.25},
  ]);
});

test('FreeNotes to Notability preserves distinct rich-text font runs on export and readback',async()=>{
  const text={kind:'text',text:'English 中文 emoji 🌙',fontKey:'Georgia',fontSize:18,color:'#123456',
    rect:[20,30,260,90],runs:[
      {start:8,end:10,fontKey:'PingFangSC-Regular',fontSize:17,color:'#654321'},
      {start:11,end:18,fontKey:'Arial',fontSize:16,bold:true},
    ]};
  const source=await exportFreeNotes(documentModel('Font runs',[sheet([300,200],null,[text])]));
  const converted=await convert(new File([source.bytes],'Font runs.freenotes'),'note',{editableText:true});
  const reopened=await importNotability(await unzip(converted.bytes),'Font runs');
  const [actual]=reopened.pages[0].annotations;
  assert.equal(actual.text,text.text);
  assert.equal(actual.fontKey,'Georgia');
  assert.deepEqual(actual.runs.map(run=>[run.start,run.end,run.fontKey]),[
    [0,8,'Georgia'],[8,10,'PingFangSC-Regular'],[10,11,'Georgia'],[11,18,'Arial-BoldMT'],
  ]);
  assert.equal(actual.runs.at(-1).bold,true);
  assert.equal(actual.text.length,19);
  assert.equal(actual.runs.at(-1).end<actual.text.length,true);
  assert.deepEqual(converted.report.objectEncoding[0].textFonts.encoded.sort(),
    ['Arial-BoldMT','Georgia','PingFangSC-Regular'].sort());
  assert.equal(converted.report.objectEncoding[0].textFonts.clientRendering,'not-tested');
  const [fontRecord]=converted.report.fontVerification.objects;
  assert.equal(converted.report.fontVerification.status,'client-not-tested');
  assert.equal(converted.report.fontVerification.sourceTextObjects,1);
  assert.equal(converted.report.fontVerification.nativeTextObjects,1);
  assert.equal(converted.report.fontVerification.pdfBackgroundTextObjects,0);
  assert.deepEqual(converted.report.fontVerification.fallbackReasons,[]);
  assert.deepEqual(converted.report.fontVerification.encodedFontNames,['Arial-BoldMT','Georgia','PingFangSC-Regular']);
  assert.deepEqual(converted.report.fontVerification.sourceFontNames,['Arial-BoldMT','Georgia','PingFangSC-Regular']);
  assert.equal(fontRecord.page,1);
  assert.equal(fontRecord.representation,'text');
  assert.equal(fontRecord.output,'native');
  assert.equal(fontRecord.reason,null);
  assert.deepEqual(fontRecord.fonts,['Arial-BoldMT','Georgia','PingFangSC-Regular']);
  assert.deepEqual(fontRecord.encodedFonts,['Arial-BoldMT','Georgia','PingFangSC-Regular']);
  assert.equal(converted.report.fontVerification.clientSubstitutedObjects,null);
  assert.match(converted.report.fontVerification.reason,/字体替换数量未知/);
  assert.match(converted.note,/Notability 文本字体审计：源字体 Arial-BoldMT、Georgia、PingFangSC-Regular/);
  assert.match(converted.note,/原生文本 1 个，PDF 底图保留 0 个/);
  assert.match(converted.note,/底图原因/);
  const {english}=await import('../src/language.js');
  assert.match(english(converted.pages+' 页 · '+converted.note),/fallback reasons/);
  assert.match(converted.note,/客户端字体替换数量未知，尚未实际验证/);
});

test('FreeNotes unknown fonts require a companion PDF for Notability',async()=>{
  const size=[300,200];
  const text={kind:'text',text:'自定义字体',fontKey:'CustomFace',fontSize:18,color:'#123456',rect:[20,30,180,65]};
  const systemText={...text,text:'System text',fontKey:'Helvetica Neue',rect:[20,90,180,125]};
  const source=await exportFreeNotes(documentModel('Unknown font',[sheet(size,null,[text,systemText])]));
  const input=new File([source.bytes],'Unknown font.freenotes');
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawText('appearance',{x:20,y:145,size:18});
  const appearancePdf=new File([await pdf.save()],'appearance.pdf');
  for (const editableText of [false,true]) {
    await assert.rejects(convert(input,'note',{editableText}),error=>{
      assert.equal(error.objectIssue.page,1);
      assert.equal(error.objectIssue.type,'FreeNotes 文本');
      assert.equal(error.objectIssue.detail,'font-unverified');
      return true;
    });
    const result=await convert(input,'note',{editableText,appearancePdf});
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.deepEqual(result.report.fontVerification.fallbackReasons,[
      {reason:'font-unverified',objects:1,fonts:['CustomFace']},
      {reason:editableText ? 'companion-page' : 'text-layout',objects:1,fonts:['HelveticaNeue']},
    ]);
    assert.equal(result.report.appearancePages[0].objects[0].detail,'font-unverified');
    assert.equal(result.report.fontVerification.companionPdfTextObjects,2);
    assert.equal(result.report.fontVerification.renderedPdfTextObjects,0);
    assert.match(result.note,/2 个文本对象随配套 PDF 保留/);
    assert.doesNotMatch(result.note,/个文本对象由转换器重新绘制/);
    const {english}=await import('../src/language.js');
    assert.match(english(result.pages+' 页 · '+result.note),/2 text objects were kept in the companion PDF without redrawing/);
    const [page]=(await importNotability(await unzip(result.bytes),'Unknown font')).pages;
    assert.ok(page.paper?.pdf);
    assert.equal(page.annotations.length,0);
  }
});

test('FreeNotes preserves custom multiline spacing in a companion PDF for Notability',async()=>{
  const size=[612,792];
  const text={kind:'text',text:'First line\nSecond line',fontKey:'HelveticaNeue',fontSize:22,
    lineHeight:45,align:'right',rect:[55,60,525,170]};
  const source=await exportFreeNotes(documentModel('Custom spacing',[
    sheet(size,null,[text]),sheet(size,null,[{...text,text:'Editable label',lineHeight:undefined,rotation:17}]),
  ]));
  const file=new File([source.bytes],'Custom spacing.freenotes');
  await assert.rejects(convert(file,'note',{editableText:true}),error=>
    error.objectIssue?.page===1 && error.objectIssue?.detail==='text-line-height');
  const pdf=await PDFDocument.create();
  const first=pdf.addPage(size);
  first.drawText('First line',{x:400,y:710,size:22});
  first.drawText('Second line',{x:375,y:665,size:22});
  pdf.addPage(size);
  const appearancePdf=new Blob([await pdf.save()]);
  const {bytes,report}=await convert(file,'note',{editableText:true,appearancePdf});
  const restored=await importNotability(await unzip(bytes),'Custom spacing');
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.appearancePages.map(page=>page.page),[1]);
  assert.equal(report.appearancePages[0].objects[0].detail,'text-line-height');
  assert.equal(report.fontVerification.fallbackReasons[0].reason,'text-line-height');
  assert.ok(await samePdfPage({pdf:await readPdf(new Uint8Array(await appearancePdf.arrayBuffer())),index:0},
    restored.pages[0].paper.pdf,restored.pages[0].paper.index));
  assert.equal(restored.pages[0].annotations.length,0);
  assert.equal(restored.pages[1].annotations[0].text,'Editable label');
  assert.equal(restored.pages[1].annotations[0].rotation,17);
});

test('FreeNotes keeps fixed leading in the companion PDF for a soft-wrapped text box',async()=>{
  const size=[300,400];
  const text={kind:'text',text:'FreeNotes narrow text box with fixed leading',fontKey:'HelveticaNeue',
    fontSize:18,lineHeight:34,rect:[25,30,125,240]};
  const source=await exportFreeNotes(documentModel('Soft wrap',[
    sheet(size,null,[text]),sheet(size,null,[{...text,lineHeight:undefined}]),
  ]));
  const file=new File([source.bytes],'Soft wrap.freenotes');
  await assert.rejects(convert(file,'note',{editableText:true}),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.equal(error.objectIssue?.detail,'text-line-height');
    assert.match(english('Conversion failed · '+error.message),/Notability text boxes cannot preserve fixed line height/);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawText(text.text,{x:25,y:350,size:18,maxWidth:100,lineHeight:34});
  pdf.addPage(size);
  const pdfBytes=await pdf.save();
  const appearancePdf=new Blob([pdfBytes]);
  const {bytes,report}=await convert(file,'note',{editableText:true,appearancePdf});
  const restored=await importNotability(await unzip(bytes),'Soft wrap');
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.appearancePages.map(page=>page.page),[1]);
  assert.deepEqual(report.fontVerification.fallbackReasons,[
    {reason:'text-line-height',objects:1,fonts:['HelveticaNeue']},
  ]);
  assert.ok(await samePdfPage({pdf:await readPdf(pdfBytes),index:0},restored.pages[0].paper.pdf,restored.pages[0].paper.index));
  assert.equal(restored.pages[0].annotations.length,0);
  assert.equal(restored.pages[1].annotations[0].text,text.text);
});

test('Arial bold and italic survive FreeNotes archive and Notability export',async()=>{
  const text={kind:'text',text:'plain slant bold both',fontKey:'Arial',fontSize:18,rect:[30,50,280,100],
    runs:[{start:6,end:11,italic:true},{start:12,end:16,bold:true},{start:17,end:21,bold:true,italic:true}]};
  const source=await exportFreeNotes(documentModel('Arial styles',[sheet([300,200],null,[text])]));
  const out=await convert(new File([source.bytes],'Arial styles.freenotes'),'note',{editableText:true});
  const reopened=await importNotability(await unzip(out.bytes),'Arial styles');
  const [box]=reopened.pages[0].annotations;
  assert.equal(box.text,text.text);
  assert.deepEqual(box.runs.filter(run=>run.bold||run.italic).map(run=>[run.fontKey,run.bold,run.italic]),[
    ['Arial-ItalicMT',false,true],['Arial-BoldMT',true,false],['Arial-BoldItalicMT',true,true],
  ]);
});

test('FreeNotes Helvetica Neue remains eligible for Notability native text',async()=>{
  const text={kind:'text',text:'System face',fontKey:'Helvetica Neue',fontSize:18,rect:[20,30,180,65]};
  const source=await exportFreeNotes(documentModel('Helvetica Neue',[sheet([300,200],null,[text])]));
  const result=await convert(new File([source.bytes],'Helvetica Neue.freenotes'),'note',{editableText:true});
  assert.equal(result.report.fontVerification.nativeTextObjects,1);
  assert.equal(result.report.fontVerification.pdfBackgroundTextObjects,0);
  assert.deepEqual(result.report.fontVerification.fallbackReasons,[]);
});

test('FreeNotes common macOS families and PostScript faces remain eligible for Notability native text',async()=>{
  const fonts=['PingFang SC','SF Pro Display Bold','Times New Roman','Apple Color Emoji','TimesNewRomanPS-BoldMT',
    'STSongti-SC-Black','STSongti-TC-Light','STKaitiSC-Bold','STHeitiTC-Medium','HiraginoSansGB-W6','PingFangSC-Ultralight'];
  const annotations=fonts.map((font,index)=>({kind:'text',text:font==='Apple Color Emoji'?'🌙':'字体 ABC '+index,fontKey:font,fontSize:18,
    rect:[20,30+index*35,180,60+index*35]}));
  const source=await exportFreeNotes(documentModel('Common macOS fonts',[sheet([300,440],null,annotations)]));
  const result=await convert(new File([source.bytes],'Common macOS fonts.freenotes'),'note',{editableText:true});
  assert.equal(result.report.fontVerification.nativeTextObjects,fonts.length);
  assert.equal(result.report.fontVerification.pdfBackgroundTextObjects,0);
  assert.deepEqual(result.report.fontVerification.fallbackReasons,[]);
  assert.deepEqual(result.report.fontVerification.sourceFontNames,[...fonts].sort());
  const reopened=await importNotability(await unzip(result.bytes),'Common macOS fonts');
  assert.deepEqual(reopened.pages[0].annotations.map(({text,fontKey})=>[text,fontKey]),
    annotations.map(({text,fontKey})=>[text,fontKey]));
});

test('Notability missing snapshots require visible evidence at the source location',async()=>{
  const size=[300,400];
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAABHNCSVQICAgIfAhkiAAAAAFzUkdCAK7OHOkAAAAVSURBVAiZY1xhqPyfAQkwMaABwgIAgpECA5Aav7EAAAAASUVORK5CYII=','base64'));
  const ink=stroke([[30,60],[105,90]],[2,3],'#425f88',1);
  const model=documentModel('Missing snapshot',[
    sheet(size,null,[{kind:'image',rect:[40,50,120,130],bytes:png}]),sheet(size,null,[ink]),
  ]);
  const files=await unzip((await exportNotability(model)).bytes);
  const path=[...files.keys()].find(key=>key.endsWith('/Images/Image 1.png'));
  assert.ok(files.delete(path));
  const file=new File([zipStore([...files])],'Missing snapshot.note');
  await assert.rejects(convert(file,'pdf'),error=>error.objectIssue?.type==='Notability 图片或媒体' &&
    error.objectIssue.page===1 && Boolean(error.objectIssue.sourceObjectId));
  async function companion(x) {
    const pdf=await PDFDocument.create();
    const page=pdf.addPage(size);
    const pixels=await pdf.embedPng(png);
    page.drawImage(pixels,{x,y:270,width:80,height:80});
    pdf.addPage(size).drawLine({start:{x:30,y:340},end:{x:105,y:310},thickness:2});
    return new Blob([await pdf.save()]);
  }
  const wrong=await companion(175);
  await assert.rejects(convert(file,'pdf',{appearancePdf:wrong}),error=>
    error.report.failureObjects.some(issue=>issue.type==='Notability 图片或媒体' && issue.page===1));
  const unrelated=await PDFDocument.create();
  unrelated.addPage(size).drawRectangle({x:40,y:270,width:80,height:80});
  unrelated.addPage(size);
  await assert.rejects(convert(file,'pdf',{appearancePdf:new Blob([await unrelated.save()])}),/无法独立核对/);
  const appearancePdf=await companion(40);
  if (typeof OffscreenCanvas==='undefined') {
    await assert.rejects(convert(file,'pdf',{appearancePdf}),/无法独立核对/);
    return;
  }
  for (const target of [...targets('note'),'note']) {
    const {report}=await convert(file,target,{roundTrip:target==='note',appearancePdf});
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.deepEqual(report.appearancePages.map(entry=>entry.page),[1],target);
    assert.equal(report.appearancePages[0].objectRegionChecks[0].object,1,target);
    assert.equal(report.appearancePages[0].objectRegionChecks[0].imagePlacement,'new-image-at-source-bounds',target);
    assert.equal(report.failureObjects[0].type,'Notability 图片或媒体',target);
    assert.equal(report.modelObjects.image,1,target);
    assert.equal(report.nativeObjects.image,0,target);
  }
});

async function notabilityBodyFile(body,pages) {
  const name='Body Text';
  const source=await exportNotability(documentModel(name,pages));
  const files=await unzip(source.bytes);
  const path=name+'/Session.plist';
  const archive=readPlist(files.get(path));
  const ref=id=>archive.$objects[id.index];
  const rich=ref(ref(archive.$top.$0??archive.$top.root).richText);
  const store=ref(rich.attributedString);
  const stringIndex=store['NS.keys'].findIndex(key=>ref(key)==='stringKey');
  assert.ok(stringIndex>=0);
  store['NS.objects'][stringIndex]=new UID(archive.$objects.push(body)-1);
  files.set(path,writePlist(archive));
  return new File([zipStore([...files])],name+'.note');
}

test('Notability body text is preserved through companion PDF instead of guessed text boxes',async()=>{
  const size=[300,400];
  const body='Typed body with original layout';
  const file=await notabilityBodyFile(body,[sheet(size)]);
  const unrelatedPdf=await PDFDocument.create();
  unrelatedPdf.addPage(size).drawText('Unrelated text',{x:38,y:310});
  const unrelated=new Blob([await unrelatedPdf.save()]);
  await assert.rejects(convert(file,'note',{roundTrip:true,appearancePdf:unrelated}),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && /无法在配套 PDF 中核对正文/.test(issue.reason)));
  const pdf=await PDFDocument.create();
  pdf.addPage(size).drawText(body,{x:53,y:223,size:15});
  const pdfBytes=await pdf.save();
  const reference=await readPdf(pdfBytes);
  for (const target of [...targets('note'),'note']) {
    const roundTrip=target==='note';
    await assert.rejects(convert(file,target,{roundTrip}),error=>
      error.report.pages===1 && error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 正文'),target);
    const {bytes,report}=await convert(file,target,{roundTrip,appearancePdf:new Blob([pdfBytes])});
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.equal(report.pdfBackgroundObjects,1,target);
    assert.equal(report.nativeObjects.text,0,target);
    assert.equal(report.appearancePages[0].objects[0].type,'Notability 正文',target);
    if (roundTrip) {
      const {pages}=await importNotability(await unzip(bytes),'Body Text');
      assert.equal(pages[0].annotations.length,0);
      assert.ok(await samePdfPage({pdf:reference,index:0},pages[0].paper.pdf,pages[0].paper.index));
    }
  }
});

test('Notability body text across pages preserves intervening independent ink',async()=>{
  const size=[300,400];
  const ink=stroke([[28,30],[140,75]],[1,3],'#356aab',1);
  const first='First paragraph.',last='Last paragraph!';
  const file=await notabilityBodyFile(first+'\n'+last,[sheet(size),sheet(size,null,[ink]),sheet(size)]);
  await assert.rejects(convert(file,'pdf'),error=>
    error.report.pages===3 && error.objectIssue?.page===null && error.objectIssue?.type==='Notability 正文');
  async function companion(lines) {
    const pdf=await PDFDocument.create();
    for (const line of lines) {
      const page=pdf.addPage(size);
      if (line) page.drawText(line,{x:50,y:250,size:15});
      else page.drawLine({start:{x:28,y:370},end:{x:140,y:325},thickness:2});
    }
    return new Blob([await pdf.save()]);
  }
  for (const lines of [[last,null,first],[first,null,'Last paragraph'],[first,null,first]]) {
    await assert.rejects(convert(file,'pdf',{appearancePdf:await companion(lines)}),/无法在配套 PDF 中核对正文/);
  }
  const appearancePdf=await companion([first,null,last]);
  for (const target of [...targets('note'),'note']) {
    const {bytes,report}=await convert(file,target,{roundTrip:target==='note',appearancePdf});
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.deepEqual(report.appearancePages.map(item=>item.page),[1,3],target);
    assert.deepEqual(report.failureObjects.map(item=>item.page),[1,3],target);
    assert.equal(report.modelObjects.text,2,target);
    assert.equal(report.modelObjects.total,3,target);
    assert.equal(report.pdfBackgroundObjects,['pdf','marginpkg'].includes(target) ? 3 : 2,target);
    assert.deepEqual(report.objectEncoding.filter(item=>item.sourceObjectId==='notability-body')
      .map(item=>[item.page,item.method]),[[1,'pdf-background'],[3,'pdf-background']],target);
    if (target==='note') assert.equal(report.fontVerification.companionPdfTextObjects,2);
    if (target==='note' || target==='goodnotes') {
      const {pages}=await readers[target](await unzip(bytes),'Body Text');
      assert.deepEqual(pages.map(page=>page.annotations.length),[0,1,0]);
      const [actual]=pages[1].annotations;
      assert.equal(actual.color,ink.color);
      for (const [i,point] of actual.points.entries()) {
        assert.ok(Math.hypot(point[0]-ink.points[i][0],point[1]-ink.points[i][1])<1e-4);
        assert.ok(Math.abs(actual.width*actual.widthFactors[i]-ink.width*ink.widthFactors[i])<1e-4);
      }
    }
  }
});

test('cross-format conversion reports unknown Notability rich-text attributes',async()=>{
  const output=await exportNotability(documentModel('Unknown rich text',[sheet([220,350],null,[
    {kind:'text',text:'Source caption',fontSize:17,rect:[45,70,194,130]},
  ])]),{editableText:true});
  const files=await unzip(output.bytes);
  const path='Unknown rich text/Session.plist';
  const archive=readPlist(files.get(path));
  const entry=archive.$objects.find(item=>item?.['NS.keys']?.some(key=>archive.$objects[key.index]==='subRangeRangeKey'));
  assert.ok(entry);
  entry['NS.keys'].push(new UID(archive.$objects.push('subRangeFutureStyle')-1));
  entry['NS.objects'].push(new UID(archive.$objects.push('future-format-value')-1));
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],'unknown-rich-text.note');
  await assert.rejects(convert(file,'goodnotes'),error=>{
    assert.equal(error.report.status,'failed');
    assert.equal(error.report.pages,1);
    assert.deepEqual(error.report.failureObjects.map(({page,type,reason})=>[page,type,reason]),[[
      1,'Notability 富文本样式','文字样式区间包含尚未识别的字段，无法可靠保留富文本',
    ]]);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([220,350]).drawText('Source caption',{x:45,y:257,size:17});
  const appearancePdf=new Blob([await pdf.save()]);
  await assert.rejects(convert(file,'note',{roundTrip:true}),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 富文本样式'));
  for (const target of [...targets('note'),'note']) {
    const result=await convert(file,target,{appearancePdf,roundTrip:target==='note'});
    const {report}=result;
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.equal(report.pdfBackgroundObjects,1,target);
    assert.equal(report.unconvertibleObjects,1,target);
    assert.deepEqual(report.appearancePages.map(({page,objects})=>[page,objects[0].type]),
      [[1,'Notability 富文本样式']],target);
    assert.equal(report.nativeObjects.text,0,target);
  }
  const result=await convert(file,'goodnotes',{appearancePdf});
  const [page]=(await importGoodNotes(await unzip(result.bytes),'Unknown rich text')).pages;
  assert.ok(page.paper);
  assert.equal(page.annotations.length,0);
});

test('cross-format conversion reports Notability rich-text ranges split inside a surrogate pair',async()=>{
  const output=await exportNotability(documentModel('Split surrogate',[sheet([220,350],null,[
    {kind:'text',text:'Source caption',fontSize:17,rect:[45,70,194,130]},
  ])]),{editableText:true});
  const files=await unzip(output.bytes);
  const path='Split surrogate/Session.plist';
  const archive=readPlist(files.get(path));
  const textRef=archive.$objects.findIndex(item=>item?.['NS.bytes'] instanceof Uint8Array &&
    new TextDecoder().decode(item['NS.bytes'])==='Source caption');
  assert.ok(textRef>=0);
  archive.$objects[textRef]['NS.bytes']=new TextEncoder().encode('A🌙中B');
  const runIndex=archive.$objects.findIndex(item=>item?.['NS.keys']?.some(key=>archive.$objects[key.index]==='subRangeRangeKey'));
  assert.ok(runIndex>=0);
  const run=archive.$objects[runIndex];
  const rangeKey=run['NS.keys'].findIndex(key=>archive.$objects[key.index]==='subRangeRangeKey');
  const rangeRef=run['NS.objects'][rangeKey];
  assert.ok(rangeRef instanceof UID);
  archive.$objects[rangeRef.index]='{2, 1}';
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],'split-surrogate.note');
  await assert.rejects(convert(file,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,type,reason})=>[page,type,reason]),[[
      1,'Notability 富文本样式','文字样式范围格式无效或未对齐 UTF-16 字符边界，无法可靠保留富文本',
    ]]);
    return true;
  });
});

test('cross-format conversion reports unknown Notability rich-text font attributes',async()=>{
  const output=await exportNotability(documentModel('Unknown font attribute',[sheet([220,350],null,[
    {kind:'text',text:'Source caption',fontSize:17,rect:[45,70,194,130]},
  ])]),{editableText:true});
  const files=await unzip(output.bytes);
  const path='Unknown font attribute/Session.plist';
  const archive=readPlist(files.get(path));
  const run=archive.$objects.find(item=>item?.['NS.keys']?.some(key=>archive.$objects[key.index]==='subRangeFontKey'));
  assert.ok(run);
  const fontKey=run['NS.keys'].findIndex(key=>archive.$objects[key.index]==='subRangeFontKey');
  const fontRef=run['NS.objects'][fontKey];
  assert.ok(fontRef instanceof UID);
  const font=archive.$objects[fontRef.index];
  font['NS.keys'].push(new UID(archive.$objects.push('NSFontFutureAttribute')-1));
  font['NS.objects'].push(new UID(archive.$objects.push('future-font-value')-1));
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],'unknown-font-attribute.note');
  await assert.rejects(convert(file,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,type,reason})=>[page,type,reason]),[[
      1,'Notability 富文本样式','文字样式区间包含尚未识别的字体或装饰属性，无法可靠保留富文本',
    ]]);
    return true;
  });
});

test('Notability web export opts into text separately from recording experiments',async()=>{
  const text={kind:'text',text:'Hello',rect:[45,70,194,130],fontSize:15,color:'#005577'};
  const original=await exportFreeNotes(documentModel('Test',[sheet([300,400],null,[text])]));
  for(const editableText of [false,true]) {
    const result=await convert(new File([original.bytes],'Test.freenotes'),'note',{editableText});
    const doc=await importNotability(await unzip(result.bytes),'Test');
    assert.equal(doc.pages[0].annotations.length,+editableText);
    assert.equal(result.report.fontVerification.renderedPdfTextObjects,+!editableText);
    assert.equal(result.report.fontVerification.companionPdfTextObjects,0);
    if (!editableText) assert.match(result.note,/1 个文本对象由转换器重新绘制到 PDF 底图/);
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
  const input=new File([zipStore([...files])],'结构.note');
  const roundTrip=await convert(input,'note',{roundTrip:true});
  assert.deepEqual(roundTrip.report.readbackVerification.verifiedBookmarkPages,[2]);
  assert.doesNotMatch(roundTrip.note,/页面书签未随笔记导出/);
  const converted=await convert(input,'freenotes');
  assert.deepEqual(converted.report.omittedBookmarkPages,[{page:2,sourcePage:2}]);
  assert.match(converted.note,/页面书签未随笔记导出/);
  const exportedPdf=await convert(input,'pdf');
  assert.deepEqual(exportedPdf.report.readbackVerification.verifiedBookmarkPages,[2]);
  assert.equal(exportedPdf.report.omittedBookmarkPages,undefined);
  const reopenedPdf=await readPdf(exportedPdf.bytes);
  const outline=reopenedPdf.catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('First'));
  assert.equal(outline.lookup(PDFName.of('Title')).decodeText(),'Page 2');
  assert.equal(outline.lookup(PDFName.of('Dest')).get(0),reopenedPdf.getPage(1).ref);
});

test('Notability exports a native bookmark when the underlying PDF could otherwise be reused',async()=>{
  const paper=await PDFDocument.create();
  paper.addPage([200,300]).drawText('First page');
  paper.addPage([300,200]).drawText('Bookmarked page');
  const originalBytes=await paper.save();
  const pages=paper.getPages().map((page,index)=>sheet(pageSize(page),{pdf:paper,index,originalBytes}));
  pages[1].bookmarked=true;
  const note=await exportNotability(documentModel('Bookmark with paper',pages,originalBytes));
  const reopened=await importNotability(await unzip(note.bytes),'Bookmark with paper');
  assert.deepEqual(reopened.originalPdf,originalBytes);
  assert.equal(reopened.pages[1].bookmarked,true);

  const result=await convert(new File([note.bytes],'Bookmark with paper.note'),'pdf');
  assert.deepEqual(result.report.readbackVerification.verifiedBookmarkPages,[2]);
  const pdf=await readPdf(result.bytes);
  const bookmark=pdf.catalog.lookup(PDFName.of('Outlines')).lookup(PDFName.of('First'));
  assert.equal(bookmark.lookup(PDFName.of('Title')).decodeText(),'Page 2');
  assert.equal(bookmark.lookup(PDFName.of('Dest')).get(0),pdf.getPage(1).ref);
  const content=page=>page.node.Contents().asArray().map(ref=>
    decodePDFRawStream(page.doc.context.lookup(ref)).decode());
  const source=await readPdf(originalBytes);
  for (const [index,page] of pdf.getPages().entries()) {
    assert.deepEqual(pageSize(page),pages[index].size);
    assert.deepEqual(content(page),content(source.getPage(index)));
  }
});

test('Notability accepts the native no-PDF marker on blank pages',async()=>{
  const files=await unzip((await exportNotability(documentModel('Blank marker',[
    sheet([612,803.25]),sheet([612,803.25]),
  ]))).bytes);
  const path='Blank marker/Session.plist';
  const archive=readPlist(files.get(path));
  const ref=id=>archive.$objects[id.index];
  const session=ref(archive.$top.$0);
  const rich=ref(session.richText);
  const paper=ref(session.NBNoteTakingSessionDocumentPaperLayoutModelKey);
  const marker=new UID(archive.$objects.push(Number(9223372036854775807n))-1);
  for (const layout of [rich,paper]) {
    for (const id of ref(layout.pageLayoutArray)['NS.objects']) {
      const row=ref(id);
      const pairs=row['NS.keys'].map((key,index)=>[key,row['NS.objects'][index]])
        .filter(([key])=>!['kPageLayoutPDFFileKey','kPageLayoutPDFFileNameKey'].includes(ref(key)));
      row['NS.keys']=pairs.map(([key])=>key);
      row['NS.objects']=pairs.map(([key,value])=>ref(key)==='kPageLayoutPDFPageNumberKey' ? marker : value);
    }
  }
  const rdf=ref(rich.pdfFiles);
  rdf['NS.objects']=[];
  files.set(path,writePlist(archive));
  const reopened=await importNotability(files,'Blank marker');
  assert.deepEqual(reopened.pages.map(page=>page.paper),[null,null]);
});

test('Notability recovers the paper layout when the rich-text layout is missing',async()=>{
  const pdf=await PDFDocument.create();
  pdf.addPage([300,400]).drawText('first page');
  pdf.addPage([420,280]).drawText('second page');
  const bytes=await pdf.save();
  const paper=await readPdf(bytes);
  const pen=stroke([[32,44],[95,88]],[1,3],'#123456',1);
  const model=documentModel('Paper layout',[sheet([300,400],{pdf:paper,index:0}),
    {...sheet([420,280],{pdf:paper,index:1},[pen]),bookmarked:true}],bytes);
  const files=await unzip((await exportNotability(model)).bytes);
  const path='Paper layout/Session.plist';
  const archive=readPlist(files.get(path));
  const ref=id=>archive.$objects[id.index];
  const session=ref(archive.$top.$0);
  const rich=ref(session.richText);
  for (const id of ref(rich.pageLayoutArray)['NS.objects']) {
    const entry=ref(id);
    const index=entry['NS.keys'].findIndex(key=>ref(key)==='kPageLayoutPDFFileNameKey');
    assert.ok(index>=0);
    entry['NS.keys'].splice(index,1);
    entry['NS.objects'].splice(index,1);
  }
  files.set(path,writePlist(archive));
  const firstRichRow=ref(ref(rich.pageLayoutArray)['NS.objects'][0]);
  const pdfPath=[...files.keys()].find(key=>key.endsWith('.pdf'));
  const alternatePath=pdfPath.replace(/[^/]+$/, 'different.pdf');
  const differentPdf=await PDFDocument.create();
  differentPdf.addPage([300,400]).drawText('wrong page');
  files.set(alternatePath,await differentPdf.save());
  const directFilenameKey=new UID(archive.$objects.push('kPageLayoutPDFFileNameKey')-1);
  const alternateFilename=new UID(archive.$objects.push('different.pdf')-1);
  firstRichRow['NS.keys'].push(directFilenameKey);
  firstRichRow['NS.objects'].push(alternateFilename);
  const paperLayout=ref(session.NBNoteTakingSessionDocumentPaperLayoutModelKey);
  const savedPaperLayout=paperLayout.pageLayoutArray;
  delete paperLayout.pageLayoutArray;
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'conflicting-pdf-file-reference.note'),'goodnotes'),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability PDF 底图' && /文件名冲突/.test(issue.reason)));
  paperLayout.pageLayoutArray=savedPaperLayout;
  firstRichRow['NS.keys'].pop();
  firstRichRow['NS.objects'].pop();
  files.delete(alternatePath);
  files.set(path,writePlist(archive));
  const referenceOnly=await importNotability(files,'Paper layout');
  assert.deepEqual(referenceOnly.pages.map(page=>page.size),[[300,400],[420,280]]);
  assert.ok(referenceOnly.pages.every(page=>page.paper?.pdf.getPageCount()===2));
  const originalPaper=files.get(pdfPath);
  const suffix=pdfPath.slice(pdfPath.indexOf('/PDFs/'));
  const duplicateFiles=new Map(files);
  duplicateFiles.delete(pdfPath);
  duplicateFiles.set('first'+suffix,originalPaper);
  duplicateFiles.set('second'+suffix,originalPaper);
  await assert.rejects(importNotability(duplicateFiles,'Paper layout'),error=>
    error.objectIssue?.page===1 && /多个同名 PDF 底图/.test(error.message));
  duplicateFiles.delete('second'+suffix);
  assert.equal((await importNotability(duplicateFiles,'Paper layout')).pages.length,2);
  const pdfFile=ref(ref(rich.pdfFiles)['NS.objects'][0]);
  const originalName=pdfFile.pdfFileName;
  delete pdfFile.pdfFileName;
  files.set(path,writePlist(archive));
  const recoveredReference=await convert(new File([zipStore([...files])],'missing-rich-pdf-name.note'),'goodnotes');
  assert.equal(recoveredReference.report.readbackVerification.status,'passed');
  const recoveredReferencePages=(await importGoodNotes(await unzip(recoveredReference.bytes),'Paper layout')).pages;
  assert.deepEqual(recoveredReferencePages.map(page=>page.size),[[300,400],[420,280]]);
  const recoveredSource=await importNotability(files,'Paper layout');
  assert.deepEqual(recoveredSource.pages.map(page=>page.paper.index),[0,1]);
  for (const page of recoveredSource.pages) assert.deepEqual(page.paper.originalBytes,originalPaper);
  for (const [index,page] of recoveredReferencePages.entries()) {
    const background=page.paper.pdf.getPage(page.paper.index);
    const commands=background.node.Contents().asArray().map(ref=>
      Buffer.from(decodePDFRawStream(page.paper.pdf.context.lookup(ref)).decode()).toString()).join(' ');
    const expected=Buffer.from(index===0?'first page':'second page').toString('hex').toUpperCase();
    assert.ok(commands.includes('<'+expected+'>'));
  }
  assert.deepEqual(recoveredReferencePages.map(page=>page.annotations.length),[0,1]);
  const recoveredPen=recoveredReferencePages[1].annotations[0];
  assert.ok(Math.abs(recoveredPen.width-pen.width)<0.001);
  assert.equal(recoveredPen.widthFactors.length,pen.widthFactors.length);
  assert.ok(recoveredPen.widthFactors.every((factor,index)=>Math.abs(factor-pen.widthFactors[index])<0.001));
  assert.ok(recoveredPen.points.every(([x,y],index)=>
    Math.hypot(x-pen.points[index][0],y-pen.points[index][1])<0.001));
  const richPdfPageIndex=firstRichRow['NS.keys'].findIndex(key=>ref(key)==='kPageLayoutPDFPageNumberKey');
  const savedRichPdfPage=firstRichRow['NS.objects'][richPdfPageIndex];
  firstRichRow['NS.objects'][richPdfPageIndex]=new UID(archive.$objects.push(2)-1);
  files.set(path,writePlist(archive));
  await assert.rejects(importNotability(files,'Paper layout'),error=>
    error.objectIssue?.page===1 && error.objectIssue.type==='Notability 页面布局');
  firstRichRow['NS.objects'][richPdfPageIndex]=savedRichPdfPage;
  delete paperLayout.pageLayoutArray;
  files.set(path,writePlist(archive));
  await assert.rejects(importNotability(files,'Paper layout'),error=>
    error.objectIssue?.page===1 && /缺少可读取的底图文件名/.test(error.message));
  paperLayout.pageLayoutArray=savedPaperLayout;
  pdfFile.pdfFileName=originalName;
  const rows=ref(rich.pageLayoutArray)['NS.objects'];
  const first=rows[0];
  const tail=rows.pop();
  files.set(path,writePlist(archive));
  const recovered=await convert(new File([zipStore([...files])],'truncated-layout.note'),'goodnotes');
  assert.equal(recovered.report.readbackVerification.status,'passed');
  const recoveredPages=(await importGoodNotes(await unzip(recovered.bytes),'Paper layout')).pages;
  assert.deepEqual(recoveredPages.map(page=>page.size),[[300,400],[420,280]]);
  assert.deepEqual(recoveredPages.map(page=>page.annotations.length),[0,1]);
  rows[0]=tail;
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'conflicting-layout.note'),'pdf'),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 页面布局'));
  rows.splice(0,1,first,tail);
  const firstRich=ref(first);
  const pdfPageIndex=firstRich['NS.keys'].findIndex(key=>ref(key)==='kPageLayoutPDFPageNumberKey');
  const originalPage=firstRich['NS.objects'][pdfPageIndex];
  firstRich['NS.objects'][pdfPageIndex]=new UID(archive.$objects.push(2)-1);
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'conflicting-equal-length-layout.note'),'pdf'),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 页面布局'));
  firstRich['NS.objects'][pdfPageIndex]=originalPage;
  const blankRows=rows.map(id=>{
    const row=ref(id);
    const pairs=row['NS.keys'].map((key,index)=>[key,row['NS.objects'][index]])
      .filter(([key])=>!['kPageLayoutPDFFileKey','kPageLayoutPDFFileNameKey',
        'kPageLayoutPDFPageNumberKey'].includes(ref(key)));
    return new UID(archive.$objects.push({...row,'NS.keys':pairs.map(([key])=>key),
      'NS.objects':pairs.map(([,value])=>value)})-1);
  });
  rows.splice(0,rows.length,...blankRows);
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'blank-rich-layout.note'),'goodnotes'),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 页面布局'));
  delete rich.pageLayoutArray;
  files.set(path,writePlist(archive));
  const result=await convert(new File([zipStore([...files])],'paper-layout.note'),'goodnotes');
  assert.equal(result.report.readbackVerification.status,'passed');
  const {pages}=await importGoodNotes(await unzip(result.bytes),'Paper layout');
  assert.deepEqual(pages.map(page=>page.size),[[300,400],[420,280]]);
  const restored=await importNotability(files,'Paper layout');
  assert.equal(restored.pages[1].bookmarked,true);
  assert.deepEqual(restored.pages.map(page=>page.annotations.length),[0,1]);
  assert.ok(restored.pages[1].annotations[0].points.every(([x,y],i)=>
    Math.hypot(x-pen.points[i][0],y-pen.points[i][1])<0.001));
  const paperRows=ref(paperLayout.pageLayoutArray)['NS.objects'];
  paperRows.reverse();
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'reversed-paper-layout.note'),'goodnotes'),error=>
    error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 页面布局'));
  delete paperLayout.pageLayoutArray;
  files.set(path,writePlist(archive));
  await assert.rejects(convert(new File([zipStore([...files])],'missing-layout.note'),'pdf'),error=>
    error.report.failureObjects.some(issue=>issue.type==='Notability 页面布局' && /缺少页面布局/.test(issue.reason)));
});

test('Notability reports a truncated pressure array instead of thickening a thin stroke',async t=>{
  const name='Truncated pressure';
  const pen=stroke([[20,50],[50,55],[95,65]],[1,0.05,0.1],'#123456',1);
  const control=stroke([[40,70],[105,80]],[2,2],'#876543',1);
  const model=documentModel(name,[sheet([300,240],null,[control]),sheet([300,200],null,[pen])]);
  const out=await exportNotability(model);
  const files=await unzip(out.bytes);
  const path=name+'/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvesfractionalwidths?.length===20);
  ink.curvesfractionalwidths=ink.curvesfractionalwidths.slice(0,16);
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],name+'.note');
  const hasWidthIssue=error=>error.report.failureObjects.some(issue=>
    issue.page===2 && issue.type==='Notability 笔迹宽度');
  await assert.rejects(convert(file,'pdf'),error=>{
    assert.ok(hasWidthIssue(error));
    assert.match(error.message,/添加同一本 Notability 笔记导出的配套 PDF/);
    assert.match(english('转换失败 · '+error.message),/Page 2 .*Stroke 2 .*Add a companion PDF/);
    return true;
  });
  const appearancePdf=new Blob([await makePdf(model)]);
  for (const target of [...targets('note'),'note']) {
    const output=await convert(file,target,{appearancePdf,roundTrip:target==='note'});
    assert.equal(output.report.readbackVerification.status,'passed',target);
    assert.deepEqual(output.report.appearancePages.map(page=>[page.page,page.flattenedObjects]),[[2,1]],target);
    assert.equal(output.report.failureObjects[0].page,2,target);
    assert.ok(output.report.failureObjects[0].sourceObjectId,target);
  }
  const output=await convert(file,'goodnotes',{appearancePdf});
  const {pages}=await importGoodNotes(await unzip(output.bytes),name);
  assert.deepEqual(pages.map(page=>page.size),[[300,240],[300,200]]);
  assert.deepEqual(pages.map(page=>page.annotations.length),[1,0]);
  const [inkOnFirstPage]=pages[0].annotations;
  assert.equal(inkOnFirstPage.color,control.color);
  assert.ok(Math.abs(inkOnFirstPage.width-control.width)<0.001);
  const blank=await makePdf(documentModel(name,[model.pages[0],sheet([300,200])]));
  await assert.rejects(convert(file,'goodnotes',{appearancePdf:new Blob([blank])}),error=>
    hasWidthIssue(error) && error.report.failureObjects.some(issue=>issue.page===2 && issue.type==='Notability 配套 PDF'));
  await t.test('rejects a visually blank PDF with drawing commands',async t=>{
    if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
    const missingInk=await PDFDocument.create();
    missingInk.addPage([300,240]);
    missingInk.addPage([300,200]).drawRectangle({x:0,y:0,width:300,height:200,color:rgb(1,1,1)});
    await assert.rejects(convert(file,'goodnotes',{appearancePdf:new Blob([await missingInk.save()])}),error=>
      hasWidthIssue(error) && error.report.failureObjects.some(issue=>issue.page===2 && /渲染后与原底图相同/.test(issue.reason)));
  });
  await t.test('rejects visible PDF content entirely outside the damaged curve area',async t=>{
    if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
    const missingInk=await PDFDocument.create();
    missingInk.addPage([300,240]);
    const page=missingInk.addPage([300,200]);
    page.drawRectangle({x:200,y:15,width:35,height:30,color:rgb(0,0,0)});
    page.drawRectangle({x:5,y:175,width:5,height:10,color:rgb(0,0,0)});
    await assert.rejects(convert(file,'goodnotes',{appearancePdf:new Blob([await missingInk.save()])}),error=>
      hasWidthIssue(error) && error.report.failureObjects.some(issue=>issue.page===2 && /笔迹所在区域/.test(issue.reason)));
  });
  await t.test('rejects unrelated content inside the curve bounds without ink at the known sample',async t=>{
    if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
    const missingInk=await PDFDocument.create();
    missingInk.addPage([300,240]);
    missingInk.addPage([300,200]).drawRectangle({x:65,y:141,width:8,height:4,color:rgb(0,0,0)});
    await assert.rejects(convert(file,'goodnotes',{appearancePdf:new Blob([await missingInk.save()])}),error=>
      hasWidthIssue(error) && error.report.failureObjects.some(issue=>issue.page===2 && /采样点附近/.test(issue.reason)));
  });
  await t.test('accepts an appearance PDF when a later native shape covers the known sample',async t=>{
    if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
    const cover={kind:'shape',shapeType:'rectangle',points:[[10,40],[32,40],[32,62],[10,62]],
      closed:true,color:'#ffffff',opacity:1,width:0,fill:'#ffffff',fillOpacity:1};
    const coveredModel=documentModel(name,[model.pages[0],sheet([300,200],null,[pen,cover])]);
    const coveredArchive=await unzip((await exportNotability(coveredModel)).bytes);
    const coveredSession=readPlist(coveredArchive.get(path));
    const coveredInk=coveredSession.$objects.find(item=>item?.curvesfractionalwidths?.length===20);
    coveredInk.curvesfractionalwidths=coveredInk.curvesfractionalwidths.slice(0,16);
    coveredArchive.set(path,writePlist(coveredSession));
    const coveredFile=new File([zipStore([...coveredArchive])],name+'.note');
    const coveredAppearance=new Blob([await makePdf(coveredModel)]);
    const result=await convert(coveredFile,'goodnotes',{appearancePdf:coveredAppearance});
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.deepEqual(result.report.appearancePages.map(page=>[page.page,page.flattenedObjects]),[[2,2]]);
  });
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
  const verified=await verifyExportReadback(roundtrip.bytes,'note','Curve controls',source,
    roundtrip.objectEncoding,roundtrip.pdfBackgrounds);
  assert.equal(verified.verifiedNativeCurves,1);
  const copied=await importNotability(reopenedFiles,'Curve controls');
  assert.deepEqual(copied.pages[0].annotations[0].points,reopened.points);
  reopened.points[0][0]+=5;
  const moved=await exportNotability(source);
  assert.equal(moved.objectEncoding[0].targetObjects[0].nativeCurveReused,undefined);
});

test('Notability export rejects curves whose original brush appearance cannot be rebuilt',async()=>{
  const source=await exportNotability(documentModel('Unknown curve style',[sheet([300,400],null,[
    stroke([[30,40],[130,80]],[2,4],'#356aab',0.7),
  ])]));
  const files=await unzip(source.bytes);
  const path='Unknown curve style/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvesstyles instanceof Uint8Array && item.curvesstyles.length===1);
  assert.ok(ink);
  ink.curvesstyles[0]=5;
  files.set(path,writePlist(archive));

  const imported=await importNotability(files,'Unknown curve style');
  assert.equal(imported.pages[0].annotations[0].notabilityUnknownStyle,5);
  await assert.rejects(exportNotability(imported),error=>
    error.objectIssue?.page===1 && error.objectIssue?.type==='Notability 笔迹样式 5');
});

test('Notability reports a truncated native curve-style table with its page',async()=>{
  const source=await exportNotability(documentModel('Missing curve style',[sheet([300,400],null,[
    stroke([[30,40],[130,80]],[2,4],'#356aab',0.7),
  ])]));
  const files=await unzip(source.bytes);
  const path='Missing curve style/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvesstyles instanceof Uint8Array && item.curvesstyles.length===1);
  assert.ok(ink);
  ink.curvesstyles=new Uint8Array();
  files.set(path,writePlist(archive));
  await assert.rejects(importNotability(files,'Missing curve style'),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.equal(error.objectIssue?.type,'Notability 笔迹样式');
    assert.match(error.objectIssue?.reason,/曲线样式记录缺失/);
    return true;
  });
});

test('Notability reports a partial shape when both visual paths are unreadable',async()=>{
  const sourceModel=documentModel('Missing partial outline',[sheet([300,400],null,[
    {...stroke([[30,40],[130,40],[130,100],[30,100],[30,40]],[3,3,3,3,3],'#123456',1),starGeometry:'rectangle'},
  ])]);
  sourceModel.sourceFormat='starnote';
  const source=await exportNotability(sourceModel);
  const files=await unzip(source.bytes);
  const path='Missing partial outline/Session.plist';
  const archive=readPlist(files.get(path));
  const object=archive.$objects.find(item=>item?.shapes instanceof UID);
  assert.ok(object);
  const shapeTable=readPlist(archive.$objects[object.shapes.index]);
  const shapeIndex=shapeTable.kinds.indexOf('rectangle');
  shapeTable.kinds[shapeIndex]='partialshape';
  shapeTable.shapes[shapeIndex].outlinePath=Uint8Array.of(1);
  shapeTable.shapes[shapeIndex].strokePath=Uint8Array.of(1);
  shapeTable.shapes[shapeIndex].points=[[30,40],[130,40],[130,100]];
  archive.$objects[object.shapes.index]=writePlist(shapeTable);
  files.set(path,writePlist(archive));
  await assert.rejects(importNotability(files,'Missing partial outline'),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.equal(error.objectIssue?.type,'Notability 复杂图形');
    assert.match(error.objectIssue?.reason,/描边路径与中心路径均缺失/);
    return true;
  });
  const file=new File([zipStore([...files])],'missing-partial-outline.note');
  await assert.rejects(convert(file,'goodnotes'),error=>{
    assert.equal(error.report.status,'failed');
    assert.equal(error.report.unconvertibleObjects,undefined);
    assert.equal(error.report.failureObjects[0].page,1);
    assert.equal(error.report.failureObjects[0].type,'Notability 复杂图形');
    assert.equal(error.report.visualPreservation,'failed');
    return true;
  });
});

test('Notability requires source appearance for an unrecognized shape dash style',async()=>{
  const rect={...stroke([[30,40],[130,40],[130,100],[30,100],[30,40]],[3,3,3,3,3],'#123456',1),starGeometry:'rectangle'};
  const model=documentModel('Shape dash',[sheet([300,400],null,[rect]),sheet([300,360],null,[stroke([[30,40],[130,80]],[2,4],'#123456',1)])]);
  model.sourceFormat='starnote';
  const files=await unzip((await exportNotability(model)).bytes);
  const path='Shape dash/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.shapes instanceof UID);
  const table=readPlist(archive.$objects[ink.shapes.index]);
  table.shapes[0].appearance.dashStyle={pattern:99};
  archive.$objects[ink.shapes.index]=writePlist(table);
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],'shape-dash.note');
  await assert.rejects(convert(file,'goodnotes'),error=>error.report.failureObjects.some(issue=>
    issue.page===1 && issue.type==='Notability 图形虚线样式'));
  const pdf=await PDFDocument.create();
  pdf.addPage([300,400]).drawRectangle({x:30,y:300,width:100,height:60,borderWidth:3,borderDashArray:[7,3]});
  pdf.addPage([300,360]);
  const output=await convert(file,'goodnotes',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(output.report.readbackVerification.status,'passed');
  const {pages}=await importGoodNotes(await unzip(output.bytes),'Shape dash');
  assert.deepEqual(pages.map(page=>page.size),[[300,400],[300,360]]);
  assert.deepEqual(pages.map(page=>page.annotations.length),[0,1]);
  assert.ok(pages[0].paper);
});

test('Notability relocates unchanged native shapes when the document width changes',async()=>{
  const original={...stroke([[30,40],[130,40],[130,100],[30,100],[30,40]],[3,3,3,3,3],'#123456',1),
    starGeometry:'rectangle'};
  const model=documentModel('Relocated native shape',[sheet([567,756],null,[original])]);
  model.notabilityPageWidth=567;
  model.sourceFormat='starnote';
  const first=await exportNotability(model);
  const imported=await importNotability(await unzip(first.bytes),model.name);
  imported.sourceFormat='note';
  const second=await exportNotability(imported);
  assert.equal(second.nativeShapes,1);
  assert.equal(second.flattenedObjects,0);
  assert.equal(second.objectEncoding[0].targetObjects[0].nativeShapeReused,true);
  const reopened=await importNotability(await unzip(second.bytes),model.name);
  const [actual]=reopened.pages[0].annotations;
  assert.equal(actual.shapeType,'rectangle');
  assert.equal(actual.color,original.color);
  assert.ok(Math.abs(actual.width-original.width)<1e-5);
  assert.ok(actual.points.every(([x,y],i)=>Math.hypot(x-original.points[i][0],y-original.points[i][1])<1e-5));
  const beforeShape=imported.pages[0].annotations[0].notabilityShape;
  const afterShape=actual.notabilityShape;
  assert.ok(beforeShape && afterShape);
  assert.deepEqual(afterShape.bounds,beforeShape.bounds);
  assert.deepEqual(afterShape.record.rect,beforeShape.record.rect);
});

test('Notability preserves unknown curve appearance and keeps unaffected pages editable',async()=>{
  const unaffected=stroke([[44,55],[144,85]],[3,5],'#347ab2',1);
  const source=await exportNotability(documentModel('Unknown curve style',[sheet([300,400],null,[
    stroke([[30,40],[130,80]],[2,4],'#356aab',0.7),
  ]),sheet([300,360],null,[unaffected])]));
  const files=await unzip(source.bytes);
  const path='Unknown curve style/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvesstyles instanceof Uint8Array && item.curvesstyles.length===2);
  ink.curvesstyles[0]=5;
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],'unknown-style.note');
  for(const target of [...targets('note'),'note']) {
    await assert.rejects(convert(file,target,{roundTrip:target==='note'}),error=>{
      assert.equal(error.report.status,'failed',target);
      assert.equal(error.report.pages,2,target);
      assert.equal(error.report.unconvertibleObjects,1,target);
      assert.equal(error.report.unidentifiedObjects,null,target);
      assert.deepEqual(error.report.failureObjects.map(({page,type,reason})=>[page,type,reason]),[[
        1,'Notability 笔迹样式 5','此样式尚无可靠语义映射，无法原生转换',
      ]],target);
      assert.equal(error.report.visualPreservation,'failed',target);
      assert.equal(error.report.readbackVerification,'not-run',target);
      return true;
    });
  }
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([300,400]);
  const referenceSecond=pdf.addPage([300,360]);
  referenceSecond.drawRectangle({x:20,y:20,width:50,height:50});
  await assert.rejects(convert(file,'goodnotes',{appearancePdf:new Blob([await pdf.save()])}),/没有绘制内容/);
  if (typeof OffscreenCanvas!=='undefined') {
    const unrelated=await PDFDocument.create();
    unrelated.addPage([300,400]).drawRectangle({x:210,y:40,width:30,height:30});
    unrelated.addPage([300,360]);
    const unrelatedPdf=new Blob([await unrelated.save()]);
    await assert.rejects(convert(file,'note',{roundTrip:true,appearancePdf:unrelatedPdf}),error=>
      error.report.failureObjects.some(issue=>issue.page===1 && issue.object===1 && issue.sourceObjectId && /对象所在区域.*未发现可见标记/.test(issue.reason)));
  }
  page.drawLine({start:{x:30,y:360},end:{x:130,y:320},thickness:4});
  const appearancePdf=new Blob([await pdf.save()]);
  for(const target of [...targets('note'),'note']) {
    const output=await convert(file,target,{appearancePdf,roundTrip:target==='note'});
    assert.equal(output.report.readbackVerification.status,'passed',target);
    assert.equal(output.report.pages,2,target);
    assert.equal(output.report.pdfBackgroundObjects,target==='pdf'||target==='marginpkg'?2:1,target);
    assert.deepEqual(output.report.appearancePages.map(entry=>entry.page),[1],target);
    assert.equal(output.report.appearancePages[0].objects[0].type,'Notability 笔迹样式 5',target);
    if (typeof OffscreenCanvas!=='undefined') {
      assert.deepEqual(output.report.appearancePages[0].objectRegionChecks.map(({object,result})=>[object,result]),
        [[1,'visible-change-from-base-paper']],target);
    }
  }
  for (const target of ['goodnotes','note']) {
    const output=await convert(file,target,{appearancePdf,roundTrip:target==='note'});
    const {pages}=await readers[target](await unzip(output.bytes),'Mixed fallback');
    assert.ok(pages[0].paper);
    assert.equal(pages[0].annotations.length,0);
    const secondPaper=pages[1].paper;
    assert.ok(!secondPaper || isBlankPdfContent(secondPaper.pdf.getPage(secondPaper.index)));
    assert.equal(pages[1].annotations.length,1);
    const [actual]=pages[1].annotations;
    assert.equal(actual.kind,'stroke');
    assert.equal(actual.color,unaffected.color);
    assert.ok(actual.points.every(([x,y],i)=>Math.hypot(x-unaffected.points[i][0],y-unaffected.points[i][1])<1e-4));
    assert.ok(actual.widthFactors.every((factor,i)=>Math.abs(factor*actual.width-unaffected.widthFactors[i]*unaffected.width)<1e-5));
  }
});

test('Notability rejects swapped same-size companion pages using independent ink',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('Canvas unavailable');
  const size=[321,456];
  const name='Notability Companion Order';
  const model=documentModel(name,[35,175].map(x=>sheet(size,null,[40,85,130,165].map(y=>
    stroke([[x,y],[x+38,y+11]],[2,2],'#123456',1)))));
  const source=await exportNotability(model);
  const files=await unzip(source.bytes);
  const path=name+'/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.curvesstyles?.length===8);
  ink.curvesstyles[0]=5;
  files.set(path,writePlist(archive));
  const file=new File([zipStore([...files])],name+'.note');
  const run=async order=>convert(file,'note',{roundTrip:true,appearancePdf:new Blob([await makePdf(model,order)])});
  const {report}=await run([1,2]);
  assert.deepEqual(report.companionPdfVerification.pageOrderEvidence,
    [{page:1,method:'unique-rendered-ink-paths'}]);
  await assert.rejects(run([2,1]),error=>error.objectIssue?.page===1 &&
    error.objectIssue?.matchedSourcePage===2 && error.objectIssue?.pageIdentityMethod==='unique-rendered-ink-paths');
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
      const readback=await verifyExportReadback(out.bytes,'note',doc.name,doc,out.objectEncoding,out.pdfBackgrounds);
      assert.equal(readback.matchedNativeObjectKinds.tape,2);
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
  assert.equal(converted.report.readbackVerification.verifiedRecordings,1);
  assert.equal(converted.report.recordingEncoding[0].pageAssociationPreserved,null);
  assert.equal(converted.report.recordingEncoding[0].timingPreserved,false);
  const convertedModel=await importFreeNotes(await unzip(converted.bytes),'Recording metadata');
  assert.equal(convertedModel.recordings.length,1);
  assert.deepEqual(convertedModel.recordings[0].bytes,recording.bytes);
  assert.equal(convertedModel.recordings[0].duration,recording.duration);
  const recordedTrace=converted.report.recordingEncoding[0];
  await assert.rejects(verifyExportReadback(converted.bytes,'freenotes','Recording metadata',
    await importNotability(await unzip(source.bytes),'Recording metadata'),[],[],[],
    [{...recordedTrace,page:recording.page,targetFile:'missing-audio.m4a'}]),error=>{
      assert.equal(error.objectIssue.type,'录音');
      assert.equal(error.objectIssue.page,recording.page);
      assert.match(error.objectIssue.reason,/missing-audio\.m4a/);
      return true;
    });
  assert.equal(recordedTrace.recordedAt,convertedModel.recordings[0].recordedAt);
  await assert.rejects(verifyExportReadback(converted.bytes,'freenotes','Recording metadata',
    sourceModel,[],[],[],[{...recordedTrace,recordedAt:recordedTrace.recordedAt+1000}]),
    error=>error.objectIssue?.type==='录音' && /录音创建时间/.test(error.message));
  const changedAudioFiles=await unzip(converted.bytes);
  const changedAudioPath=[...changedAudioFiles.keys()].find(path=>path.endsWith('/'+recordedTrace.targetFile));
  changedAudioFiles.set(changedAudioPath,Uint8Array.of(99,98,97));
  await assert.rejects(verifyExportReadback(zipStore([...changedAudioFiles]),
    'freenotes','Recording metadata',await importNotability(await unzip(source.bytes),'Recording metadata'),
    [],[],[],[recordedTrace]),error=>error.objectIssue?.type==='录音' && /字节一致/.test(error.message));
  const withoutRecordingIndex=await unzip(converted.bytes);
  const recordingIndex=[...withoutRecordingIndex.keys()].find(path=>path.endsWith('Records/record.dat'));
  assert.ok(withoutRecordingIndex.delete(recordingIndex));
  await assert.rejects(verifyExportReadback(zipStore([...withoutRecordingIndex]),
    'freenotes','Recording metadata',await importNotability(sourceFiles,'Recording metadata'),
    [],[],[],[recordedTrace]),error=>error.objectIssue?.type==='录音' && /录音时长/.test(error.message));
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

test('FreeNotes verifies original recording metadata even when no audio is recognized',async()=>{
  const model=documentModel('Recording metadata only',[sheet([200,300])]);
  const source=await exportFreeNotes(model);
  const files=await unzip(source.bytes);
  const indexPath=[...files.keys()].find(path=>path.endsWith('/Records/record.dat'));
  const extension='RecordExtensions/manifest.dat';
  const metadata=field(1,field(1,'2EFC06D6-0278-4ABC-B2CA-208E3103B468'));
  files.set(indexPath,metadata);
  files.set(indexPath.replace('Records/record.dat',extension),metadata);
  const file=new File([zipStore([...files])],'metadata.freenotes');
  const result=await convert(file,'freenotes',{roundTrip:true});
  assert.equal(result.report.recordingCounts.exported,0);
  assert.equal(result.report.readbackVerification.verifiedNativeRecordingFiles,2);
  assert.match(result.note,/未识别出可迁移的音频/);
  const output=await unzip(result.bytes);
  const extensionPath=[...output.keys()].find(path=>path.endsWith('/'+extension));
  assert.deepEqual(output.get(extensionPath),metadata);
  output.delete(extensionPath);
  const original=await importFreeNotes(files,model.name,{reuseRecordingFiles:true});
  await assert.rejects(verifyExportReadback(zipStore([...output]),'freenotes',model.name,
    original,result.report.objectEncoding,result.report.pdfBackgrounds),/扩展记录与源文件不一致/);
  const disabled=await convert(file,'freenotes',{roundTrip:true,includeRecordings:false});
  const disabledFiles=await unzip(disabled.bytes);
  assert.ok(![...disabledFiles.keys()].some(path=>path.endsWith('/'+extension)));
  assert.equal(disabled.report.readbackVerification.verifiedNativeRecordingFiles,undefined);
});

test('PDF paints StarNote tape patterns over the original rectangular boundary',async()=>{
  const tape={...stroke([[20,75],[60,75]],[10,10],'#90dedd',1),tapeRect:[20,70,60,80]};
  const contents=async pattern=>{
    const doc=documentModel('Tape',[sheet([200,300],null,[{...tape,tapePattern:pattern}])]);
    const pdf=await PDFDocument.load(await makePdf(doc));
    return pdf.getPage(0).node.Contents().asArray().map(ref=>{
      const stream=pdf.context.lookup(ref);
      return Buffer.from(decodePDFRawStream(stream).decode()).toString();
    }).join('\n');
  };
  const solid=await contents('TAPE_FILL_STYLE_PURE_COLOR');
  const patterned=await contents('TAPE_FILL_STYLE_BIAS');
  assert.match(patterned,/20 -230 m\s+60 -230 l\s+60 -220 l\s+20 -220 l/);
  assert.ok(patterned.split(' rg').length>solid.split(' rg').length);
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

test('Notability retains the painted pattern and stacking of StarNote tape by default',async()=>{
  const tape={...stroke([[35,90],[145,94]],[12,12],'#166b76',1),tapePattern:'TAPE_FILL_STYLE_GRID'};
  const crossing=stroke([[65,70],[65,112]],[1.5,2],'#27194b',1);
  const independent=stroke([[35,30],[145,30]],[1,1],'#3f2211',1);
  const model={...documentModel('Pattern and stacking',[
    sheet([240,300],null,[independent,crossing,tape]),sheet([240,300],null,[tape,crossing]),
  ]),sourceFormat:'starnote'};
  const result=await exportNotability(model);
  assert.deepEqual(result.objectEncoding.map(item=>item.method),[
    'native-layer','pdf-background','pdf-background','pdf-background','native-layer',
  ]);
  assert.match(result.objectEncoding[2].reason,/图案胶带/);
  const {pages}=await importNotability(await unzip(result.bytes),model.name);
  assert.equal(pages[0].annotations.length,1);
  assert.equal(pages[1].annotations.length,1);
  const visual={...model,pages:[sheet([240,300],null,[crossing,tape]),sheet([240,300],null,[tape])]};
  const expected=await readPdf(await makePdf(visual));
  for (const [index,page] of pages.entries()) assert.ok(await samePdfPage(page.paper,expected,index));
  const editable=await exportNotability(model,{nativeTape:true});
  assert.equal(editable.nativeTapes,2);
});

test('Notability keeps StarNote text with an unverified run font on the original frame in PDF',async()=>{
  const title={kind:'text',text:'Heading',fontKey:'Helvetica',fontSize:17,color:'#123456',rect:[25,45,105,66],
    runs:[{start:0,end:7,fontKey:'NoteDeskCustomFace'}]};
  const neighbor={...title,text:'Label',rect:[106,45,160,69],runs:undefined};
  const model={...documentModel('StarNote fonts',[sheet([240,300],null,[title,neighbor])]),sourceFormat:'starnote'};
  const output=await exportNotability(model,{editableText:true});
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['pdf-background','native-layer']);
  assert.match(output.objectEncoding[0].reason,/字体未验证/);
  const [page]=(await importNotability(await unzip(output.bytes),model.name)).pages;
  assert.deepEqual(page.annotations.map(item=>item.text),['Label']);
  const expected=await readPdf(await makePdf({...model,pages:[sheet([240,300],null,[title])]}));
  assert.ok(await samePdfPage(page.paper,expected,0));
});

test('FreeNotes keeps pictures outside the painted StarNote tape editable',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const outside={kind:'image',bytes,rect:[64,71,68,77]};
  const overlapping={kind:'image',bytes,rect:[55,71,59,77]};
  const ink=stroke([[64,79],[69,79]],[1,1],'#123456',1);
  const tape={...stroke([[20,75],[60,75]],[10,10],'#90dedd',1),
    tapeRect:[20,70,60,80],tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const cover={...stroke([[32,75],[49,75]],[2,2],'#333333',1),line:'dashed'};
  const model=documentModel('Tape and pictures',[sheet([200,300],null,[outside,overlapping,ink,tape,cover])]);
  model.sourceFormat='starnote';
  const output=await exportFreeNotes(model);
  assert.deepEqual(output.objectEncoding.map(({method})=>method),[
    'native-layer','pdf-background','pdf-background','pdf-background','pdf-background',
  ]);
  const [page]=(await importFreeNotes(await unzip(output.bytes),model.name)).pages;
  assert.ok(page.paper?.pdf);
  assert.equal(page.annotations.length,1);
  const [picture]=page.annotations;
  assert.equal(picture.kind,'image');
  assert.deepEqual(picture.bytes,bytes);
  picture.rect.forEach((value,index)=>assert.ok(Math.abs(value-outside.rect[index])<1e-9));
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
    assert.equal(out.nativeStrokes,items.filter(item=>item.brush!=='tape').length);
    assert.equal(out.nativeTapes,nativeTape?2:0);
    assert.equal(out.objectEncoding[1].targetObjects[0].kind,nativeTape?'tape':'stroke');
    if(nativeTape){
      const readback=await verifyExportReadback(out.bytes,'goodnotes',doc.name,doc,out.objectEncoding,out.pdfBackgrounds);
      assert.equal(readback.matchedNativeObjectKinds.tape,2);
      assert.equal(items.length,3);
      assert.ok(items.slice(1).every(i=>i.color===tape.color));
    }else assert.ok(items.length>3);
  }
});

test('Goodnotes retains StarNote rectangular tape without flattening adjacent ink',async()=>{
  const solid={...stroke([[20,75],[60,75]],[10,10],'#90dedd',.7),
    tapeRect:[20,70,60,80],tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const patterned={...solid,tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const outside=stroke([[64,73],[69,77]],[.8,1.2],'#0f1d24',1);
  const overlap=stroke([[31,71],[37,77]],[1,1],'#334455',1);
  const model={...documentModel('Tape boundaries',[
    sheet([200,300],null,[outside,overlap,solid]),sheet([200,300],null,[patterned]),
  ]),sourceFormat:'starnote'};
  const result=await exportGoodNotes(model);
  assert.deepEqual(result.objectEncoding.map(item=>item.method),[
    'native-layer','pdf-background','pdf-background','pdf-background',
  ]);
  assert.match(result.objectEncoding[2].reason,/矩形胶带/);
  const {pages}=await importGoodNotes(await unzip(result.bytes),model.name);
  const visual={...model,pages:[sheet([200,300],null,[overlap,solid]),sheet([200,300],null,[patterned])]};
  for(const [index,page] of pages.entries()) {
    const expected=await readPdf(await makePdf(visual,[index+1],6/11));
    assert.ok(await samePdfPage(page.paper,expected,0));
  }
  assert.deepEqual(pages[0].annotations.map(item=>item.points),[outside.points]);
  assert.equal(pages[1].annotations.length,0);
});

test('Goodnotes keeps wide solid StarNote tape as a fill above editable ink',async()=>{
  const pen=stroke([[24,80],[50,80]],[.8,1.2],'#123456',1);
  const tape={...stroke([[20,80],[60,80]],[20,20],'#90dedd',.7),
    tapeRect:[20,70,60,90],tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'};
  const model={...documentModel('Solid tape',[sheet([200,300],null,[pen,tape])]),sourceFormat:'starnote'};
  const result=await exportGoodNotes(model);
  assert.deepEqual(result.objectEncoding.map(item=>item.method),['native-layer','native-layer']);
  assert.equal(result.approximateObjects,1);
  assert.equal(result.nativeTapes,0);
  assert.equal(result.pdfBackgrounds.length,0);
  const trace=result.objectEncoding[1];
  assert.match(trace.reason,/无法揭开/);
  assert.equal(trace.targetObjects[0].rectangularTapeShape,true);
  const {pages}=await importGoodNotes(await unzip(result.bytes),model.name);
  assert.deepEqual(pages[0].annotations.map(item=>item.kind),['stroke','shape']);
  const verify=source=>verifyExportReadback(result.bytes,'goodnotes',model.name,source,
    result.objectEncoding,result.pdfBackgrounds);
  assert.equal((await verify(model)).shapeComparison.comparedRecords,1);
  const changed={...model,pages:[sheet([200,300],null,[pen,{...tape,tapeRect:[21,70,60,90]}])]};
  await assert.rejects(verify(changed),error=>error.objectIssues?.some(issue=>
    issue.page===1 && issue.rectangularTapeShape && issue.geometryMatched===false));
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

test('Goodnotes preserves StarNote text when half-point encoding changes wrapping',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('Canvas unavailable');
  const context=new OffscreenCanvas(1,1).getContext('2d');
  const text='Notebook conversion';
  context.font='10.4px Arial';
  const width=context.measureText(text).width;
  const box={kind:'text',sourceType:16,text,rect:[20,20,20+width,65],fontKey:'Arial',fontSize:10.3,color:'#123456',opacity:1};
  const roomy={...box,rect:[20,80,40+width,125]};
  const ink=stroke([[20,160],[50,175]],[1,2],'#123456',1);
  const model={...documentModel('Text wrapping',[sheet([200,300],null,[ink,box,roomy])]),sourceFormat:'starnote'};
  const output=await exportGoodNotes(model);
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['native-layer','pdf-background','native-layer']);
  assert.match(output.objectEncoding[1].reason,/改变换行/);
  const [page]=(await importGoodNotes(await unzip(output.bytes),model.name)).pages;
  assert.deepEqual(page.annotations.map(item=>item.kind),['stroke','text']);
  assert.equal(page.annotations[1].text,text);
  const expected=await readPdf(await makePdf({...model,pages:[sheet([200,300],null,[box])]},[1],6/11));
  assert.ok(await samePdfPage(page.paper,expected,0));
  const readback=await verifyExportReadback(output.bytes,'goodnotes',model.name,model,
    output.objectEncoding,output.pdfBackgrounds);
  assert.equal(readback.status,'passed');
  const star=await exportStarNote(model);
  const source=new File([star.bytes],'Text wrapping.note');
  const companion=await convert(source,'pdf');
  const withCompanion=await convert(source,'goodnotes',{appearancePdf:new Blob([companion.bytes])});
  assert.ok(withCompanion.report.appearancePages[0].objects.some(item=>item.detail==='text-reflow'));
  const [companionPage]=(await importGoodNotes(await unzip(withCompanion.bytes),model.name)).pages;
  assert.equal(companionPage.annotations.length,0);
  const original=await readPdf(companion.bytes);
  const template=await readPdf(await makePdf(documentModel(model.name,[
    sheet(companionPage.size,{pdf:original,index:0}),
  ]),[1],6/11));
  assert.ok(await samePdfPage(companionPage.paper,template,0));
});

test('Goodnotes reads native picture layers from placement stamps even when storage order changes',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const lower=stroke([[20,25],[75,25]],[1,2],'#123456',1);
  const image={kind:'image',bytes,rect:[30,15,55,50]};
  const upper=stroke([[22,26],[62,26]],[2,1],'#456789',1);
  const model=documentModel('Image layers',[sheet([200,300],null,[lower,image,upper])]);
  const output=await exportGoodNotes(model);
  const files=await unzip(output.bytes);
  const path=[...files.keys()].find(path=>path.startsWith('notes/'));
  const [lowerHead,lowerBody,imageHead,imageBody,upperHead,upperBody]=records(files.get(path));
  files.set(path,concat([upperHead,upperBody,imageHead,imageBody,lowerHead,lowerBody].map(packet)));
  const read=async()=>importGoodNotes(files,model.name);
  assert.deepEqual((await read()).pages[0].annotations.map(item=>item.kind),['stroke','image','stroke']);
  const verify=async()=>verifyExportReadback(await zipStore([...files]),'goodnotes',model.name,model,
    output.objectEncoding,output.pdfBackgrounds);
  assert.deepEqual((await verify()).verifiedGoodnotesLayerPages,[1]);
  const body=new Wire(imageBody).sub(1);
  const imageAt=position=>field(1,concat([
    ...[1,2,3,4,15].map(key=>field(key,body.data(key))),
    field(5,field(1,concat([field(1,position),field(2,2)]))),field(18,24),
  ]));
  files.set(path,concat([upperHead,upperBody,imageHead,imageAt(12),lowerHead,lowerBody].map(packet)));
  assert.deepEqual((await read()).pages[0].annotations.map(item=>item.kind),['stroke','stroke','image']);
  await assert.rejects(verify(),error=>error.objectIssues?.some(issue=>issue.page===1 && issue.type==='Goodnotes 图片层级'));
  files.set(path,concat([lowerHead,lowerBody,imageHead,imageAt(11),upperHead,upperBody].map(packet)));
  const ambiguous=await read();
  assert.deepEqual(ambiguous.pages[0].annotations.map(item=>item.kind),['image','stroke','stroke']);
  assert.match(ambiguous.warnings[0],/第 1 页.*层级索引/);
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

test('Notability to Goodnotes keeps disjoint opaque ink native without lifting overlapping ink',async()=>{
  const pen=(y,widths,color)=>stroke([[20,y],[35,y],[60,y]],widths,color,1);
  const independent={...pen(20,[.2,.3,.25],'#123456'),originalPdfInkWidths:[.05,.09,.15]};
  const overlapping={...pen(49,[.15,.2,.15],'#345678'),originalPdfInkWidths:[5,6,5]};
  const translucent={...pen(30,[.2,.2,.2],'#456789'),opacity:.5};
  const fill={kind:'shape',shapeType:'polygon',closed:true,width:0,color:'#da4321',opacity:0,
    fill:'#da4321',fillOpacity:.2,points:[[30,51],[65,51],[65,65],[30,65]]};
  const last=pen(55,[.7,1,.7],'#56789a');
  const model=documentModel('Ink and fill',[sheet([200,200],null,[independent,overlapping,translucent,fill,last])]);
  const note=await exportNotability(model);
  const input=new File([note.bytes],'Ink and fill.note');
  const source=await importNotability(await unzip(input),'Ink and fill');
  const original=source.pages[0].annotations;
  assert.deepEqual(original.map(item=>item.kind),['stroke','stroke','stroke','shape','stroke']);
  assert.deepEqual(original[1].originalPdfInkWidths,overlapping.originalPdfInkWidths);
  const {bytes,report}=await convert(input,'goodnotes');
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.objectEncoding.map(trace=>trace.method),
    ['native-layer','pdf-background','pdf-background','pdf-background','native-layer']);
  assert.match(report.objectEncoding[1].reason,/遮挡顺序/);
  const reopened=await importGoodNotes(await unzip(bytes),'Ink and fill');
  const [first,final]=reopened.pages[0].annotations;
  assert.equal(reopened.pages[0].annotations.length,2);
  assert.deepEqual([first,final].map(item=>item.targetObjectId),
    [0,4].map(index=>report.objectEncoding[index].targetObjects[0].targetObjectId));
  assert.ok(original[0].originalPdfInkWidths?.length);
  assert.deepEqual(first.originalPdfInkWidths,original[0].originalPdfInkWidths);
  for (const [index,point] of first.points.entries()) {
    assert.ok(Math.hypot(point[0]-original[0].points[index][0],point[1]-original[0].points[index][1])<1e-4);
    assert.ok(Math.abs(first.width*first.widthFactors[index]-original[0].width*original[0].widthFactors[index])<1e-6);
  }
  const expectedPaper={...source.pages[0],annotations:original.slice(1,4)};
  const expected=await readPdf(await makePdf({...source,pages:[expectedPaper]},[1],6/11,undefined,undefined,{preserveOutlines:true}));
  assert.ok(await samePdfPage(reopened.pages[0].paper,expected,0));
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
      const readback=await verifyExportReadback(out.bytes,'freenotes',doc.name,doc,out.objectEncoding,out.pdfBackgrounds);
      assert.equal(readback.matchedNativeObjectKinds.tape,2);
      assert.equal(items.length,3);
      assert.ok(items.slice(1).every(i=>i.color===tape.color && !i.texture));
    }else assert.ok(items.length>3);
  }
});

test('Notability keeps independent translucent fills editable without changing overlap order',async()=>{
  const fill={kind:'shape',closed:true,points:[[15,20],[55,20],[55,60],[15,60],[15,20]],
    width:0,opacity:0,color:'#102030',fill:'#123456',fillOpacity:.1};
  const move=(points,dx)=>points.map(([x,y])=>[x+dx,y]);
  const crossing={...fill,points:[[10,75],[50,105],[10,105],[50,75]]};
  const occluded={...fill,points:move(fill.points,80)};
  const covering={...fill,points:move(fill.points,84),line:'dashed'};
  for(const sourceFormat of ['onenote','goodnotes']) {
    const doc=documentModel('Fill',[sheet([200,150],null,[fill,crossing,occluded,covering])]);
    doc.sourceFormat=sourceFormat;
    const out=await exportNotability(doc);
    assert.equal(out.nativeShapes,1);
    assert.deepEqual(out.objectEncoding.map(row=>row.method),['native-layer','pdf-background','pdf-background','pdf-background']);
    const saved=await importNotability(await unzip(out.bytes),'Fill');
    assert.equal(saved.pages[0].annotations.length,1);
    const [shape]=saved.pages[0].annotations;
    assert.equal(shape.targetObjectId,out.objectEncoding[0].targetObjects[0].targetObjectId);
    assert.equal(shape.fill,fill.fill);
    assert.ok(Math.abs(shape.fillOpacity-fill.fillOpacity)<1e-6);
    assert.equal(shape.width,0);
    assert.equal(shape.opacity,0);
    assert.equal(shape.points.length,4);
    assert.ok(shape.points.every(([x,y],i)=>Math.hypot(x-fill.points[i][0],y-fill.points[i][1])<1e-8));
  }
});

test('StarNote Notability native shapes use combined order and keep review tape on its curve index',async()=>{
  const path=(starGeometry,points)=>({...stroke(points,points.map(()=>2),'#1089ac',1),starGeometry});
  const line=path('line',[[30,20],[100,25]]);
  const tape={...path(undefined,[[60,90],[70,90],[110,90]]),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const rect=path('rectangle',[[50,50],[90,50],[90,70],[50,70],[50,50]]);
  const ellipse=path('oval',Array.from({length:73},(_,i)=>[
    150+25*Math.cos(i*Math.PI/36)+1e-6*Math.sin(i*Math.PI/36),120+10*Math.sin(i*Math.PI/36),
  ]));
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
  const verify=source=>verifyExportReadback(out.bytes,'note',doc.name,source,out.objectEncoding,out.pdfBackgrounds);
  const {shapeComparison}=await verify(doc);
  assert.equal(shapeComparison.comparedRecords,5);
  assert.equal(shapeComparison.geometryMismatches,0);
  assert.equal(shapeComparison.attributeMismatches,0);
  const curveWithDifferentHandle={...curve,points:curve.points.map(([x,y],i)=>[x,y+12*i/64*(1-i/64)])};
  const changedSource={...doc,pages:[doc.pages[0],{...doc.pages[1],annotations:[curveWithDifferentHandle,plain,grid]}]};
  await assert.rejects(verify(changedSource),error=>error.objectIssues.some(issue=>
    issue.page===2 && issue.modelObject===1 && issue.geometryMatched===false));
  const editedCurve={...curve,points:curve.points.map(([x,y],i)=>[x,y+(i===16?3:0)])};
  const editedSource={...doc,pages:[{...doc.pages[1],annotations:[editedCurve]}],pageOrder:[1]};
  const nonQuadratic=await exportNotability(editedSource);
  assert.equal(nonQuadratic.nativeShapes,0);
  const [editablePath]=(await importNotability(await unzip(nonQuadratic.bytes),doc.name)).pages[0].annotations;
  assert.ok(editablePath.points.some(([x,y])=>Math.abs(x-editedCurve.points[16][0])<.001 &&
    Math.abs(y-editedCurve.points[16][1])<.001));
  assert.equal(native.sourceFormat,'note');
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
    assert.deepEqual(saved.notabilityShape.bounds,before.notabilityShape.bounds);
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

test('FreeNotes readback distinguishes native snapped geometry from plain pen strokes',async()=>{
  const ink=stroke([[20,30],[100,40]],[1.5,1.5],'#218172',1);
  const doc=documentModel('Snapped line',[sheet([300,400],null,[{...ink,starGeometry:'line'},ink])]);
  doc.sourceFormat='starnote';
  const out=await exportFreeNotes(doc);
  const {pages}=await importFreeNotes(await unzip(out.bytes),doc.name);
  const [snapped,freehand]=pages[0].annotations;
  assert.ok(Math.abs(snapped.width-ink.width)<1e-8);
  assert.ok(freehand.width>ink.width);
  const [line,pen]=out.objectEncoding;
  assert.deepEqual([line,pen].map(trace=>trace.targetObjects[0].kind),['shape','stroke']);
  const verify=traces=>verifyExportReadback(out.bytes,'freenotes',doc.name,doc,traces,out.pdfBackgrounds);
  const {matchedNativeObjectKinds}=await verify(out.objectEncoding);
  assert.deepEqual(matchedNativeObjectKinds,{stroke:1,shape:1,total:2});
  const wrongLine={...line,targetObjects:[{...line.targetObjects[0],targetObjectId:pen.targetObjects[0].targetObjectId}]};
  await assert.rejects(verify([wrongLine,pen]),error=>error.objectIssues?.some(issue=>issue.kind==='shape'));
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
      const imported=await importGoodNotes(files,doc.name);
      const repeated=await exportGoodNotes(imported);
      const readback=await verifyExportReadback(repeated.bytes,'goodnotes',doc.name,imported,
        repeated.objectEncoding,repeated.pdfBackgrounds);
      assert.equal(repeated.nativeShapes,2);
      assert.equal(repeated.nativeStrokes,1);
      assert.equal(readback.shapeComparison.geometryMismatches,0);
      assert.equal(readback.shapeComparison.attributeMismatches,0);
      imported.pages[0].annotations[0].fillOpacity=0.5;
      const changed=await exportGoodNotes(imported);
      assert.equal(changed.nativeShapes,1);
      assert.equal(changed.flattenedShapes,1);
    }
  }
});

test('Goodnotes retains StarNote polygon fill, outline and layer order in native records',async()=>{
  const points=[[20,30],[110,30],[110,90],[20,90],[20,30]];
  const shape={kind:'shape',sourceType:40,starGeometry:'rectangle',closed:true,points,
    width:2,color:'#123456',opacity:.25,fill:'#fedcba',fillOpacity:.5};
  const pen=stroke([[25,40],[95,75]],[1,1],'#ffffff',1);
  const source=documentModel('Filled StarNote rectangle',[sheet([200,150],null,[pen,shape]),sheet([200,150],null,[shape,pen])]);
  source.sourceFormat='starnote';
  const out=await exportGoodNotes(source);
  const reopened=await importGoodNotes(await unzip(out.bytes),source.name);
  assert.equal(out.nativeShapes,2);
  assert.equal(out.flattenedObjects,0);
  for(const [index,page] of reopened.pages.entries()) {
    assert.deepEqual(page.annotations.map(item=>item.kind),index ? ['shape','stroke'] : ['stroke','shape']);
    const restored=page.annotations.find(item=>item.kind==='shape');
    assert.deepEqual(restored.points,points.slice(0,-1));
    for(const key of ['closed','width','color','opacity','fill','fillOpacity']) assert.equal(restored[key],shape[key]);
  }
  const fallback=await exportGoodNotes(source,{nativeGeometry:false});
  assert.equal(fallback.flattenedShapes,2);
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
    const doc=documentModel('笔宽',[sheet([610,900],null,[line([0,.2,.6]),line([0,.2,.8,2])])]);
    doc.sourceFormat=sourceFormat;
    const out=await exportNotability(doc);
    assert.equal(out.nativeStrokes,2);
    const model=await importNotability(await unzip(out.bytes),'笔宽');
    const widths=model.pages[0].annotations.flatMap(a=>a.widthFactors.map(f=>+(a.width*f).toFixed(3)));
    assert.deepEqual(widths,sourceFormat==='goodnotes'?[0,.5,.7,0,.2,.8,2]:[0,.2,.6,0,.2,.8,2]);
    if (sourceFormat==='goodnotes') {
      const [change]=out.widthChanges;
      const restored=model.pages[0].annotations.find(item=>item.targetObjectId===change.targetObjectId);
      assert.equal(change.sourcePage,1);
      assert.ok(restored);
      assert.deepEqual(change.before,[0,.2,.6]);
      assert.deepEqual(change.visibilityAdjustedSamples,[2,3]);
      assert.equal(restored.widthFactors.length,change.after.length);
      assert.ok(change.after.every((width,index)=>Math.abs(width-restored.width*restored.widthFactors[index])<1e-6));
    } else assert.deepEqual(out.widthChanges,[]);
  }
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
  assert.ok(widths[0]<=0.01);
  assert.ok(Math.max(...widths)>2);
  assert.deepEqual(output.widthChanges[0].before,[0,.5,1,3]);
  assert.ok(output.widthChanges[0].after[0]<=0.01);
  assert.equal(output.widthChanges[0].after[0],0);
  assert.ok(output.widthChanges[0].after[1]>0);
  assert.ok(output.widthChanges[0].after[2]>1.4);
  assert.ok(output.widthChanges[0].after[3]>2.9);
});

test('StarNote to FreeNotes can keep text in the PDF while retaining independent native ink',async()=>{
  const text={kind:'text',text:'Title',fontKey:'Helvetica',fontSize:14,rect:[20,20,100,45],color:'#000000'};
  const pen=stroke([[20,100],[50,105]],[2,2],'#123456',1);
  const model=documentModel('Text appearance',[sheet([300,300],null,[text,pen]),sheet([300,300],null,[pen])]);
  const star=await exportStarNote(model);
  const source=new File([star.bytes],'Text appearance.note');
  for (const editableText of [true,false]) {
    const output=await convert(source,'freenotes',{editableText});
    assert.equal(output.report.readbackVerification.status,'passed');
    const [page]=(await importFreeNotes(await unzip(output.bytes),model.name)).pages;
    assert.equal(page.annotations.filter(item=>item.kind==='text').length,Number(editableText));
    assert.equal(page.annotations.filter(item=>item.kind==='stroke').length,1);
    if (!editableText) {
      assert.ok(page.paper?.pdf);
      const trace=output.report.objectEncoding.find(item=>item.modelKind==='text');
      assert.equal(trace.method,'pdf-background');
      assert.match(trace.reason,/排版/);
    }
  }
  const companion=await convert(source,'pdf');
  const appearancePdf=new Blob([companion.bytes]);
  const output=await convert(source,'freenotes',{editableText:false,appearancePdf});
  assert.equal(output.report.readbackVerification.status,'passed');
  assert.equal(output.report.objectTraceCoverage.status,'complete');
  assert.deepEqual(output.report.appearancePages.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[1,2]]);
  const restored=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(restored.pages.map(page=>page.annotations.length),[0,1]);
  assert.ok(await samePdfPage(restored.pages[0].paper,await readPdf(companion.bytes),0));
});

test('StarNote to FreeNotes rejects a same-size companion PDF with swapped text pages',async()=>{
  const size=[300,300];
  const titles=[['Leaf anatomy','Vascular system','Cell membrane'],['Motion analysis','Angular momentum','Energy transfer']];
  const model=documentModel('Page order',titles.map(lines=>sheet(size,null,lines.map((text,index)=>({
    kind:'text',text,fontKey:'Helvetica',fontSize:14,rect:[20,20+30*index,200,45+30*index],
  })))));
  const star=await exportStarNote(model);
  const input=new File([star.bytes],'Page order.note');
  const makeCompanion=async order=>{
    const pdf=await PDFDocument.create();
    for (const index of order) {
      const page=pdf.addPage(size);
      titles[index].forEach((title,row)=>page.drawText(title,{x:20,y:265-30*row,size:14}));
    }
    return new Blob([await pdf.save()]);
  };
  const correct=await convert(input,'freenotes',{editableText:false,appearancePdf:await makeCompanion([0,1])});
  assert.deepEqual(correct.report.appearancePages.map(page=>page.backgroundOrderCheck),
    ['unique-note-text-objects','unique-note-text-objects']);
  const swapped=await makeCompanion([1,0]);
  await assert.rejects(convert(input,'freenotes',{editableText:false,appearancePdf:swapped}),error=>{
    assert.equal(error.objectIssue.page,1);
    assert.equal(error.objectIssue.matchedSourcePage,2);
    assert.equal(error.objectIssue.pageIdentityMethod,'unique-note-text-objects');
    return true;
  });
});

test('StarNote to FreeNotes retains pressure differences below the old sample floor',async()=>{
  const ink={...stroke([[10,20],[20,20],[30,20],[40,20]],[.05,.2,.6,1],'#123456',1),
    width:1,widthFactors:[.05,.2,.6,1]};
  const source=documentModel('Pressure floor',[sheet([610,900],null,[ink])]);
  source.sourceFormat='starnote';
  const output=await exportFreeNotes(source);
  const restored=await importFreeNotes(await unzip(output.bytes),'Pressure floor');
  const actual=restored.pages[0].annotations[0];
  const [change]=output.widthChanges;
  assert.deepEqual(change.before,[.05,.2,.6,1]);
  assert.ok(change.after.every((width,index)=>width>=change.before[index]));
  assert.ok(change.after[0]>change.before[0]);
  assert.equal(change.minimumAppliedPoints,0);
  assert.deepEqual(change.visibilityAdjustedSamples,[1,2]);
  assert.ok(change.minimum>0);
  assert.ok(change.after.every((width,index)=>!index || width>=change.after[index-1]));
  assert.ok(Math.abs(actual.width-change.after.at(-1))<1e-12);
  assert.deepEqual(actual.widthFactors.map(factor=>+(actual.width*factor).toFixed(3)),
    change.after.map(width=>+width.toFixed(3)));
  const {strokeComparison}=await verifyExportReadback(output.bytes,'freenotes',source.name,source,
    output.objectEncoding,output.pdfBackgrounds,[],[],output.widthChanges);
  assert.equal(strokeComparison.comparedPoints,ink.points.length);
  assert.ok(strokeComparison.maxWidthDeltaPt>0.5);
  assert.ok(strokeComparison.maxEncodedWidthDeltaPt<1e-9);
  const wrongPlan={...change,after:change.after.map((width,index)=>index===0 ? width+.01 : width)};
  await assert.rejects(verifyExportReadback(output.bytes,'freenotes',source.name,source,
    output.objectEncoding,output.pdfBackgrounds,[],[],[wrongPlan]),error=>{
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.targetObjectId,actual.targetObjectId);
    assert.equal(issue.sample,1);
    assert.match(issue.reason,/渐进细线补偿计划不一致/);
    return true;
  });
});

for (const sourceFormat of ['goodnotes','starnote']) {
  test(sourceFormat+' to FreeNotes writes the reported widths for a wholly thin pressure stroke',async()=>{
    const ink=stroke([[10,20],[20,20],[30,20],[40,20]],[0,.05,.1,.2],'#123456',1);
    const source=documentModel('Thin pressure',[sheet([791,900],null,[ink])]);
    source.sourceFormat=sourceFormat;
    const output=await exportFreeNotes(source);
    const reopened=await importFreeNotes(await unzip(output.bytes),source.name);
    const [actual]=reopened.pages[0].annotations;
    const [change]=output.widthChanges;
    assert.deepEqual(actual.points,ink.points);
    assert.equal(change.after[0],0);
    assert.equal(change.calibration.sourceFormat,sourceFormat);
    assert.equal(change.after.at(-1),2.26);
    assert.ok(change.after.slice(1).every((width,index)=>width>change.after[index]));
    assert.deepEqual(actual.widthFactors.map(factor=>+(actual.width*factor).toFixed(6)),
      change.after.map(width=>+width.toFixed(6)));
  });
}

test('FreeNotes standard ink keeps its encoded widths through Goodnotes and StarNote',async()=>{
  const ink=stroke([[10,20],[20,24],[30,20]],[1.14,1.24,1.11],'#1647a0',1);
  const model=documentModel('Width round trip',[sheet([791,900],null,[ink])]);
  const original=await exportFreeNotes(model);
  const [expected]=(await importFreeNotes(await unzip(original.bytes),model.name)).pages[0].annotations;
  const widths=item=>item.points.map((_,i)=>+(item.width*(item.widthFactors?.[i]??1)).toFixed(4));
  for (const [target,extension] of [['goodnotes','goodnotes'],['starnote','note']]) {
    const intermediate=await convert(new File([original.bytes],'QA.freenotes'),target);
    assert.equal(intermediate.report.readbackVerification.status,'passed');
    const result=await convert(new File([intermediate.bytes],'QA.'+extension),'freenotes');
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.equal(result.report.rendererCompensatedStrokeObjects,0);
    const actual=(await importFreeNotes(await unzip(result.bytes),model.name)).pages[0].annotations;
    assert.equal(actual.length,1);
    assert.deepEqual(widths(actual[0]),widths(expected));
    assert.equal(actual[0].freeNotesToolCode,1);

    // Older archives and client re-exports may lack the optional index.
    const files=await unzip(intermediate.bytes);
    const indexPath=[...files.keys()].find(path=>path.endsWith(freeNotesInkIndexPath));
    assert.ok(indexPath);
    files.delete(indexPath);
    const legacy=await convert(new File([zipStore([...files])],'QA.'+extension),'freenotes');
    assert.equal(legacy.report.readbackVerification.status,'passed');
    assert.equal(legacy.report.nativeObjects.stroke,1);
    assert.equal(legacy.report.rendererCompensatedStrokeObjects,1);

    files.set(indexPath,new TextEncoder().encode('{'));
    const malformed=await convert(new File([zipStore([...files])],'QA.'+extension),'freenotes');
    assert.equal(malformed.report.readbackVerification.status,'passed');
    assert.deepEqual(malformed.report.widthChanges.map(change=>change.after),
      legacy.report.widthChanges.map(change=>change.after));
  }
});

test('StarNote to FreeNotes distinguishes the width floor from renderer compensation',async()=>{
  const lines=[.4,.52,.586].map((width,index)=>{
    const y=20+index*20;
    return stroke([[10,y],[20,y],[30,y]],[width,width,width],'#123456',1);
  });
  const model=documentModel('Width thresholds',[sheet([791,900],null,lines)]);
  model.sourceFormat='starnote';
  const output=await exportFreeNotes(model);
  const [page]=(await importFreeNotes(await unzip(output.bytes),model.name)).pages;
  assert.deepEqual(output.widthChanges.map(change=>change.minimumAppliedPoints),[3,0,0]);
  assert.ok(output.widthChanges.every(change=>change.rendererCompensation));
  assert.deepEqual(page.annotations.map(item=>+item.width.toFixed(3)),[2.26,2.26,2.293]);
});

test('PDF to FreeNotes only applies the visibility floor to wholly thin ink',async()=>{
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([791,900]);
  for (const [y,thickness] of [[40,.2],[60,2.2]]) {
    page.drawLine({start:{x:20,y},end:{x:100,y},thickness});
  }
  const input=new File([await pdf.save()],'widths.pdf');
  const output=await convert(input,'freenotes',{editablePdf:true});
  const [reopened]=(await importFreeNotes(await unzip(output.bytes),'widths')).pages;
  assert.equal(reopened.annotations.length,2);
  assert.equal(reopened.annotations[0].width,2.285371780395508);
  assert.equal(reopened.annotations[1].width,2.2);
  assert.deepEqual(output.report.widthChanges.map(change=>change.object),[1]);
  assert.deepEqual(output.report.widthChanges[0].before,[.2,.2]);
  assert.deepEqual(output.report.widthChanges[0].after,Array(2).fill(reopened.annotations[0].width));
});

test('FreeNotes preserves sparse native fine-pen and pencil samples on re-export',async()=>{
  const points=[[10,20],[30,23],[60,20]];
  const widths=[0,.2,1.8];
  const items=[['fine-pen',5],['pencil',3]].map(([brush,freeNotesToolCode])=>
    ({...stroke(points,widths,'#123456',1),brush,freeNotesToolCode}));
  const model=documentModel('Sparse brush samples',[sheet([791,900],null,items)]);
  model.sourceFormat='freenotes';
  const source=await exportFreeNotes(model);
  const output=await convert(new File([source.bytes],'brushes.freenotes'),'freenotes',{roundTrip:true});
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.points),[points,points]);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.widthFactors.map(factor=>item.width*factor)),[widths,widths]);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.freeNotesToolCode),[5,3]);
  assert.equal(output.report.readbackVerification.strokeComparison.comparedPoints,6);
});

test('FreeNotes retains the encoded width and display width of a uniform pen swatch',async()=>{
  const width=2.285371780395508;
  const ink=stroke([[10,20],[20,20]],[width,width],'#123456',1);
  const model=documentModel('Uniform swatch',[sheet([791,900],null,[ink])]);
  const output=await exportFreeNotes(model);
  const input=new File([output.bytes],'swatch.freenotes');
  const reopened=await importFreeNotes(await unzip(input),model.name);
  const [actual]=reopened.pages[0].annotations;
  assert.equal(actual.width,width);
  assert.equal(actual.displayWidth,.8);
  const reexport=await exportFreeNotes(reopened);
  const [saved]=(await importFreeNotes(await unzip(reexport.bytes),model.name)).pages[0].annotations;
  assert.equal(saved.width,width);
  const pdf=await readPdf((await convert(input,'pdf')).bytes);
  const streams=pdf.getPage(0).node.Contents().asArray();
  const commands=streams.map(ref=>new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join(' ');
  assert.ok(commands.includes("10 880.4 m") && commands.includes("10 879.6 l"));
});

test('FreeNotes does not treat a variable pressure point as the legacy uniform pen swatch',async()=>{
  const widths=[0,2.285371780395508,3];
  const ink=stroke([[10,20],[20,20],[30,20]],widths,'#123456',1);
  const model=documentModel('Pressure swatch collision',[sheet([791,900],null,[ink])]);
  const output=await exportFreeNotes(model);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  const [actual]=reopened.pages[0].annotations;
  assert.deepEqual(actual.points,ink.points);
  assert.ok(actual.widthFactors.every((factor,index)=>Math.abs(actual.width*factor-widths[index])<1e-9));
});

test('FreeNotes preserves an airbrush in the PDF below later editable ink',async()=>{
  const airbrush={...stroke([[12,20],[60,20]],[14,14],'#123456',.65),airbrush:true};
  const pen=stroke([[20,20],[80,25]],[2,2],'#112233',1);
  const source=documentModel('Airbrush',[sheet([200,300],null,[airbrush,pen])]);
  source.sourceFormat='hinote';
  const output=await exportFreeNotes(source);
  const reopened=await importFreeNotes(await unzip(output.bytes),source.name);
  assert.deepEqual(output.objectEncoding.map(item=>item.method),['pdf-background','native-layer']);
  assert.match(output.objectEncoding[0].reason,/喷枪的渐变边缘/);
  assert.equal(reopened.pages[0].annotations.length,1);
  assert.equal(reopened.pages[0].annotations[0].color,pen.color);
  const {pdf,index}=reopened.pages[0].paper;
  const commands=pdf.getPage(index).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('');
  assert.match(commands,/ Do/);
});

test('FreeNotes reports the actual tool code for GoodNotes brush substitutions',async()=>{
  const pen=stroke([[15,20],[60,20]],[3,3],'#123456',1);
  const model=documentModel('Brush trace',[sheet([791,900],null,[
    {...pen,brush:'tape'}, {...pen,brush:'pencil'}, {...pen,goodnotesBrushCode:4},
  ])]);
  model.sourceFormat='goodnotes';
  const output=await exportFreeNotes(model);
  const files=await unzip(output.bytes);
  const layer=[...files].find(([path])=>path.includes('/FNPages/') && path.endsWith('.dat'));
  const records=new Wire(layer[1]).all(3).map(raw=>new Wire(raw));
  const archiveTools=records.map(row=>row.sub(2).sub(1).sub(2).num(1));
  assert.deepEqual(archiveTools,[4,3,1]);
  assert.deepEqual(output.brushChanges.map(change=>[change.from,change.to,change.targetBrushCode]),[
    ['tape','tape',4],['pencil','pencil',3],['brush-4','standard-ink',1],
  ]);
  assert.equal(output.brushChanges[0].texturePreserved,false);
  assert.equal(output.brushChanges[0].revealInteractionPreserved,false);
  const reopened=await importFreeNotes(files,model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.brush),['tape','pencil',undefined]);
  const toolById=new Map(records.map(row=>[row.text(1),row.sub(2).sub(1).sub(2).num(1)]));
  assert.deepEqual(output.brushChanges.map(change=>toolById.get(change.targetObjectId)),[4,3,1]);
  await verifyExportReadback(output.bytes,'freenotes',model.name,model,output.objectEncoding,output.pdfBackgrounds);
  const mismatched=structuredClone(output.objectEncoding);
  const pencil=mismatched.find(trace=>trace.targetObjects[0].brushCode===3);
  pencil.targetObjects[0].brushCode=1;
  await assert.rejects(verifyExportReadback(output.bytes,'freenotes',model.name,model,mismatched,output.pdfBackgrounds),error=>{
    assert.equal(error.objectIssues[0].targetObjectId,pencil.targetObjects[0].targetObjectId);
    assert.equal(error.objectIssues[0].expectedBrushCode,1);
    assert.equal(error.objectIssues[0].actualBrushCode,3);
    return true;
  });
});

test('FreeNotes requires source PDF appearance for an unknown ink tool',async()=>{
  const ink=stroke([[15,20],[60,30]],[2,3],'#345678',1);
  const original=await exportFreeNotes(documentModel('Unknown source tool',[sheet([200,300],null,[ink])]));
  const files=await unzip(original.bytes);
  const [path,bytes]=[...files].find(([name])=>name.includes('/FNPages/')&&name.endsWith('.dat'));
  const page=new Wire(bytes),raw=page.all(3)[0],record=new Wire(raw);
  const object=new Wire(record.data(2)),inkRecord=new Wire(object.data(1)),style=new Wire(inkRecord.data(2));
  const encode=(wire,overrides={})=>concat([...wire.fields].flatMap(([key,values])=>
    (overrides[key]??values).map(value=>field(key,value))));
  const changedStyle=encode(style,{1:[77]});
  const changedInk=encode(inkRecord,{2:[changedStyle]});
  const changedObject=encode(object,{1:[changedInk]});
  const changedRecord=encode(record,{2:[changedObject]});
  files.set(path,encode(page,{3:page.all(3).map((entry,index)=>index===0?changedRecord:entry)}));
  const source=new File([zipStore([...files])],'Unknown source tool.freenotes');
  await assert.rejects(convert(source,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects,[{page:1,type:'FreeNotes 笔刷',sourceObjectId:record.text(1),
      reason:'未识别的 FreeNotes 笔刷工具码 77，无法确认原始外观'}]);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]).drawLine({start:{x:15,y:280},end:{x:60,y:270},thickness:3});
  const output=await convert(source,'goodnotes',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(output.report.appearancePages[0].objects[0].sourceObjectId,record.text(1));
  assert.equal(output.report.pdfBackgroundObjects,1);
  const [restored]=(await importGoodNotes(await unzip(output.bytes),'Unknown source tool')).pages;
  assert.ok(restored.paper);
  assert.equal(restored.annotations.length,0);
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
  assert.equal(page.annotations[1].highlighter,true);
  const {pdf,index}=page.paper;
  const gs=pdf.getPage(index).node.Resources().lookup(PDFName.of('ExtGState'));
  const modes=gs.entries().map(([,state])=>String(pdf.context.lookup(state).get(PDFName.of('BM'))));
  assert.deepEqual(modes,['/Multiply','undefined']);
});

test('Goodnotes to FreeNotes keeps overlapping handwriting above a PDF highlighter',async()=>{
  const pen=stroke([[20,50],[100,50]],[4,5],'#112233',1);
  const highlighter=stroke([[20,50],[100,50]],[18,18],'#ffc000',.4,true);
  const source=documentModel('Goodnotes layers',[sheet([791,900],null,[pen,highlighter])]);
  const original=await exportGoodNotes(source);
  const result=await convert(new File([original.bytes],'layers.goodnotes'),'freenotes');
  const [page]=(await importFreeNotes(await unzip(result.bytes),source.name)).pages;
  assert.equal(page.annotations.length,1);
  assert.deepEqual(page.annotations[0].points[0],pen.points[0]);
  assert.deepEqual(page.annotations[0].points.at(-1),pen.points.at(-1));
  const {pdf,index}=page.paper;
  const graphics=pdf.getPage(index).node.Resources().lookup(PDFName.of('ExtGState'));
  assert.ok(graphics.entries().some(([,state])=>String(pdf.context.lookup(state).get(PDFName.of('BM')))==='/Multiply'));
});

test('FreeNotes keeps distinct StarNote highlighter and pencil tool mappings',async()=>{
  const base=stroke([[15,20],[60,20]],[3,3],'#123456',1);
  const items=[
    {...base,sourceType:2},
    {...base,sourceType:5},
    {...base,sourceType:15,blend:true,highlighter:true,opacity:.45},
    {...base,sourceType:47,widthFactors:[.3,1]},
    {...base,sourceType:49},
  ];
  const model=documentModel('StarNote brush tools',[sheet([791,900],null,items)]);
  model.sourceFormat='starnote';
  const output=await exportFreeNotes(model);
  const files=await unzip(output.bytes);
  const layer=[...files].find(([path])=>path.includes('/FNPages/')&&path.endsWith('.dat'));
  const records=new Wire(layer[1]).all(3).map(raw=>new Wire(raw));
  assert.deepEqual(records.map(row=>row.sub(2).sub(1).sub(2).num(1)),[1,1,2,1,1]);
  assert.deepEqual(output.brushChanges.map(change=>[change.from,change.to,change.targetBrushCode]),[
    ['ballpoint','standard-ink',1],
    ['starnote-brush-5','standard-ink',1],
    ['highlighter','highlighter',2],
    ['broad-nib','standard-ink',1],
    ['starnote-brush-49','standard-ink',1],
  ]);
  const reopened=await importFreeNotes(files,model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.highlighter===true),[false,false,true,false,false]);
  assert.deepEqual(output.brushChanges.map(change=>records.find(row=>row.text(1)===change.targetObjectId)
    .sub(2).sub(1).sub(2).num(1)),[1,1,2,1,1]);
  assert.deepEqual(output.brushChanges.map(change=>change.knownMismatch),[false,true,true,true,true]);
  const marker=reopened.pages[0].annotations[2];
  assert.equal(marker.sourceHighlighter,'freenotes');
  assert.ok(marker.width>items[2].width);
});

test('StarNote to FreeNotes counts brush differences separately from ordinary pen mappings',async()=>{
  const pen=stroke([[15,20],[60,20]],[3,3],'#123456',1);
  const pencil={...pen,brush:'pencil',points:[[15,50],[60,50]]};
  const model=documentModel('Brush report',[sheet([791,900],null,[pen,pencil])]);
  const star=await exportStarNote(model);
  const output=await convert(new File([star.bytes],'Brush report.note'),'freenotes');
  assert.equal(output.report.readbackVerification.status,'passed');
  assert.equal(output.report.brushMappingObjects,2);
  assert.equal(output.report.brushMismatchObjects,1);
  assert.match(output.note,/1 个对象存在已知笔刷映射差异/);
  assert.match(english(output.pages+' 页 · '+output.note),/1 object has known brush mapping differences/);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.freeNotesToolCode),[1,3]);
});

test('FreeNotes reports native tape texture and reveal interaction differences',async()=>{
  const tape={...stroke([[20,20],[60,20]],[8,8],'#fc8d54',1),
    tapePattern:'TAPE_FILL_STYLE_BIAS',tapeRect:[20,12,60,28]};
  const source=documentModel('Tape brush report',[sheet([791,900],null,[tape])]);
  source.sourceFormat='starnote';
  const output=await exportFreeNotes(source,{nativeTape:true});
  assert.equal(output.objectEncoding[0].targetObjects.length,1);
  assert.equal(output.brushChanges.length,1);
  assert.deepEqual(output.brushChanges.map(({from,to,targetBrushCode})=>[from,to,targetBrushCode]),
    [['tape','tape',4]]);
  assert.equal(output.brushChanges[0].texturePreserved,false);
  assert.equal(output.brushChanges[0].revealInteractionPreserved,false);
  const reopened=await importFreeNotes(await unzip(output.bytes),source.name);
  assert.equal(reopened.pages[0].annotations[0].brush,'tape');
});

test('Goodnotes round trip retains native brush code on a wide constant-width stroke',async()=>{
  const ink={...stroke([[7,9],[25,16],[42,18]],[2.5,2.5,2.5],'#1655a0',1),goodnotesBrushCode:1};
  const model=documentModel('Goodnotes native brush',[sheet([200,300],null,[ink])]);
  model.sourceFormat='goodnotes';
  const first=await exportGoodNotes(model);
  const reopened=await importGoodNotes(await unzip(first.bytes),model.name);
  const second=await exportGoodNotes(reopened);
  const restored=await importGoodNotes(await unzip(second.bytes),model.name);
  const [actual]=restored.pages[0].annotations;
  assert.equal(actual.goodnotesBrushCode,1);
  assert.deepEqual(actual.points,ink.points);
  assert.deepEqual(actual.widthFactors,ink.widthFactors);
  assert.equal(actual.width,ink.width);
  assert.equal(actual.color,ink.color);
  assert.deepEqual(second.brushChanges,[]);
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

test('Goodnotes keeps independent StarNote ink editable beside an airbrush fallback',async()=>{
  const independent=stroke([[15,65],[60,65]],[.25,1.5],'#123456',1);
  const geometry={...stroke([[15,90],[60,90]],[1,1],'#007355',1),sourceType:40};
  const overlapping=stroke([[15,20],[60,20]],[1,1],'#ff0000',1);
  const airbrush={...stroke([[15,20],[60,20]],[14,14],'#222222',.65),airbrush:true};
  const model=documentModel('StarNote layers',[sheet([120,120],null,[independent,geometry,overlapping,airbrush])]);
  model.sourceFormat='starnote';
  const out=await exportGoodNotes(model);
  assert.deepEqual(out.objectEncoding.map(trace=>trace.method),['native-layer','pdf-background','pdf-background','pdf-background']);
  const [page]=(await importGoodNotes(await unzip(out.bytes),model.name)).pages;
  assert.ok(page.paper?.pdf);
  assert.equal(page.annotations.length,1);
  const [ink]=page.annotations;
  assert.deepEqual(ink.points,independent.points);
  assert.equal(ink.color,independent.color);
  assert.ok(Math.abs(ink.width*ink.widthFactors[0]-.25)<1e-6);
  assert.ok(Math.abs(ink.width*ink.widthFactors[1]-1.5)<1e-6);
});

test('Goodnotes keeps disjoint ink editable on a dense page and on the next page',async()=>{
  const pen=y=>stroke([[10,y],[30,y]],[1,1],'#123456',1);
  const spray=y=>({...pen(y),airbrush:true,opacity:.6});
  const first=Array.from({length:320},(_,i)=>pen(30+i));
  const second=pen(30);
  const model=documentModel('Dense Goodnotes fallback',[
    sheet([300,800],null,[...first,...Array.from({length:320},(_,i)=>spray(430+i))]),
    sheet([300,800],null,[second,spray(430)]),
  ]);
  model.sourceFormat='starnote';
  const result=await exportGoodNotes(model);
  const {pages}=await importGoodNotes(await unzip(result.bytes),model.name);
  assert.deepEqual(result.pdfBackgrounds.map(item=>item.flattenedObjects),[320,1]);
  for(const [index,expected] of [first,[second]].entries()) {
    assert.ok(pages[index].paper);
    assert.deepEqual(pages[index].annotations.map(item=>[item.points,item.width]),
      expected.map(item=>[item.points,item.width]));
  }
});

test('Goodnotes keeps a StarNote path editable when a PDF object only intersects its outer bounds',async()=>{
  const path=[[20,150],[20,120],[20,90],[20,60],[20,30],[50,30],[80,30],[110,30],[140,30]];
  const pen=stroke(path,path.map((_,i)=>1+i/4),'#123456',1);
  const spray={...stroke([[95,110],[135,115]],[8,8],'#edcb54',.5),airbrush:true};
  const crossing={...spray,points:[[17,88],[32,88]]};
  const model={...documentModel('StarNote path bounds',[
    sheet([180,180],null,[pen,spray]),sheet([180,180],null,[pen,crossing]),
  ]),sourceFormat:'starnote'};
  const result=await exportGoodNotes(model);
  assert.deepEqual(result.objectEncoding.map(row=>row.method),['native-layer','pdf-background','pdf-background','pdf-background']);
  const {pages}=await importGoodNotes(await unzip(result.bytes),model.name);
  assert.ok(pages.every(page=>page.paper));
  assert.equal(pages[1].annotations.length,0);
  const [ink]=pages[0].annotations;
  assert.deepEqual(ink.points,pen.points);
  assert.deepEqual(ink.widthFactors,pen.widthFactors);
});

test('Goodnotes preserves StarNote marker order and keeps translucent normal ink editable',async()=>{
  const marker=(y,blend=true)=>({...stroke([[20,y],[85,y]],[8,8],'#ffcc00',.5,blend),behindContent:true});
  const image={kind:'image',rect:[30,20,70,60],bytes:Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJB8AAAAASUVORK5CYII=','base64')};
  const ink=stroke([[20,90],[85,90]],[2,4],'#ee3377',.5);
  const airbrush={...stroke([[20,115],[85,115]],[3,3],'#223355',.6),airbrush:true};
  const covered=stroke([[25,40],[78,40]],[2,2],'#228855',1);
  const foreground={...marker(40),behindContent:false};
  const wideUnderlay={...marker(75),originalPdfInkWidths:[40,40]};
  const model=documentModel('StarNote paint order',[
    sheet([120,120],null,[image,marker(40),ink,marker(105,false),marker(72),airbrush]),
    sheet([120,120],null,[covered,foreground]),
    sheet([120,120],null,[wideUnderlay,image]),
  ]);
  model.sourceFormat='starnote';
  const result=await exportGoodNotes(model);
  assert.deepEqual(result.objectEncoding.map(row=>row.method),[
    'native-layer','pdf-background','native-layer','pdf-background','pdf-background','pdf-background',
    'pdf-background','pdf-background','pdf-background','native-layer',
  ]);
  const [page,second,third]=(await importGoodNotes(await unzip(result.bytes),model.name)).pages;
  const expected=await readPdf(await makePdf({...model,pages:[sheet([120,120],null,[marker(40),marker(105,false),marker(72),airbrush])]},[1],6/11));
  assert.ok(await samePdfPage(page.paper,expected,0));
  assert.deepEqual(page.annotations[0].bytes,new Uint8Array(image.bytes));
  const [reopenedInk]=page.annotations.slice(1);
  assert.equal(page.annotations.length,2);
  assert.deepEqual(reopenedInk.points,ink.points);
  assert.deepEqual(reopenedInk.widthFactors,ink.widthFactors);
  assert.equal(reopenedInk.opacity,.5);
  assert.equal(reopenedInk.blend,false);
  assert.equal(reopenedInk.behindContent,undefined);
  assert.equal(second.annotations.length,0);
  assert.ok(await samePdfPage(second.paper,await readPdf(await makePdf(model,[2],6/11)),0));
  assert.deepEqual(third.annotations.map(item=>item.kind),['image']);
  const underlayOnly={...model,pages:[sheet([120,120],null,[wideUnderlay])]};
  assert.ok(await samePdfPage(third.paper,await readPdf(await makePdf(underlayOnly,[1],6/11)),0));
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
  const dots={...stroke([[20,120],[39,120]],[2,2],'#123456',.5),line:'dotted',dashPattern:[0,9]};
  const page={...sheet([612,803.25],null,[pressure,dots]),paperTemplate:'notability-legacy-grid'};
  const out=await exportFreeNotes(documentModel('Dash QA',[page]));
  const model=await importFreeNotes(await unzip(out.bytes),'Dash QA');
  const ink=model.pages[0].annotations;
  assert.equal(out.flattenedObjects,0);
  const runs=ink.filter(item=>item.color===pressure.color);
  const verify=()=>verifyExportReadback(out.bytes,'freenotes','Dash QA',documentModel('Dash QA',[page]),out.objectEncoding,
    out.pdfBackgrounds,[],[],out.widthChanges,out.pdfResources,undefined,undefined,out.pathPlans);
  const {convertedPathComparison}=await verify();
  assert.equal(convertedPathComparison.matchedRecords,ink.length);
  assert.equal(convertedPathComparison.comparedColorRecords,ink.length);
  assert.equal(convertedPathComparison.comparedPoints,ink.reduce((count,item)=>count+item.points.length,0));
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
  const dot=ink.find(item=>item.color===dots.color);
  assert.equal(dot.opacity,128/255);
  const dotPlan=out.pathPlans.get(dot.targetObjectId);
  for (const [field,value] of [['color','#ff0000'],['opacity',1]]) {
    out.pathPlans.set(dot.targetObjectId,{...dotPlan,[field]:value});
    await assert.rejects(verify(),error=>error.objectIssues?.some(issue=>
      issue.page===1 && issue.targetObjectId===dot.targetObjectId && /转换笔迹颜色或透明度/.test(issue.reason)));
  }
  out.pathPlans.set(dot.targetObjectId,dotPlan);
  out.pathPlans.get(runs[0].targetObjectId).samples[2]+=1;
  await assert.rejects(verify(),error=>error.objectIssues?.some(issue=>
    issue.page===1 && issue.targetObjectId===runs[0].targetObjectId && issue.maxWidthDeltaPt>.99));
});

test('FreeNotes readback checks split shape outlines against their encoded paths',async()=>{
  const shape={kind:'shape',shapeType:'line',points:[[20,30],[100,30]],width:4,widthFactors:[.5,1],color:'#202020',
    opacity:1,line:'dashed',dashPattern:[8,4],sourceId:'dashed-outline'};
  const model=documentModel('Outline QA',[sheet([320,480],null,[shape])]);
  model.sourceFormat='note';
  const output=await exportFreeNotes(model);
  const verify=()=>verifyExportReadback(output.bytes,'freenotes',model.name,model,output.objectEncoding,
    output.pdfBackgrounds,[],[],output.widthChanges,output.pdfResources,model,undefined,output.pathPlans);
  const {convertedPathComparison}=await verify();
  assert.ok(convertedPathComparison.matchedRecords>1);
  assert.equal(convertedPathComparison.matchedRecords,output.pathPlans.size);
  const reopened=await importFreeNotes(await unzip(output.bytes),model.name);
  const runs=reopened.pages[0].annotations;
  // The source width increases from 2 to 4 pt along the original 80 pt line.
  for (const run of runs) for (const [i,[x,y]] of run.points.entries()) {
    assert.ok(Math.abs(y-30)<1e-6);
    assert.ok(Math.abs(run.width*run.widthFactors[i]-(2+(x-20)/40))<1e-6);
  }
  assert.ok(Math.abs(runs[0].points.at(-1)[0]-28)<1e-6);
  assert.ok(Math.abs(runs[1].points[0][0]-32)<1e-6);
  const [id,{samples}]=output.pathPlans.entries().next().value;
  samples[2]+=1;
  await assert.rejects(verify(),error=>{
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.sourceObjectId,'dashed-outline');
    assert.equal(issue.targetObjectId,id);
    assert.match(issue.reason,/转换笔迹采样数、位置或线宽/);
    return true;
  });
});

test('StarNote patterned tape readback checks each target stroke locally',async()=>{
  const tape={...stroke([[30,30],[40,40],[30,60]],[8,8,8],'#90dedd',.8),
    tapePattern:'TAPE_FILL_STYLE_BIAS',sourceId:'patterned-tape'};
  const model=documentModel('Tape QA',[sheet([320,480],null,[]),sheet([320,480],null,[tape])]);
  model.sourceFormat='starnote';
  for (const [target,exportNote] of [['goodnotes',exportGoodNotes],['freenotes',exportFreeNotes]]) {
    const output=await exportNote(model);
    const verify=()=>verifyExportReadback(output.bytes,target,model.name,model,output.objectEncoding,
      output.pdfBackgrounds,[],[],output.widthChanges??[],output.pdfResources,model,undefined,output.pathPlans);
    const {convertedPathComparison,strokeComparison}=await verify();
    const {matchedRecords,comparedColorRecords}=convertedPathComparison;
    assert.ok(matchedRecords>1,target);
    assert.equal(matchedRecords,output.objectEncoding[0].targetObjects.length,target);
    assert.equal(comparedColorRecords,matchedRecords,target);
    if (target==='freenotes') {
      const restored=await importFreeNotes(await unzip(output.bytes),model.name);
      assert.equal(output.nativeStrokes,matchedRecords);
      assert.equal(output.nativeStrokes,restored.pages[1].annotations.length);
    }
    const mark=strokeComparison.attributeDifferences.find(change=>change.property==='color');
    assert.ok(mark,target);
    assert.equal(mark.after,mark.planned,target);
    const plan=output.pathPlans.get(mark.targetObjectId);
    plan.color='#000000';
    await assert.rejects(verify(),error=>{
      const [issue]=error.objectIssues;
      assert.equal(issue.page,2,target);
      assert.equal(issue.sourceObjectId,'patterned-tape',target);
      assert.equal(issue.targetObjectId,mark.targetObjectId,target);
      assert.equal(issue.actualColor,mark.after,target);
      assert.match(issue.reason,/颜色或透明度/);
      return true;
    });
    plan.color=mark.after;
    plan.samples[2]+=1;
    await assert.rejects(verify(),error=>{
      const [issue]=error.objectIssues;
      assert.equal(issue.targetObjectId,mark.targetObjectId,target);
      assert.match(issue.reason,/位置或线宽/);
      return true;
    });
  }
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

function layeredPdf(pdf, baseState, label) {
  const page=pdf.addPage([200,300]), {context}=pdf;
  page.drawRectangle({x:10,y:10,width:50,height:50});
  const hidden=context.register(context.obj({Type:'OCG',Name:PDFString.of(label)}));
  const visible=context.register(context.obj({Type:'OCG',Name:PDFString.of(label+' visible')}));
  pdf.catalog.set(PDFName.of('OCProperties'),context.obj({OCGs:[hidden,visible],D:{
    BaseState:baseState,...(baseState==='OFF' ? {ON:[visible]} : {OFF:[hidden]}),
  }}));
  page.node.Resources().set(PDFName.of('Properties'),context.obj({Hidden:hidden,Visible:visible}));
  page.node.addContentStream(context.register(context.stream(
    '/OC /Hidden BDC 1 0 0 rg 90 90 80 80 re f EMC /OC /Visible BDC 0 1 0 rg 70 70 10 10 re f EMC')));
}

function checkPdfLayers(pdf, expectedPages, expectedGroups) {
  const properties=pdf.catalog.lookup(PDFName.of('OCProperties'));
  const groups=properties.lookup(PDFName.of('OCGs')).asArray();
  const config=properties.lookup(PDFName.of('D'));
  const off=config.lookup(PDFName.of('OFF')).asArray();
  assert.equal(groups.length,expectedGroups);
  assert.equal(pdf.getPageCount(),expectedPages);
  for (const page of pdf.getPages()) {
    const resources=page.node.Resources().lookup(PDFName.of('Properties'));
    for (const [name,hidden] of [['Hidden',true],['Visible',false]]) {
      const ref=resources.get(PDFName.of(name));
      assert.ok(groups.includes(ref));
      assert.equal(off.includes(ref),hidden);
    }
  }
}

test('PDF layers retain default visibility through Goodnotes export and PDF re-export',async()=>{
  const pdf=await PDFDocument.create();
  layeredPdf(pdf,'ON','Source hidden layer');
  const file=await convert(new File([await pdf.save()],'layers.pdf'),'goodnotes');
  const restored=await importGoodNotes(await unzip(file.bytes),'layers');
  checkPdfLayers(restored.pages[0].paper.pdf,1,2);
  const output=await convert(new File([file.bytes],'layers.goodnotes'),'pdf');
  checkPdfLayers(await readPdf(output.bytes),1,2);
});

test('rebuilt PDF retains distinct layer visibility across source PDFs and repeated pages',async()=>{
  const sources=await Promise.all(['ON','OFF'].map(async(state)=>{
    const pdf=await PDFDocument.create();
    layeredPdf(pdf,state,'Same name in both source files');
    return readPdf(await pdf.save());
  }));
  const model=documentModel('Layered paper',sources.map(pdf=>sheet([200,300],{pdf,index:0})));
  const output=await readPdf(await makePdf(model,[2,1,2]));
  checkPdfLayers(output,3,4);
  const layer=page=>page.node.Resources().lookup(PDFName.of('Properties')).get(PDFName.of('Hidden'));
  const [first,second,repeat]=output.getPages();
  assert.equal(layer(first),layer(repeat));
  assert.notEqual(layer(first),layer(second));
});

test('Goodnotes round trip reuses a compatible native PDF template with editable ink',async()=>{
  const pdf=await PDFDocument.create();
  pdf.addPage([180,240]).drawText('Paper content',{x:20,y:50});
  const pen=stroke([[10,20],[40,30]],[2,2],'#123456',1);
  const first=await exportGoodNotes(documentModel('Native paper',[
    sheet([330,440],{pdf,index:0},[pen]),
  ]));
  const input=new File([first.bytes],'native-paper.goodnotes');
  const before=await importGoodNotes(await unzip(input),'Native paper');
  const result=await exportGoodNotes(before);
  const after=await importGoodNotes(await unzip(result.bytes),'Native paper');
  assert.equal(result.pdfBackgrounds[0].method,'original-bytes');
  assert.deepEqual(after.pages[0].paper.originalBytes,before.pages[0].paper.originalBytes);
  assert.deepEqual(after.pages[0].size,before.pages[0].size);
  assert.deepEqual(after.pages[0].annotations[0].points,before.pages[0].annotations[0].points);
});

test('Goodnotes keeps PDF-backed images and background overlays in its paper attachment',async()=>{
  const paper=await PDFDocument.create();
  paper.addPage([180,240]).drawText('Paper content',{x:20,y:50});
  const paperBytes=await paper.save();
  const vector=await PDFDocument.create();
  vector.addPage([52,63]).drawRectangle({x:3,y:9,width:18,height:23,color:rgb(.1,.4,.7)});
  const image={kind:'image',rect:[20,20,123,128],bytes:await vector.save(),rotation:15};
  const pen=stroke([[210,270],[230,300]],[1,2],'#123456',1);
  const page=sheet([330,440],{pdf:await readPdf(paperBytes),index:0,originalBytes:paperBytes},[pen]);
  page.backgroundImages=[image];
  const model=documentModel('Vector appearance',[page,sheet([330,440],null,[image,pen])]);
  const result=await exportGoodNotes(model);
  assert.deepEqual(result.pdfBackgrounds.map(item=>[item.page,item.method,item.flattenedObjects]),[[1,'rebuilt',0],[2,'rebuilt',1]]);
  assert.match(result.objectEncoding.find(row=>row.modelKind==='image').reason,/矢量图片/);
  const reopened=await importGoodNotes(await unzip(result.bytes),model.name);
  for (const [i,p] of reopened.pages.entries()) {
    const expected=await readPdf(await makePdf({...model,pages:model.pages.map(row=>({...row,annotations:row.annotations.filter(item=>item.kind==='image')}))},[i+1],6/11));
    assert.ok(await samePdfPage(p.paper,expected,0));
    assert.deepEqual(p.annotations.map(item=>item.points),[pen.points]);
  }
});

test('Goodnotes scales PDF highlight and ink geometry in the exported paper attachment',async()=>{
  const pdf=await PDFDocument.create(), context=pdf.context;
  const page=pdf.addPage([330,440]);
  page.drawText('Original page',{x:44,y:330});
  const highlight={Type:'Annot',Subtype:'Highlight',Rect:[44,319,110,341],
    QuadPoints:[44,341,110,341,44,319,110,319],C:[1,1,0]};
  const sharedPath=context.register(context.obj([33,33,55,110]));
  const ink={Type:'Annot',Subtype:'Ink',Rect:[22,22,121,121],
    InkList:[sharedPath,[66,110,110,33]],BS:{W:11},C:[1,0,0]};
  const secondInk={...ink,InkList:[sharedPath],C:[0,0,1]};
  const line={Type:'Annot',Subtype:'Line',Rect:[22,22,121,121],L:[33,55,110,55],
    LL:-22,LLE:11,LLO:5.5,Cap:true,CO:[11,-5.5]};
  page.node.set(PDFName.of('Annots'),context.obj([highlight,ink,secondInk,line].map(mark=>context.register(context.obj(mark)))));
  const sourceBytes=await pdf.save();
  const result=await convert(new File([sourceBytes],'markup.pdf'),'goodnotes');
  const {pages}=await importGoodNotes(await unzip(result.bytes),'markup');
  const paper=pages[0].paper.pdf.getPage(0);
  const values=array=>array.asArray().map(value=>Math.round(value.asNumber()*1e8)/1e8);
  assert.ok(pageSize(paper).every((size,axis)=>Math.abs(size-[180,240][axis])<1e-8));
  const marks=paper.node.Annots();
  assert.equal(marks.size(),4);
  assert.deepEqual(values(marks.lookup(0).lookup(PDFName.of('QuadPoints'))),[24,186,60,186,24,174,60,174]);
  const savedInk=marks.lookup(1);
  assert.deepEqual(savedInk.lookup(PDFName.of('InkList')).asArray().map(values),[[18,18,30,60],[36,60,60,18]]);
  assert.deepEqual(values(marks.lookup(2).lookup(PDFName.of('InkList')).lookup(0)),[18,18,30,60]);
  const original=await readPdf(sourceBytes);
  const originalMarks=original.getPage(0).node.Annots();
  assert.deepEqual(values(originalMarks.lookup(1).lookup(PDFName.of('InkList')).lookup(0)),[33,33,55,110]);
  assert.equal(savedInk.lookup(PDFName.of('BS')).lookup(PDFName.of('W')).asNumber(),6);
  const savedLine=marks.lookup(3);
  assert.deepEqual(values(savedLine.lookup(PDFName.of('L'))),[18,30,60,30]);
  assert.deepEqual(['LL','LLE','LLO'].map(key=>savedLine.lookup(PDFName.of(key)).asNumber()),[-12,6,3]);
  assert.deepEqual(values(savedLine.lookup(PDFName.of('CO'))),[6,-3]);
});

test('Notability round trip retains native dash records at their output curve indices',async()=>{
  const pen=stroke([[20,30],[80,30]],[2,3],'#336699',1);
  const marker={...stroke([[20,60],[80,62]],[5,7],'#ffcc00',.42,true),
    line:'dashed',notabilityBlendedCurve:true,notabilityDashPattern:1};
  const dotted={...pen,points:[[20,90],[80,90]],line:'dotted',notabilityDashPattern:2};
  const custom={...dotted,points:[[20,125],[80,125]],dashPattern:[2,7]};
  const input=documentModel('Native dash styles',[sheet([200,200],null,[pen,marker,dotted,custom])]);
  input.sourceFormat='note';
  const output=await exportNotability(input);
  const reopened=await importNotability(await unzip(output.bytes),input.name);
  assert.deepEqual(reopened.pages[0].annotations.map(ink=>[ink.line,ink.notabilityDashPattern,ink.notabilityCurveStyle]),
    [['solid',undefined,3],['dashed',1,4],['dotted',2,3]]);
  assert.equal(output.objectEncoding[3].method,'pdf-background');
  const verification=await verifyExportReadback(output.bytes,'note',input.name,input,output.objectEncoding,output.pdfBackgrounds);
  assert.equal(verification.status,'passed');
  assert.equal(verification.strokeComparison.comparedRecords,3);
  assert.equal(verification.strokeComparison.uncomparedRecords,0);
  assert.ok(verification.strokeComparison.maxPositionDeltaPt<0.001);
  assert.ok(verification.strokeComparison.maxWidthDeltaPt<0.001);
});

test('unrecognized Notability dash records require source appearance and keep other pages editable',async()=>{
  const pen=stroke([[30,40],[130,80]],[2,4],'#356aab',1);
  const dashed={...pen,line:'dashed',notabilityDashPattern:1};
  const model=documentModel('Dash appearance',[sheet([300,400],null,[dashed]),sheet([300,360],null,[pen])]);
  model.sourceFormat='note';
  const files=await unzip((await exportNotability(model)).bytes);
  const path='Dash appearance/Session.plist';
  const archive=readPlist(files.get(path));
  const ink=archive.$objects.find(item=>item?.dashStyles instanceof UID);
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([300,400]);
  page.drawLine({start:{x:30,y:360},end:{x:130,y:320},thickness:2,dashArray:[7,3]});
  pdf.addPage([300,360]).drawLine({start:{x:30,y:320},end:{x:130,y:280},thickness:2});
  const appearancePdf=new Blob([await pdf.save()]);
  for (const record of [{pattern:99},{pattern:1,spacing:7},null]) {
    archive.$objects[ink.dashStyles.index]=record ? writePlist({objectPatterns:{0:record}}) : Uint8Array.of(255,1,2);
    files.set(path,writePlist(archive));
    const file=new File([zipStore([...files])],'dash-appearance.note');
    const imported=await importNotability(files,'Dash appearance');
    await assert.rejects(exportNotability(imported),error=>
      error.objectIssue?.page===1 && error.objectIssue?.type==='Notability 笔迹虚线样式' &&
      error.objectIssue?.sourceObjectId===imported.pages[0].annotations[0].sourceId);
    const affectedPages=record ? [1] : [1,2];
    for (const target of [...targets('note'),'note']) {
      await assert.rejects(convert(file,target,{roundTrip:target==='note'}),error=>
        error.report.failureObjects.some(issue=>issue.page===1 && issue.type==='Notability 笔迹虚线样式'),target);
      const output=await convert(file,target,{appearancePdf,roundTrip:target==='note'});
      assert.equal(output.report.readbackVerification.status,'passed',target);
      assert.deepEqual(output.report.appearancePages.map(entry=>entry.page),affectedPages,target);
    }
    const goodnotes=await convert(file,'goodnotes',{appearancePdf});
    const {pages}=await importGoodNotes(await unzip(goodnotes.bytes),'Dash appearance');
    assert.deepEqual(pages.map(item=>item.size),[[300,400],[300,360]]);
    assert.deepEqual(pages.map(item=>item.annotations.length),record ? [0,1] : [0,0]);
    assert.match(backgroundText(pages[0].paper.pdf,pages[0].paper.index),/\[7 3\] 0 d/);
    if (record) assert.equal(pages[1].annotations[0].color,pen.color);
  }
});

test('FreeNotes companion restores only independently removable solid geometry to Notability',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const size=[300,400];
  const caption={kind:'text',text:'Keep this text',fontKey:'Unknown FreeNotes font',fontSize:14,rect:[20,20,160,48]};
  const lines=[70,110,150,166].map(y=>({...stroke([[30,y],[130,y]],[2.5,2.5],'#000000',1),
    freeNotesStraightGeometry:true}));
  const pairs=[190,230].map(y=>({...lines[0],points:[[30,y],[130,y]],parallelSpacing:4}));
  // Put enough independent lines on this page to require multiple trials.
  const extra=Array.from({length:15},(_,i)=>260+i*8).map(y=>({...lines[0],points:[[30,y],[130,y]]}));
  const source=await exportFreeNotes({...documentModel('Separate PDF ink',[sheet(size,null,[caption,...lines,...pairs,...extra])]),sourceFormat:'freenotes'});
  const input=new File([source.bytes],'Separate PDF ink.freenotes');
  const pdf=await PDFDocument.create(), page=pdf.addPage(size);
  page.drawText(caption.text,{x:20,y:365,size:14});
  // Each capsule is a single fill. The second is duplicated and a later
  // opaque mark hides the middle of the third.
  const capsule=y=>{
    const top=y+.5,bottom=y-.5;
    return '30 '+top+' m 80 '+top+' l 130 '+top+' l 130.276 '+top+' 130.5 '+(y+.276)+' 130.5 '+y+
      ' c 130.5 '+(y-.276)+' 130.276 '+bottom+' 130 '+bottom+' c 80 '+bottom+' l 30 '+bottom+
      ' l 29.724 '+bottom+' 29.5 '+(y-.276)+' 29.5 '+y+' c 29.5 '+(y+.276)+' 29.724 '+top+' 30 '+top+' c h f';
  };
  const context=pdf.context;
  // Each pair shares a fill operator. Mask 4% of just one strand of the
  // second pair, which would pass a check averaged over both strands.
  const pair=y=>capsule(y-2).slice(0,-1)+capsule(y+2);
  const form=context.register(context.flateStream('0 g '+[330,290,290,250,234].map(capsule).join('\n')+
    '\n'+pair(210)+'\n'+pair(170)+'\n'+extra.map(item=>capsule(size[1]-item.points[0][1])).join('\n')+'\n1 g 60 171 4 2 re f '+
    '\n1 g 60 247 45 6 re f 60 26 45 4 re f 80 233 1 2 re f',{Type:'XObject',Subtype:'Form',BBox:[0,0,...size],Resources:{}}));
  const xObjectName=page.node.newXObject('Artwork',form);
  const contents=context.register(context.flateStream('q '+xObjectName+' Do Q'));
  page.node.addContentStream(contents);
  const reference=await pdf.save();
  const {bytes,report,note}=await convert(input,'note',{appearancePdf:new Blob([reference])});
  const back=await importNotability(await unzip(bytes),'Separate PDF ink');
  assert.equal(back.pages.length,1);
  assert.deepEqual(back.pages[0].size,size);
  const [ink,rail1,rail2,...extraInk]=back.pages[0].annotations;
  const rails=[rail1,rail2];
  assert.equal(extraInk.length,extra.length-1);
  for (const [index,item] of extraInk.entries()) {
    assert.ok(Math.abs(item.points[0][1]-extra[index].points[0][1])<.001);
    assert.ok(Math.abs(item.width-1)<1e-6);
  }
  for (const [index,rail] of rails.entries()) {
    assert.ok(Math.abs(rail.points[0][1]-(188+4*index))<.001);
    assert.ok(Math.abs(rail.freeNotesCompanionSourceWidth-2.5)<1e-6);
    assert.ok(Math.abs(rail.width-1)<1e-6);
  }
  assert.ok(Math.abs(ink.width-1)<1e-6);
  assert.ok(Math.abs(ink.freeNotesCompanionSourceWidth-2.5)<1e-6);
  assert.ok(Math.abs(ink.points[0][1]-70)<1e-5);
  const [restored]=report.appearancePages[0].restoredInk;
  assert.equal(restored.geometry,'line');
  assert.equal(restored.appVerification,'not-tested');
  assert.equal(restored.inkCorePixelsWithoutVisibleRemoval,0);
  const doubleLine=report.appearancePages[0].restoredInk[1];
  assert.equal(doubleLine.splitNativeObjects,2);
  assert.equal(doubleLine.strands.length,2);
  assert.equal(report.widthChanges.filter(change=>change.object===doubleLine.modelObject).length,2);
  const crossing=report.objectEncoding.find(item=>item.modelObject===5);
  assert.equal(crossing.method,'pdf-background');
  assert.equal(crossing.pdfRetentionReason,'foreground-overlap');
  assert.match(note,/个笔迹对象因前景遮挡保留在 PDF 底图/);
  assert.equal(report.pdfBackgroundObjects,6);
  assert.equal(report.approximateObjects,1+extra.length);
  assert.equal(report.widthChanges[0].object,restored.modelObject);
  assert.equal(report.widthChanges[0].sourceObjectId,restored.sourceObjectId);
  assert.ok(Math.abs(report.widthChanges[0].before[0]-2.5)<1e-6);
  assert.ok(Math.abs(report.widthChanges[0].after[0]-1)<1e-6);
  assert.equal(report.readbackVerification.matchedStrokeRecords,2+extra.length);
  assert.equal(report.readbackVerification.convertedPathComparison.matchedRecords,2);
  assert.equal(report.objectTraceCoverage.status,'complete');
  assert.equal(report.objectEncoding.find(item=>item.modelObject===restored.modelObject).visualComparison,
    'companion-pdf-render-compared');
});

test('FreeNotes companion restores a visible sub-point dot but leaves an obscured dot in the PDF',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const size=[300,400];
  const label={kind:'text',text:'Original caption',fontKey:'Unknown FreeNotes font',fontSize:14,rect:[20,20,160,48]};
  const dot=x=>stroke([[x,100]],[2.3],'#fb3145',1);
  const paleDot={...dot(120),color:'#eeeeee'};
  const model=documentModel('Companion dots',[sheet(size,null,[label,dot(40),dot(80),paleDot])]);
  const input=new File([(await exportFreeNotes(model)).bytes],'Companion dots.freenotes');
  const pdf=await PDFDocument.create(),page=pdf.addPage(size);
  page.drawText(label.text,{x:20,y:365,size:14});
  page.drawCircle({x:40,y:300,size:.3,color:rgb(251/255,49/255,69/255)});
  page.drawCircle({x:80,y:300,size:.3,color:rgb(251/255,49/255,69/255)});
  page.drawRectangle({x:79,y:299,width:2,height:2,color:rgb(1,1,1)});
  page.drawCircle({x:120,y:300,size:.3,color:rgb(238/255,238/255,238/255)});
  const {bytes,report,note}=await convert(input,'note',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.objectTraceCoverage.status,'complete');
  const [{restoredInk,flattenedObjects}]=report.appearancePages;
  assert.equal(flattenedObjects,3);
  assert.equal(restoredInk.length,1);
  assert.equal(restoredInk[0].geometry,'dot');
  assert.equal(restoredInk[0].renderScale,24);
  assert.equal(report.objectEncoding.find(trace=>trace.modelObject===4).pdfRetentionReason,'render-mismatch');
  assert.match(note,/1 个笔迹对象因前景遮挡/);
  const [pageBack]=(await importNotability(await unzip(bytes),model.name)).pages;
  assert.equal(pageBack.annotations.length,1);
  const [ink]=pageBack.annotations;
  assert.equal(ink.color,'#fb3145');
  assert.ok(Math.hypot(ink.points[0][0]-40,ink.points[0][1]-100)<.001);
  assert.ok(Math.abs(ink.width-.6)<.001);
  assert.ok(Math.abs(ink.freeNotesCompanionSourceWidth-2.3)<.001);
  assert.ok(pageBack.paper);
});

test('FreeNotes companion restores a short freehand stroke with its pressure profile',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const size=[300,400];
  const caption={kind:'text',text:'Original caption',fontKey:'Unknown FreeNotes font',fontSize:14,rect:[20,20,160,48]};
  const pen=stroke([[30,100],[80,100],[130,100]],[2,3,2],'#000000',1);
  const model=documentModel('Companion pressure',[sheet(size,null,[caption,pen])]);
  const input=new File([(await exportFreeNotes(model)).bytes],'Companion pressure.freenotes');
  const pdf=await PDFDocument.create(),page=pdf.addPage(size);
  page.drawText(caption.text,{x:20,y:365,size:14});
  const outline='0 g 30 300.4 m 80 300.6 l 130 300.4 l '+
    '130.221 300.4 130.4 300.221 130.4 300 c 130.4 299.779 130.221 299.6 130 299.6 c '+
    '80 299.4 l 30 299.6 l 29.779 299.6 29.6 299.779 29.6 300 c '+
    '29.6 300.221 29.779 300.4 30 300.4 c h f';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(outline)));
  const {bytes,report}=await convert(input,'note',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.appearancePages[0].restoredInk?.[0]?.geometry,'freehand');
  assert.equal(report.fontVerification.companionPdfTextObjects,1);
  const [back]=(await importNotability(await unzip(bytes),model.name)).pages;
  assert.equal(back.annotations.length,1);
  const [ink]=back.annotations;
  assert.ok(Math.abs(ink.width-1.2)<.025);
  assert.ok(Math.abs(ink.widthFactors[0]-2/3)<1e-6);
  assert.ok(Math.abs(ink.widthFactors.at(-1)-2/3)<1e-6);
  assert.ok(ink.widthFactors.includes(1));
});

test('FreeNotes parallel geometry survives resave with its original spacing',async()=>{
  const line={...stroke([[30,70],[130,70]],[2.5,2.5],'#000000',1),freeNotesStraightGeometry:true,parallelSpacing:3};
  const source=await exportFreeNotes({...documentModel('Parallel',[sheet([300,400],null,[line])]),sourceFormat:'freenotes'});
  const back=await importFreeNotes(await unzip(source.bytes),'Parallel');
  const [saved]=back.pages[0].annotations;
  assert.ok(saved.freeNotesStraightGeometry);
  assert.ok(Math.abs(saved.parallelSpacing-3)<1e-6);
  assert.ok(Math.abs(saved.width-2.5)<1e-6);
});

test('Notability keeps disjoint StarNote underlays in order and protects foreground strokes',async()=>{
  const marker=y=>({...stroke([[10,y],[90,y]],[6,8],'#ffe60f',128/255,true),
    behindContent:true,highlighter:true,sourceType:15});
  const snapped={...marker(42),starGeometry:'line',sourceType:40,blend:false,highlighter:undefined};
  const pen=stroke([[30,64],[30,85]],[2,2],'#101010',1);
  const model=documentModel('Marker order',[sheet([120,100],null,[pen,marker(40),snapped,marker(75)])]);
  model.sourceFormat='starnote';
  const out=await exportNotability(model);
  assert.deepEqual(out.objectEncoding.map(row=>[row.modelObject,row.method]),[
    [2,'native-layer'],[3,'native-layer'],[4,'pdf-background'],[1,'native-layer'],
  ]);
  assert.equal(out.approximateObjects,2);
  const back=await importNotability(await unzip(out.bytes),model.name);
  const items=back.pages[0].annotations;
  assert.deepEqual(items.map(item=>item.notabilityCurveStyle),[4,4,3]);
  assert.deepEqual(items.map(item=>Math.round(item.points[0][1])),[40,42,64]);
  for (const ink of items.slice(0,2)) {
    assert.equal(ink.color,'#ffe60f');
    assert.equal(ink.opacity,128/255);
    assert.ok(Math.abs(ink.width-8)<.001);
    assert.deepEqual(ink.widthFactors,[.75,1]);
  }
});

test('FreeNotes promotes only isolated StarNote markers and preserves the sampled cap',async()=>{
  const marker=y=>({...stroke([[10,y],[45,y],[90,y]],[2,8,2],'#ffe60f',128/255,true),
    behindContent:true,highlighter:true,sourceType:15});
  const snapped={...marker(43),starGeometry:'line',sourceType:40,blend:false,highlighter:undefined};
  const pen=stroke([[30,64],[30,85]],[2,2],'#101010',1);
  const model=documentModel('Marker order',[sheet([791,900],null,[pen,marker(40),snapped,marker(75)])]);
  model.sourceFormat='starnote';
  const out=await exportFreeNotes(model);
  assert.deepEqual(out.objectEncoding.map(row=>[row.modelObject,row.method]),[
    [2,'native-layer'],[3,'native-layer'],[4,'pdf-background'],[1,'native-layer'],
  ]);
  assert.equal(out.approximateObjects,2);
  assert.ok(out.warnings.some(message=>message.includes('移动后可能覆盖正文')));
  const back=await importFreeNotes(await unzip(out.bytes),model.name);
  const items=back.pages[0].annotations;
  assert.deepEqual(items.map(item=>item.points[0][1]),[40,43,64]);
  for (const ink of items.slice(0,2)) {
    assert.equal(ink.sourceHighlighter,'freenotes');
    assert.equal(ink.color,'#ffe60f');
    assert.equal(ink.opacity,128/255);
    assert.deepEqual(ink.widthFactors.map(f=>ink.width*f),[3,6,3]);
    const [paint]=displayPaths(ink);
    assert.deepEqual(paint.widthFactors.map(f=>paint.width*f),[2,8,2]);
  }
  back.sourceFormat='freenotes';
  const again=await importFreeNotes(await unzip((await exportFreeNotes(back)).bytes),model.name);
  assert.equal(displayPaths(again.pages[0].annotations[0])[0].width,8);
  const files=await unzip(out.bytes);
  const key=[...files.keys()].find(path=>path.endsWith('/pdf-ink-widths.v1.json'));
  const metadata=JSON.parse(new TextDecoder().decode(files.get(key)));
  metadata[items[0].targetObjectId].record++;
  files.set(key,new TextEncoder().encode(JSON.stringify(metadata)));
  const edited=await importFreeNotes(files,model.name);
  assert.equal(edited.pages[0].annotations[0].starMarkerScale,undefined);
  assert.equal(displayPaths(edited.pages[0].annotations[1])[0].width,8);
});

test('FreeNotes preserves the StarNote caption appearance when native padding reaches another label',async()=>{
  const label=(text,rect,align='left')=>({kind:'text',text,rect,align,fontKey:'Helvetica',fontSize:17,sourceType:16});
  const caption=label('Heading',[35,40,112,61]);
  const neighbor=label('Label',[113,40,168,65],'center');
  const isolated=label('Independent',[35,140,132,165]);
  const model={...documentModel('StarNote adjacent labels',[
    sheet([300,400],null,[caption,neighbor,isolated]),
  ]),sourceFormat:'starnote'};
  const result=await exportFreeNotes(model);
  const [fallback,...native]=result.objectEncoding;
  assert.equal(fallback.method,'pdf-background');
  assert.match(fallback.reason,/侵入相邻文字/);
  assert.deepEqual(native.map(row=>row.method),['native-layer','native-layer']);
  const [page]=(await importFreeNotes(await unzip(result.bytes),model.name)).pages;
  assert.deepEqual(page.annotations.map(row=>row.text),['Label','Independent']);
  const paper=await readPdf(await makePdf({...model,pages:[sheet([300,400],null,[caption])]}));
  assert.ok(await samePdfPage(page.paper,paper,0));
});

test('FreeNotes checks single full-page text against the companion baseline and rejects swaps',async()=>{
  const size=[791,900];
  const labels=['Northern lighthouse','Mountain observatory'];
  const source=await exportFreeNotes(documentModel('Pages',labels.map(text=>sheet(size,null,[
    {kind:'text',text,fontKey:'Helvetica',fontSize:12,lineHeight:18,rect:[5,0,786,900]},
  ]))));
  const files=await unzip(source.bytes);
  const manifest=[...files.keys()].find(name=>name.endsWith('/document.dat'));
  const root=manifest.slice(0,-'document.dat'.length);
  const entries=new Wire(files.get(manifest)).sub(4).all(1).map((raw,index)=>{
    const entry=new Wire(raw), path=root+'FNPages/'+entry.text(6)+'.dat';
    const layer=new Wire(files.get(path)), id='full-'+index;
    files.set(root+'FNPagesFullScreenText/'+id+'.dat',concat([
      field(1,id),field(2,entry.data(1)),field(3,layer.data(4)),
    ]));
    files.set(path,concat([field(1,layer.data(1)),field(2,layer.data(2))]));
    return field(1,concat([raw,field(9,id)]));
  });
  files.set(manifest,field(4,concat(entries)));
  const input=new File([zipStore([...files])],'full.freenotes');
  async function run(order,dy=0) {
    const pdf=await PDFDocument.create();
    for (const index of order) pdf.addPage(size).drawText(labels[index],{x:8,y:883+dy,size:12});
    return convert(input,'note',{appearancePdf:new Blob([await pdf.save()])});
  }
  const {report}=await run([0,1]);
  assert.equal(report.readbackVerification.status,'passed');
  assert.deepEqual(report.companionPdfVerification.uncheckedPageOrder,[]);
  assert.deepEqual(report.companionPdfVerification.pageOrderEvidence.map(row=>row.method),
    Array(2).fill('unique-full-page-text-and-baseline'));
  await assert.rejects(run([1,0]),error=>error.objectIssue?.page===1 &&
    error.objectIssue.matchedSourcePage===2 && error.objectIssue.matchedTextObjects===1);
  assert.deepEqual((await run([0,1],-100)).report.companionPdfVerification.uncheckedPageOrder,[1,2]);
});

test('FreeNotes closed highlighter paths identify a swapped PDF without matching opaque fills or repeated passes',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('Canvas unavailable');
  const size=[320,450];
  const marker=(y,opacity=.5)=>({...stroke([[20,y],[100,y],[100,y+40],[20,y+40],[20,y]],
    [8,8,8,8,8],'#ffcf2f',opacity),highlighter:true});
  const model=(rows,alpha)=>documentModel('Closed highlights',[
    sheet(size,null,rows.map(y=>marker(y,alpha))),sheet(size,null,[marker(350)]),
  ]);
  const rows=[40,130,220];
  const run=async (order,alpha=.5,positions=rows)=>{
    const {bytes}=await exportFreeNotes(model(positions));
    const appearancePdf=new Blob([await makePdf(model(rows,alpha),order)]);
    return convert(new File([bytes],'marker.freenotes'),'note',{appearancePdf,preserveAllPdfPages:true});
  };
  const good=await run([1,2]);
  assert.deepEqual(good.report.companionPdfVerification.uncheckedPageOrder,[2]);
  assert.equal(good.report.appearancePages[0].matchedInkObjects,3);
  await assert.rejects(run([2,1]),error=>error.objectIssue?.page===2 &&
    error.objectIssue.matchedSourcePage===1 && error.objectIssue.matchedInkObjects===3);
  for (const result of [await run([1,2],1),await run([1,2],.5,[40,40,40])]) {
    assert.deepEqual(result.report.companionPdfVerification.uncheckedPageOrder,[1,2]);
  }
});

test('PDF renders identical text after a native editor coalesces equivalent runs',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('Canvas unavailable');
  const item={kind:'text',text:'AV中文😀\nNext',fontKey:'HelveticaNeue',fontSize:17.5,
    rect:[10,10,190,80],color:'#1647a0',opacity:.55,underline:true};
  const raster=async text=>{
    const pdf=await readPdf(await makePdf(documentModel('Text layout',[sheet([200,100],null,[text])])));
    const resources=pdf.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
    const image=resources.lookup(resources.keys()[0]);
    return [image.contents,image.dict.lookup(PDFName.of('SMask')).contents];
  };
  const rich=await raster({...item,runs:[{start:0,end:1,fontSize:17.5},{start:1,end:5,fontSize:17.5}]});
  assert.deepEqual(await raster(item),rich);
});

test('PDF outlines retain restored widths below the usual coordinate rounding',async()=>{
  const ink={...stroke([[20,90],[40,90]],[2,2],'#202020',1),originalPdfInkWidths:[.0002,.0004]};
  const pdf=await readPdf(await makePdf(documentModel('Fine outlines',[sheet([320,480],null,[ink])])));
  const paint=pdf.getPage(0).node.Contents().asArray().map(ref=>
    new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join(' ');
  assert.match(paint,/20 390\.0001 m\s+20 389\.9999 l\s+40 389\.9998 l\s+40 390\.0002 l/);
  assert.match(paint,/20\.0001 390 m/);
  assert.match(paint,/40\.0002 390 m/);
});

test('StarNote table hairlines keep their outline when Notability shapes are exported to PDF',async()=>{
  const lines=[[[10.3,30.7],[111.3,30.7]],[[35.2,12.4],[35.2,92.4]]].map(points=>
    ({...stroke(points,[.335,.335],'#101010',1),sourceType:406657105}));
  const model={...documentModel('Table hairlines',[sheet([200,240],null,lines)]),sourceFormat:'starnote'};
  const out=await exportNotability(model);
  const back=await importNotability(await unzip(out.bytes),model.name);
  assert.equal(out.nativeShapes,2);
  const items=back.pages[0].annotations;
  assert.equal(items.length,2);
  for (const [i,item] of items.entries()) {
    assert.equal(item.shapeType,'line');
    assert.ok(Math.abs(item.width-.335)<1e-7);
    assert.ok(item.points.flat().every((v,k)=>Math.abs(v-lines[i].points.flat()[k])<1e-7));
  }
  const commands=async annotations=>{
    const doc=await readPdf(await makePdf(documentModel('Outlines',[sheet([200,240],null,annotations)])));
    return doc.getPage(0).node.Contents().asArray().map(ref=>
      Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString()).join('');
  };
  const expected=await commands(lines);
  assert.match(expected,/ c\n/);
  assert.equal(await commands(items),expected);
  assert.match(await commands([{...items[0],line:'dashed'}]),/ d\n/);
});

test('Notability grouped shapes retain their order and empty children cannot disappear silently',async()=>{
  const files=await unzip((await exportNotability(documentModel('Groups',[sheet([300,400])]))).bytes);
  const archive=readPlist(files.get('Groups/Session.plist'));
  const ref=id=>archive.$objects[id.index];
  const rich=ref(ref(archive.$top.$0).richText);
  const ink=ref(ref(rich['Handwriting Overlay']).SpatialHash);
  const line={type:2,object:writePlist({indices:[0],kinds:['line'],shapes:[{
    startPt:[20,40],endPt:[90,40],appearance:{strokeWidth:4}}]})};
  function fixture(children) {
    ref(ink.groupsArrays)['NS.objects']=[writePlist({index:0,inkGroup:{
      transform:[1,0,0,1,10,20],inkGroupObjects:children}})];
    files.set('Groups/Session.plist',writePlist(archive));
    return new File([zipStore([...files])],'Groups.note');
  }
  const valid=await convert(fixture([line,line]),'freenotes');
  assert.deepEqual(valid.report.notabilityInkGroups[0].members.map(m=>m.modelObject),[1,2]);
  assert.equal(valid.report.notabilityInkGroups[0].groupingPreserved,false);
  assert.ok(valid.report.notabilityInkGroups[0].members.every(m=>m.outputs.length===1));
  assert.match(valid.note,/笔迹组已拆开/);
  const roundTrip=await convert(fixture([line,line]),'note',{roundTrip:true});
  assert.equal(roundTrip.report.readbackVerification.verifiedNotabilityGroups,1);
  assert.equal(roundTrip.report.notabilityInkGroups[0].groupingPreserved,true);
  const sourceModel=await importNotability(files,'Groups');
  const reordered={...sourceModel,pages:[sheet([300,400]),...sourceModel.pages],pageOrder:[1,2]};
  const moved=await exportNotability(reordered);
  const movedBack=await importNotability(await unzip(moved.bytes),'Groups');
  assert.deepEqual(movedBack.notabilityInkGroups[0].members.map(m=>m.page),[2,2]);
  assert.equal((await verifyExportReadback(moved.bytes,'note','Groups',reordered,moved.objectEncoding,
    moved.pdfBackgrounds)).verifiedNotabilityGroups,1);
  const overlapped=await importNotability(files,'Groups');
  const [member]=overlapped.pages[0].annotations;
  const [x,y]=member.points[0];
  overlapped.pages[0].annotations.push({kind:'text',text:'Cover',fontSize:12,rect:[x-4,y-4,x+60,y+20]});
  const flattened=await exportNotability(overlapped);
  assert.deepEqual(flattened.objectEncoding.slice(0,2).map(trace=>trace.method),['pdf-background','pdf-background']);
  const flattenedBack=await importNotability(await unzip(flattened.bytes),'Groups');
  assert.equal(flattenedBack.pages[0].annotations.length,0);

  sourceModel.pages[0].annotations[0].points[0][0]+=2;
  const edited=await exportNotability(sourceModel);
  const editedBack=await importNotability(await unzip(edited.bytes),'Groups');
  assert.equal(editedBack.notabilityInkGroups,undefined);
  assert.equal(edited.objectEncoding[0].method,'pdf-background');
  assert.ok(editedBack.pages[0].paper);

  const broken=fixture([line,{type:2,object:writePlist({shapes:[]})}]);
  await assert.rejects(convert(broken,'freenotes'),e=>e.report.failureObjects.some(issue=>
    issue.page===1 && issue.type==='Notability 笔迹组' && /第 2 个成员/.test(issue.reason)));
  const pdf=await PDFDocument.create();
  pdf.addPage([300,400]).drawText('Original group appearance',{x:10,y:100,size:12});
  const recovered=await convert(broken,'freenotes',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(recovered.report.failureObjects[0].group,1);
  assert.equal(recovered.report.pdfBackgroundObjects,null);
  const back=await importFreeNotes(await unzip(recovered.bytes),'Groups');
  assert.equal(back.pages[0].annotations.length,0);
  assert.ok(back.pages[0].paper);
});

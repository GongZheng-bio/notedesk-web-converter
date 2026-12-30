import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from '../src/vendor/sql-wasm-node.js';
import {PDFDocument,PDFName,degrees} from '../src/vendor/pdf-lib.mjs';
import {UID,writePlist} from '../src/plist.js';
import {insertBlanks,mindPage} from '../src/margin-layout.js';
import {documentModel,sheet} from '../src/model.js';
import {importMarginNote,exportMarginNote} from '../src/marginnote.js';
import {concat,unzip,zipStore} from '../src/archive.js';
import {field} from '../src/wire.js';
import {convert} from '../src/converter.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {importStarNote} from '../src/starnote.js';
import {importFreeNotes} from '../src/freenotes.js';
import {importNotability} from '../src/notability.js';
import {makePdf,readPdf,samePdfPage} from '../src/pdf.js';

test('MarginNote reopens exported PDF pages without duplicating unchanged cards',async()=>{
  const text=value=>({kind:'text',text:value,rect:[10,20,110,45],fontSize:14,
    color:'#253658',opacity:1});
  const model=documentModel('Card round trip',[sheet([200,300],null,[text('First card')]),
    sheet([300,200],null,[text('Second card')]),sheet([210,297],null,[text('Excluded card')])]);
  model.pageOrder=[2,1];
  const out=await exportMarginNote(model);
  assert.equal(out.nativeCards,2);
  assert.equal(out.flattenedObjects,2);
  assert.equal(out.objectEncoding.filter(item=>item.method==='pdf-background+native-card').length,2);
  assert.ok(out.objectEncoding.every(item=>item.method==='pdf-background+native-card' || item.method==='pdf-background'));
  assert.ok(out.objectEncoding.filter(item=>item.method==='pdf-background+native-card').every(item=>item.targetObjects.length===1));
  const files=await unzip(out.bytes);
  const restored=await importMarginNote(files,model.name,{linkedPdf:true});
  assert.deepEqual(restored.pages.map(page=>page.size),[[300,200],[200,300]]);
  assert.equal(restored.cardsAlreadyInPdf,2);
  const pdfPath=[...files.keys()].find(path=>path.endsWith('.pdf'));
  const goodnotes=await exportGoodNotes(model);
  const convertedPackage=await convert(new File([goodnotes.bytes],'roundtrip.goodnotes'),'marginpkg');
  assert.equal(convertedPackage.report.readbackVerification.matchedCardRecords,2);
  assert.equal(convertedPackage.report.pdfBackgroundObjects,0);
  assert.equal(convertedPackage.report.partlyFlattenedObjects,2);
  assert.deepEqual(convertedPackage.report.readbackVerification.pdfBackgroundReferencePages,[1,2]);
  const converted=await convert(new File([zipStore([...files])],'roundtrip.marginpkg'),'pdf');
  assert.deepEqual(converted.bytes,files.get(pdfPath));
  assert.equal(converted.report.marginNoteLayout.cardsAlreadyInPdf,2);
  assert.equal(converted.report.marginNoteLayout.appendedPages,0);
  const repeated=await convert(new File([out.bytes],'roundtrip.marginpkg'),'marginpkg',{roundTrip:true});
  assert.equal(repeated.report.nativeObjects.card,2);
  assert.equal(repeated.report.readbackVerification.matchedCardRecords,2);
  const reread=await importMarginNote(await unzip(repeated.bytes),model.name,{linkedPdf:true});
  assert.equal(reread.cardsAlreadyInPdf,2);
  assert.equal(reread.pages.length,2);


  const SQL=await initSqlJs();
  const dbPath=[...files.keys()].find(path=>path.endsWith('.marginnotes'));
  const db=new SQL.Database(files.get(dbPath));
  db.run("UPDATE ZBOOKNOTE SET ZNOTES_TEXT='Edited card' WHERE ZSTARTPAGE=1");
  files.set(dbPath,db.export());
  db.close();
  const edited=await importMarginNote(files,model.name,{linkedPdf:true});
  assert.equal(edited.pages.length,3);
  assert.equal(edited.cardsAlreadyInPdf,1);
  assert.ok(edited.pages[2].annotations.some(item=>item.text==='Edited card'));

  const replacement=await PDFDocument.create();
  replacement.addPage([300,200]);
  replacement.addPage([200,300]);
  files.set(pdfPath,await replacement.save());
  const changedPdf=await importMarginNote(files,model.name,{linkedPdf:true});
  assert.equal(changedPdf.cardsAlreadyInPdf,0);
  assert.ok(changedPdf.pages[2].annotations.some(item=>item.text==='First card'));
});

const node=(id,mindPos,links=[])=>({id,mindPos,links,title:id,ref:'',body:'',drawings:[]});
test('MarginNote records only applied page gaps in source coordinates',async()=>{
  const pdf=await PDFDocument.create();
  const source=pdf.addPage([200,300]);
  source.node.set(PDFName.of('UserUnit'),pdf.context.obj(2));
  source.drawRectangle({x:20,y:100,width:80,height:25});
  const page=sheet([200,300],{pdf,index:0});
  assert.equal(await insertBlanks(page,[{at:400,height:20}]),false);
  assert.equal(page.marginNoteGaps,undefined);
  assert.equal(await insertBlanks(page,[
    {at:180,height:30,lines:[]},{at:60,height:20,lines:[]},
  ]),true);
  assert.deepEqual(page.marginNoteGaps,[{at:60,height:20},{at:180,height:30}]);
  assert.deepEqual(page.size,[200,350]);
  const reopened=await readPdf(await page.paper.pdf.save());
  assert.equal(reopened.getPage(0).node.lookup(PDFName.of('UserUnit')).asNumber(),2);
  assert.deepEqual(reopened.getPage(0).getSize(),{width:200,height:350});
});

test('MarginNote inserted gaps retain PDF layer state and the page transparency group',async()=>{
  const pdf=await PDFDocument.create(), {context}=pdf;
  const source=pdf.addPage([200,300]);
  const hidden=context.register(context.obj({Type:'OCG',Name:'Hidden'}));
  pdf.catalog.set(PDFName.of('OCProperties'),context.obj({OCGs:[hidden],D:{OFF:[hidden]}}));
  source.node.set(PDFName.of('Resources'),context.obj({Properties:{Hidden:hidden}}));
  source.node.set(PDFName.of('Group'),context.obj({S:'Transparency',CS:'DeviceRGB',I:true}));
  source.node.addContentStream(context.register(context.flateStream('/OC /Hidden BDC 1 0 0 rg 20 30 40 50 re f EMC')));
  const page=sheet([200,300],{pdf,index:0});
  assert.equal(await insertBlanks(page,[{at:60,height:20,lines:[]}]),true);
  const output=await readPdf(await makePdf(documentModel('Layered paper',[page])));
  const config=output.catalog.lookup(PDFName.of('OCProperties')).lookup(PDFName.of('D'));
  const [off]=config.lookup(PDFName.of('OFF')).asArray();
  const forms=output.getPage(0).node.Resources().lookup(PDFName.of('XObject'));
  const form=output.context.lookup(forms.entries()[0][1]);
  assert.equal(form.dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('Properties')).get(PDFName.of('Hidden')),off);
  assert.equal(String(form.dict.lookup(PDFName.of('Group')).get(PDFName.of('S'))),'/Transparency');
});

test('MarginNote keeps cropped and annotated source pages intact',async()=>{
  const pdf=await PDFDocument.create();
  const cropped=pdf.addPage([200,300]);
  cropped.setCropBox(10,20,180,250);
  const annotated=pdf.addPage([200,300]);
  annotated.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Text',Rect:[20,20,40,40],
  })));
  for(const index of [0,1]) {
    const page=sheet([200,300],{pdf,index});
    assert.equal(await insertBlanks(page,[{at:60,height:20,lines:[]}]),false);
    assert.deepEqual(page.paper,{pdf,index});
    assert.deepEqual(page.size,[200,300]);
  }
});

test('MarginNote conversion keeps original PDF text by default and makes extraction opt-in',async()=>{
  const original=await PDFDocument.create();
  const page=original.addPage([200,300]);
  page.drawText('Original layout',{x:20,y:220});
  page.drawLine({start:{x:20,y:75},end:{x:170,y:75},thickness:2,lineCap:1});
  const bytes=await original.save();
  const pdf=await readPdf(bytes);
  const input=new File([zipStore([['sample.pdf',bytes]])],'sample.marginpkg');
  for(const [target,reopen] of Object.entries({goodnotes:importGoodNotes,freenotes:importFreeNotes,note:importNotability})) {
    const {report,bytes:exported}=await convert(input,target);
    assert.equal(report.modelObjects.total,0,target);
    assert.equal(report.readbackVerification.status,'passed',target);
    const restored=await reopen(await unzip(exported),'sample');
    const {paper}=restored.pages[0];
    const expected=target==='goodnotes'
      ? await readPdf(await makePdf(documentModel('sample',[sheet([200,300],{pdf,index:0})]),[1],6/11))
      : pdf;
    assert.ok(await samePdfPage({pdf:expected,index:0},paper.pdf,paper.index),target);
  }
  const editable=await convert(input,'freenotes',{editablePdf:true});
  assert.equal(editable.report.modelObjects.text,1);
  assert.equal(editable.report.modelObjects.stroke,1);
  assert.equal(editable.report.readbackVerification.status,'passed');
  const keepText=await convert(input,'freenotes',{editablePdf:true,preservePdfText:true});
  assert.equal(keepText.report.modelObjects.text,0);
  assert.equal(keepText.report.modelObjects.stroke,1);
  assert.equal(keepText.report.readbackVerification.status,'passed');
});

test('anchored siblings respect vertical order while style-only siblings keep their slot',async()=>{
  const root=node('root',null,['a','b','c','a','root']);
  const a=node('a','20,300;;;900,0'),b=node('b',';;;900,0'),c=node('c','20,100;;;900,0');
  const page=await mindPage([root,a,b,c]);
  assert.equal(page.mindLinks.length,3);
  assert.equal(b.anchor,null);
  assert.ok(c.card[3]<b.card[1]&&b.card[3]<a.card[1]);
});

test('excerpt grid starts below the tallest previous card',async()=>{
  const nodes=['a','b','c'].map(id=>node(id));
  nodes[1].pictures=[{w:120,h:400}];
  const page=await mindPage(nodes,{gallery:true});
  assert.ok(nodes[2].card[1]>nodes[1].card[3]);
  assert.ok(nodes[0].card[2]<nodes[1].card[0]);
  assert.equal(page.annotations.filter(a=>a.kind==='image').length,1);
});

test('picture archives deduplicate mirrored rows and reject missing media',async()=>{
  const SQL=await initSqlJs(),db=new SQL.Database();
  db.run(`CREATE TABLE ZBOOKCONFIG(ZMD5,ZMD5LONG,ZTITLE);
    INSERT INTO ZBOOKCONFIG VALUES ('doc',NULL,'sample');
    CREATE TABLE ZMEDIA(ZMD5,ZDATA);
    CREATE TABLE ZBOOKNOTE(Z_PK INTEGER PRIMARY KEY,ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,
      ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,ZHIGHLIGHTS,ZHIGHLIGHT_PIC,ZMEDIA_LIST);`);
  const archive=root=>writePlist({$objects:['$null',root],$top:{root:new UID(1)}});
  const key='a'.repeat(32);
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64'));
  db.run('INSERT INTO ZMEDIA VALUES (?,?)',[key,archive({'NS.data':png})]);
  for(const [id,type,title,paint] of [['a',256,'card',key],['b',7,'card',key],['c',7,null,key],['d',7,null,'b'.repeat(32)]]) {
    db.run("INSERT INTO ZBOOKNOTE(ZNOTEID,ZTYPE,ZNOTETITLE,ZHIGHLIGHT_PIC,ZBOOKMD5,ZSTARTPAGE) VALUES (?,?,?,?,'doc',1)",
      [id,type,title,archive({'NS.keys':['paint'],'NS.objects':[paint]})]);
  }
  db.run('ALTER TABLE ZBOOKNOTE ADD COLUMN ZNOTES');
  db.run('UPDATE ZBOOKNOTE SET ZMEDIA_LIST=?, ZNOTES=? WHERE ZNOTEID=?',
    [key+'-',archive({'NS.objects':[]}),'a']);
  const pdf=await PDFDocument.create();
  pdf.addPage();
  const files=new Map([['sample.pdf',await pdf.save()],['notes.marginnotes',db.export()]]);
  await assert.rejects(importMarginNote(files,'sample',{linkedPdf:true}), error=>
    error.objectIssue?.page===1 && error.objectIssue.type==='MarginNote 图片摘录');
  db.run("DELETE FROM ZBOOKNOTE WHERE ZNOTEID='d'");
  files.set('notes.marginnotes', db.export());
  db.close();
  const result=await importMarginNote(files,'sample',{linkedPdf:true});
  assert.deepEqual(result.pages.map(p=>p.annotations.filter(a=>a.kind==='image').length),[0,1,1]);
  assert.equal(result.pages[2].cards.length,1);
});

test('MarginNote reads every drawing resource and reports a missing later resource',async()=>{
  const SQL=await initSqlJs(),db=new SQL.Database();
  db.run(`CREATE TABLE ZBOOKCONFIG(ZMD5,ZMD5LONG,ZTITLE);
    INSERT INTO ZBOOKCONFIG VALUES ('doc',NULL,'sample');
    CREATE TABLE ZMEDIA(ZMD5,ZDATA);
    CREATE TABLE ZBOOKNOTE(Z_PK INTEGER PRIMARY KEY,ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,
      ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,ZHIGHLIGHTS,ZMEDIA_LIST);`);
  const keys=['a'.repeat(32),'b'.repeat(32)];
  for(const [i,key] of keys.entries()) {
    const points=new Uint8Array(24),coords=new DataView(points.buffer);
    coords.setFloat32(0,10,true);coords.setFloat32(12,30,true);
    const width=new Uint8Array(4);
    new DataView(width.buffer).setFloat32(0,i+1,true);
    const path=concat([field(3,2),field(6,width),field(7,points)]);
    const bytes=concat([Uint8Array.of(119,114,100,240,1,0),field(4,field(1,field(4,1))),field(5,field(5,path))]);
    db.run('INSERT INTO ZMEDIA VALUES (?,?)',[key,writePlist({$objects:['$null',bytes],$top:{root:new UID(1)}})]);
  }
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZMEDIA_LIST) VALUES (3,'drawing','doc',1,?)",[keys.join('-')+'-']);
  const pdf=await PDFDocument.create();pdf.addPage();
  const files=new Map([['sample.pdf',await pdf.save()],['notes.marginnotes',db.export()]]);
  const result=await importMarginNote(files,'sample',{linkedPdf:true});
  assert.deepEqual(result.pages[1].annotations.map(item=>item.width),[2,4]);
  db.run('DELETE FROM ZMEDIA WHERE ZMD5=?',[keys[1]]);
  files.set('notes.marginnotes',db.export());
  db.close();
  await assert.rejects(importMarginNote(files,'sample',{linkedPdf:true}),error=>
    error.objectIssue?.page===1 && error.objectIssue.sourceObjectId==='drawing' && /第 2 个/.test(error.message));
});

test('MarginNote keeps the saved blank excerpt and its original ink together',async()=>{
  const SQL=await initSqlJs(),db=new SQL.Database();
  db.run(`CREATE TABLE ZBOOKCONFIG(ZMD5,ZMD5LONG,ZTITLE);
    INSERT INTO ZBOOKCONFIG VALUES ('doc',NULL,'sample');
    CREATE TABLE ZMEDIA(ZMD5,ZDATA);
    CREATE TABLE ZBOOKNOTE(Z_PK INTEGER PRIMARY KEY,ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,
      ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,ZHIGHLIGHTS,ZHIGHLIGHT_PIC,ZMEDIA_LIST);`);
  const archive=(root,...objects)=>writePlist({$objects:['$null',root,...objects],$top:{root:new UID(1)}});
  const dictionary=fields=>({'NS.keys':Object.keys(fields),'NS.objects':Object.values(fields)});
  const paint='a'.repeat(32),mask='b'.repeat(32),drawing='c'.repeat(32),blankPage=65537;
  const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64'));
  for(const key of [paint,mask]) db.run('INSERT INTO ZMEDIA VALUES (?,?)',[key,archive(png)]);
  const points=new Uint8Array(24),coords=new DataView(points.buffer);
  coords.setFloat32(0,10,true);coords.setFloat32(4,-10,true);
  coords.setFloat32(12,30,true);coords.setFloat32(16,-20,true);
  const width=new Uint8Array(4);new DataView(width.buffer).setFloat32(0,2,true);
  const path=concat([field(3,2),field(6,width),field(7,points)]);
  const ink=concat([Uint8Array.of(119,114,100,240,1,0),field(4,field(1,field(4,1))),field(5,field(5,path))]);
  db.run('INSERT INTO ZMEDIA VALUES (?,?)',[drawing,archive(ink)]);
  const highlights=archive({'NS.objects':[new UID(2)]},dictionary({blankPageNo:blankPage,blankHeight:50}));
  const picture=archive(dictionary({paint,mask,selLst:new UID(2)}),{'NS.objects':[new UID(3)]},dictionary({pageNo:blankPage,rotation:0}));
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZSTARTPOS,ZHIGHLIGHTS,ZHIGHLIGHT_PIC,ZMEDIA_LIST) VALUES (7,'excerpt','doc',1,'0,200',?,?,?)",[highlights,picture,paint+'-'+mask+'-']);
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZMEDIA_LIST) VALUES (3,'drawing','doc',?,?)",[blankPage,drawing+'-']);
  const pdf=await PDFDocument.create();pdf.addPage([200,300]).drawText('Original text',{x:20,y:220});
  const files=new Map([['sample.pdf',await pdf.save()],['notes.marginnotes',db.export()]]);
  const result=await importMarginNote(files,'sample',{linkedPdf:true});
  assert.deepEqual(result.pages[0].size,[200,350]);
  const blankInk=result.pages[0].annotations.find(item=>item.kind==='stroke');
  assert.deepEqual(blankInk.points,[[10,110],[30,120]]);
  assert.deepEqual(blankInk.marginNoteBlankSource,{blankPageNo:blankPage,points:[[10,-10],[30,-20]],width:2,
    sourcePageTop:100,rebuiltPageTop:100,height:50,scale:1});
  assert.deepEqual(result.pages[1].annotations.find(item=>item.kind==='image').bytes,png);
  const selection='d'.repeat(32);
  const selectionArchive=archive({'NS.objects':[new UID(2)]},dictionary({coords_hash:selection}));
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZHIGHLIGHT_TEXT,ZHIGHLIGHTS,ZMEDIA_LIST) VALUES (7,'selection','doc',1,'Excerpt',?,?)",[selectionArchive,selection+'-']);
  const source=new File([zipStore([['sample.pdf',files.get('sample.pdf')],['notes.marginnotes',db.export()]])],'sample.marginpkg');
  // A nonblank base page with the expected expanded size still lacks the markings.
  files.set('notes.marginnotes',db.export());
  const expandedSource=await importMarginNote(files,'sample',{linkedPdf:true,collectAppearanceIssues:true});
  const expandedBytes=await expandedSource.pages[0].paper.pdf.save();
  await assert.rejects(convert(source,'pdf',{appearancePdf:new Blob([expandedBytes])}),error=>
    error.objectIssue?.page===1 && /与原底图相同/.test(error.message));
  const expandedPaper=await readPdf(expandedBytes);
  expandedPaper.getPage(0).drawRectangle({x:20,y:240,width:75,height:12});
  await assert.rejects(convert(source,'goodnotes',{appearancePdf:new Blob([await expandedPaper.save()])}),error=>
    error.objectIssue?.page===1 && /无法确认.*是否包含留白笔迹/.test(error.message));
  const scaledPaper=await PDFDocument.load(files.get('sample.pdf'));
  scaledPaper.getPage(0).setSize(400,650);
  await assert.rejects(convert(source,'pdf',{appearancePdf:new Blob([await scaledPaper.save()])}),error=>{
    assert.deepEqual(error.objectIssue.expectedSize,[200,350]);
    assert.deepEqual(error.objectIssue.actualSize,[400,650]);
    assert.equal(error.objectIssue.insertedSpaceHeight,50);
    assert.equal(error.objectIssue.referenceHeightAboveScaledOriginal,50);
    return true;
  });
  const companion=await PDFDocument.load(files.get('sample.pdf'));
  companion.getPage(0).drawRectangle({x:20,y:30,width:75,height:12});
  const appearancePdf=new Blob([await companion.save()]);
  const {report}=await convert(source,'goodnotes',{appearancePdf});
  assert.equal(report.appearancePages[0].retainedBlankInk,1);
  assert.equal(report.nativeObjects.stroke,1);
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.objectTraceCoverage.status,'complete');
  assert.equal(report.readbackVerification.matchedStrokeRecords,1);
  assert.equal(report.pdfBackgroundObjects,1);
  const [strokeTrace]=report.objectEncoding.filter(trace=>trace.page===1 && trace.modelKind==='stroke');
  assert.equal(strokeTrace.archiveReadback,'native-records-matched');
  db.run('DELETE FROM ZBOOKNOTE WHERE ZNOTEID=?',['drawing']);
  db.run('DELETE FROM ZBOOKNOTE WHERE ZNOTEID=?',['selection']);
  files.set('notes.marginnotes',db.export());db.close();
  await assert.rejects(importMarginNote(files,'sample',{linkedPdf:true}),error=>
    error.objectIssue?.sourceObjectId==='excerpt' && /缺少与蒙版对应/.test(error.message));
});

test('MarginNote reports unresolved media-only cards with their source page',async()=>{
  const SQL=await initSqlJs(),db=new SQL.Database();
  db.run(`CREATE TABLE ZBOOKCONFIG(ZMD5,ZMD5LONG,ZTITLE);
    INSERT INTO ZBOOKCONFIG VALUES ('doc',NULL,'sample');
    CREATE TABLE ZMEDIA(ZMD5,ZDATA);
    CREATE TABLE ZBOOKNOTE(Z_PK INTEGER PRIMARY KEY,ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,
      ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,ZHIGHLIGHTS,ZHIGHLIGHT_PIC,ZMEDIA_LIST,ZNOTES);
    INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZNOTES) VALUES (7,'rich','doc',2,'unparsed rich note metadata');
    INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZMEDIA_LIST) VALUES (7,'media','doc',1,'unparsed media');`);
  const pdf=await PDFDocument.create();
  pdf.addPage([200,300]);pdf.addPage([200,300]);
  const files=new Map([['sample.pdf',await pdf.save()], ['notes.marginnotes',db.export()]]);
  db.close();
  await assert.rejects(importMarginNote(files,'sample',{linkedPdf:true}),error=>{
    assert.equal(error.objectIssue?.page,2);
    assert.equal(error.objectIssue?.type,'MarginNote 卡片');
    assert.match(error.objectIssue?.reason,/附加笔记结构/);
    assert.equal(error.pageCount,2);
    assert.deepEqual(error.objectIssues.map(({page,sourceObjectId})=>[page,sourceObjectId]),[[2,'rich'],[1,'media']]);
    assert.match(error.objectIssues[1].reason,/媒体附件/);
    return true;
  });
});

test('MarginNote uses a companion PDF for source markings while retaining the card appendices',async()=>{
  const SQL=await initSqlJs(),db=new SQL.Database();
  db.run(`CREATE TABLE ZBOOKCONFIG(ZMD5,ZMD5LONG,ZTITLE);
    INSERT INTO ZBOOKCONFIG VALUES ('doc',NULL,'sample');
    CREATE TABLE ZBOOKNOTE(Z_PK INTEGER PRIMARY KEY,ZTYPE,ZTOPICID,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,
      ZNOTETITLE,ZHIGHLIGHT_TEXT,ZNOTES_TEXT,ZMINDLINKS,ZGROUPNOTEID,ZSTARTPOS,ZHIGHLIGHTS,ZMEDIA_LIST,ZHIGHLIGHT_STYLE);`);
  const key='a'.repeat(32);
  const highlights=writePlist({$objects:['$null',{'NS.objects':[new UID(2)]},{'NS.keys':['coords_hash'],'NS.objects':[key]}],$top:{root:new UID(1)}});
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZHIGHLIGHT_TEXT,ZHIGHLIGHTS,ZMEDIA_LIST) VALUES (7,'selection','doc',1,2,'Excerpt',?,?)",[highlights,key+'-']);
  db.run("UPDATE ZBOOKNOTE SET ZHIGHLIGHT_STYLE='same-style'");
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZHIGHLIGHT_TEXT,ZHIGHLIGHTS,ZMEDIA_LIST,ZHIGHLIGHT_STYLE) VALUES (256,'card','doc',1,2,'Excerpt',?,?,'same-style')",[highlights,null]);
  const original=await PDFDocument.create();
  original.addPage([200,300]).drawText('Excerpt');original.addPage([300,200]).drawText('Other page');
  const originalBytes=await original.save();
  const file=new File([zipStore([['sample.pdf',originalBytes],['notes.marginnotes',db.export()]])],'sample.marginpkg');
  const textSelection=writePlist({$objects:['$null',{'NS.objects':[new UID(2)]},
    {'NS.keys':['textSelLst'],'NS.objects':[new UID(3)]},
    {'NS.objects':[new UID(4)]},{'NS.keys':['pageNo','rect'],'NS.objects':[1,'{{10, 20}, {100, 12}}']}],
    $top:{root:new UID(1)}});
  db.run("DELETE FROM ZBOOKNOTE WHERE ZNOTEID='selection'");
  db.run('UPDATE ZBOOKNOTE SET ZHIGHLIGHTS=?',[textSelection]);
  const textOnlyFile=new File([zipStore([['sample.pdf',originalBytes],['notes.marginnotes',db.export()]])],'sample.marginpkg');
  const nativeTextSelection=rect=>writePlist({$objects:['$null',{'NS.objects':[new UID(2)]},
    {'NS.keys':['textSelLst'],'NS.objects':[new UID(3)]},{'NS.objects':[new UID(4)]},
    {'NS.keys':['pageNo','rect'],'NS.objects':[1,new UID(5)]},{'NS.special':3,'NS.rectval':rect}],$top:{root:new UID(1)}});
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZHIGHLIGHT_TEXT,ZHIGHLIGHTS,ZHIGHLIGHT_STYLE) VALUES (7,'text-mirror','doc',1,2,'Excerpt',?,'same-style'),(7,'text-distinct','doc',1,2,'Excerpt',?,'same-style')",
    [nativeTextSelection('{{10, 20}, {100, 12}}'),nativeTextSelection('{{10, 40}, {100, 12}}')]);
  const mirroredText=new File([zipStore([['sample.pdf',originalBytes],['notes.marginnotes',db.export()]])],'sample.marginpkg');
  db.run('DELETE FROM ZBOOKNOTE WHERE ZTYPE=7');
  db.run('CREATE TABLE ZMEDIA(ZMD5,ZDATA)');
  db.run('UPDATE ZBOOKNOTE SET ZHIGHLIGHTS=?',[highlights]);
  const coords=new TextEncoder().encode(JSON.stringify([{},
    {page:1,rect:{_jsonvalueType:'CGRect',x:10,y:20,w:100,h:12}}]));
  db.run('INSERT INTO ZMEDIA VALUES (?,?)',[key,writePlist({$objects:['$null',{'NS.data':coords}],$top:{root:new UID(1)}})]);
  db.run('INSERT INTO ZMEDIA SELECT ZMD5,ZDATA FROM ZMEDIA WHERE ZMD5=?',[key]);
  const coordinateRecords=db.export();
  const coordinateFile=new File([zipStore([['sample.pdf',originalBytes],['notes.marginnotes',coordinateRecords]])],'sample.marginpkg');
  const rotatedCompanion=await PDFDocument.load(originalBytes);
  const rotatedPage=rotatedCompanion.getPage(0);
  rotatedPage.drawRectangle({x:10,y:20,width:100,height:12,opacity:0.25});
  rotatedPage.setRotation(degrees(180));
  await assert.rejects(convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await rotatedCompanion.save()])}),error=>{
    assert.equal(error.objectIssue?.page,1);
    assert.deepEqual(error.objectIssue.expectedSize,error.objectIssue.actualSize);
    assert.equal(error.objectIssue.expectedRotation,0);
    assert.equal(error.objectIssue.actualRotation,180);
    return true;
  });
  const maskedSelection=mask=>writePlist({$objects:['$null',{'NS.objects':[new UID(2)]},
    {'NS.keys':['coords_hash','maskList'],'NS.objects':[key,new UID(3)]},
    {'NS.objects':[mask]}],$top:{root:new UID(1)}});
  db.run('UPDATE ZBOOKNOTE SET ZHIGHLIGHTS=?',[maskedSelection('0,0')]);
  db.run("INSERT INTO ZBOOKNOTE(ZTYPE,ZNOTEID,ZBOOKMD5,ZSTARTPAGE,ZENDPAGE,ZHIGHLIGHT_TEXT,ZHIGHLIGHTS,ZMEDIA_LIST,ZHIGHLIGHT_STYLE) VALUES (7,'different-mask','doc',1,2,'Excerpt',?,?,'same-style')",[maskedSelection('1,1'),key+'-']);
  const differentMasks=new File([zipStore([['sample.pdf',originalBytes],['notes.marginnotes',db.export()]])],'sample.marginpkg');
  db.close();
  const incomplete=await PDFDocument.create();
  incomplete.addPage([200,300]);
  await assert.rejects(convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await incomplete.save()])}),error=>{
    assert.match(error.message,/需要全部 2 页，实际 1 页/);
    assert.equal(error.objectIssue.expectedPages,2);
    assert.equal(error.objectIssue.actualPages,1);
    assert.equal(error.report.failureObjects[0].page,1);
    return true;
  });
  const lines=['Unique body text identifies the first page', 'A second distinct line checks its layout',
    'The third line establishes the original scale'];
  const textPaper=await PDFDocument.create();
  const firstText=textPaper.addPage([200,300]);
  for (const [i,line] of lines.entries()) firstText.drawText(line,{x:10,y:270-i*35,size:7});
  textPaper.addPage([300,200]).drawText('Other page');
  const scaledSource=new File([zipStore([['sample.pdf',await textPaper.save()],['notes.marginnotes',coordinateRecords]])],'scaled.marginpkg');
  const referencePaper=await PDFDocument.create();
  const scaledText=referencePaper.addPage([400,600]);
  for (const [i,line] of lines.entries()) scaledText.drawText(line,{x:20,y:540-i*70,size:14});
  scaledText.drawRectangle({x:20,y:500,width:80,height:10});
  referencePaper.addPage([300,200]).drawText('Other page');
  const scaledOutput=await convert(scaledSource,'goodnotes',{appearancePdf:new Blob([await referencePaper.save()])});
  assert.equal(scaledOutput.report.appearancePages[0].backgroundOrderCheck,'unique-text-and-baseline-match');
  assert.deepEqual(scaledOutput.report.companionPdfVerification.pageOrderEvidence,[{
    page:1,method:'unique-text-and-baseline-match',
  }]);
  assert.deepEqual(scaledOutput.report.companionPdfVerification.uncheckedPageOrder,[]);
  assert.equal(scaledOutput.report.companionPdfVerification.sourceObjectAppearance,'not-compared');
  assert.deepEqual(scaledOutput.report.appearancePages[0].marginPageGeometry,{
    unit:'pt',originalPaperSize:[200,300],reconstructedSize:[200,300],companionSize:[400,600],
    plannedSize:[200,300],sizing:'source-layout',
  });
  const scaledReadback=await importGoodNotes(await unzip(scaledOutput.bytes),'scaled');
  assert.ok(scaledReadback.pages[0].size.every((value,axis)=>Math.abs(value-[200,300][axis])<0.02));
  scaledText.translateContent(30,0);
  await assert.rejects(convert(scaledSource,'pdf',{appearancePdf:new Blob([await referencePaper.save()])}),error=>
    error.objectIssue?.matchedSourcePage===1 && error.objectIssue.confirmedTextRows===0);
  referencePaper.getPage(1).setSize(310,200);
  await assert.rejects(convert(scaledSource,'pdf',{appearancePdf:new Blob([await referencePaper.save()])}),error=>{
    assert.deepEqual(error.report.failureObjects.filter(issue=>issue.actualSize).map(issue=>issue.page),[1,2]);
    assert.match(error.message,/另有 1 页待核对/);
    return true;
  });
  const equalWidthReference=await PDFDocument.create();
  equalWidthReference.addPage([200,340]).drawText('Companion page without matching body text');
  const misplaced=equalWidthReference.addPage([300,240]);
  for (const [i,line] of lines.entries()) misplaced.drawText(line,{x:10,y:210-i*35,size:7});
  await assert.rejects(convert(scaledSource,'pdf',{appearancePdf:new Blob([await equalWidthReference.save()])}),error=>{
    assert.equal(error.objectIssue?.page,2);
    assert.equal(error.objectIssue?.matchedSourcePage,1);
    assert.equal(error.objectIssue?.pageIdentityMethod,'unique-normalized-pdf-text');
    return true;
  });
  const equalSizeReference=await PDFDocument.create();
  equalSizeReference.addPage([200,300]).drawText('Companion page without matching body text');
  const misplacedAtSameSize=equalSizeReference.addPage([300,200]);
  for (const [i,line] of lines.entries()) misplacedAtSameSize.drawText(line,{x:10,y:170-i*35,size:7});
  await assert.rejects(convert(scaledSource,'pdf',{appearancePdf:new Blob([await equalSizeReference.save()])}),error=>
    error.objectIssue?.page===2 && error.objectIssue?.matchedSourcePage===1 &&
    error.objectIssue?.pageIdentityMethod==='unique-normalized-pdf-text');
  const duplicatePage=await PDFDocument.create();
  for (const height of [300,200]) {
    const page=duplicatePage.addPage([height===300?200:300,height]);
    for (const [i,line] of lines.entries()) page.drawText(line,{x:10,y:height-30-i*35,size:7});
    page.drawRectangle({x:20,y:35,width:50,height:10});
  }
  await assert.rejects(convert(scaledSource,'pdf',{appearancePdf:new Blob([await duplicatePage.save()])}),error=>{
    assert.equal(error.objectIssue?.page,2);
    assert.equal(error.objectIssue?.matchedSourcePage,1);
    assert.equal(error.objectIssue?.pageIdentityMethod,'unique-normalized-pdf-text');
    return true;
  });
  const sameSize=await PDFDocument.load(originalBytes);
  const otherPage=sameSize.getPage(1);
  otherPage.setSize(200,300);
  const ink=sameSize.context.register(sameSize.context.obj({Type:'Annot',Subtype:'Ink',
    Rect:[10,10,50,50],InkList:[[15,15,45,45]],C:[0,0,1],BS:{W:2}}));
  otherPage.node.set(PDFName.of('Annots'),sameSize.context.obj([ink]));
  const sameSizeBytes=await sameSize.save();
  const sameSizeArchive=new Map([['sample.pdf',sameSizeBytes],['notes.marginnotes',coordinateRecords]]);
  const working=await importMarginNote(sameSizeArchive,'same-size',{editable:true,linkedPdf:true,collectAppearanceIssues:true});
  assert.ok(working.pages[1].annotations.some(item=>item.kind==='stroke'));
  const sameSizeFile=new File([zipStore([...sameSizeArchive])],'same-size.marginpkg');
  const swapped=await PDFDocument.create();
  for(const page of await swapped.copyPages(await PDFDocument.load(sameSizeBytes),[1,0])) swapped.addPage(page);
  await assert.rejects(convert(sameSizeFile,'goodnotes',{appearancePdf:new Blob([await swapped.save()])}),error=>
    error.objectIssue?.page===1 && /原笔记第 2 页的底图相同.*核对页序/.test(error.message));
  await assert.rejects(convert(coordinateFile,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page})=>page),[1]);
    assert.equal(error.report.failureObjects[0].sourceCoordinateRectangles,1);
    return true;
  });
  await assert.rejects(convert(differentMasks,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,sourceObjectId})=>[page,sourceObjectId]),
      [[1,'card'],[1,'different-mask']]);
    return true;
  });
  await assert.rejects(convert(textOnlyFile,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,type,sourceObjectId})=>[page,type,sourceObjectId]),
      [[1,'MarginNote 原文标记','card']]);
    assert.equal(error.report.failureObjects[0].sourceTextSelectionRectangles,1);
    return true;
  });
  await assert.rejects(convert(mirroredText,'goodnotes'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,sourceObjectId,relatedSourceObjectIds})=>
      [page,sourceObjectId,relatedSourceObjectIds]),[[1,'card',['text-mirror']],[1,'text-distinct',undefined]]);
    return true;
  });
  await assert.rejects(convert(file,'pdf'),error=>{
    assert.match(error.message,/原文标记的外观尚未恢复.*完整批注 PDF/);
    assert.deepEqual(error.report.failureObjects.map(({page,type,sourceObjectId})=>[page,type,sourceObjectId]),
      [[1,'MarginNote 原文标记','card'],[2,'MarginNote 原文标记','card']]);
    assert.ok(error.report.failureObjects.every(issue=>issue.relatedSourceObjectIds?.[0]==='selection' && issue.sourceStyle==='same-style'));
    assert.deepEqual(error.report.failureObjects.map(({sourceDocument,sourceDocumentPage})=>
      [sourceDocument,sourceDocumentPage]),[['sample',1],['sample',2]]);
    return true;
  });
  await assert.rejects(convert(file,'pdf',{appearancePdf:new Blob([originalBytes])}),error=>{
    const failures=error.report.failureObjects.filter(issue=>issue.type==='MarginNote 批注 PDF');
    assert.deepEqual(failures.map(issue=>issue.page),[1,2]);
    assert.ok(failures.every(issue=>/与原底图相同/.test(issue.reason)));
    return true;
  });
  if (typeof OffscreenCanvas!=='undefined') {
    const offPageCompanion=await PDFDocument.load(originalBytes);
    offPageCompanion.getPage(0).drawRectangle({x:500,y:500,width:20,height:20});
    await assert.rejects(convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await offPageCompanion.save()])}),error=>
      error.objectIssue?.page===1 && /渲染后与原底图相同/.test(error.message));

    const annotated=await PDFDocument.load(originalBytes);
    const {context}=annotated;
    const form=context.register(context.flateStream('1 0 0 rg 0 0 100 12 re f',{
      Type:'XObject',Subtype:'Form',BBox:[0,0,100,12],Resources:{},
    }));
    const page=annotated.getPage(0);
    const setAnnotation=rect=>page.node.set(PDFName.of('Annots'),context.obj([
      context.register(context.obj({Type:'Annot',Subtype:'Highlight',Rect:rect,AP:{N:form}})),
    ]));
    setAnnotation([500,500,600,512]);
    await assert.rejects(convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await annotated.save()])}),error=>
      error.objectIssue?.page===1 && /渲染后与原底图相同/.test(error.message));
    setAnnotation([10,20,110,32]);
    const visible=await convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await annotated.save()])});
    assert.equal(visible.report.appearancePages[0].foldedAnnotationCount,1);
    assert.equal(visible.report.readbackVerification.status,'passed');
  }
  const companion=await PDFDocument.load(originalBytes);
  const context=companion.context;
  const link=context.register(context.obj({Type:'Annot',Subtype:'Link',Rect:[10,20,110,32],
    Border:[0,0,1],Dest:[companion.getPage(1).ref,PDFName.of('Fit')]}));
  companion.getPage(0).node.set(PDFName.of('Annots'),context.obj([link]));
  companion.getPage(0).node.Contents().push(context.register(context.flateStream('% rewritten PDF\n')));
  await assert.rejects(convert(file,'pdf',{appearancePdf:new Blob([await companion.save()])}),error=>
    error.objectIssue?.page===1 && /与原底图相同/.test(error.message));
  const hidden=context.register(context.obj({Type:'Annot',Subtype:'Highlight',Rect:[10,20,110,32],F:32}));
  companion.getPage(0).node.Annots().push(hidden);
  await assert.rejects(convert(file,'pdf',{appearancePdf:new Blob([await companion.save()])}),error=>
    error.objectIssue?.page===1 && /与原底图相同/.test(error.message));
  companion.getPage(0).drawRectangle({x:10,y:20,width:100,height:12,opacity:0.25});
  const textOnly=await convert(textOnlyFile,'starnote',{appearancePdf:new Blob([await companion.save()])});
  assert.equal(textOnly.report.readbackVerification.status,'passed');
  assert.deepEqual(textOnly.report.appearancePages.map(page=>page.page),[1]);
  const restored=await importStarNote(await unzip(textOnly.bytes),'sample');
  const {paper}=restored.pages[1];
  assert.ok(await samePdfPage({pdf:await readPdf(originalBytes),index:1},paper.pdf,paper.index));
  const coordinateResult=await convert(coordinateFile,'goodnotes',{appearancePdf:new Blob([await companion.save()])});
  assert.deepEqual(coordinateResult.report.appearancePages.map(({page})=>page),[1]);
  assert.equal(coordinateResult.report.readbackVerification.status,'passed');
  await assert.rejects(convert(file,'pdf',{appearancePdf:new Blob([await companion.save()])}),error=>
    error.objectIssue?.page===2 && /与原底图相同/.test(error.message));
  companion.getPage(1).drawRectangle({x:15,y:30,width:75,height:12,opacity:0.25});
  const appearancePdf=new Blob([await companion.save()]);
  const destinations=['goodnotes','freenotes','note'];
  if(typeof OffscreenCanvas!=='undefined') destinations.push('pdf','hinote','starnote');
  for(const target of destinations) {
    const {report}=await convert(file,target,{appearancePdf});
    assert.equal(report.readbackVerification.status,'passed',target);
    assert.equal(report.pages,3,target);
    assert.equal(report.marginNoteLayout.appendedPages,1,target);
    assert.deepEqual(report.appearancePages.map(page=>[page.page,page.objects[0].sourceObjectId]),[[1,'card'],[2,'card']],target);
  }
});

test('FreeNotes preserves the top left of MarginNote PDF text with extra line height',async()=>{
  const {exportFreeNotes,importFreeNotes}=await import('../src/freenotes.js');
  const {documentModel,sheet}=await import('../src/model.js');
  const {unzip}=await import('../src/archive.js');
  const items=[6.75,10.5,13,20].map((fontSize,i)=>({
    kind:'text',text:'正文'+i,pdfCid:true,fontSize,color:'#000000',
    rect:[12,30+i*60,130,30+i*60+1.25*fontSize]
  }));
  const model=documentModel('sample',[sheet([321,456],null,items)]);
  model.sourceFormat='marginpkg';
  const result=await exportFreeNotes(model);
  const {pages}=await importFreeNotes(await unzip(result.bytes),'sample');
  assert.equal(pages[0].annotations.length,items.length);
  for(const item of items) {
    const {rect}=pages[0].annotations.find(a=>a.text===item.text);
    assert.ok(Math.abs(rect[0]-item.rect[0])<0.01&&Math.abs(rect[1]-item.rect[1])<0.01);
    assert.ok(rect[2]>item.rect[2]&&rect[3]>item.rect[3]);
  }
});

test('FreeNotes counts only adjusted MarginNote pen strokes',async()=>{
  const {exportFreeNotes}=await import('../src/freenotes.js');
  const {documentModel,sheet,stroke}=await import('../src/model.js');
  const items=[0.5,4].map(width=>stroke([[20,30],[30,40]],[width,width],'#000000',1));
  const model=documentModel('sample',[sheet([791,900],null,items)]);
  model.sourceFormat='marginpkg';
  const result=await exportFreeNotes(model);
  assert.ok(result.warnings.includes('1 条笔迹按自由笔记的显示效果调整了笔宽，极细线可能偏粗'));
});

test('MarginNote pen calibration preserves distinct widths across page scales and within strokes',async()=>{
  const {exportFreeNotes,importFreeNotes}=await import('../src/freenotes.js');
  const {documentModel,sheet,stroke}=await import('../src/model.js');
  const {unzip}=await import('../src/archive.js');
  const pages=[791,1582].map(w=>sheet([w,1200],null,[
    stroke([[20,30],[40,50],[60,80],[70,95]],[0.1,1.5,2,8],'#112233',1)
  ]));
  const model=documentModel('sample',pages);
  model.sourceFormat='marginpkg';
  const result=await exportFreeNotes(model);
  const restored=await importFreeNotes(await unzip(result.bytes),'sample');
  for(const [i,expected] of [[0,[2.3,2.75,3,8]],[1,[4.6,4.75,5,8]]]) {
    const line=restored.pages[i].annotations[0];
    assert.equal(line.points.length,4);
    assert.equal(line.color,'#112233');
    expected.forEach((d,j)=>assert.ok(Math.abs(line.width*line.widthFactors[j]-d)<0.001));
  }
});

test('MarginNote checks visible color along the full path of inserted-space ink',async()=>{
  const {matchesBlankStroke}=await import('../src/margin-paper-match.js');
  const width=80,height=80;
  const brush={color:'#7b1fa2',marginNoteBlankSource:{points:[[5,10],[35,10]],sourcePageTop:20,rebuiltPageTop:25}};
  const pixels=new Uint8ClampedArray(width*height*4).fill(255);
  const paint=(from,to,y,color)=>{
    for(let x=from;x<=to;x++) pixels.set(color,(y*width+x)*4);
  };
  const purple=[123,31,162];
  assert.equal(matchesBlankStroke(brush,1,pixels,width,height),false);
  paint(10,70,30,[20,120,200]);
  assert.equal(matchesBlankStroke(brush,1,pixels,width,height),false);
  paint(10,70,30,purple);
  assert.equal(matchesBlankStroke(brush,1,pixels,width,height),true);
  assert.equal(matchesBlankStroke(brush,1.5,pixels,width,height),false);
  paint(31,49,30,[255,255,255]);
  assert.equal(matchesBlankStroke(brush,1,pixels,width,height),false);
  for (let y=12;y<=48;y++) paint(0,79,y,purple);
  assert.equal(matchesBlankStroke(brush,1,pixels,width,height),false);
});

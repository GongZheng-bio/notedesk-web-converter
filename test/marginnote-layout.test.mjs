import test from 'node:test';
import assert from 'node:assert/strict';
import initSqlJs from '../src/vendor/sql-wasm-node.js';
import {PDFDocument} from '../src/vendor/pdf-lib.mjs';
import {UID,writePlist} from '../src/plist.js';
import {insertBlanks,mindPage} from '../src/margin-layout.js';
import {documentModel,sheet} from '../src/model.js';
import {importMarginNote,exportMarginNote} from '../src/marginnote.js';
import {unzip,zipStore} from '../src/archive.js';
import {convert} from '../src/converter.js';
import {exportGoodNotes} from '../src/goodnotes.js';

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
  pdf.addPage([200,300]);
  const page=sheet([200,300],{pdf,index:0});
  assert.equal(await insertBlanks(page,[{at:400,height:20}]),false);
  assert.equal(page.marginNoteGaps,undefined);
  assert.equal(await insertBlanks(page,[
    {at:180,height:30,lines:[]},{at:60,height:20,lines:[]},
  ]),true);
  assert.deepEqual(page.marginNoteGaps,[{at:60,height:20},{at:180,height:30}]);
  assert.deepEqual(page.size,[200,350]);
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

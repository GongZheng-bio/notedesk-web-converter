import test from 'node:test';
import assert from 'node:assert/strict';
import {gzipSync} from 'node:zlib';
import {readFile} from 'node:fs/promises';
import {convert,sourceKind,targets} from '../src/converter.js';
import {defaultTarget} from '../src/formats.js';
import {unzip,zipStore} from '../src/archive.js';
import {importHiNote} from '../src/hinote.js';
import {exportHiNote} from '../src/hinote-export.js';
import {importNotability} from '../src/notability.js';
import {importGoodNotes} from '../src/goodnotes.js';
import {importFreeNotes} from '../src/freenotes.js';
import {importMarginNote} from '../src/marginnote.js';
import {importStarNote} from '../src/starnote.js';
import {readPdf} from '../src/pdf.js';
import {english} from '../src/language.js';

const gzip = obj=>gzipSync(JSON.stringify(obj));
const record = (pageNumber,props={})=>gzip({customNotePageContent:{pageNumber,...props}});
const root = ['root.jhinote',gzip({customNoteContent:{pageRatio:.75}})];
const readers = {note:importNotability,goodnotes:importGoodNotes,freenotes:importFreeNotes};

test('HiNote reports unreadable recordings and their owning pages',async()=>{
  const missing={id:'missing-audio',filePath:'/recordings/missing.m4a',createTime:1};
  const note=['root.jhinote',gzip({customNoteContent:{pageRatio:.75,recordItemEntities:[missing]}})];
  const bytes=zipStore([note,['pages/b.jhinote',record(2,{attachment:[missing]})],
    ['pages/a.jhinote',record(1,{recordItemEntities:[{id:'missing-reference'}]})]]);
  const {report,bytes:output}=await convert(new File([bytes],'recordings.hinote'),'pdf');
  assert.equal((await readPdf(output)).getPageCount(),2);
  assert.equal(report.omittedRecordings,2);
  assert.equal(report.recordingCounts.omittedAtImport,2);
  assert.deepEqual(report.omittedSourceRecordings,[
    {page:2,sourceObjectId:'missing-audio',reason:'录音文件缺失或为空'},
    {page:1,sourceObjectId:'missing-reference',reason:'录音缺少文件引用'},
  ]);
});

test('HiNote keeps translucent images in the PDF background',async()=>{
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const image={kind:'image',bytes,rect:[20,30,60,70],opacity:.35};
  const model={name:'Huawei image alpha',pages:[{size:[100,120],paper:null,edits:[],annotations:[image]}],pageOrder:[1]};
  const output=await exportHiNote(model);
  assert.equal(output.nativeImages,0);
  assert.equal(output.objectEncoding[0].method,'pdf-background');
  assert.equal(output.objectEncoding[0].reason,'华为笔记原生图片元素无法保留透明度，已合入 PDF 底图');
  const reopened=await importHiNote(await unzip(output.bytes),model.name);
  assert.equal(reopened.pages[0].annotations.length,0);
  assert.ok(reopened.pages[0].paper?.pdf);
});

test('HiNote checks both rendered rails when preserving image stacking',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const bytes=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/SccAAAAASUVORK5CYII=','base64'));
  const rails={...stroke([[10,40],[90,40]],[2,2],'#1647a0',1),parallelSpacing:24};
  const picture=(rect)=>({kind:'image',bytes,rect});
  const model=documentModel('Double line with images',[
    sheet([100,100],null,[rails,picture([30,50,60,54])]),
    sheet([100,100],null,[rails,picture([30,37,60,43])]),
  ]);
  for (const editableHiNote of [false,true]) {
    const output=await exportHiNote(model,{editableHiNote});
    assert.deepEqual(output.objectEncoding.map(trace=>trace.method),[
      'pdf-background','native-layer','native-layer','native-layer',
    ]);
    const reopened=await importHiNote(await unzip(output.bytes),model.name);
    assert.deepEqual(reopened.pages.map(page=>page.annotations.map(item=>item.kind)),[
      ['image'],['image','stroke','stroke'],
    ]);
    const railYs=reopened.pages[1].annotations.slice(1).map(item=>Math.round(item.points[0][1]));
    assert.deepEqual(railYs,[28,52]);
    assert.ok(reopened.pages[0].paper?.pdf);
  }
});

test('HiNote reports unhandled document and page attachments',async()=>{
  const note=['root.jhinote',gzip({customNoteContent:{pageRatio:.75,attachment:[
    {id:'document-resource',attachType:6,filePath:'/note/metadata.json'},
    {id:'deleted-resource',attachType:6,filePath:'/note/deleted.json',isDelete:1},
  ]}})];
  const bytes=zipStore([note,['pages/b.jhinote',record(2,{attachment:[
    {id:'page-resource',attachType:9,filePath:'/note/extra.dat'},
  ]})],['pages/a.jhinote',record(1)]]);
  const {report,bytes:output}=await convert(new File([bytes],'attachments.hinote'),'pdf');
  assert.equal((await readPdf(output)).getPageCount(),2);
  assert.deepEqual(report.omittedAttachments,[
    {page:2,sourceObjectId:'page-resource',sourceType:9,reason:'未识别为可迁移的华为笔记附件'},
    {page:null,sourceObjectId:'document-resource',sourceType:6,reason:'未识别为可迁移的华为笔记附件'},
  ]);
  assert.ok(report.warnings.includes('2 项附件未随笔记导出'));
});

test('HiNote fails with page and object type for an unknown page element',async()=>{
  const bytes=zipStore([root,['pages/a.jhinote',record(1,{pageElement:[{
    id:'future-object',positionX:.1,positionY:.2,width:.3,height:.2,elementType:7,positionZ:2,
  }]})]]);
  await assert.rejects(convert(new File([bytes],'unknown-element.hinote'),'pdf'),error=>{
    assert.equal(error.report.status,'failed');
    assert.equal(error.report.visualPreservation,'failed');
    assert.deepEqual(error.report.failureObjects,[{page:1,type:'华为对象 7',sourceObjectId:'future-object',
      reason:'未识别的华为页面对象类型 7'}]);
    return true;
  });
});

test('HiNote conversion directions, pages sorted by number, deleted pages ignored',async()=>{
  assert.equal(sourceKind('文档.HINOTE'),'hinote');
  assert.deepEqual(targets('hinote'),['pdf','goodnotes','note','freenotes','marginpkg','starnote']);
  for (const kind of targets('hinote')) assert.ok(targets(kind).includes('hinote'));
  const bytes=zipStore([root,['pages/a.jhinote',record(2)],['pages/b.jhinote',record(1,{pageRatio:1})],['pages/c.jhinote',record(3,{isDelete:1})]]);
  const pdf=await readPdf((await convert(new File([bytes],'x.hinote'),'pdf')).bytes);
  assert.equal(pdf.getPageCount(),2);
  assert.equal(pdf.getPage(0).getHeight(),595.32);
});

test('preferred targets select StarNote to Goodnotes and honor explicit valid choices',()=>{
  assert.equal(defaultTarget('starnote'),'goodnotes');
  assert.equal(defaultTarget('goodnotes'),'note');
  assert.equal(defaultTarget('pdf','starnote'),'starnote');
  assert.equal(defaultTarget('starnote','pdf'),'pdf');
  assert.equal(defaultTarget('starnote','starnote'),'');
  assert.equal(defaultTarget(null,'starnote'),'');
});

test('HiNote rejects missing and invalid ink and duplicate page numbers',async()=>{
  const files=new Map([root,['pages/a.jhinote',record(1,{attachment:[{filePath:'/x.bin'}]})]]);
  await assert.rejects(importHiNote(files,'x'),/缺少/);
  files.set('files/x.bin',new Uint8Array(20));
  await assert.rejects(importHiNote(files,'x'),/笔迹/);
  files.set('pages/a.jhinote',record(1));
  files.set('pages/b.jhinote',record(1));
  await assert.rejects(importHiNote(files,'x'),/重复/);
});

test('HiNote identifies unreadable ink on its sorted page in the failure report',async()=>{
  const files=new Map([root,['pages/a.jhinote',record(2,{attachment:[{id:'ink',filePath:'/x.bin'}]})],
    ['pages/b.jhinote',record(1)]]);
  for (const reason of [/缺少引用的附件/,/不支持的华为笔迹文件/]) {
    await assert.rejects(convert(new File([zipStore([...files])],'sample.hinote'),'pdf'),error=>{
      assert.equal(error.report.visualPreservation,'failed');
      const [issue]=error.report.failureObjects;
      assert.equal(issue.page,2);
      assert.equal(issue.type,'华为笔迹');
      assert.equal(issue.sourceObjectId,'ink');
      assert.match(issue.reason,reason);
      return true;
    });
    files.set('files/x.bin',new Uint8Array(20));
  }
});

test('HiNote reports a zero-sample stroke with its page and source ID',async()=>{
  const ink=new Uint8Array(404);
  const view=new DataView(ink.buffer);
  ink.set(new TextEncoder().encode('PENCILENGINE'));
  view.setUint32(16,65536);
  view.setUint32(112,1);
  view.setUint32(128,600);
  const start=136;
  view.setUint32(start,48);
  view.setUint32(start+8,65536);
  view.setUint32(start+12,180);
  view.setUint32(start+116,2);
  view.setFloat32(start+136,1);
  view.setFloat32(start+144,2);
  view.setUint32(start+168,0);
  view.setUint32(start+172,36);
  view.setUint32(364,40);
  view.setUint32(368,3);
  view.setUint32(376,0);
  const source=zipStore([root,['pages/a.jhinote',record(1,{attachment:[{id:'empty-ink',filePath:'/empty.bin'}]})],
    ['files/empty.bin',ink]]);
  await assert.rejects(convert(new File([source],'empty-ink.hinote'),'pdf'),error=>{
    assert.equal(error.report.status,'failed');
    assert.deepEqual(error.report.failureObjects,[{page:1,type:'华为笔迹',sourceObjectId:'empty-ink',
      reason:'华为笔迹记录不含采样点'}]);
    return true;
  });
});

const sample=process.env.HINOTE_SAMPLE ? await readFile(process.env.HINOTE_SAMPLE) : null;
test('HiNote preserves native brush codes 12 and 13 in an isolated round trip',{skip:!sample},async()=>{
  const model=await importHiNote(await unzip(sample),'Brush QA');
  const annotations=model.pages[0].annotations.filter(item=>[12,13].includes(item.hinotePenCode));
  assert.deepEqual(annotations.map(item=>item.hinotePenCode),[12,13,13,13]);
  const output=await exportHiNote({...model,pages:[{...model.pages[0],annotations}],pageOrder:[1]});
  const saved=await importHiNote(await unzip(output.bytes),'Brush QA');
  assert.equal(saved.pages[0].annotations.length,annotations.length);
  assert.deepEqual(output.brushChanges,[]);
  for (const [i,item] of annotations.entries()) {
    const [target]=output.objectEncoding[i].targetObjects;
    const ink=saved.pages[0].annotations.find(item=>item.targetObjectId===target.targetObjectId);
    assert.equal(ink.hinotePenCode,item.hinotePenCode);
    assert.deepEqual(ink.points,item.points);
    assert.equal(ink.width,item.width);
  }
});

test('HiNote native round trip retains fine ink and pencil and puts airbrush in PDF',{skip:!sample},async()=>{
  const model=await importHiNote(await unzip(sample),'sample');
  const output=await exportHiNote(model,{editableHiNote:true});
  const saved=await importHiNote(await unzip(output.bytes),'sample');
  assert.deepEqual(saved.pages.map(page=>page.size),model.pages.map(page=>page.size));
  assert.equal(output.nativeStrokes,10);
  assert.equal(output.flattenedObjects,10);
  assert.ok(output.warnings.some(warning=>warning.includes('8 个可写入原生层的对象')));
  assert.ok(saved.pages.every(page=>page.paper));
  assert.equal(output.objectEncoding.filter(row=>row.reason==='保留遮挡顺序').length,8);
  assert.equal(output.objectEncoding.filter(row=>row.reason==='PDF 底图保留喷枪渐变').length,2);
  for (const [i,page] of model.pages.entries()) {
    const rows=output.objectEncoding.filter(row=>row.page===i+1 && row.method==='native-layer');
    const after=new Map(saved.pages[i].annotations.map(item=>[item.targetObjectId,item]));
    assert.equal(after.size,rows.length);
    for (const row of rows) {
      const ink=page.annotations[row.modelObject-1];
      assert.equal(row.sourceObjectId,ink.sourceId);
      assert.equal(row.targetObjects.length,1);
      const [target]=row.targetObjects;
      assert.equal(target.page,i+1);
      const readback=after.get(target.targetObjectId);
      assert.ok(readback);
      assert.equal(readback.hinotePenCode,target.penCode);
      after.delete(target.targetObjectId);
      assert.equal(readback.brush,ink.brush);
      assert.equal(readback.color,ink.color);
      assert.ok(Math.abs(readback.opacity-ink.opacity)<1e-6);
      assert.equal(readback.points.length,ink.points.length);
      ink.points.forEach(([x,y],k)=>{
        assert.ok(Math.hypot(x-readback.points[k][0],y-readback.points[k][1])<1e-4);
        assert.ok(Math.abs(ink.width*ink.widthFactors[k]-readback.width*readback.widthFactors[k])<1e-6);
      });
    }
    assert.equal(after.size,0);
  }
});
test('HiNote 1.0.5 native sample across all target formats',{skip:!sample},async()=>{
  const file=new File([sample],'sample.hinote');
  const model=await importHiNote(await unzip(file),'sample');
  const strokes=p=>p.annotations.filter(a=>a.kind==='stroke');
  assert.equal(model.pages.flatMap(strokes).reduce((n,s)=>n+s.points.length,0),1166);
  assert.equal(model.pages[0].paper,null);
  assert.equal(model.pages[1].paper.index,0);
  for (const target of targets('hinote')) {
    const {bytes,pages,report,note}=await convert(file,target,{editableText:true});
    assert.equal(pages,2);
    assert.deepEqual(report.omittedAttachments.map(item=>item.sourceType),[6]);
    if (target==='starnote') {
      const result=await importStarNote(await unzip(bytes),'sample');
      assert.equal(result.pages.length,2);
      assert.ok(result.pages.every(page=>page.paper));
      assert.deepEqual(result.pages.map(page=>page.annotations.length),[9,1]);
      const seen=new Set();
      let pencilCount=0;
      for (const trace of report.objectEncoding.filter(item=>item.method==='native-layer')) {
        const original=model.pages[trace.page-1].annotations[trace.object-1];
        assert.equal(original.kind,'stroke');
        assert.equal(trace.targetObjects.length,1);
        const [{page,targetObjectId}]=trace.targetObjects;
        assert.equal(page,trace.page);
        assert.ok(!seen.has(targetObjectId));
        seen.add(targetObjectId);
        const label=`StarNote page ${page}, source object ${trace.object}`;
        const ink=strokes(result.pages[page-1]).find(item=>item.sourceId===targetObjectId);
        assert.ok(ink,label);
        assert.equal(ink.color,original.color,label);
        assert.equal(ink.opacity,Math.round(original.opacity*255)/255,label);
        assert.ok(Math.abs(ink.width-original.width)<1e-4,label);
        assert.equal(ink.points.length,original.points.length,label);
        original.points.forEach(([x,y],index)=>{
          const [actualX,actualY]=ink.points[index];
          assert.ok(Math.hypot(actualX-x,actualY-y)<1e-4,`${label}, point ${index}`);
          const originalWidth=original.width*(original.widthFactors?.[index]??1);
          const actualWidth=ink.width*(ink.widthFactors?.[index]??1);
          assert.ok(Math.abs(actualWidth-originalWidth)<1e-4,`${label}, width ${index}`);
        });
        if (original.brush==='pencil') {
          assert.equal(ink.brush,'pencil',label);
          pencilCount++;
        }
      }
      assert.equal(seen.size,10);
      assert.ok(pencilCount>0);
      assert.equal(report.pdfLayerObjects,10);
      assert.equal(report.pdfBackgrounds.find(item=>item.page===1)?.method,'rebuilt');
      assert.match(note,/[12] 页使用重建的 PDF 底图/);
      assert.equal(report.objectEncoding[0].method,'pdf-layer');
      assert.match(report.objectEncoding[0].reason,/默认字体/);
      assert.equal(report.appVerification,'not-tested');
      continue;
    }
    if (target==='pdf') {
      assert.equal((await readPdf(bytes)).getPageCount(),2);
      continue;
    }
    if (target==='marginpkg') {
      const archive=await unzip(bytes);
      const result=await importMarginNote(archive,'sample');
      assert.equal(result.pages.length,2);
      assert.ok(result.pages.every(page=>page.paper));
      assert.equal(report.modelObjects.total,20);
      assert.equal(report.pdfLayerObjects,20);
      assert.equal(report.nativeObjects.total,0);
      assert.equal(report.nativeCards,1);
      assert.match(note,/1 个文本对象另写入 MarginNote 卡片/);
      const localized=english(pages+' 页 · '+note);
      assert.match(localized,/0 native page objects, 20 complete objects merged into the PDF background, 1 object is also partly retained in the PDF background/);
      assert.match(localized,/1 text object also saved as a MarginNote card/);
      assert.ok(!/\p{Script=Han}/u.test(localized),localized);
      const initSql=(await import('../src/vendor/sql-wasm-node.js')).default;
      const {Database}=await initSql();
      const [,database]=[...archive].find(([path])=>path.endsWith('.marginnotes'));
      const db=new Database(database);
      try {
        const [cards]=db.exec('SELECT ZSTARTPAGE,ZENDPAGE,ZNOTES_TEXT FROM ZBOOKNOTE WHERE ZTYPE=256');
        assert.deepEqual(cards.values,[[1,1,'Test']]);
      } finally {db.close();}
      continue;
    }
    const result=await readers[target](await unzip(bytes),'sample');
    if (target==='goodnotes') {
      assert.deepEqual(result.pages.map(p=>strokes(p).length),[9,1]);
      assert.deepEqual(result.pages[1].size,model.pages[1].size);
      assert.ok(result.pages.every(page=>page.paper));
      assert.equal(report.pdfLayerObjects,10);
      assert.equal(report.encodedObjects,10);
      const sprays=report.objectEncoding.filter(row=>row.reason?.includes('喷枪'));
      assert.equal(sprays.length,2);
      assert.ok(sprays.every(row=>row.page===1 && row.method==='pdf-background' && !row.targetObjects.length));
      assert.equal(report.objectEncoding.filter(row=>row.reason?.includes('遮挡顺序')).length,8);
      for (const trace of report.objectEncoding.filter(row=>row.method==='native-layer')) {
        const source=model.pages[trace.sourcePage-1].annotations[trace.modelObject-1];
        const [target]=trace.targetObjects;
        const reopened=result.pages[trace.page-1].annotations.find(item=>item.targetObjectId===target.targetObjectId);
        assert.ok(reopened);
        assert.equal(reopened.blend,!!source.blend);
        assert.ok(Math.abs(reopened.opacity-source.opacity)<1e-6);
        assert.equal(reopened.color,source.color);
        assert.equal(reopened.points.length,source.points.length);
        source.points.forEach(([x,y],i)=>{
          const [u,v]=reopened.points[i];
          assert.ok(Math.hypot(x-u,y-v)<.001);
          const before=source.width*(source.widthFactors?.[i]??1);
          const after=reopened.width*(reopened.widthFactors?.[i]??1);
          assert.ok(Math.abs(before-after)<.001);
        });
      }
      continue;
    }
    assert.deepEqual(result.pages.map(p=>strokes(p).length),[17,1]);
    const objects=result.pages[0].annotations;
    assert.deepEqual(objects.filter(a=>a.kind==='text').map(a=>a.text),['Test']);
    assert.equal(objects.filter(a=>a.kind==='image').length,1);
    assert.ok(result.pages[1].paper);
    const [x,y]=strokes(model.pages[1])[0].points[0];
    const [u,v]=strokes(result.pages[1])[0].points[0];
    assert.ok(Math.hypot(x-u,y-v)<.1,target);
  }
});

test('Huawei mixed font runs keep Unicode ranges, style and alpha',async()=>{
  const files=new Map([root,['pages/a.jhinote',record(1,{pageElement:[{
    positionX:0,positionY:0,width:.5,height:.3,elementType:0,contentText:'中😀&',
    html:'<note><hw_font size="2"><b>中😀</b><font color="#80ff0000">&amp;</font></hw_font></note>'
  }]})]]);
  const {runs}=(await importHiNote(files,'x')).pages[0].annotations[0];
  assert.equal(runs[0].bold,true);
  assert.equal(runs[1].start,2);
  assert.equal(runs[1].color,'#ff0000');
  assert.equal(runs[1].opacity,128/255);
});

test('Huawei writer preserves variable width, native marker, layer order and attachment hashes',async()=>{
  const {exportHiNote}=await import('../src/hinote-export.js');
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const {gunzipSync}=await import('node:zlib');
  const {createHash}=await import('node:crypto');
  const line=stroke([[20,25],[24,77]],[1,3],'#734612',1);
  const marker=stroke([[10,13],[12,38]],[9,9],'#ffee00',.45);
  const text={kind:'text',rect:[30,30,150,110],fontSize:14,text:'A&B',color:'#111111'};
  const model=documentModel('demo',[sheet([300,400],null,[line,text,marker])]);
  assert.equal((await exportHiNote(model)).nativeStrokes,2);
  const result=await exportHiNote(model,{editableHiNote:true});
  const overlapping={...line,points:[[35,40],[42,60]]};
  const spray={...marker,airbrush:true,points:[[40,50],[60,50]]};
  const layered=await exportHiNote(documentModel('Overlaps',[sheet([300,400],null,[line,overlapping,text,spray,marker])]),{editableHiNote:true});
  const reopened=await importHiNote(await unzip(layered.bytes),'Overlaps');
  assert.equal(layered.flattenedObjects,3);
  assert.equal(layered.nativeText,0);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.color),[line.color,marker.color]);
  const multiply={...marker,blend:true,points:[[18,48],[26,48]]};
  const mixed=documentModel('Multiply',[sheet([300,400],null,[line,multiply,marker])]);
  for (const editableHiNote of [false,true]) {
    const result=await exportHiNote(mixed,{editableHiNote});
    assert.equal(result.flattenedObjects,2);
    assert.equal(result.nativeStrokes,1);
    assert.equal(result.objectEncoding[1].reason,'PDF 底图保留笔迹混合模式');
    const {pages}=await importHiNote(await unzip(result.bytes),'Multiply');
    const [{paper,annotations}]=pages;
    assert.equal(annotations[0].targetObjectId,result.objectEncoding[2].targetObjects[0].targetObjectId);
    assert.equal(annotations.length,1);
    const pdfText=Buffer.from(await paper.pdf.save({useObjectStreams:false})).toString('latin1');
    assert.ok(pdfText.includes('/BM /Multiply'));
  }
  const files=await unzip(result.bytes);
  const sha=b=>createHash('sha256').update(b).digest('hex');
  const md=JSON.parse(gunzipSync(files.get('custom_md.jhinote'))).customMdContents;
  for(const [name,bytes] of files) if(name.startsWith('files/'))
    assert.equal(md.find(m=>m.fileNameMdStr===sha(name.slice(6))).fileMdStr,sha(bytes));
  const [label,...ink]=(await importHiNote(files,'demo')).pages[0].annotations;
  assert.equal(label.text,text.text);
  assert.equal(ink.length,2);
  for(const [i,original] of [line,marker].entries()){
    assert.equal(ink[i].color,original.color);
    assert.ok(Math.abs(ink[i].opacity-original.opacity)<1e-5);
    original.points.forEach(([x,y],j)=>{
      assert.ok(Math.hypot(ink[i].points[j][0]-x,ink[i].points[j][1]-y)<1e-4);
      assert.ok(Math.abs(ink[i].width*ink[i].widthFactors[j]-original.width*original.widthFactors[j])<1e-4);
    });
  }
});

test('Huawei reports font substitution and keeps unsupported text alignment off the native layer',async()=>{
  const {sheet,documentModel}=await import('../src/model.js');
  const label={kind:'text',rect:[30,30,44,50],fontSize:12,text:'AB',fontKey:'Helvetica'};
  const center={...label,rect:[20,80,120,100],align:'center'};
  for (const editableHiNote of [false,true]) {
    const model=documentModel('Text QA',[sheet([600,800],null,[center,label])]);
    const out=await exportHiNote(model,{editableHiNote});
    assert.equal(out.nativeText,1);
    assert.equal(out.fontSubstitutions,1);
    assert.equal(out.approximateObjects,1);
    assert.equal(out.objectEncoding[0].method,'pdf-background');
    assert.deepEqual(out.objectEncoding[1].fontSubstitution,{from:'Helvetica',to:'target-default'});
    const {pages}=await importHiNote(await unzip(out.bytes),'Text QA');
    const [reopened]=pages[0].annotations;
    assert.equal(reopened.targetObjectId,out.objectEncoding[1].targetObjects[0].targetObjectId);
    assert.equal(reopened.text,label.text);
    assert.ok(reopened.rect.slice(0,2).every((value,i)=>Math.abs(value-label.rect[i])<1e-7));
  }
});

test('Huawei preserves MarginNote font appearance by default and offers editable text',async()=>{
  const {sheet,documentModel}=await import('../src/model.js');
  const label={kind:'text',text:'Margin note',rect:[30,30,130,50],fontSize:12,fontKey:'Helvetica'};
  const ink={kind:'stroke',line:'solid',points:[[30,100],[60,100]],width:2,color:'#000000',opacity:1};
  const model={...documentModel('Text QA',[sheet([600,800],null,[label,ink])]),sourceFormat:'marginpkg'};
  const visual=await exportHiNote(model);
  assert.equal(visual.nativeText,0);
  assert.equal(visual.fontSubstitutions,0);
  assert.match(visual.objectEncoding[0].reason,/源字体/);
  const [page]=(await importHiNote(await unzip(visual.bytes),model.name)).pages;
  assert.ok(page.paper?.pdf);
  assert.deepEqual(page.annotations.map(item=>item.kind),['stroke']);
  const editable=await exportHiNote(model,{editableHiNote:true});
  assert.equal(editable.nativeText,1);
  assert.deepEqual(editable.objectEncoding[0].fontSubstitution,{from:'Helvetica',to:'target-default'});
});

test('Huawei text round trips remove export padding from all four frame edges',async()=>{
  const {sheet,documentModel}=await import('../src/model.js');
  const multiline={kind:'text',rect:[114,793,510,880],fontSize:24,text:'First line\nSecond line\nThird line'};
  const single={...multiline,rect:[80,540,548,584],fontSize:36,text:'Single line'};
  const labels=[multiline,single];
  const model=documentModel('Text frame QA',[sheet([834.24,1078.825],null,labels)]);
  const result=await exportHiNote(model);
  assert.equal(result.nativeText,labels.length);
  const {pages}=await importHiNote(await unzip(result.bytes),'Text frame QA');
  for (const [i,label] of labels.entries()) {
    const reopened=pages[0].annotations[i];
    assert.equal(reopened.text,label.text);
    assert.ok(Math.abs(reopened.fontSize-label.fontSize)<1e-7);
    assert.ok(reopened.rect.every((value,j)=>Math.abs(value-label.rect[j])<1e-7),
      `Expected ${label.rect}, got ${reopened.rect}`);
  }
});

test('Huawei fine ink retains sub-point widths after repeated exports',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const widths=[0,.02,.21,.8];
  const thin={...stroke([[20,25],[23,28],[25,30],[30,35]],widths,'#172839',1),brush:'fine-pen'};
  let model=documentModel('Width QA',[sheet([600,800],null,[thin])]);
  for (let pass=0;pass<2;pass++) {
    const output=await exportHiNote(model);
    const [target]=output.objectEncoding[0].targetObjects;
    model=await importHiNote(await unzip(output.bytes),'Width QA');
    const [saved]=model.pages[0].annotations;
    assert.equal(saved.targetObjectId,target.targetObjectId);
    assert.equal(saved.brush,'fine-pen');
    assert.equal(saved.points.length,thin.points.length);
    assert.ok(saved.points.every(([x,y],i)=>Math.hypot(x-thin.points[i][0],y-thin.points[i][1])<1e-5));
    assert.equal(saved.widthFactors.length,widths.length);
    for (const [i,width] of widths.entries()) {
      assert.ok(Math.abs(width-saved.width*saved.widthFactors[i])<1e-7);
    }
  }
});

test('Huawei reports a variable pencil mapped to the pressure pen',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const points=[[20,25],[30,35]];
  const variable={...stroke(points,[.2,1.4],'#172839',1),brush:'pencil'};
  const fixed={...stroke(points,[1.4,1.4],'#172839',1),brush:'pencil'};
  const output=await exportHiNote(documentModel('Brush QA',[sheet([600,800],null,[variable,fixed])]));
  const [change]=output.brushChanges;
  assert.equal(output.brushChanges.length,1);
  assert.deepEqual([change.object,change.from,change.to,change.penCode],[1,'pencil','pressure-pen',1]);
  const {pages}=await importHiNote(await unzip(output.bytes),'Brush QA');
  const [saved,unchanged]=pages[0].annotations;
  assert.equal(saved.targetObjectId,change.targetObjectId);
  assert.equal(saved.hinotePenCode,change.penCode);
  assert.equal(unchanged.brush,'pencil');
  assert.equal(unchanged.hinotePenCode,11);
  assert.ok(Math.abs(saved.width*saved.widthFactors[0]-.2)<1e-6);
  assert.ok(Math.abs(saved.width*saved.widthFactors[1]-1.4)<1e-6);
});

test('referenced Huawei M4A is opt-in and copied byte-for-byte to Notability',async()=>{
  const audio=Buffer.alloc(36);
  audio.writeUInt32BE(36,0);audio.write('moov',4);
  audio.writeUInt32BE(28,8);audio.write('mvhd',12);
  audio.writeUInt32BE(1000,28);audio.writeUInt32BE(14350,32);
  const attachment=[{filePath:'recordings/test.m4a',createTime:1700000000000}];
  const source=new File([zipStore([['root.jhinote',gzip({customNoteContent:{attachment}})],
    ['pages/a.jhinote',record(1)],['files/test.m4a',audio]])],'audio.hinote');
  for(const includeRecordings of [false,true]){
    const files=await unzip((await convert(source,'note',{includeRecordings})).bytes);
    const matches=[...files].filter(([path])=>path.endsWith('.m4a'));
    assert.equal(matches.length,Number(includeRecordings));
    if(includeRecordings) assert.ok(audio.equals(matches[0][1]));
  }
});

test('StarNote handwriting keeps pressure, endpoints and separate strokes with continuous Huawei samples',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const line={...stroke([[10,20],[15,22],[17,20]],[.2,1,.4],'#cc0022',1),sourceType:5};
  const geometry={...stroke([[20,20],[25,20]],[.4,.4],'#000000',1),sourceType:40};
  const model={...documentModel('Ink',[sheet([600,800],null,[line,geometry])]),sourceFormat:'starnote'};
  for(const editableHiNote of [true,false]) {
    const out=await exportHiNote(model,{editableHiNote});
    const files=await unzip(out.bytes);
    const bytes=[...files].find(([p])=>p.endsWith('.bin'))[1];
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    const saved=(await importHiNote(files,'Ink')).pages[0].annotations;
    assert.equal(saved.length,2);
    const [ink,edge]=saved;
    assert.equal(edge.points.length,2);
    assert.equal(ink.color,line.color);
    assert.ok(ink.points.length>3);
    for(const [i,[x,y]] of ink.points.entries()) {
      assert.equal(view.getFloat32(136+184+i*36+32),i);
      if(i) assert.ok(Math.hypot(x-ink.points[i-1][0],y-ink.points[i-1][1])<=.651*ink.width*Math.min(ink.widthFactors[i],ink.widthFactors[i-1]));
    }
    line.points.forEach(([x,y],i)=>{
      const j=ink.points.findIndex(([u,v])=>Math.hypot(x-u,y-v)<1e-4);
      assert.ok(Math.abs(ink.width*ink.widthFactors[j]-line.width*line.widthFactors[i])<1e-5);
    });
  }
});

test('StarNote under-content highlights are separate native markers only in editable mode',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const pen=stroke([[10,20],[90,20]],[1,1],'#000000',1);
  const marker={...stroke([[10,20],[90,20]],[3,8],'#ffaa00',.3),sourceType:15,behindContent:true};
  const model={...documentModel('highlight',[sheet([120,100],null,[pen,marker])]),sourceFormat:'starnote'};
  for(const editableHiNote of [true,false]) {
    const result=await exportHiNote(model,{editableHiNote});
    const files=await unzip(result.bytes);
    const saved=await importHiNote(files,'highlight');
    const strokes=saved.pages[0].annotations;
    assert.equal(result.objectEncoding[0].method,'native-layer');
    if(editableHiNote) {
      assert.deepEqual(strokes.map(a=>a.hinotePenCode),[5,2]);
      assert.equal(strokes[0].color,marker.color);
      assert.ok(Math.abs(strokes[0].opacity-.3)<1e-6);
      const bin=[...files].find(([p])=>p.endsWith('.bin'))[1];
      assert.equal(new DataView(bin.buffer,bin.byteOffset).getUint32(136+64),0x01010000);
      assert.equal(result.objectEncoding[1].targetObjects[0].targetObjectId,strokes[0].targetObjectId);
      assert.doesNotMatch(result.warnings.join(' '),/不能单独擦除/);
    } else {
      assert.equal(result.objectEncoding[1].method,'pdf-background');
      assert.deepEqual(strokes.map(a=>a.color),['#000000']);
      assert.match(Buffer.from(await saved.pages[0].paper.pdf.save({useObjectStreams:false})).toString('latin1'),/Multiply/);
    }
  }
});


test('Huawei editable export keeps StarNote highlights below overlapping text',async()=>{
  const {stroke,sheet,documentModel}=await import('../src/model.js');
  const marker=(y)=>({...stroke([[10,y],[90,y]],[6,6],'#ffaa00',.3),sourceType:15,behindContent:true});
  const text={kind:'text',rect:[20,15,85,42],fontSize:14,text:'Above ink',color:'#111111'};
  const model={...documentModel('Overlap',[sheet([120,120],null,[marker(25),marker(75),text])]),sourceFormat:'starnote'};
  const result=await exportHiNote(model,{editableHiNote:true});
  assert.deepEqual(result.objectEncoding.map(trace=>trace.method),['pdf-background','native-layer','native-layer']);
  const {pages}=await importHiNote(await unzip(result.bytes),'Overlap');
  assert.deepEqual(pages[0].annotations.map(item=>item.kind),['text','stroke']);
  assert.equal(pages[0].annotations[1].hinotePenCode,5);
  assert.ok(pages[0].paper.pdf);
});

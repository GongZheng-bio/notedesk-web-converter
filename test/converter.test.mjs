import {importHiNote} from '../src/hinote.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,PDFName,degrees,decodePDFRawStream} from '../src/vendor/pdf-lib.mjs';
import {convert,formats,targets,sourceKind,outputName,zipDownloads} from '../src/converter.js';
import {unzip} from '../src/archive.js';
import {readPdf,pageSize} from '../src/pdf.js';
import {documentModel,sheet,stroke} from '../src/model.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {PlistReal, readPlist, UID} from '../src/plist.js';
import {Wire} from '../src/wire.js';
import {inflateSync} from 'node:zlib';
import {importMarginNote} from '../src/marginnote.js'; const readers={marginpkg:importMarginNote,hinote:importHiNote,freenotes:importFreeNotes,goodnotes:importGoodNotes,note:importNotability};

function backgroundText(pdf,index) {
  const contents=pdf.getPage(index).node.Contents();
  if (!contents) return '';
  return (contents.asArray?.()??[contents]).map(ref=>
    Buffer.from(decodePDFRawStream(pdf.context.lookup(ref)).decode()).toString()).join(' ');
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
for(const a of Object.keys(formats).filter(kind=>kind!=='starnote')) {
  const sourceBytes=matrixPdf.then(async bytes=>a==='pdf'?bytes:(await convert(new File([bytes],'笔记.pdf'),a)).bytes);
  for(const b of targets(a).filter(kind=>kind!=='starnote')) test(a+' → '+b+' retains PDF background and page order',async()=>{
    const {bytes,pages,report}=await convert(new File([await sourceBytes],'笔记.'+a),b);
    assert.equal(pages,2);
    assert.equal(report.pagesWithPdfBackground,2);
    let paper;
    if(b==='pdf') {
      const pdf=await readPdf(bytes);
      assert.deepEqual(pdf.getPages().map(pageSize),[[321,456],[234,654]]);
      paper=pdf.getPages().map((_,index)=>({pdf,index}));
    } else {
      const model=await readers[b](await unzip(bytes),'笔记');
      assert.deepEqual(model.pages.map(page=>page.size),[[321,456],[234,654]]);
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
  });
}

test('PDF → Huawei Notes embeds the original PDF bytes',async()=>{
  const source=await matrixPdf;
  const out=await convert(new File([source],'background.pdf'),'hinote');
  const archive=await unzip(out.bytes);
  const papers=[...archive].filter(([path])=>path.endsWith('_pdf.pdf'));
  assert.equal(papers.length,1);
  assert.deepEqual(papers[0][1],source);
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
  const zip=zipDownloads([{name:first,bytes:Uint8Array.of(1)},{name:second,bytes:Uint8Array.of(2)}]);
  assert.deepEqual([...await unzip(zip)].map(([name,bytes])=>[name,bytes[0]]),[['同名.note',1],['同名 (2).note',2]]);
});

test('Goodnotes native text preserves Unicode, frame, color and size', async () => {
  const text = {kind:'text', text:'手写笔记 😀 {校对}', rect:[12,24,170,54], fontSize:18, color:'#173a7c'};
  const encoded = await exportGoodNotes(documentModel('文字',[sheet([321,456],null,[text])]));
  assert.equal(encoded.nativeText,1);
  const decoded = await importGoodNotes(await unzip(encoded.bytes),'文字');
  assert.deepEqual(decoded.pages[0].annotations,[{...text,opacity:1}]);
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
  assert.deepEqual(reopened.pages.map(page => page.annotations.find(item=>item.kind==='text').text),['脂','糖']);
  assert.deepEqual(reopened.pages[1].annotations.find(item=>item.kind==='image').bytes,picture.bytes);
  const ink = reopened.pages[1].annotations.filter(item=>item.kind==='stroke');
  assert.deepEqual(ink.slice(0,2).map(item=>item.points),[[[20,80],[28,80]],[[34,80],[42,80]]]);
  assert.deepEqual(ink.at(-1).points.at(-1),shape.points.at(-1));
});

test('Goodnotes preserves pencil and fine pen alongside ordinary ink', async () => {
  const items = ['pencil','fine-pen',undefined].map((brush,i)=>({
    ...stroke([[3,i+1],[20,i+2]],[1,1],'#167efa',1),brush,
  }));
  const output=await exportGoodNotes(documentModel('brushes',[sheet([100,100],null,items)]));
  const restored=await importGoodNotes(await unzip(output.bytes),'brushes');
  assert.deepEqual(restored.pages[0].annotations.map(a=>a.brush),items.map(a=>a.brush));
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

test('Notability separates both rails of a FreeNotes double line',async()=>{
  const ink={...stroke([[10,30],[80,30]],[3,3],'#ff0000',1),parallelSpacing:6};
  const out=await exportNotability(documentModel('双线',[sheet([100,100],null,[ink])]));
  assert.equal(out.nativeStrokes,1);
  assert.equal(out.nativeCurves,2);
  const model=await importNotability(await unzip(out.bytes),'双线');
  assert.deepEqual(model.pages[0].annotations.map(item=>Math.round(item.points[0][1])),[27,33]);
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
  const {bytes} = await exportGoodNotes(documentModel('测试',[sheet([321,456],null,[item])]));
  const files = await unzip(bytes);
  const expected = [{...item,opacity:1}];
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
    if(nativeTape){
      assert.equal(items.length,3);
      assert.ok(items.slice(1).every(i=>i.color===tape.color));
    }else assert.ok(items.length>3);
  }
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
  const {pages}=await importNotability(files,'Order');
  assert.deepEqual(pages[0].annotations.map(i=>i.shapeType??i.reviewPattern??i.kind),['stroke','line',1,'rectangle','ellipse']);
  assert.deepEqual(pages[1].annotations.map(i=>i.shapeType??i.kind),['line','stroke','line']);
  assert.equal(pages[0].annotations[3].color,'#1089ac');
  assert.equal(pages[0].annotations[3].width,2);
  assert.equal(pages[0].annotations[3].closed,true);
  assert.equal(pages[0].annotations[4].points[0][0],175);
  assert.ok(Math.abs(Math.max(...pages[1].annotations[0].points.map(p=>p[1]))-220)<.05);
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
});

test('FreeNotes keeps angular StarNote outlines and projected edges in individual editable paths',async()=>{
  const make=points=>({...stroke(points,points.map(()=>1),'#884400',1),sourceType:40});
  const trapezoid={...make([[10,10],[40,10],[50,30],[10,30],[10,10]]),starGeometry:'trapezoid'};
  const edge=make([[30,50],[40,60],[20,60]]);
  const doc=documentModel('Corners',[sheet([791,1100],null,[trapezoid,edge])]);
  doc.sourceFormat='starnote';
  const out=await exportFreeNotes(doc);
  const restored=(await importFreeNotes(await unzip(out.bytes),'Corners')).pages[0].annotations;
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
    line:'dashed',dashPattern:[10,10],dashPhase:4};
  const dots={...stroke([[20,120],[39,120]],[2,2],'#123456',1),line:'dotted',dashPattern:[0,9]};
  const page={...sheet([612,803.25],null,[pressure,dots]),paperTemplate:'notability-legacy-grid'};
  const out=await exportFreeNotes(documentModel('Dash QA',[page]));
  const model=await importFreeNotes(await unzip(out.bytes),'Dash QA');
  const ink=model.pages[0].annotations;
  assert.equal(out.flattenedObjects,0);
  const runs=ink.filter(item=>item.color===pressure.color);
  assert.deepEqual(runs.map(({points})=>[points[0][0],points.at(-1)[0]]),[[20,26],[36,46],[56,60]]);
  // The native grid width compensation doubles the source width plus a two-unit offset for broad strokes.
  assert.ok(Math.abs(runs[1].widthFactors[0]*runs[1].width-4.6)<1e-6);
  assert.deepEqual(ink.filter(item=>item.color===dots.color).map(({points})=>points[0][0]),[20,29,38]);
});

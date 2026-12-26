import {importHiNote} from '../src/hinote.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,degrees} from '../src/vendor/pdf-lib.mjs';
import {convert,formats,targets,sourceKind,outputName,zipDownloads} from '../src/converter.js';
import {unzip} from '../src/archive.js';
import {readPdf,pageSize} from '../src/pdf.js';
import {documentModel,sheet,stroke} from '../src/model.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes,importGoodNotes} from '../src/goodnotes.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {PlistReal, readPlist} from '../src/plist.js';
import {Wire} from '../src/wire.js';
import {inflateSync} from 'node:zlib';
import {importMarginNote} from '../src/marginnote.js'; const readers={marginpkg:importMarginNote,hinote:importHiNote,freenotes:importFreeNotes,goodnotes:importGoodNotes,note:importNotability};

test('all advertised directions preserve page order and rotated physical sizes', async () => {
  const pdf=await PDFDocument.create();
  pdf.addPage([321,456]);
  const rotated=pdf.addPage([654,234]);
  rotated.setRotation(degrees(90));
  rotated.setCropBox(12,23,500,190);
  rotated.drawText('searchable text');
  const source=await pdf.save();
  for(const a of Object.keys(formats)) {
    const bytes=a==='pdf'?source:(await convert(new File([source],'笔记.pdf'),a)).bytes;
    for(const b of targets(a)) {
      const {bytes:out,pages}=await convert(new File([bytes],'笔记.'+a),b);
      assert.equal(pages,2);
      if(b==='pdf') {
        const reopened=await readPdf(out);
        assert.deepEqual(reopened.getPages().map(pageSize),[[321,456],[234,654]]);
        assert.deepEqual(reopened.getPage(1).getCropBox(),{x:12,y:23,width:500,height:190});
      } else {
        const model=await readers[b](await unzip(out),'笔记');
        assert.deepEqual(model.pages.map(page=>page.size),[[321,456],[234,654]]);
      }
    }
  }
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,PDFName,degrees,rgb,decodePDFRawStream} from '../src/vendor/pdf-lib.mjs';
import {convert} from '../src/converter.js';
import {readPdf} from '../src/pdf.js';
import {documentModel,sheet} from '../src/model.js';
import {liftPdfObjects} from '../src/pdf-objects.js';
import {pageSize} from '../src/pdf.js';
import {unzip} from '../src/archive.js';
import {importGoodNotes} from '../src/goodnotes.js';
import {importNotability} from '../src/notability.js';
import {importFreeNotes} from '../src/freenotes.js';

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

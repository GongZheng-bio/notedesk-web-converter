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
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([400,300]);
  const c=pdf.context;
  page.node.set(PDFName.of('Contents'),c.register(c.flateStream(new Uint8Array())));
  const annots=[
    c.obj({Type:'Annot',Subtype:'Ink',InkList:[[40,40,80,80,120,40]],C:[1,0,0],BS:{W:3}}),
    c.obj({Type:'Annot',Subtype:'Line',L:[150,50,250,50],C:[0,0,1],BS:{W:2}}),
    c.obj({Type:'Annot',Subtype:'Square',Rect:[260,40,320,100],C:[0,1,0],BS:{W:2}}),
    c.obj({Type:'Annot',Subtype:'Circle',Rect:[330,40,390,100],C:[1,0,1],BS:{W:2}}),
  ];
  page.node.set(PDFName.of('Annots'),c.obj(annots.map(x=>c.register(x))));
  return new File([await pdf.save()],'annots.pdf');
}
test('PDF annotation extraction',async()=>{
  const source=await annotationSample();
  const bytes=new Uint8Array(await source.arrayBuffer());
  const pdf=await readPdf(bytes);
  const model=documentModel('annots',pdf.getPages().map((p,index)=>sheet(pageSize(p),{pdf,index})),bytes);
  await liftPdfObjects(model,pdf);
  assert.deepEqual(model.pages[0].annotations.map(x=>x.kind),['stroke','stroke','shape','shape']);
  assert.equal(model.pages[0].annotations[2].shapeType,'rectangle');
  assert.equal(model.pages[0].annotations[3].shapeType,'ellipse');
});

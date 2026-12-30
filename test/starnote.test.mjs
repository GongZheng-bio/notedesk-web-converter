import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zipStore} from '../src/archive.js';
import {identifyNoteArchive} from '../src/note-kind.js';
import {sourceKind,targets} from '../src/formats.js';
test('note recognition checks contents and rejects malformed or mixed packages',async()=>{
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const direct=zipStore([['doc/note/pb/note_info',info]]);
  const wrap=(payload, version=2)=>zipStore([['extraInfo',jsonBytes({version})],['sample.note',payload]]);
  const native=await exportNotability(documentModel('fixture',[sheet([320,480])]));
  const session=[...(await unzip(native.bytes))].find(([name])=>name.endsWith('/Session.plist'));
  assert.equal(sourceKind('anything.note'),null);
  assert.ok(!targets('starnote').includes('starnote'));
  assert.equal(await identifyNoteArchive(wrap(direct)),'starnote');
  assert.equal(await identifyNoteArchive(direct),'starnote');
  assert.equal(await identifyNoteArchive(native.bytes),'note');
  const options={editablePdf:false};
  for(const [bytes,expected] of [[direct,'starnote'],[native.bytes,'note']]) {
    const result=await convert(new File([bytes],'same-name.bin'),'pdf',options);
    assert.equal(result.report.source,expected);
    assert.equal(result.pages,1);
  }
  for(const malformed of [new Uint8Array(),wrap(new Uint8Array()),wrap(direct,99),
    zipStore([['other.txt',Uint8Array.of(1)]]),zipStore([['Document/Session.plist',Uint8Array.of(1)]]),
    zipStore([['doc/note/pb/note_info',Uint8Array.of(1)]]),zipStore([['doc/note/pb/note_info',info],session])]) {
    await assert.rejects(identifyNoteArchive(malformed));
  }
});
test('private StarNote sample can be identified when present',async()=>{
 try { const bytes=new Uint8Array(await readFile(new URL('../../参考笔记/starnote原生文件导出.note',import.meta.url))); assert.equal(await identifyNoteArchive(bytes),'starnote'); }
 catch(error) { if(error.code==='ENOENT') return; throw error; }
});

import {convert,verifyExportReadback} from '../src/converter.js';
import {documentModel,sheet} from '../src/model.js';
import {field,Wire} from '../src/wire.js';
import {concat,jsonBytes,unzip} from '../src/archive.js';
import {importStarNote} from '../src/starnote.js';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes} from '../src/goodnotes.js';
import {exportNotability} from '../src/notability.js';
import {drawFeatures} from '../src/starnote-geometry.js';
test('StarNote property dash intervals become editable segments before transformation',()=>{
  const output=[];
  drawFeatures({features:[{geometry:{type:'LineString',coordinates:[[0,0],[25,0]]},properties:{subType:'Line',strokeAttr:{enableColor:true,width:2},lineStyle:{type:1,phase:0,dashLineIntervals:[5,5]}}}]},([x,y])=>[x*2,y*2],(points,style,options)=>output.push({points,options}));
  assert.deepEqual(output.map(p=>p.points),[[[0,0],[10,0]],[[20,0],[30,0]],[[40,0],[50,0]]]);
  assert.ok(output.every(p=>p.options.line==='solid'&&!p.options.closed));
});
test('StarNote geometry keeps dashed strokes, samples smooth brackets, and scales arrow heads',()=>{
  const emitted=[];
  const feature=(subType,coordinates,lineStyle='solid')=>({geometry:{type:'LineString',coordinates},properties:{subType,strokeAttr:{width:2,enableColor:true,lineStyle}}});
  drawFeatures({features:[feature('Line',[[0,0],[100,0]],'dashed'),feature('Bracket',[[0,0],[100,100],[0,200]]),feature('DirectionLine',[[0,0],[100,0]])]},p=>p,(points,style,options)=>emitted.push({points,style,options}));
  assert.equal(emitted[0].options.line,'dashed');
  const bracket=emitted[1].points;
  assert.ok(bracket.length>20);
  assert.ok(bracket.some((p,i)=>i>1&&i<bracket.length-1&&Math.abs(p[0]-bracket[i-1][0])>0.01));
  const arrow=emitted.slice(2).map(x=>x.points);
  assert.equal(arrow.length,2);
  assert.ok(Math.abs(Math.hypot(...arrow[1][0].map((v,i)=>v-arrow[1][1][i]))-24)<1e-6);
});
test('StarNote bracket uses source control-point order with central cusp and bottom endpoints',()=>{
  const output=[];
  drawFeatures({features:[{geometry:{type:'MultiPoint',coordinates:[[0,200],[20,10],[20,390]]},properties:{subType:'Bracket',strokeAttr:{enableColor:true,width:2}}}]},p=>p,(points)=>output.push(points));
  assert.equal(output.length,1);
  assert.deepEqual(output[0][0],[30,0]);
  assert.deepEqual(output[0].at(-1),[30,400]);
  assert.deepEqual(output[0][Math.floor(output[0].length/2)],[0,200]);
});
test('StarNote brace keeps straight shoulders after nonuniform scaling',()=>{
  const geometry={type:'MultiPoint',coordinates:[[0,200],[20,10],[20,390]]};
  const properties={subType:'Bracket',strokeAttr:{enableColor:true,width:2}};
  const lines=[];
  drawFeatures({features:[{geometry,properties}]},([x,y])=>[x*2+3,y/2+1],points=>lines.push(points));
  const [points]=lines;
  assert.deepEqual(points[0],[63,-4]);
  const i=points.length>>1;
  assert.deepEqual(points.slice(i-2,i+3),[[43,6],[43,81],[3,101],[43,121],[43,196]]);
  assert.deepEqual(points.at(-1),[63,206]);
});
test('StarNote groups keep text above its plate and report omitted source rows independently of expanded paths',async()=>{
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const row=(id,type,...rest)=>field(1,concat([field(1,id),field(12,type),field(7,jsonBytes({left:100,top:200,right:300,bottom:400})),...rest]));
  const line={geometry:{type:'LineString',coordinates:[[1,2],[3,4]]},properties:{strokeAttr:{width:2,enableColor:true}}};
  const data=concat([row('caption',16,field(13,'pair'),field(9,jsonBytes({textSize:20,fontFace:'Helvetica'})),field(10,'abc')),
    row('plate',298997141,field(13,'pair')),row('removed',2,field(15,1)),row('unsupported',999),
    row('geometry',40,field(8,jsonBytes({values:[2,0,10,0,2,20]})),field(20,jsonBytes({featureCollection:JSON.stringify({features:[line,line]})})))]);
  const nested=zipStore([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',data]])]]);
  const m=await importStarNote(new Map([['extraInfo',jsonBytes({version:2})],['test.note',nested]]),'fixture');
  assert.deepEqual(m.sourceObjects.map(o=>o.outputs),[1,1,0,2]);
  assert.match(m.warnings.join(' '),/1 个页面对象未导入/);
  const archive=zipStore([['extraInfo',jsonBytes({version:2})],['test.note',nested]]);
  await assert.rejects(convert(new File([archive],'fixture.note'),'note'),error=>{
    assert.equal(error.report.unidentifiedObjects,1);
    assert.equal(error.report.sourceObjects.length,4);
    assert.deepEqual(error.report.failureObjects,[{page:1,type:'StarNote 对象 999',sourceObjectId:'unsupported',reason:'未识别的 StarNote 对象类型'}]);
    return true;
  });
  const broken=zipStore([
    ['doc/note/pb/note_info',info],
    ['doc/shape/p#r#1.zip',zipStore([['rows',concat([data,row('missing-ink',2)])]])],
  ]);
  const brokenFile=new File([zipStore([['extraInfo',jsonBytes({version:2})],['test.note',broken]])],'broken.note');
  await assert.rejects(convert(brokenFile,'note'),error=>{
    assert.equal(error.report.unidentifiedObjects,1);
    assert.deepEqual(error.report.failureObjects.map(({page,sourceObjectId})=>[page,sourceObjectId]),
      [[1,'unsupported'],[1,'missing-ink']]);
    assert.equal(error.report.sourceObjects.at(-1).status,'failed');
    assert.match(error.report.failureObjects[1].reason,/缺少笔迹点/);
    return true;
  });
  const a=m.pages[0].annotations;
  assert.deepEqual(a.map(i=>i.sourceId),['plate','caption','geometry','geometry']);
  assert.deepEqual(a[2].points[0],[12,24].map(n=>n*(72/254)));
  for(const exporter of [exportGoodNotes,exportFreeNotes,exportNotability]) {
    const out=await exporter(m,{editableText:true});
    assert.deepEqual([out.nativeImages,out.nativeText,out.nativeStrokes],[1,1,2]);
  }
});

test('StarNote blocks export and rolls back a geometry object with an unknown visible feature',async()=>{
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const line={geometry:{type:'LineString',coordinates:[[10,20],[30,40]]},
    properties:{strokeAttr:{width:2,enableColor:true}}};
  const file=feature=>{
    const features=[line,{geometry:{type:'FeatureCollection',features:[feature]}}];
    const row=field(1,concat([field(1,'mixed-geometry'),field(12,40),
      field(7,jsonBytes({left:0,top:0,right:300,bottom:300})),
      field(20,jsonBytes({featureCollection:JSON.stringify({features})}))]));
    const note=zipStore([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',row]])]]);
    return new File([note],'geometry.note');
  };
  const result=await convert(file(line),'freenotes');
  assert.equal(result.report.sourceObjects[0].outputs,2);
  assert.equal(result.report.encodedObjects,2);

  const unknownFeatures=[
    {...line,geometry:{...line.geometry,type:'FutureBezier'},properties:{...line.properties,subType:'Line'}},
    {...line,properties:{...line.properties,subType:'FutureBezier'}},
  ];
  for(const feature of unknownFeatures) {
    await assert.rejects(convert(file(feature),'freenotes'),({report})=>{
      assert.equal(report.status,'failed');
      assert.equal(report.sourceObjects[0].status,'failed');
      assert.equal(report.sourceObjects[0].outputs,0);
      assert.deepEqual(report.failureObjects.map(({page,sourceObjectId})=>[page,sourceObjectId]),[[1,'mixed-geometry']]);
      assert.match(report.failureObjects[0].reason,/子图形 2.1.*FutureBezier/);
      return true;
    });
  }
});

test('StarNote uses a supplied full-page PDF for an unresolved object and keeps the other page editable',async()=>{
  const {PDFDocument,PDFName,StandardFonts,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const {importFreeNotes}=await import('../src/freenotes.js');
  const {english}=await import('../src/language.js');
  const pageInfoMap={a:{width:1000,height:1500},b:{width:1000,height:1500}};
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap})),field(20,jsonBytes({pageNameList:['a','b']}))]));
  const row=(id,type,...rest)=>field(1,concat([field(1,id),field(12,type),
    field(7,jsonBytes({left:50,top:50,right:300,bottom:150})),...rest]));
  const caption=row('caption',16,field(9,jsonBytes({textSize:24,fontFace:'Helvetica'})),field(10,'Editable'));
  const size=[1000,1500].map(n=>n*72/254);
  const background=async({missingPage=false,wrongSize=false,blank=false,overlay=false}={})=>{
    const pdf=await PDFDocument.create();
    const first=pdf.addPage(size);
    if (!missingPage) {
      const page=pdf.addPage(wrongSize ? [...size].reverse() : size);
      if (!blank) page.drawText(overlay ? 'Unresolved object PDF appearance' : 'Source background',
        {font:await pdf.embedFont(StandardFonts.Helvetica),x:20,y:100});
      if (overlay) page.node.addAnnot(pdf.context.register(pdf.context.obj({
        Type:'Annot',Subtype:'Link',Rect:[15,20,80,40],Dest:[first.ref,'Fit'],
      })));
    }
    return pdf.save();
  };
  const sourcePaper=await background();
  const virtual=field(1,concat([field(1,'b'),field(9,'import_pdf'),
    field(10,'document/doc/resource/content/paper.pdf'),field(11,jsonBytes({pageIndex:1}))]));
  const source=new File([zipStore([
    ['doc/note/pb/note_info',info],['doc/virtual/page/pb/pages',virtual],['doc/resource/content/paper.pdf',sourcePaper],
    ['doc/shape/a#x#1.zip',zipStore([['rows',caption]])],
    ['doc/shape/b#x#1.zip',zipStore([['rows',concat([caption,row('unknown',999)])]])],
  ])],'unknown.note');
  for (const [bytes,reason] of [[sourcePaper,/与原底图相同/],[Uint8Array.of(1),/无法读取提供的 PDF/],
    [await background({blank:true}),/没有绘制内容/],[await background({missingPage:true}),/页数/],
    [await background({wrongSize:true}),/尺寸或方向/]]) {
    await assert.rejects(convert(source,'freenotes',{appearancePdf:new File([bytes],'reference.pdf')}),({report})=>{
      assert.equal(report.failureObjects[0].sourceObjectId,'unknown');
      assert.equal(report.failureObjects[1].type,'StarNote 外观 PDF');
      assert.match(report.failureObjects[1].reason,reason);
      return true;
    });
  }
  if (typeof OffscreenCanvas!=='undefined') {
    const invisible=await PDFDocument.load(sourcePaper);
    invisible.getPage(1).drawRectangle({x:500,y:500,width:20,height:20});
    const invisibleBytes=await invisible.save();
    await assert.rejects(convert(source,'freenotes',{appearancePdf:new Blob([invisibleBytes])}),error=>
      error.report.failureObjects.some(issue=>issue.page===2 && /渲染后与原底图相同/.test(issue.reason)));
  }
  const result=await convert(source,'freenotes',{appearancePdf:new File([await background({overlay:true})],'reference.pdf')});
  assert.equal(result.report.unidentifiedObjects,1);
  assert.equal(result.report.pdfBackgroundObjects,2);
  assert.equal(result.report.appearancePages[0].page,2);
  assert.deepEqual(result.report.objectEncodingSummary,{
    sourceObjectsWithNativeRecords:1,sourceObjectsSplitIntoNativeRecords:0,sourceObjectsWithChangedRecordType:0,
  });
  assert.equal(result.report.appearancePages[0].objects[0].sourceObjectId,'unknown');
  assert.equal(result.report.sourceObjects.find(item=>item.sourceId==='unknown').representation,'companion-pdf-page');
  assert.match(english('2 页 · '+result.note),/Pages 2 use the supplied StarNote PDF/);
  const restored=await importFreeNotes(await unzip(result.bytes),'unknown');
  assert.equal(restored.pages[0].annotations[0].text,'Editable');
  assert.equal(restored.pages[1].annotations.length,0);
  const {pdf,index}=restored.pages[1].paper;
  const link=pdf.context.lookup(pdf.getPage(index).node.Annots().get(0));
  assert.equal(link.lookup(PDFName.of('Dest')).get(0),pdf.getPage(restored.pages[0].paper.index).ref);
  assert.equal(result.report.omittedLinks,0);
  const content=pdf.getPage(index).node.Contents().asArray().map(ref=>
    new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join(' ');
  assert.match(content,new RegExp(Buffer.from('Unresolved object PDF appearance').toString('hex'),'i'));
});

test('StarNote angles omit the closing edge while triangles keep it',()=>{
  const geometry={type:'Polyline',coordinates:[[[200,0],[0,200]],[[0,200],[200,200]],[[200,200],[200,0]]]};
  const features=[{geometry,properties:{strokeAttr:{enableColor:true}}}];
  const lines=[];
  for(const universalShapeType of ['angle','triangle']) drawFeatures({features,universalShapeType},p=>p,line=>lines.push(line));
  assert.deepEqual(lines[0],[[200,0],[0,200],[200,200]]);
  assert.deepEqual(lines[1],[...lines[0],[200,0]]);
});

test('StarNote curved arrows keep full size heads at both ends',()=>{
  const geometry={type:'MultiPoint',coordinates:[[0,50],[469,0],[200,50]]};
  const properties={subType:'BidirectionalCurvyArrow',strokeAttr:{enableColor:true}};
  const lines=[];
  drawFeatures({features:[{geometry,properties}]},p=>p,line=>lines.push(line));
  assert.equal(lines.length,3);
  for(const [wing,tip] of lines.slice(1)) assert.ok(Math.abs(Math.hypot(wing[0]-tip[0],wing[1]-tip[1])-24)<1e-6);
});

test('Goodnotes variable ink stores visible outlines as well as the editable centreline',async()=>{
  const {documentModel,sheet,stroke}=await import('../src/model.js');
  const ink=stroke([[10,20],[20,20],[30,20]],[2,4,2],'#000000',1);
  const {bytes}=await exportGoodNotes(documentModel('ink',[sheet([100,100],null,[ink])]));
  const page=Buffer.from([...(await unzip(bytes))].find(([name])=>name.startsWith('notes/'))[1]);
  const start=page.indexOf('tpl\0');
  assert.ok(start>=0);
  let offset=page.indexOf(0,start+8)+3;
  function array(size) {
    const count=page.readUInt32LE(offset);
    offset+=4;
    const data=Array.from({length:count},(_,i)=>size===2?page.readUInt16LE(offset+i*2):page.readFloatLE(offset+i*4));
    offset+=size*count;
    return data;
  }
  assert.deepEqual(array(2),[0,1,1]);
  assert.deepEqual(array(4),[10,20,1]);
  assert.equal(array(4).length,12);
  assert.deepEqual(array(2),[5,5]);
  assert.deepEqual(array(2),[0,2,3,2,3,0,2,3,2,3]);
  assert.deepEqual(array(4),[10,21,20,22]);
  assert.deepEqual(array(4),[]);
  assert.equal(array(4).length,24);
  const caps=array(4);
  assert.deepEqual(caps.filter((_,i)=>i%5===2),[2,1,1,2]);
  assert.deepEqual(array(2),[1,1,1,1]);
  assert.equal(offset,start+page.readUInt32LE(start+4));
});

import {tapePaths} from '../src/starnote-ink.js';
test('StarNote tape stripes are opaque editable ink bounded by the rectangle',()=>{
  const ink={points:[[0,10],[40,10]],width:20,color:'#90dedd',opacity:1,tapePattern:'TAPE_FILL_STYLE_BIAS',tapeRect:[0,0,40,20]};
  const [body,...marks]=tapePaths(ink);
  assert.equal(body.points.length,32);
  assert.ok(marks.length>=5);
  for(const mark of marks) {
    assert.equal(mark.opacity,1);
    assert.equal(mark.color,'#bcebeb');
    assert.ok(mark.points.every(([x,y])=>x>=0&&x<=40&&y>=0&&y<=20));
  }
});
test('3D coordinate bounds do not join the axes as a stray diagonal',()=>{
  const properties={strokeAttr:{enableColor:true,width:1}}, lines=[];
  const axes=[[[1,1],[1,0]],[[1,1],[2,1]],[[1,1],[0,2]]];
  drawFeatures({universalShapeType:'three_dimensional_coordinate',features:[
    {properties,geometry:{type:'MultiPoint',coordinates:[[0,0],[2,2]]}},
    {properties,geometry:{type:'MultiLineString',coordinates:axes}}
  ]},p=>p,line=>lines.push(line));
  assert.deepEqual(lines,axes);
});

async function starFixture(type,repo,extra=[]) {
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const row=field(1,concat([field(1,'obj'),field(12,type),field(7,jsonBytes({left:0,top:0,right:300,bottom:200})),field(24,jsonBytes({repo})),...extra]));
  return importStarNote(new Map([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',row]])]]),'fixture');
}

test('StarNote table retains nonuniform sizes, merged cells and individual fills',async()=>{
  const table={rowCount:2,colCount:3,rowHeights:[1,3],colWidths:[1,2,3],tableAttr:{strokeWidth:2,strokeColor:-16777216,rowTitleEnable:true,colTitleEnable:true},
    cells:[[{startRow:0,startCol:0,colSpan:2,fillColorEnable:true,fillColor:0xffbbccdd},null,{startRow:0,startCol:2,rowSpan:2}],[]]};
  const m=await starFixture(406657105,{KEY_TABLE_INFO:JSON.stringify(table)});
  const items=m.pages[0].annotations;
  const units=values=>values.map(v=>Math.round(v*254/72));
  assert.deepEqual(items.filter(i=>i.kind==='image').map(i=>units(i.rect)),[[0,0,300,50],[0,50,50,200],[0,0,150,50]]);
  const lines=items.filter(i=>i.kind==='stroke').map(i=>units(i.points.flat()));
  assert.equal(lines.length,7);
  assert.deepEqual(lines[1],[0,50,150,50]);
  assert.deepEqual(lines[4],[50,50,50,200]);
  assert.deepEqual(lines[5],[150,0,150,200]);
});

test('StarNote snapped highlighter keeps flat ends and underlay without changing ordinary lines',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const feature={geometry:{type:'LineString',coordinates:[[10,50],[110,50]]},properties:{strokeAttr:{enableColor:true,width:10,roundCorner:false,color:0x80ffff00}}};
  for(const type of [15,0]){
    const m=await starFixture(40,{KEY_NEW_SUB_SHAPE_TYPE:type,KEY_UNDER_CONTENT:true,KEY_SHAPE_VERSION:2},
      [field(20,jsonBytes({featureCollection:JSON.stringify({version:2,universalShapeType:'line',features:[feature]})}))]);
    const [ink]=m.pages[0].annotations;
    assert.equal(ink.points.length,type===15?14:2);
    assert.equal(!!ink.behindContent,type===15);
    if(type===15){
      const edges=ink.points.flatMap(([x],i)=>[-1,1].map(sign=>x+sign*ink.width*ink.widthFactors[i]/2));
      assert.ok(Math.abs(Math.min(...edges)-10*72/254)<1e-6);
      assert.ok(Math.abs(Math.max(...edges)-110*72/254)<1e-6);
      const output=await exportStarNote(m);
      assert.equal(output.nativeShapes,1);
      assert.equal(output.flattenedObjects,0);
      const [saved]=(await importStarNote(await unzip(output.bytes),m.name)).pages[0].annotations;
      assert.equal(saved.behindContent,true);
      assert.deepEqual(saved.points,ink.points);
      assert.deepEqual(saved.widthFactors,ink.widthFactors);
      assert.deepEqual(saved.starNativeGeometry.fields,ink.starNativeGeometry.fields);
    }
  }
});

test('StarNote highlighter keeps its native type and opacity after archive readback',async()=>{
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const marker={...stroke([[20,30],[70,30],[100,34]],[8,12,10],'#ffff00',128/255,true),
    widthFactors:[.5,1,.75],highlighter:true};
  const ink=stroke([[25,55],[85,60]],[2,4],'#173a82');
  const model=documentModel('Highlighter readback',[sheet([200,300],null,[marker,ink])]);
  model.sourceFormat='starnote';
  const output=await exportStarNote(model);
  const restored=(await importStarNote(await unzip(output.bytes),'Highlighter readback')).pages[0].annotations;
  assert.equal(output.nativeStrokes,2);
  assert.equal(output.flattenedObjects,0);
  assert.deepEqual(output.objectEncoding.map(item=>item.method),['native-layer','native-layer']);
  assert.equal(restored.length,2);
  assert.equal(restored[0].highlighter,true);
  assert.equal(restored[0].blend,true);
  assert.equal(restored[0].behindContent,undefined);
  assert.equal(restored[0].opacity,marker.opacity);
  assert.ok(Math.abs(restored[0].width-marker.width)<0.000001);
  assert.equal(restored[0].points.length,marker.points.length);
  restored[0].widthFactors.forEach((factor,index)=>assert.ok(Math.abs(factor-marker.widthFactors[index])<0.00003));
  assert.equal(restored[1].highlighter,undefined);
  assert.equal(restored[1].blend,false);
  assert.ok(restored[0].points[0][1]<restored[1].points[0][1]);
  for(const [index,point] of marker.points.entries()) {
    assert.ok(Math.hypot(restored[0].points[index][0]-point[0],restored[0].points[index][1]-point[1])<0.00001);
  }
  marker.behindContent=true;
  marker.sourceType=15;
  const underlay=await exportStarNote(model);
  const [reopened]=(await importStarNote(await unzip(underlay.bytes),model.name)).pages;
  assert.equal(underlay.flattenedObjects,0);
  assert.equal(reopened.annotations[0].behindContent,true);
  assert.equal(reopened.annotations[0].highlighter,true);
  assert.equal(reopened.annotations[0].opacity,marker.opacity);
});

test('seal cover keeps paths, opacity and band shadow without a raster canvas',async()=>{
  const {sealCover}=await import('../src/starnote-art.js');
  const boxes=[],paths=[];
  const page={getHeight:()=>840,getWidth:()=>594,drawRectangle:o=>boxes.push(o),drawSvgPath:(d,o)=>paths.push([d,o])};
  const svg='<svg viewBox="0 0 594 840"><rect fill="#00000000"/><rect x="470" width="30" height="840" fill="black" fill-opacity="0.3"/>'+
    '<rect y="500" width="594" height="200" fill="white"/><path d="M1 1L2 2Z" fill="black" fill-opacity="0.4"/>'+
    '<path d="M2 4H30" stroke="black" stroke-opacity="0.5" stroke-width="0.3"/>'.repeat(2)+
    '<defs><filter><feOffset dy="2"/><feGaussianBlur stdDeviation="2"/></filter></defs></svg>';
  const bytes=s=>new TextEncoder().encode(s);
  assert.equal(sealCover(page,bytes(svg.replace('<rect','<rect transform="scale(2)"'))),false);
  assert.equal(boxes.length,0);
  assert.equal(sealCover(page,bytes(svg)),true);
  assert.equal(boxes[0].opacity,0.3);
  assert.equal(boxes.at(-1).y,140);
  assert.ok(boxes[2].opacity>boxes[1].opacity);
  assert.equal(paths.length,3);
  assert.equal(paths[0][1].opacity,0.4);
  assert.equal(paths[2][1].borderWidth,0.3);
});

test('real StarNote seal cover SVG keeps its native path widths and alpha',async()=>{
  let bytes;
  try {
    const outer=await unzip(new Uint8Array(await readFile(new URL('../../参考笔记/starnote原生文件导出.note',import.meta.url))));
    const note=[...outer].find(([path])=>path.endsWith('.note'));
    if(!note) return;
    const files=await unzip(note[1]);
    const cover=[...files].find(([path])=>path.endsWith('/cover_simple_seal.svg'));
    if(!cover) return;
    bytes=cover[1];
  } catch(error) {
    if(error.code==='ENOENT') return;
    throw error;
  }
  const {sealCover}=await import('../src/starnote-art.js');
  const boxes=[],paths=[];
  const page={getHeight:()=>840,getWidth:()=>594,drawRectangle:value=>boxes.push(value),drawSvgPath:(path,style)=>paths.push({path,style})};
  assert.equal(sealCover(page,bytes),true);
  assert.equal(boxes.length,18);
  assert.equal(paths.length,3);
  assert.equal(paths[0].style.opacity,0.38);
  assert.deepEqual(paths.slice(1).map(item=>item.style.borderWidth),[0.5,0.5]);
  assert.deepEqual(paths.slice(1).map(item=>item.style.borderOpacity),[0.38,0.38]);
});

test('StarNote reduced solids keep the hidden-edge pitch across nested surfaces',()=>{
  const lineStyle={editable:false,type:1,dashLineIntervals:[15,15],phase:0};
  const edge={geometry:{type:'LineString',coordinates:[[0,0],[200,0]]},properties:{strokeAttr:{enableColor:true,width:5},lineStyle}};
  const solid={universalShapeType:'cube',features:[{geometry:{features:[edge]}}]};
  const segments=[];
  const draw=()=>drawFeatures(solid,([x,y])=>[100-x/2,50+y/2],p=>segments.push(p));
  draw();
  assert.deepEqual(segments,[[[100,50],[80,50]],[[60,50],[40,50]],[[20,50],[0,50]]]);
  segments.length=0;
  lineStyle.editable=true;
  draw();
  assert.equal(segments.length,7);
  assert.deepEqual(segments[0],[[100,50],[92.5,50]]);
});

test('StarNote refuses to export when a page background resource is missing', async () => {
  const pageInfoMap = {first:{width:2100,height:2970}, second:{width:2970,height:2100}};
  const index = field(1, concat([
    field(12, jsonBytes({pageInfoMap})),
    field(20, jsonBytes({pageNameList:['first','second']})),
  ]));
  const archive = zipStore([
    ['doc/note/pb/note_info',index],
    ['doc/template/json/second.template_json',jsonBytes({properties:{
      fillAttr:{color:-1}, imageAttr:{relativePath:'note/templateRes/missing.svg'},
    }})],
  ]);
  for (const target of ['pdf','freenotes']) {
    await assert.rejects(convert(new File([archive],'background.note'),target), error => {
      assert.equal(error.report.visualPreservation,'failed');
      assert.deepEqual(error.report.failureObjects,[{
        page:2, type:'StarNote 纸张底图', reason:'纸张图案资源缺失',
      }]);
      return true;
    });
  }
});

test('StarNote SVG round-trip preserves sliced viewBox geometry and stroke caps', {
  skip: typeof OffscreenCanvas==='undefined' || typeof Path2D==='undefined',
}, async () => {
  const pageInfoMap={page:{width:1000,height:500}};
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap})),field(20,jsonBytes({pageNameList:['page']}))]));
  const template=jsonBytes({properties:{fillAttr:{color:-1},imageAttr:{relativePath:'note/templateRes/paper.svg'}}});
  const svg=new TextEncoder().encode('<svg width="200" height="100" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice"><path d="M5 50 C5 10 45 10 50 50 S95 90 95 50" fill="none" stroke="#00a000" stroke-width="4" stroke-linecap="round" stroke-linejoin="bevel" stroke-dasharray="8 4" stroke-dashoffset="-2"/><path d="M15 15 Q50 45 85 15 T155 15" fill="none" stroke="#0000ff" stroke-width="3"/><path d="M105 25 A20 20 0 1 1 145 25Z" fill="#ff0000"/></svg>');
  const bytes=zipStore([['doc/note/pb/note_info',index],['doc/template/json/page.template_json',template],['doc/note/templateRes/paper.svg',svg]]);
  const output=await convert(new File([bytes],'curves.note'),'pdf');
  const {PDFDocument,PDFName,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.load(output.bytes);
  const page=pdf.getPage(0);
  const {width,height}=page.getSize();
  assert.ok(Math.abs(width-1000*72/254)<1e-8);
  assert.ok(Math.abs(height-500*72/254)<1e-8);
  const [[,imageRef]]=page.node.Resources().lookup(PDFName.of('XObject')).entries();
  const image=pdf.context.lookup(imageRef);
  const pixels=decodePDFRawStream(image).decode();
  const mask=decodePDFRawStream(image.dict.lookup(PDFName.of('SMask'))).decode();
  assert.equal(mask.length,600*300);
  assert.equal(pixels.length,mask.length*3);
  let green=0,blue=0,red=0;
  for (let i=0;i<mask.length;i++) {
    if (mask[i]<128) continue;
    const r=pixels[3*i],g=pixels[3*i+1],b=pixels[3*i+2];
    if (g>100 && r<40 && b<40) green++;
    if (b>200 && r<40 && g<40) blue++;
    if (r>200 && g<40 && b<40) red++;
  }
  assert.ok(green>1000, 'dashed cubic curve is visible');
  assert.ok(blue>1000, 'quadratic curve is visible');
  assert.equal(red,0,'arc outside the sliced viewport is clipped');
  assert.equal(output.report.modelObjects.total,0);
  assert.equal(output.report.nativeObjects.total,0);
  assert.equal(output.report.pdfBackgroundObjects,0);
  assert.equal(output.report.visualPreservation,'not-compared');
  assert.equal(output.report.appVerification,'not-tested');
});

test('StarNote SVG attachments identify the loss of editable paths after export', {
  skip: typeof OffscreenCanvas==='undefined' || typeof Path2D==='undefined',
}, async () => {
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:1000,height:1000}}})),
    field(20,jsonBytes({pageNameList:['p']}))]));
  const row=field(1,concat([field(1,'vector'),field(12,35),
    field(7,jsonBytes({left:10,top:20,right:210,bottom:220})),
    field(14,jsonBytes({relativePath:'asset.svg'}))]));
  const svg=new TextEncoder().encode('<svg width="50" height="50"><circle cx="25" cy="25" r="24" fill="#123456"/></svg>');
  const archive=zipStore([['doc/note/pb/note_info',index],['doc/resource/data/asset.svg',svg],
    ['doc/shape/p#r#1.zip',zipStore([['rows',row]])]]);
  const output=await convert(new File([archive],'vector.note'),'goodnotes');
  const [source]=output.report.sourceObjects;
  assert.deepEqual([source.page,source.sourceId,source.sourceType,source.representation],[1,'vector',35,'rasterized-svg']);
  assert.equal(output.report.rasterizedSvgObjects,1);
  assert.equal(output.report.unidentifiedObjects,0);
  assert.equal(output.report.readbackVerification.readbackObjectKinds.image,1);
  assert.match(output.note,/1 个 StarNote SVG 对象已按位图保留/);
});

test('StarNote SVG object uses a companion PDF while other page objects remain editable',async()=>{
  const {PDFDocument,StandardFonts}=await import('../src/vendor/pdf-lib.mjs');
  const pageInfoMap={p:{width:1000,height:1000},q:{width:1000,height:1000}};
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap})),field(20,jsonBytes({pageNameList:['p','q']}))]));
  const caption=field(1,concat([field(1,'caption'),field(12,16),field(7,jsonBytes({left:20,top:40,right:220,bottom:100})),
    field(9,jsonBytes({textSize:24,fontFace:'Helvetica'})),field(10,'Editable')]));
  const vector=field(1,concat([field(1,'vector'),field(12,35),field(7,jsonBytes({left:300,top:200,right:500,bottom:400})),
    field(14,jsonBytes({relativePath:'asset.svg'}))]));
  const svg=new TextEncoder().encode('<svg width="50" height="50"><circle cx="0" cy="0" r="24" fill="#123456" transform="translate(25 25)"/></svg>');
  const archive=zipStore([['doc/note/pb/note_info',index],['doc/resource/data/asset.svg',svg],
    ['doc/shape/p#r#1.zip',zipStore([['rows',vector]])],
    ['doc/shape/q#r#1.zip',zipStore([['rows',caption]])]]);
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([1000*72/254,1000*72/254]);
  page.drawCircle({x:400*72/254,y:600*72/254,size:70,color:{type:'RGB',red:0.07,green:0.2,blue:0.34}});
  pdf.addPage([1000*72/254,1000*72/254]).drawText('Editable',{font:await pdf.embedFont(StandardFonts.Helvetica),x:20,y:260,size:18});
  const source=new File([archive],'SVG fallback.note');
  await assert.rejects(convert(source,'freenotes'),error=>{
    const [issue]=error.report.failureObjects;
    assert.deepEqual([issue.page,issue.sourceObjectId,issue.type],[1,'vector','StarNote 对象 35']);
    assert.match(issue.reason,/无法保留的绘图指令或属性/);
    return true;
  });
  const result=await convert(source,'freenotes',{
    appearancePdf:new File([await pdf.save()],'appearance.pdf'),editableText:true});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.appearancePages[0].objects[0].type,'StarNote 对象 35');
  assert.equal(result.report.appearancePages[0].objects[0].sourceObjectId,'vector');
  assert.equal(result.report.modelObjects.text,1);
  assert.equal(result.report.nativeObjects.text,1);
  assert.equal(result.report.pdfBackgroundObjects,1);
  assert.equal(result.report.sourceObjects.find(item=>item.sourceId==='vector').representation,'companion-pdf-page');
  const restored=await importFreeNotes(await unzip(result.bytes),'SVG fallback');
  assert.equal(restored.pages[0].annotations.length,0);
  assert.equal(restored.pages[1].annotations.length,1);
  assert.equal(restored.pages[1].annotations[0].text,'Editable');
});

test('StarNote reports SVG backgrounds with unsupported drawing instructions', async () => {
  const pageInfoMap={page:{width:2100,height:2970}};
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap})),field(20,jsonBytes({pageNameList:['page']}))]));
  const template=jsonBytes({properties:{fillAttr:{color:-1},imageAttr:{relativePath:'note/templateRes/paper.svg'}}});
  const svg=new TextEncoder().encode('<svg width="100" height="100"><path d="M0 0 L50 50" stroke="black"/><circle cx="25" cy="25" r="10" transform="scale(2)"/></svg>');
  const bytes=zipStore([['doc/note/pb/note_info',index],['doc/template/json/page.template_json',template],['doc/note/templateRes/paper.svg',svg]]);
  await assert.rejects(convert(new File([bytes],'paper.note'),'pdf'),error=>{
    assert.deepEqual(error.report.failureObjects,[{page:1,type:'StarNote 纸张底图',reason:'StarNote SVG 含有无法保留的绘图指令或属性'}]);
    return true;
  });
});

test('StarNote requires a matching companion for an unresolved paper template',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const ink=stroke([[10,20],[30,40]],[2,2],'#123456',1);
  const fixture=await exportStarNote(documentModel('Paper',[sheet([200,300],null,[ink])]));
  const files=await unzip(fixture.bytes);
  const template=[...files.keys()].find(path=>path.endsWith('.template_json'));
  files.set(template,jsonBytes({properties:{resourceAttr:{resName:'template_unknown_grid'},fillAttr:{color:-1}}}));
  const source=new File([zipStore([...files])],'Paper.note');
  await assert.rejects(convert(source,'freenotes'),error=>{
    const [issue]=error.report.failureObjects;
    assert.equal(issue.page,1);
    assert.equal(issue.type,'StarNote 纸张底图');
    assert.match(issue.reason,/template_unknown_grid/);
    return true;
  });
  const pdf=await PDFDocument.create();
  const page=pdf.addPage([200,300]);
  await assert.rejects(convert(source,'freenotes',{appearancePdf:new Blob([await pdf.save()])}),/没有绘制内容/);
  const transparent=await PDFDocument.create();
  transparent.addPage([200,300]).drawRectangle({x:10,y:20,width:30,height:40,opacity:0});
  await assert.rejects(convert(source,'freenotes',{appearancePdf:new Blob([await transparent.save()])}),/没有绘制内容/);
  page.drawRectangle({x:10,y:20,width:30,height:40});
  for (const target of targets('starnote')) {
    const {report}=await convert(source,target,{appearancePdf:new Blob([await pdf.save()])});
    assert.equal(report.appearancePages[0].objects[0].type,'StarNote 纸张底图');
    assert.equal(report.modelObjects.stroke,1);
    assert.equal(report.nativeObjects.stroke,0);
    assert.equal(report.pdfBackgroundObjects,1);
    assert.equal(report.objectEncoding[0].method,'pdf-background');
    assert.equal(report.objectTraceCoverage.status,'complete');
    assert.equal(report.readbackVerification.status,'passed');
  }
});

test('StarNote preserves a referenced shared template and fails on a missing template', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const page=sheet([320,460]);
  page.paperBackgroundColor='#ffee88';
  const {bytes}=await exportStarNote(documentModel('shared paper',[sheet([320,460]),page]));
  const archive=await unzip(bytes);
  const [indexPath,index]=[...archive].find(([path])=>path.includes('/virtual/page/pb/'));
  const [firstRow,secondRow]=new Wire(index).all(1);
  const second=new Wire(secondRow);
  const originalPath=second.text(10);
  const originalKey=originalPath.slice('/document/'.length);
  const sharedKey=originalKey.replace(/[^/]+[.]template_json$/,'shared.template_json');
  archive.set(sharedKey,archive.get(originalKey));
  archive.delete(originalKey);
  const newPath=originalPath.replace(/[^/]+[.]template_json$/,'shared.template_json');
  const updatedRow=concat([field(1,second.text(1)),field(9,'geo_layout'),field(10,newPath)]);
  archive.set(indexPath,concat([field(1,firstRow),field(1,updatedRow)]));
  const restored=await convert(new File([zipStore([...archive])],'shared.note'),'pdf');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.load(restored.bytes);
  assert.equal(pdf.getPageCount(),2);
  assert.ok(pdf.getPage(1).node.Contents());
  archive.delete(sharedKey);
  await assert.rejects(convert(new File([zipStore([...archive])],'missing.note'),'pdf'), error=>{
    assert.equal(error.report.visualPreservation,'failed');
    assert.deepEqual(error.report.failureObjects,[{
      page:2,type:'StarNote 纸张底图',reason:'纸张模板资源缺失',
    }]);
    return true;
  });
});

test('Goodnotes → StarNote exports a distinct .note archive and reads back native ink', async () => {
  const {stroke}=await import('../src/model.js');
  const {outputName}=await import('../src/formats.js');
  const ink=stroke([[12,24],[30,49],[101,60]],[1,3,2],'#123456',1);
  const source=await exportGoodNotes(documentModel('ink',[sheet([320,460],null,[ink]),sheet([460,320])]));
  const file=new File([source.bytes],'ink.goodnotes');
  const result=await convert(file,'starnote');
  assert.equal(outputName(file.name,'starnote',new Set()),'ink-StarNote.note');
  assert.equal(await identifyNoteArchive(result.bytes),'starnote');
  const archive=await unzip(result.bytes);
  const [indexPath]=[...archive.keys()].filter(path=>path.endsWith('/note/pb/note_info'));
  const doc=indexPath.split('/')[0];
  const {imageSize}=await import('../src/image-size.js');
  assert.deepEqual(imageSize(archive.get(doc+'/'+doc+'.png')),[1,1]);
  const pageIndex=[...archive].find(([path])=>path.includes('/virtual/page/pb/'))[1];
  for (const row of new Wire(pageIndex).all(1).map(bytes=>new Wire(bytes))) {
    const path=row.text(10);
    assert.ok(path.startsWith('/document/'+doc+'/'));
    assert.ok(path.includes(row.text(9)==='import_pdf' ? '/resource/content/' : '/template/json/'));
    assert.ok(archive.has(path.slice('/document/'.length)));
  }
  const model=await importStarNote(archive,'ink');
  assert.deepEqual(model.pages.map(p=>p.size.map(Math.round)),[[320,460],[460,320]]);
  assert.deepEqual(model.pages.map(p=>p.annotations.length),[1,0]);
  const [actual]=model.pages[0].annotations;
  assert.equal(actual.color,ink.color);
  assert.deepEqual(actual.points.map(p=>p.map(Math.round)),ink.points);
  assert.ok(Math.abs(actual.width-3)<1e-5);
  assert.ok(Math.abs(actual.widthFactors[0]-1/3)<1e-4);
  assert.equal(result.report.objectEncoding[0].targetObjects[0].targetObjectId,actual.sourceId);
  assert.equal(result.report.adjustedStrokeObjects,0);
  assert.equal(result.report.quantizedStrokeObjects,1);
  const {strokeComparison,...readback}=result.report.readbackVerification;
  readback.matchedNativeObjectKinds.total=1;
  assert.deepEqual(readback,{
    status:'passed',format:'starnote',pages:2,pageSizes:[[320,460],[460,320]],matchedStrokeRecords:1,matchedNativeObjectKinds:{stroke:1,shape:0,total:1},modelObjects:1,
    readbackObjectKinds:{stroke:1,text:0,image:0,shape:0},readbackRecordings:0,
    pdfBackgroundReferencePages:[1,2],
    packagedPdfVerifiedPages:[1,2],
    pdfBackgroundMappings:[{page:1,sourcePage:1,resource:'background-1.pdf',resourcePage:1},
      {page:2,sourcePage:2,resource:'background-2.pdf',resourcePage:1}],
  });
  assert.equal(strokeComparison.comparedRecords,1);
  assert.equal(strokeComparison.comparedPoints,ink.points.length);
  assert.equal(strokeComparison.uncomparedRecords,0);
  assert.ok(strokeComparison.maxPositionDeltaPt<1e-4);
  assert.ok(strokeComparison.maxWidthDeltaPt>0 && strokeComparison.maxWidthDeltaPt<1e-4);
  for (const sample of [strokeComparison.maxPositionSample,strokeComparison.maxWidthSample]) {
    assert.equal(sample.sourcePage,1);
    assert.equal(sample.page,1);
    assert.equal(sample.modelObject,1);
    assert.equal(sample.targetObjectId,actual.sourceId);
  }
  const widthSample=strokeComparison.maxWidthSample;
  assert.equal(widthSample.after,actual.width*actual.widthFactors[widthSample.sample-1]);
  assert.equal(strokeComparison.maxWidthDeltaPt,Math.abs(widthSample.after-widthSample.before));
  const {english}=await import('../src/language.js');
  assert.ok(result.note.includes('与源笔迹逐点对照 1 条、3 个采样点'));
  assert.ok(english(result.pages+' 页 · '+result.note).includes('Compared 1 strokes and 3 sample points with the source.'));
  assert.equal(result.report.appVerification,'not-tested');
  assert.match(result.note,/1 个笔迹对象有编码精度差异/);
});

test('StarNote export preserves solid paper color and reports pressure quantization', async () => {
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const ink=stroke([[12,24],[30,49],[101,60]],[1,3,2],'#123456',1);
  const page=sheet([320,460],null,[ink]);
  page.paperBackgroundColor='#ffee88';
  const out=await exportStarNote(documentModel('ink',[page]));
  const read=(await importStarNote(await unzip(out.bytes),'ink')).pages[0];
  const {pdf,index}=read.paper;
  const contents=pdf.getPage(index).node.Contents();
  const stream=pdf.context.lookup(contents.asArray()[0]);
  const operators=new TextDecoder().decode(stream.getUnencodedContents());
  assert.match(operators,/1 0\.9333333333333333 0\.5333333333333333 rg/);
  assert.equal(out.widthQuantization.length,1);
  assert.equal(out.widthQuantization[0].minimum,0);
  assert.deepEqual(out.widthQuantization[0].before,[1,3,2]);
  assert.ok(out.widthQuantization[0].after.every((width,i)=>Math.abs(width-read.annotations[0].width*read.annotations[0].widthFactors[i])<1e-8));
});

test('StarNote keeps a pencil stroke when normalization rounds its 10% tip below the floor',async()=>{
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const ink={...stroke([[12,24],[30,49],[101,60]],[.1-Number.EPSILON/16,1,.5],'#123456',1),brush:'pencil'};
  const model=documentModel('Pencil tip',[sheet([320,460],null,[ink])]);
  model.sourceFormat='freenotes';
  const out=await exportStarNote(model);
  assert.equal(out.nativeStrokes,1);
  const [restored]=(await importStarNote(await unzip(out.bytes),model.name)).pages[0].annotations;
  assert.equal(restored.brush,'pencil');
  assert.ok(Math.abs(restored.widthFactors[0]-.1)<1/32767);
});

test('StarNote preserves translucent paper in a verified PDF without flattening the ink',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {PDFName,PDFNumber}=await import('../src/vendor/pdf-lib.mjs');
  const ink=stroke([[12,24],[30,49],[101,60]],[1,1,1],'#123456',1);
  const page={...sheet([320,460],null,[ink]),paperBackgroundColor:'#4080c0',paperBackgroundOpacity:.4};
  const model=documentModel('Translucent paper',[page]);
  const out=await exportStarNote(model);
  assert.equal(out.pdfBackgrounds[0].method,'rebuilt');
  assert.equal(out.flattenedObjects,0);
  const readback=await verifyExportReadback(out.bytes,'starnote',model.name,model,out.objectEncoding,
    out.pdfBackgrounds,[],[],out.widthChanges,out.pdfResources);
  assert.deepEqual(readback.packagedPdfVerifiedPages,[1]);
  assert.equal(readback.readbackObjectKinds.stroke,1);
  const [restored]=(await importStarNote(await unzip(out.bytes),model.name)).pages;
  const paper=restored.paper.pdf.getPage(restored.paper.index);
  const states=paper.node.Resources().lookup(PDFName.of('ExtGState'));
  assert.ok(states.entries().some(([key])=>states.lookup(key).lookup(PDFName.of('ca'),PDFNumber).asNumber()===.4));
});

test('Goodnotes → StarNote keeps the PNG bytes, placement and model object order', async () => {
  const {stroke}=await import('../src/model.js');
  const {backplate}=await import('../src/starnote-art.js');
  const {importGoodNotes}=await import('../src/goodnotes.js');
  const ink=stroke([[15,22],[100,100]],[3,3],'#123456',1);
  const image={kind:'image',rect:[25,34,56,91],bytes:await backplate(0xff1637aa)};
  const source=await exportGoodNotes(documentModel('layered',[sheet([320,460],null,[ink,image,ink])]));
  const expected=(await importGoodNotes(await unzip(source.bytes),'layered')).pages[0].annotations;
  const result=await convert(new File([source.bytes],'layered.goodnotes'),'starnote');
  const model=await importStarNote(await unzip(result.bytes),'layered');
  const objects=model.pages[0].annotations;
  assert.deepEqual(objects.map(a=>a.kind),expected.map(a=>a.kind));
  const actual=objects.find(a=>a.kind==='image');
  assert.deepEqual(actual.bytes,image.bytes);
  assert.deepEqual(actual.rect.map(Math.round),image.rect);
  assert.equal(result.report.nativeObjects.image,1);
  assert.deepEqual(objects.map(a=>a.sourceId),result.report.objectEncoding.map(row=>row.targetObjects[0].targetObjectId));
});

test('PDF → StarNote retains original bytes, blank pages, text, rotation and crop boxes', async () => {
  const {PDFDocument,degrees}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  pdf.addPage([320,460]);
  const rotated=pdf.addPage([600,400]);
  rotated.setRotation(degrees(90));
  rotated.setCropBox(25,40,500,300);
  rotated.drawText('Background QA',{x:90,y:100});
  const original=await pdf.save();
  const result=await convert(new File([original],'mixed.pdf'),'starnote');
  assert.equal(result.report.exportedPdfBackgroundPages,2);
  assert.deepEqual(result.report.readbackVerification.originalPdfVerifiedPages,[1,2]);
  assert.match(result.note,/2 页复用原始 PDF 字节/);
  assert.doesNotMatch(result.note,/页使用重建的 PDF 底图/);
  assert.deepEqual(result.report.pdfBackgrounds,[1,2].map(page=>({page,resource:'background-1.pdf',
    resourcePage:page,method:'original-bytes',flattenedObjects:0})));
  assert.ok(result.report.warnings.includes('已保留完整 PDF 底图'));
  assert.equal(result.report.appVerification,'not-tested');
  const archive=await unzip(result.bytes);
  const resources=[...archive].filter(([path])=>path.includes('/resource/content/'));
  assert.equal(resources.length,1);
  assert.deepEqual(resources[0][1],original);
  const note=await importStarNote(archive,'mixed');
  assert.deepEqual(note.pages.map(p=>p.size.map(Math.round)),[[320,460],[400,600]]);
  const [blank,content]=note.pages.map(p=>p.paper);
  assert.equal(blank.pdf,content.pdf);
  assert.deepEqual([blank.index,content.index],[0,1]);
  assert.equal(content.pdf.getPage(1).getRotation().angle,90);
  assert.deepEqual(content.pdf.getPage(1).getCropBox(),{x:25,y:40,width:500,height:300});
  const restored=await convert(new File([result.bytes],'mixed-StarNote.note'),'pdf');
  assert.deepEqual(restored.bytes,original);
  const editableRequested=await convert(new File([original],'mixed.pdf'),'starnote',{editablePdf:true});
  assert.equal(editableRequested.report.modelObjects.total,0);
  assert.match(editableRequested.report.warnings.join(' '),/已保留完整 PDF 底图/);
  const preserved=await convert(new File([editableRequested.bytes],'mixed-StarNote.note'),'pdf');
  assert.deepEqual(preserved.bytes,original);
  const {exportStarNote}=await import('../src/starnote-export.js');
  note.pageOrder=[2,1];
  const reordered=await exportStarNote(note);
  const reorderedArchive=await unzip(reordered.bytes);
  const reorderedBackgrounds=[...reorderedArchive].filter(([path])=>path.includes('/resource/content/'));
  assert.deepEqual(reorderedBackgrounds.map(([,bytes])=>bytes),[original]);
  const reorderedModel=await importStarNote(reorderedArchive,'reordered');
  assert.deepEqual(reorderedModel.pages.map(page=>page.paper.index),[1,0]);
  assert.equal(reorderedModel.originalPdf,null);
  const reorderedResult=await convert(new File([reordered.bytes],'reordered.note'),'pdf');
  const reorderedPdf=await PDFDocument.load(reorderedResult.bytes);
  assert.deepEqual(reorderedPdf.getPages().map(page=>page.getRotation().angle),[90,0]);
  const secondPdf=await PDFDocument.create();
  secondPdf.addPage([320,460]).setRotation(degrees(180));
  const secondBytes=await secondPdf.save();
  const secondPaper=await PDFDocument.load(secondBytes);
  const mixed=documentModel('mixed resources',[
    sheet([320,460],{pdf:secondPaper,index:0}),
    ...note.pages,
  ],original);
  const mixedExport=await exportStarNote(mixed);
  const mixedArchive=await unzip(mixedExport.bytes);
  const mixedNote=await importStarNote(mixedArchive,'mixed resources');
  assert.deepEqual(mixedNote.pages.map(({paper})=>paper.pdf.getPage(paper.index).getRotation().angle),[180,0,90]);
  assert.equal([...mixedArchive].filter(([path])=>path.includes('/resource/content/')).length,2);
  assert.deepEqual(mixedNote.pages[1].paper.originalBytes,original);
  note.pageOrder=[2];
  const selected=await exportStarNote(note);
  const selectedArchive=await unzip(selected.bytes);
  const [selectedPage]=(await importStarNote(selectedArchive,'selected')).pages;
  assert.equal(selectedPage.paper.pdf.getPageCount(),1);
  assert.equal(selectedPage.paper.pdf.getPage(0).getRotation().angle,90);
  assert.deepEqual(selectedPage.paper.pdf.getPage(0).getCropBox(),rotated.getCropBox());
  for (const [path,bytes] of selectedArchive) {
    if (path.includes('/resource/content/')) assert.notDeepEqual(bytes,original);
  }
  archive.delete(resources[0][0]);
  await assert.rejects(convert(new File([zipStore([...archive])],'missing.note'),'pdf'),error=>{
    assert.equal(error.report.failureObjects[0].page,1);
    assert.match(error.message,/PDF 底图资源缺失/);
    return true;
  });
});

test('StarNote keeps an independent ink layer over a copied PDF page', async () => {
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const pdf=await PDFDocument.create();
  pdf.addPage([320,460]).drawRectangle({x:12,y:20,width:30,height:40});
  const ink=stroke([[25,35],[85,90],[135,55]],[.2,.8,2],'#1763be',1);
  const out=await exportStarNote(documentModel('background + ink',[sheet([320,460],{pdf,index:0},[ink])]));
  const [page]=(await importStarNote(await unzip(out.bytes),'background + ink')).pages;
  assert.ok(page.paper.pdf.getPage(0).node.Contents());
  assert.equal(page.annotations.length,1);
  const [read]=page.annotations;
  assert.deepEqual(read.points.map(p=>p.map(Math.round)),ink.points);
  assert.ok(Math.abs(read.width-2)<1e-5);
  assert.deepEqual(read.widthFactors.map(x=>Math.round(x*10)),[1,4,10]);
});

test('StarNote remaps a PDF link to the rebuilt destination page',async()=>{
  const {PDFDocument,PDFName}=await import('../src/vendor/pdf-lib.mjs');
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([320,460]);
  const second=pdf.addPage([320,460]);
  first.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Dest:[second.ref,'Fit'],
  })));
  const original=await pdf.save();
  const initial=await convert(new File([original],'linked.pdf'),'starnote');
  assert.equal(initial.report.omittedLinks,0);
  const model=await importStarNote(await unzip(initial.bytes),'linked');
  model.pages[1].annotations.push(stroke([[30,70],[60,70]],[8,8],'#ffff00',.4,true));
  model.pageOrder=[2,1];
  const result=await exportStarNote(model);
  assert.deepEqual(result.pdfBackgrounds.map(page=>page.method),['rebuilt','rebuilt']);
  assert.deepEqual(result.omittedPageLinks,[]);
  const {pages}=await importStarNote(await unzip(result.bytes),'linked');
  assert.equal(pages.length,2);
  const rebuilt=pages[0].paper.pdf;
  assert.equal(rebuilt,pages[1].paper.pdf);
  assert.deepEqual(pages.map(page=>page.paper.index),[0,1]);
  assert.equal(rebuilt.getPageCount(),2);
  const annot=rebuilt.context.lookup(rebuilt.getPage(1).node.Annots().get(0));
  assert.equal(annot.lookup(PDFName.of('Dest')).get(0),rebuilt.getPage(0).ref);
  assert.ok(rebuilt.getPage(0).node.Contents());
});

test('FreeNotes → StarNote retains cross-page links and original PDF bytes',async()=>{
  const {PDFDocument,PDFName}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([320,460]);
  const second=pdf.addPage([320,460]);
  second.drawText('Destination');
  first.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Dest:[second.ref,'Fit'],
  })));
  const original=await pdf.save();
  const free=await convert(new File([original],'linked.pdf'),'freenotes');
  const star=await convert(new File([free.bytes],'linked.freenotes'),'starnote');
  assert.equal(star.report.omittedLinks,0);
  assert.deepEqual(star.report.pdfBackgrounds.map(page=>page.method),['original-bytes','original-bytes']);
  assert.deepEqual(star.report.readbackVerification.originalPdfVerifiedPages,[1,2]);
  assert.deepEqual(star.report.readbackVerification.pdfBackgroundReferencePages,[1,2]);
  assert.deepEqual(star.report.readbackVerification.pdfBackgroundMappings,[1,2].map(page=>({
    page,sourcePage:page,resource:'background-1.pdf',resourcePage:page,
  })));
  const {pages}=await importStarNote(await unzip(star.bytes),'linked');
  const [start,end]=pages.map(page=>page.paper);
  assert.equal(start.pdf,end.pdf);
  assert.deepEqual(start.originalBytes,original);
  assert.deepEqual([start.index,end.index],[0,1]);
  const entry=start.pdf.getPage(start.index).node.Annots().get(0);
  const link=start.pdf.context.lookup(entry);
  assert.equal(link.lookup(PDFName.of('Dest')).get(0),end.pdf.getPage(end.index).ref);
});

test('Goodnotes → StarNote maps a fine pen and pencil without widening the fine pen or losing a real taper', async () => {
  const {stroke}=await import('../src/model.js');
  const {importGoodNotes}=await import('../src/goodnotes.js');
  const ink=[
    stroke([[15,25],[35,25],[55,25]],[3,3,1.5],'#123456',1),
    {...stroke([[15,45],[35,45]],[.2,.2],'#654321',1),brush:'fine-pen'},
    {...stroke([[15,65],[35,65]],[2,2],'#543216',1),brush:'pencil'},
  ];
  const source=await exportGoodNotes(documentModel('brushes',[sheet([320,460],null,ink)]));
  const expected=(await importGoodNotes(await unzip(source.bytes),'brushes')).pages[0].annotations;
  assert.deepEqual(expected.map(item=>item.brush),[undefined,'fine-pen','pencil']);
  const result=await convert(new File([source.bytes],'brushes.goodnotes'),'starnote');
  const archive=await unzip(result.bytes);
  const shape=[...archive].find(([path])=>path.includes('/shape/'))[1];
  const [rows]=(await unzip(shape)).values();
  assert.deepEqual(new Wire(rows).all(1).map(row=>new Wire(row).num(12)),[2,2,46]);
  const actual=(await importStarNote(archive,'brushes')).pages[0].annotations;
  assert.deepEqual(actual.map(item=>item.brush),[undefined,undefined,'pencil']);
  for (const [index,item] of actual.entries()) {
    assert.deepEqual(item.points.map(point=>point.map(Math.round)),expected[index].points.map(point=>point.map(Math.round)));
    item.widthFactors.forEach((factor,sample)=>
      assert.ok(Math.abs(item.width*factor-expected[index].width*expected[index].widthFactors[sample])<1e-4));
  }
  assert.ok(Math.abs(actual[0].widthFactors.at(-1)-.5)<1e-4);
  assert.ok(Math.abs(actual[1].width-.2)<1e-6);
  assert.equal(result.report.adjustedStrokeObjects,0);
  assert.equal(result.report.approximateObjects,3);
  assert.equal(result.report.brushMappingObjects,3);
  assert.equal(result.report.brushMismatchObjects,3);
  assert.match(result.note,/3 个对象存在已知笔刷映射差异/);
  assert.deepEqual(result.report.brushChanges.map(change=>
    [change.page,change.object,change.sourceBrushCode,change.from,change.to,change.targetBrushCode]),[
    [1,1,1,'goodnotes-brush-1','ballpoint',2],
    [1,2,1,'fine-pen','ballpoint',2],
    [1,3,5,'pencil','pencil',46],
  ]);
  assert.deepEqual(result.report.brushChanges.map(change=>change.targetObjectIds),actual.map(item=>[item.sourceId]));
  const attributeDifferences=result.report.readbackVerification.strokeComparison.attributeDifferences;
  assert.deepEqual(attributeDifferences.map(({property,before,after})=>({property,before,after})),
    [{property:'brush',before:'fine-pen',after:'standard-ink'}]);
  assert.equal(attributeDifferences[0].modelObject,2);
  assert.equal(result.report.readbackVerification.shapeComparison,undefined);
});

test('StarNote writes both rails of a double line and uses the visible fine pen diameter', async () => {
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const double={...stroke([[10,30],[80,30]],[3,3],'#ff0000',1),parallelSpacing:6};
  const fine={...stroke([[10,50],[80,50]],[3,3],'#000000',1),brush:'fine-pen',displayWidth:.2};
  const out=await exportStarNote(documentModel('rail and thin pen',[sheet([100,100],null,[double,fine])]));
  const reimported=await importStarNote(await unzip(out.bytes),'rail and thin pen');
  const annotations=reimported.pages[0].annotations;
  assert.deepEqual(annotations.map(item=>Math.round(item.points[0][1])),[27,33,50]);
  assert.ok(annotations.slice(0,2).every(item=>Math.abs(item.width-1)<1e-6));
  assert.ok(Math.abs(annotations[2].width-.2)<1e-6);
  assert.deepEqual(out.objectEncoding.map(entry=>entry.targetObjects.map(item=>item.targetObjectId)),
    [annotations.slice(0,2),annotations.slice(2)].map(group=>group.map(item=>item.sourceId)));
  assert.deepEqual(out.widthChanges.map(entry=>entry.after),[[1,1],[.2,.2]]);
  assert.equal(out.approximateObjects,2);
});

test('StarNote preserves dash gaps, dot positions and per-point widths in separate native strokes', async () => {
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const dashed={...stroke([[10,20],[30,20]],[1,3],'#112233',1),line:'dashed',dashPattern:[5,5],dashPhase:2};
  const dotted={...stroke([[10,35],[30,35]],[2,2],'#334455',1),line:'dotted',dashPattern:[0,8]};
  const out=await exportStarNote(documentModel('pattern calibration',[sheet([100,100],null,[dashed,dotted])]));
  const model=await importStarNote(await unzip(out.bytes),'pattern calibration');
  const strokes=model.pages[0].annotations;
  assert.deepEqual(strokes.map(ink=>ink.points.map(([x])=>Math.round(x))),[[10,13],[18,23],[28,30],[10],[18],[26]]);
  assert.ok(Math.abs(strokes[1].width*strokes[1].widthFactors[0]-1.8)<1e-4);
  assert.ok(Math.abs(strokes[1].width-2.3)<1e-4);
  assert.deepEqual(out.objectEncoding.map(entry=>entry.targetObjects.length),[3,3]);
  assert.equal(out.approximateObjects,2);
});

test('StarNote keeps transparent geometry fill with or without an outline', async () => {
  const {PDFDocument,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const info=field(1,concat([
    field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),
    field(20,jsonBytes({pageNameList:['p']})),
  ]));
  const features=[true,false].map((enableColor,index)=>{
    const x=100+index*300;
    return {geometry:{type:'Polygon',coordinates:[[x,100],[x+180,100],[x+180,200],[x,100]]},
      properties:{strokeAttr:{enableColor,width:8,color:0xff000000},
        fillAttr:{enableColor:true,color:0x802080e0}}};
  });
  const shape=field(1,concat([field(1,'polygon'),field(12,40),
    field(7,jsonBytes({left:100,top:100,right:600,bottom:200})),
    field(20,jsonBytes({featureCollection:JSON.stringify({features})}))]));
  const bytes=zipStore([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',shape]])]]);
  const parsed=await importStarNote(await unzip(bytes),'translucent polygons');
  const objects=parsed.pages[0].annotations;
  assert.deepEqual(objects.map(o=>[o.kind,o.fill,o.fillOpacity]),Array(2).fill(['shape','#2080e0',128/255]));
  assert.ok(objects[0].width>0);
  assert.equal(objects[1].width,0);
  const output=await convert(new File([bytes],'polygons.note'),'pdf');
  const pdf=await PDFDocument.load(output.bytes);
  const streams=pdf.getPage(0).node.Contents().asArray();
  const operators=streams.map(ref=>new TextDecoder().decode(decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('');
  assert.equal((operators.match(/0\.12549019607843137 0\.5019607843137255 0\.8784313725490196 rg/g)??[]).length,2);
});

test('StarNote round trip keeps a filled dashed rounded rectangle as one native object',async()=>{
  const box={left:40,top:50,right:240,bottom:170};
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:400,height:400}}})),
    field(20,jsonBytes({pageNameList:['p']}))]));
  const collection={version:4,universalShapeType:'round_rectangle',features:[{
    geometry:{type:'MultiPoint',coordinates:[[40,50],[240,170]]},
    properties:{subType:'RoundRectangle',strokeAttr:{enableColor:true,width:4,color:0xff102030},
      fillAttr:{enableColor:true,color:0x804080a0},lineStyle:{dashLineIntervals:[12,12],phase:0}},
  }]};
  const row=field(1,concat([field(1,'dashed-box'),field(12,40),field(7,jsonBytes(box)),
    field(20,jsonBytes({featureCollection:JSON.stringify(collection)}))]));
  const bytes=zipStore([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',row]])]]);
  const original=await importStarNote(await unzip(bytes),'Dashed box');
  const output=await convert(new File([bytes],'Dashed box.note'),'starnote',{roundTrip:true});
  const reopened=await importStarNote(await unzip(output.bytes),'Dashed box');
  assert.equal(output.report.readbackVerification.status,'passed');
  assert.equal(output.report.nativeObjects.shape,1);
  assert.equal(output.report.pdfLayerObjects,0);
  assert.equal(reopened.sourceObjects.filter(item=>item.sourceType===40).length,1);
  const before=original.pages[0].annotations, after=reopened.pages[0].annotations;
  assert.ok(before.length>1);
  assert.deepEqual(after.map(item=>item.points),before.map(item=>item.points));
  assert.equal(after[0].fillOpacity,128/255);
  const traces=output.report.objectEncoding;
  const components=traces.filter(item=>item.method==='native-shape-component');
  assert.equal(components.length,before.length-1);
  assert.ok(components.every(item=>item.archiveReadback==='native-parent-record-matched'));
  const changed=traces.map(item=>item===components[0] ? {...item,partOfTargetObjectId:'wrong-shape'} : item);
  const {verifyExportReadback}=await import('../src/converter.js');
  await assert.rejects(verifyExportReadback(output.bytes,'starnote',original.name,original,changed,output.report.pdfBackgrounds),
    error=>error.objectIssues?.some(issue=>issue.kind==='shape-component' && issue.targetObjectId==='wrong-shape'));
});

test('StarNote writes a filled triangle and an outlined rectangle as independent geometry records', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const triangle={kind:'shape',id:'triangle-source',closed:true,points:[[12,17],[42,27],[24,53]],
    width:1.5,color:'#103050',opacity:170/255,fill:'#204080',fillOpacity:128/255};
  const rectangle={...stroke([[10,10],[40,25],[32,41],[2,26],[10,10]],Array(5).fill(.2),'#abcdef',1),
    closed:true,starGeometry:'rectangle'};
  const out=await exportStarNote(documentModel('polygon calibration',[sheet([100,100],null,[triangle,rectangle])]));
  assert.equal(out.nativeShapes,2);
  assert.equal(out.nativeStrokes,0);
  assert.equal(out.objectEncoding[0].sourceObjectId,'triangle-source');
  assert.deepEqual(out.objectEncoding.map(t=>t.targetObjects.map(o=>o.kind)),[['shape'],['shape']]);
  assert.deepEqual(out.objectEncoding.map(t=>t.targetObjects.length),[1,1]);
  const reopened=await importStarNote(await unzip(out.bytes),'polygon calibration');
  const actual=reopened.pages[0].annotations;
  assert.equal(actual.length,2);
  for (const [i,expected] of [triangle,rectangle].entries()) {
    const item=actual[i];
    const closedPoints=expected.points.length===3?[...expected.points,expected.points[0]]:expected.points;
    assert.deepEqual(item.points.map(p=>p.map(v=>Math.round(v*1e6)/1e6)),closedPoints);
    assert.ok(Math.abs(item.width-expected.width)<1e-7);
    assert.equal(item.opacity,expected.opacity);
    assert.equal(item.color,expected.color);
  }
  assert.equal(actual[0].fill,'#204080');
  assert.equal(actual[0].fillOpacity,128/255);
  assert.equal(actual[1].starGeometry,'rectangle');
  const unsupported={...triangle,points:[[0,0],[20,15],[0,30],[5,15]]};
  const {makePdf,readPdf}=await import('../src/pdf.js');
  const original=await makePdf(documentModel('PDF background',[sheet([100,100])]));
  const paper={pdf:await readPdf(original),index:0,originalBytes:original};
  const sample=documentModel('concave',[sheet([100,100],paper,[triangle,unsupported,rectangle])],original);
  const converted=await exportStarNote(sample);
  assert.equal(converted.flattenedObjects,2);
  assert.deepEqual(converted.pdfBackgrounds,[{page:1,resource:'background-1.pdf',
    resourcePage:1,method:'rebuilt',flattenedObjects:2}]);
  assert.equal(converted.nativeShapes,1);
  assert.deepEqual(converted.objectEncoding.map(t=>t.method),['pdf-layer','pdf-layer','native-layer']);
  const roundTrip=await importStarNote(await unzip(converted.bytes),'concave');
  assert.ok(roundTrip.pages[0].paper);
  assert.equal(roundTrip.pages[0].annotations.length,1);
  assert.equal(roundTrip.pages[0].annotations[0].starGeometry,'rectangle');
  const {PDFDocument,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const base=await PDFDocument.load(roundTrip.pages[0].paper.originalBytes);
  const operators=base.getPage(0).node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(base.context.lookup(ref)).decode())).join('');
  assert.equal((operators.match(/0\.12549019607843137 0\.25098039215686274 0\.5019607843137255 rg/g)??[]).length,2);
  const pencil={...rectangle,brush:'pencil',starGeometry:undefined,closed:false};
  await assert.rejects(exportStarNote(documentModel('unsafe',[sheet([100,100],null,[pencil,unsupported])])),
    {objectIssue:{page:1,type:'stroke',object:1,sourceObjectId:pencil.id,overlappingModelObject:2,
      reason:'无法在合入 PDF 底图时保留此对象的外观或层级'}});
});

test('StarNote writes circles and axis-aligned ellipses as native shapes and retains rotated ellipses in PDF',async()=>{
  const {verifyExportReadback}=await import('../src/converter.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const points=(cx,rx,ry,rotation=0)=>Array.from({length:48},(_,i)=>{
    const angle=i*Math.PI/24;
    const x=rx*Math.cos(angle), y=ry*Math.sin(angle);
    return [cx+x*Math.cos(rotation)-y*Math.sin(rotation),40+x*Math.sin(rotation)+y*Math.cos(rotation)];
  });
  const circle={kind:'shape',shapeType:'circle',closed:true,points:points(24,10,10),width:0.2,color:'#102030',opacity:1};
  const oval={...circle,shapeType:'ellipse',points:points(65,14,8),fill:'#405060',fillOpacity:128/255};
  const rotated={...oval,points:points(110,14,8,Math.PI/6)};
  const model=documentModel('Ellipse calibration',[sheet([140,90],null,[circle,oval,rotated])]);
  const out=await exportStarNote(model);
  assert.deepEqual(out.objectEncoding.map(item=>item.method),['native-layer','native-layer','pdf-layer']);
  const [page]=(await importStarNote(await unzip(out.bytes),model.name)).pages;
  assert.deepEqual(page.annotations.map(item=>item.starGeometry),['circle','oval']);
  const {shapeComparison}=await verifyExportReadback(out.bytes,'starnote',model.name,model,out.objectEncoding,out.pdfBackgrounds);
  assert.equal(shapeComparison.comparedRecords,2);
  assert.equal(shapeComparison.geometryMismatches,0);
  assert.equal(shapeComparison.attributeMismatches,0);
});

test('StarNote reads back an unfilled native line as type 40 geometry',async()=>{
  const line={kind:'shape',shapeType:'line',points:[[10,15],[70,32]],closed:false,width:2,
    color:'#415263',opacity:1,fill:'#000000',fillOpacity:0};
  const model=documentModel('Line',[sheet([120,100],null,[line])]);
  const {verifyExportReadback}=await import('../src/converter.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const out=await exportStarNote(model);
  const [page]=(await importStarNote(await unzip(out.bytes),model.name)).pages;
  assert.equal(page.annotations.length,1);
  const [actual]=page.annotations;
  assert.equal(actual.sourceType,40);
  assert.equal(actual.starGeometry,'line');
  assert.equal(actual.sourceId,out.objectEncoding[0].targetObjects[0].targetObjectId);
  assert.ok(Math.abs(actual.width-line.width)<1e-5);
  const {shapeComparison:comparison}=await verifyExportReadback(out.bytes,'starnote',model.name,model,out.objectEncoding,out.pdfBackgrounds);
  assert.equal(comparison.comparedRecords,1);
  assert.equal(comparison.geometryMismatches,0);
  assert.equal(comparison.attributeMismatches,0);
  const roundTrip=await convert(new File([out.bytes],'Line.note'),'starnote',{roundTrip:true});
  const reread=await importStarNote(await unzip(roundTrip.bytes),model.name);
  assert.deepEqual(reread.pages[0].annotations[0].starNativeGeometry.fields,actual.starNativeGeometry.fields);
});

test('StarNote to Notability preserves native polygon fill, border and layer order',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {importNotability}=await import('../src/notability.js');
  const {stroke}=await import('../src/model.js');
  const triangle={kind:'shape',closed:true,points:[[12,17],[42,27],[24,53]],
    width:1.5,color:'#103050',opacity:170/255,fill:'#204080',fillOpacity:128/255};
  const fillOnly={...triangle,width:0,opacity:0,points:triangle.points.map(([x,y])=>[x+50,y])};
  const pen=stroke([[18,29],[35,29]],[1,1],'#bb1020',1);
  const source=await exportStarNote(documentModel('Filled polygon test',[sheet([120,100],null,[pen,triangle,fillOnly])]));
  const out=await convert(new File([source.bytes],'Filled polygon test.note'),'note');
  assert.equal(out.report.nativeObjects.shape,2);
  assert.equal(out.report.pdfBackgroundObjects,0);
  assert.equal(out.report.readbackVerification.shapeComparison.matchedRecords,2);
  assert.equal(out.report.readbackVerification.shapeComparison.comparedRecords,2);
  assert.equal(out.report.readbackVerification.shapeComparison.uncomparedRecords,0);
  assert.equal(out.report.readbackVerification.shapeComparison.geometryMismatches,0);
  assert.equal(out.report.readbackVerification.shapeComparison.attributeMismatches,0);
  const note=await importNotability(await unzip(out.bytes),'Filled polygon test');
  const objects=note.pages[0].annotations;
  assert.deepEqual(objects.map(item=>item.shapeType??item.kind),['stroke','triangle','triangle']);
  for(const [index,expected] of [triangle,fillOnly].entries()) {
    const item=objects[index+1];
    assert.deepEqual(item.points.map(p=>p.map(value=>Math.round(value))),expected.points);
    assert.ok(Math.abs(item.width-expected.width)<1e-6);
    assert.deepEqual([item.color,item.opacity,item.fill,item.fillOpacity],
      [expected.color,expected.opacity,expected.fill,expected.fillOpacity]);
    assert.equal(out.report.objectEncoding[index+1].targetObjects[0].targetObjectId,item.targetObjectId);
  }
  const tamperedModel={...note,pages:note.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map((item,objectIndex)=>
    objectIndex===1?{...item,width:item.width+0.25}:item)}:page)};
  tamperedModel.pages[0].annotations[1].width+=0.25;
  const tamperedVerification=await (await import('../src/converter.js')).verifyExportReadback(out.bytes,'note',
    'Filled polygon test',tamperedModel,out.report.objectEncoding,out.report.pdfBackgrounds);
  assert.equal(tamperedVerification.shapeComparison.comparedRecords,2);
  assert.equal(tamperedVerification.shapeComparison.attributeMismatches,1);
  assert.deepEqual(tamperedVerification.shapeComparison.attributeDifferences[0].differences.map(item=>item.property),['width']);
  const missingVertices={...note,pages:note.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map((item,objectIndex)=>
    objectIndex===1?{...item,points:undefined,width:item.width+0.5}:item)}:page)};
  const incompleteVerification=await (await import('../src/converter.js')).verifyExportReadback(out.bytes,'note',
    'Filled polygon test',missingVertices,out.report.objectEncoding,out.report.pdfBackgrounds);
  assert.equal(incompleteVerification.shapeComparison.comparedRecords,1);
  assert.equal(incompleteVerification.shapeComparison.uncomparedRecords,1);
  assert.equal(incompleteVerification.shapeComparison.attributeMismatches,0);
  assert.equal(incompleteVerification.shapeComparison.uncomparedAttributeMismatches,1);
  assert.equal(incompleteVerification.shapeComparison.uncomparedRecordsDetails[0].attributeDifferences[0].property,'width');
  const second=await exportNotability({...note,sourceFormat:'note'});
  assert.equal(second.nativeShapes,2);
  assert.ok(second.objectEncoding.filter(entry=>entry.modelKind==='shape')
    .every(entry=>entry.targetObjects[0].nativeShapeReused));
});

test('StarNote keeps nearby pencil ink native when only the airbrush needs a PDF layer', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const pencil={...stroke([[20,60],[80,60]],[2,2],'#42382c',0.5),brush:'pencil'};
  const airbrush={...stroke([[20,30],[80,30]],[24,24],'#ae33ba',0.7),airbrush:true};
  const model=documentModel('Brush separation',[sheet([100,100],null,[pencil,airbrush])]);
  const result=await exportStarNote(model);
  assert.deepEqual(result.objectEncoding.map(entry=>entry.method),['native-layer','pdf-layer']);
  const reopened=await importStarNote(await unzip(result.bytes),model.name);
  assert.ok(reopened.pages[0].paper);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.brush),['pencil']);
  const overlapping={...pencil,points:[[20,39],[80,39]]};
  await assert.rejects(exportStarNote(documentModel('Brush overlap',[
    sheet([100,100],null,[overlapping,airbrush]),
  ])),error=>error.objectIssue?.object===1 && /外观或层级/.test(error.objectIssue.reason));
});

test('StarNote writes Unicode plain text and the styled text representation without HTML injection', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {Wire}=await import('../src/wire.js');
  const caption={kind:'text',text:'中文 & <b> English 😀\n第二行\n',rect:[12,20,175,84],
    fontKey:'PingFangSC-Regular',fontSize:14,color:'#194677',opacity:170/255,
    bold:true,italic:true,underline:true,align:'left'};
  const sample=item=>documentModel('text calibration',[sheet([200,200],null,[item])]);
  const output=await exportStarNote(sample(caption));
  const files=await unzip(output.bytes);
  const encoded=[...files].find(([path])=>path.includes('/shape/'))[1];
  const row=new Wire(new Wire([...(await unzip(encoded)).values()][0]).data(1));
  assert.equal(row.num(12),16);
  assert.match(row.text(22),/&amp; &lt;b&gt; English 😀<br>第二行<br>/);
  assert.match(row.text(22),/font-weight:bold;font-style:italic;text-decoration:underline/);
  const [restored]=(await importStarNote(files,'text calibration')).pages[0].annotations;
  assert.equal(output.nativeText,1);
  assert.equal(output.objectEncoding[0].targetObjects[0].kind,'text');
  assert.deepEqual({...restored,rect:restored.rect.map(Math.round),fontSize:Math.round(restored.fontSize)},
    {...caption,sourceId:row.text(1),sourceType:16,sourceGroup:''});
  const styled={...caption,text:'中😀&\n文 &nbsp;',strikethrough:true,
    runs:[{start:1,end:3,fontKey:'Georgia',fontSize:18,color:'#ff0000',opacity:1,bold:false}]};
  const styledOutput=await exportStarNote(sample(styled));
  const [styledReadback]=(await importStarNote(await unzip(styledOutput.bytes),'styled')).pages[0].annotations;
  assert.equal(styledReadback.text,styled.text);
  assert.equal(styledReadback.strikethrough,true);
  assert.equal(styledReadback.runs.length,1);
  const [run]=styledReadback.runs;
  assert.ok(Math.abs(run.fontSize-18)<1e-7);
  assert.deepEqual({...run,fontSize:18},styled.runs[0]);
  const reexport=await exportStarNote(sample(styledReadback));
  const [reopened]=(await importStarNote(await unzip(reexport.bytes),'styled')).pages[0].annotations;
  assert.equal(reopened.strikethrough,true);
  assert.deepEqual(reopened.runs,styledReadback.runs);
  await assert.rejects(exportStarNote(sample({...caption,rotation:15})),{objectIssue:{page:1,type:'text',object:1,sourceObjectId:null,
    reason:'StarNote 暂无法可靠保留此文本框的旋转'}});
});

test('StarNote reports unsupported rich text and preserves the companion page on export',async()=>{
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:254,height:254}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const source=new File([zipStore([['doc/note/pb/note_info',index],['doc/shape/p#key#1.zip',zipStore([['p',field(1,concat([
    field(1,'styled-text'),field(12,16),field(7,jsonBytes({left:10,top:20,right:200,bottom:100})),
    field(9,jsonBytes({textSize:36,fontFace:'Helvetica'})),field(10,'Styled text\n'),
    field(22,'<version data-client="iOS" data-version="3"></version><div align="left"><font face="Helvetica" style="font-family:Georgia;color:#FF000000;">Styled text</font></div>'),
  ]))]])]])],'Rich text.note');
  await assert.rejects(convert(source,'pdf'),error=>{
    assert.deepEqual(error.report.failureObjects.map(({page,sourceObjectId})=>[page,sourceObjectId]),[[1,'styled-text']]);
    assert.match(error.message,/富文本字体声明无法可靠匹配/);
    return true;
  });
  const pdf=await PDFDocument.create();
  pdf.addPage([72,72]).drawText('Styled text',{x:4,y:45,size:10});
  const result=await convert(source,'pdf',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(result.report.readbackVerification.status,'passed');
  assert.equal(result.report.appearancePages[0].objects[0].sourceObjectId,'styled-text');
  assert.equal(result.report.pdfBackgroundObjects,1);
});

test('StarNote reads native centered text with a font face and ARGB run color',async()=>{
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:254,height:254}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const html='<version data-client="HarmonyOS" data-version="2"></version><div align="center">'+
    '<font data-size="54px" style="font-size:54px;font-family:思源宋体;color:#FFB33333;">甲<br/>乙</font></div>';
  const row=field(1,concat([field(1,'centered'),field(12,16),field(7,jsonBytes({left:10,top:20,right:200,bottom:150})),
    field(4,0xff000000),field(9,jsonBytes({textSize:53,fontFace:'',alignType:0})),field(10,'甲\n乙'),field(22,html)]));
  const model=await importStarNote(new Map([['doc/note/pb/note_info',index],
    ['doc/shape/p#key#1.zip',zipStore([['p',row]])]]),'Centered text');
  const [text]=model.pages[0].annotations;
  assert.equal(text.align,'center');
  assert.equal(text.text,'甲\n乙');
  assert.deepEqual(text.runs,[{start:0,end:3,fontKey:'思源宋体',fontSize:54*(72/254),color:'#b33333'}]);
});

test('StarNote preserves Android font spans and HarmonyOS punctuation without ignoring unknown styles',async()=>{
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:254,height:254}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const archive=(text,html)=>new Map([['doc/note/pb/note_info',index],['doc/shape/p#key#1.zip',zipStore([['p',field(1,concat([
    field(1,'legacy-rich-text'),field(12,16),field(7,jsonBytes({left:10,top:20,right:200,bottom:150})),
    field(4,0xff000000),field(9,jsonBytes({textSize:36,fontFace:'Helvetica.ttf'})),field(10,text),field(22,html),
  ]))]])]]);
  const android='<version data-client="android" data-version="2"></version><b><font face="Georgia" data-size="48px" style="font-size:48px;">A😀<br/></font></b>B';
  const [first]=(await importStarNote(archive('A😀\nB',android),'Android')).pages[0].annotations;
  assert.equal(first.fontKey,'Helvetica');
  assert.equal(first.text,'A😀\nB');
  assert.deepEqual(first.runs,[{start:0,end:3,fontKey:'Georgia',fontSize:48*72/254,bold:true}]);
  await assert.rejects(importStarNote(archive('A😀\nB',android.replace('font-size:48px;','font-size:48px;line-height:2;')),'Android'),/富文本样式无法可靠解析/);
  const harmony='<version data-client="HarmonyOS" data-version="2"></version><div align="left"><font style="color:#FF007355;">甲：&nbsp;&nbsp;乙，丙＋丁</font></div>';
  const [second]=(await importStarNote(archive('甲:&nbsp; 乙,丙+丁',harmony),'HarmonyOS')).pages[0].annotations;
  assert.equal(second.text,'甲：  乙，丙＋丁');
  assert.deepEqual(second.runs,[{start:0,end:9,color:'#007355'}]);
});

test('StarNote preserves a fullwidth period stored in a native rich-text span',async()=>{
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:254,height:254}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const html='<version data-client="iOS" data-version="3"></version><div align="left">'+
    '<font face="Helvetica" data-size="36px" style="font-size:36px;font-family:Helvetica;color:#FFB33333;">．Example</font></div>';
  const archive=text=>new Map([['doc/note/pb/note_info',index],['doc/shape/p#key#1.zip',zipStore([['p',field(1,concat([
    field(1,'punctuation'),field(12,16),field(7,jsonBytes({left:10,top:20,right:200,bottom:100})),
    field(4,0xff000000),field(9,jsonBytes({textSize:36,fontFace:'Helvetica'})),field(10,text),field(22,html),
  ]))]])]]);
  const model=await importStarNote(archive('.Example'),'Punctuation');
  const [text]=model.pages[0].annotations;
  assert.equal(text.text,'．Example');
  assert.equal(text.starFixedText,true);
  assert.deepEqual(text.runs,[{start:0,end:8,color:'#b33333'}]);
  await assert.rejects(importStarNote(archive('.Different'),'Punctuation'),/内容不一致/);
});

test('OneNote to StarNote retains editable character highlights in overlapping text boxes',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const text={kind:'text',text:'甲😀乙',fontSize:12,fontKey:'Arial',color:'#101010',rect:[15,20,120,40]};
  const marked={...text,rect:[15,35,120,55],runs:[{start:1,end:3,highlightColor:'#ffcc00',bold:true}]};
  const doc=documentModel('Character highlight',[sheet([200,200],null,[text,marked])]);
  doc.sourceFormat='onenote';
  const out=await exportStarNote(doc);
  assert.equal(out.nativeText,2);
  assert.equal(out.flattenedObjects,0);
  const actual=(await importStarNote(await unzip(out.bytes),doc.name)).pages[0].annotations;
  assert.deepEqual(actual.map(item=>item.text),[text.text,marked.text]);
  assert.deepEqual(actual.map(item=>item.runs),[undefined,marked.runs]);
  assert.deepEqual(out.objectEncoding.map(row=>row.targetObjects[0].targetObjectId),actual.map(item=>item.sourceId));
});

test('StarNote keeps a distant editable text box above a PDF fallback without changing paint order',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const text={kind:'text',text:'中文',fontKey:'PingFangSC-Regular',fontSize:14,
    rect:[15,20,120,44],color:'#213547',opacity:1};
  const highlight=stroke([[15,100],[120,100]],[10,10],'#ffff00',.5,true);
  const model=documentModel('Distant text',[sheet([200,200],null,[text,highlight])]);
  const output=await exportStarNote(model);
  assert.deepEqual(output.objectEncoding.map(row=>row.method),['native-layer','pdf-layer']);
  const [reopened]=(await importStarNote(await unzip(output.bytes),model.name)).pages;
  assert.ok(reopened.paper);
  assert.deepEqual(reopened.annotations.map(item=>item.text),[text.text]);
  assert.deepEqual(reopened.annotations[0].rect.map(Math.round),text.rect);
  const overlapping={...text,rect:[15,84,120,108]};
  await assert.rejects(exportStarNote(documentModel('Overlapping text',[
    sheet([200,200],null,[overlapping,highlight]),
  ])),{objectIssue:{page:1,type:'text',object:1,sourceObjectId:null,overlappingModelObject:2,
    reason:'无法在合入 PDF 底图时保留此对象的外观或层级'}});
  const wrapped={...text,rect:[15,84,55,108],wrappingWidth:120};
  const nearWrap=stroke([[110,100],[150,100]],[2,2],'#ffff00',.5,true);
  await assert.rejects(exportStarNote(documentModel('Overlapping wrap',[
    sheet([200,200],null,[wrapped,nearWrap]),
  ])),error=>error.objectIssue?.object===1 && /外观或层级/.test(error.objectIssue.reason));
});

test('StarNote keeps a straight native line above an overlapping native text box',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const caption={kind:'text',text:'中文 English',rect:[15,20,130,44],fontSize:14,
    fontKey:'Helvetica Neue',color:'#213547',opacity:1};
  const line={kind:'shape',shapeType:'line',line:'solid',points:[[130,43],[15,43]],
    width:.85,color:'#006f83',opacity:1,fillOpacity:0};
  const model=documentModel('Line over text',[sheet([200,200],null,[caption,line])]);
  const out=await exportStarNote(model);
  assert.equal(out.nativeShapes,1);
  assert.equal(out.nativeText,1);
  assert.equal(out.flattenedObjects,0);
  const [page]=(await importStarNote(await unzip(out.bytes),model.name)).pages;
  const [actualText,actualLine]=page.annotations;
  assert.equal(actualText.text,caption.text);
  assert.equal(actualLine.sourceType,40);
  assert.equal(actualLine.starGeometry,'line');
  assert.equal(actualLine.color,line.color);
  assert.equal(actualLine.opacity,line.opacity);
  assert.ok(Math.abs(actualLine.width-line.width)<1e-8);
  assert.deepEqual(actualLine.points.map(point=>point.map(Math.round)),line.points);
  assert.deepEqual(out.objectEncoding.map(trace=>trace.targetObjects[0].targetObjectId),
    page.annotations.map(item=>item.sourceId));
});

test('StarNote reuses unchanged broad-nib data and respects a changed brush',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const ink=stroke([[20,40],[30,80],[70,100]],[4,3,4],'#806040',1);
  const fixture=await exportStarNote(documentModel('Broad nib',[sheet([200,200],null,[ink])]));
  const files=await unzip(fixture.bytes);
  const shapePath=[...files.keys()].find(path=>path.includes('/shape/'));
  const [[entry,raw]]=await unzip(files.get(shapePath));
  const row=new Wire(new Wire(raw).data(1));
  const native=field(1,concat([field(1,row.text(1)),field(4,0xff806040),field(5,14,5),
    ...[7,8,11,16,17,24].map(key=>field(key,row.data(key))),field(12,47)]));
  files.set(shapePath,zipStore([[entry,native]]));
  const model=await importStarNote(files,'Broad nib');
  const [original]=model.pages[0].annotations;
  const roundTrip=await exportStarNote(model);
  const [restored]=(await importStarNote(await unzip(roundTrip.bytes),model.name)).pages[0].annotations;
  assert.equal(restored.sourceType,47);
  assert.deepEqual(restored.starBroadNib,original.starBroadNib);
  const verify=bytes=>verifyExportReadback(bytes,'starnote',model.name,model,
    roundTrip.objectEncoding,roundTrip.pdfBackgrounds);
  assert.equal((await verify(roundTrip.bytes)).verifiedNativeBrushRecords,1);

  const exportedFiles=await unzip(roundTrip.bytes);
  const exportedShapePath=[...exportedFiles.keys()].find(path=>path.includes('/shape/'));
  const [[exportedEntry,exportedRaw]]=await unzip(exportedFiles.get(exportedShapePath));
  const exportedRow=new Wire(exportedRaw).sub(1);
  const changedColor=0xff402060;
  const changedRow=field(1,concat([field(1,exportedRow.text(1)),field(4,0xff806040),field(5,14,5),
    ...[7,8,9,11,16,17,18,19,20,21,24].filter(key=>exportedRow.data(key).length)
      .map(key=>field(key,exportedRow.data(key))),field(12,47),field(23,changedColor)]));
  exportedFiles.set(exportedShapePath,zipStore([[exportedEntry,changedRow]]));
  const [changed]=(await importStarNote(exportedFiles,model.name)).pages[0].annotations;
  assert.equal(changed.sourceType,restored.sourceType);
  assert.deepEqual(changed.points,restored.points);
  assert.deepEqual(changed.widthFactors,restored.widthFactors);
  assert.equal(changed.starBroadNib.secondaryColor,changedColor);
  await assert.rejects(verify(zipStore([...exportedFiles])),error=>{
    const [issue]=error.objectIssues;
    assert.equal(issue.page,1);
    assert.equal(issue.sourceObjectId,original.sourceId);
    assert.equal(issue.targetObjectId,restored.sourceId);
    assert.match(issue.reason,/宽笔尖.*笔刷参数/);
    return true;
  });

  model.pages[0].annotations[0]={...original,brush:'pencil'};
  const edited=await exportStarNote(model);
  const [pencil]=(await importStarNote(await unzip(edited.bytes),model.name)).pages[0].annotations;
  assert.equal(pencil.sourceType,46);
  assert.equal(edited.brushChanges[0].to,'pencil');
  assert.equal(edited.approximateObjects,1);
});

test('StarNote re-encodes its own tags and tape as single native records',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const ink=stroke([[20,40],[100,40]],[4,4],'#806040',1);
  const fixture=await exportStarNote(documentModel('Native objects',[sheet([200,200],null,[ink])]));
  const files=await unzip(fixture.bytes);
  const shapePath=[...files.keys()].find(path=>path.includes('/shape/'));
  const [[entry,raw]]=await unzip(files.get(shapePath));
  const row=new Wire(new Wire(raw).data(1));
  const box=field(7,jsonBytes({left:50,top:100,right:360,bottom:180}));
  const properties=field(24,jsonBytes({repo:{KEY_NEW_SUB_SHAPE_TYPE:1,KEY_TAPE_FILL_STYLE:'TAPE_FILL_STYLE_STAR'}}));
  const tape=field(1,concat([field(1,row.text(1)),field(4,0xff806040),field(5,15,5),box,
    field(8,row.data(8)),field(11,row.data(11)),field(12,39),field(16,row.text(16)),properties]));
  const tagData={tagList:[{content:'中文 & English',modeType:1,type:2,status:0,style:{color:-202427}}]};
  const tag=field(1,concat([field(1,'sample-tag'),field(12,45),box,
    field(8,row.data(8)),field(9,jsonBytes({textSize:1,textWidth:300})),field(10,jsonBytes(tagData))]));
  files.set(shapePath,zipStore([[entry,concat([tape,tag])]]));

  const defaultFiles=new Map(files);
  const defaultStyle=field(24,jsonBytes({repo:{KEY_NEW_SUB_SHAPE_TYPE:1,KEY_TAPE_FILL_STYLE:''}}));
  const defaultTape=field(1,concat([defaultStyle,new Wire(tape).data(1)]));
  defaultFiles.set(shapePath,zipStore([[entry,concat([defaultTape,tag])]]));
  const defaultModel=await importStarNote(defaultFiles,'Default tape');
  assert.equal(defaultModel.pages[0].annotations[0].tapePattern,'TAPE_FILL_STYLE_BIAS');

  const unknownFiles=new Map(files);
  const unknownStyle=field(24,jsonBytes({repo:{KEY_NEW_SUB_SHAPE_TYPE:1,KEY_TAPE_FILL_STYLE:'TAPE_FILL_STYLE_FUTURE'}}));
  const unknownTape=field(1,concat([unknownStyle,new Wire(tape).data(1)]));
  unknownFiles.set(shapePath,zipStore([[entry,concat([unknownTape,tag])]]));
  const unknownFile=new File([zipStore([...unknownFiles])],'Unknown tape.note');
  await assert.rejects(convert(unknownFile,'pdf'),error=>error.objectIssues?.some(issue=>
    issue.page===1 && issue.sourceObjectId===row.text(1) && /胶带纹理/.test(issue.reason)));
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const companion=await PDFDocument.create();
  companion.addPage([200,200]).drawRectangle({x:20,y:20,width:80,height:20});
  const fallback=await convert(unknownFile,'freenotes',{
    appearancePdf:new File([await companion.save()],'appearance.pdf'),
  });
  assert.equal(fallback.report.readbackVerification.status,'passed');
  assert.equal(fallback.report.appearancePages[0].objects[0].sourceObjectId,row.text(1));


  const original=await importStarNote(files,'Native objects');
  const out=await exportStarNote(original);
  const [tapeTrace,plateTrace,tagTrace]=out.objectEncoding;
  assert.equal(out.nativeTapes,1);
  assert.equal(out.nativeTags,1);
  assert.equal(out.nativeStrokes+out.nativeImages+out.nativeText,0);
  assert.equal(out.flattenedObjects,0);
  assert.equal(tapeTrace.targetObjects[0].kind,'tape');
  assert.equal(tagTrace.targetObjects[0].kind,'tag');
  assert.equal(plateTrace.partOfTargetObjectId,tagTrace.targetObjects[0].targetObjectId);
  assert.deepEqual(plateTrace.targetObjects,[]);

  const reopened=await importStarNote(await unzip(out.bytes),'Native objects');
  assert.deepEqual(reopened.sourceObjects.map(item=>[item.sourceType,item.outputs]),[[39,1],[45,2]]);
  const [tapeRead,plateRead,tagRead]=reopened.pages[0].annotations;
  const [tapeSource,,tagSource]=original.pages[0].annotations;
  assert.deepEqual(tapeRead.points,tapeSource.points);
  assert.deepEqual(tapeRead.tapeRect,tapeSource.tapeRect);
  assert.equal(tapeRead.width,tapeSource.width);
  assert.equal(tapeRead.tapePattern,'TAPE_FILL_STYLE_STAR');
  assert.deepEqual(tapeRead.starTape.pointBytes,tapeSource.starTape.pointBytes);
  assert.deepEqual(tagRead.starTag.data,tagData);
  assert.equal(tagRead.text,tagSource.text);
  assert.equal(tagRead.sourceId,plateRead.sourceId);
  const verify=traces=>verifyExportReadback(out.bytes,'starnote','Native objects',original,traces,out.pdfBackgrounds);
  const readback=await verify(out.objectEncoding);
  assert.equal(readback.verifiedNativeTapePaths,1);
  assert.equal(readback.matchedNativeObjectKinds.tape,1);
  assert.equal(readback.matchedNativeObjectKinds.tag,1);
  assert.equal(readback.matchedNativeObjectKinds.total,2);
  await assert.rejects(verify([tapeTrace,{...plateTrace,partOfTargetObjectId:tapeRead.sourceId},tagTrace]),
    error=>error.objectIssues?.some(issue=>issue.page===1 && issue.kind==='tag-component'));
  const changed=await unzip(out.bytes);
  const changedPath=[...changed.keys()].find(path=>path.includes('/shape/'));
  const [[changedEntry,changedRaw]]=await unzip(changed.get(changedPath));
  const changedRows=new Wire(changedRaw).all(1).map(bytes=>{
    const row=new Wire(bytes);
    if (row.num(12)!==39) return field(1,bytes);
    const movedBox=jsonBytes({left:55,top:100,right:365,bottom:190});
    const style=jsonBytes({repo:{KEY_NEW_SUB_SHAPE_TYPE:1,KEY_TAPE_FILL_STYLE:'TAPE_FILL_STYLE_BIAS'}});
    // The reader uses the first occurrence of each of these fields.
    return field(1,concat([field(7,movedBox),field(24,style),bytes]));
  });
  changed.set(changedPath,zipStore([[changedEntry,concat(changedRows)]]));
  await assert.rejects(verifyExportReadback(zipStore([...changed]),'starnote',original.name,original,out.objectEncoding,out.pdfBackgrounds),
    error=>error.objectIssues?.some(issue=>issue.page===1 && issue.kind==='tape' &&
      issue.changedFields?.includes('box') && issue.changedFields.includes('properties')));
});

test('Goodnotes to StarNote reports a tape whose appearance cannot be recovered',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const tape={...stroke([[20,40],[100,40]],[18,18],'#ff9f49',1),brush:'tape',sourceId:'sample-tape'};
  const model=documentModel('Tape',[sheet([200,200]),sheet([200,200],null,[tape,{...tape,sourceId:'second-tape'}])]);
  model.sourceFormat='goodnotes';
  await assert.rejects(exportStarNote(model),error=>{
    const {reason,...location}=error.objectIssue;
    assert.deepEqual(location,{page:2,type:'Goodnotes 胶带',object:1,sourceObjectId:'sample-tape'});
    assert.match(reason,/图案及遮盖状态/);
    assert.deepEqual(error.objectIssues.map(issue=>[issue.page,issue.object,issue.sourceObjectId]),
      [[2,1,'sample-tape'],[2,2,'second-tape']]);
    return true;
  });
  const {PDFDocument,rgb}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  pdf.addPage([200,200]);
  const reference=pdf.addPage([200,200]);
  await assert.rejects(exportStarNote(model,{appearancePdf:new Blob([await pdf.save()])}),error=>{
    assert.equal(error.objectIssues.length,3);
    assert.equal(error.objectIssues[2].page,2);
    assert.match(error.objectIssues[2].reason,/没有绘制内容/);
    return true;
  });
  reference.drawRectangle({x:20,y:151,width:80,height:18,color:rgb(1,.62,.29)});
  const output=await exportStarNote(model,{appearancePdf:new Blob([await pdf.save()])});
  assert.deepEqual(output.appearancePages.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[2,2]]);
  const reopened=await importStarNote(await unzip(output.bytes),model.name);
  assert.equal(reopened.pages.length,2);
  assert.ok(!reopened.pages[0].paper);
  assert.ok(reopened.pages[1].paper);
  assert.equal(reopened.pages[1].annotations.length,0);
  const check=await verifyExportReadback(output.bytes,'starnote',model.name,model,output.objectEncoding,output.pdfBackgrounds);
  assert.deepEqual(check.pdfBackgroundReferencePages,[2]);
});

test('StarNote retains document recordings and remaps page-linked recordings after reordering',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const model=documentModel('Audio',[sheet([200,210]),sheet([210,200]),sheet([220,200])]);
  model.sourceFormat='starnote';
  model.pageOrder=[2,1];
  const recording={name:'audio.mp3',title:'Audio test',bytes:Uint8Array.of(255,243,72,196),
    duration:4.5,recordedAt:1700000000000};
  model.recordings=[{...recording,page:null,sourceId:'document-audio'},
    {...recording,page:1,sourceId:'page-audio'}, {...recording,page:3,sourceId:'excluded-audio'}];
  const out=await exportStarNote(model);
  const files=await unzip(out.bytes);
  const reopened=await importStarNote(files,model.name);
  assert.equal(out.nativeRecordings,2);
  assert.equal(reopened.recordings.length,2);
  const [documentTrace,pageTrace,excludedTrace]=out.recordingEncoding;
  assert.equal(documentTrace.targetPage,null);
  assert.equal(documentTrace.pageAssociationPreserved,null);
  assert.equal(pageTrace.targetPage,2);
  assert.equal(pageTrace.pageAssociationPreserved,true);
  assert.equal(excludedTrace.status,'omitted');
  assert.match(excludedTrace.reason,/关联页/);
  for (const trace of [documentTrace,pageTrace]) {
    const actual=reopened.recordings.find(audio=>audio.sourceId===trace.targetObjectId);
    assert.equal(actual.page,trace.targetPage);
    assert.equal(actual.title,recording.title);
    assert.equal(actual.duration,recording.duration);
    assert.equal(actual.recordedAt,recording.recordedAt);
    assert.deepEqual(actual.bytes,recording.bytes);
    assert.equal(trace.timingPreserved,false);
  }
  const [index]=[...files].filter(([path])=>path.includes('/resource/pb/'));
  assert.equal(new Wire(index[1]).all(1).length,2);
  const verify=traces=>verifyExportReadback(out.bytes,'starnote',model.name,model,
    out.objectEncoding,out.pdfBackgrounds,[],traces);
  assert.equal((await verify(out.recordingEncoding)).verifiedRecordings,2);
  await assert.rejects(verify([documentTrace,{...pageTrace,targetPage:1},excludedTrace]),error=>
    error.objectIssue?.page===1 && error.objectIssue.type==='录音' && /关联页/.test(error.message));
});

test('StarNote preserves plain default-font text when there is no native text encoding',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {PDFName,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const text={kind:'text',text:'Default text',rect:[10,24,112,48],fontSize:12,color:'#000000',opacity:1};
  const model=documentModel('Default font',[sheet([200,200],null,[text])]);
  const output=await exportStarNote(model);
  assert.equal(output.flattenedObjects,1);
  assert.equal(output.approximateObjects,1);
  assert.equal(output.fontSubstitutions,1);
  assert.match(output.objectEncoding[0].reason,/默认字体/);
  const [page]=(await importStarNote(await unzip(output.bytes),model.name)).pages;
  assert.equal(page.annotations.length,0);
  const {pdf,index}=page.paper;
  const node=pdf.getPage(index).node;
  const operators=node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('');
  if (typeof OffscreenCanvas!=='undefined') {
    const [[,ref]]=node.Resources().lookup(PDFName.of('XObject')).entries();
    const image=pdf.context.lookup(ref);
    assert.equal(image.dict.get(PDFName.of('Subtype')).toString(),'/Image');
    const alpha=image.dict.lookup(PDFName.of('SMask'));
    assert.ok(decodePDFRawStream(alpha).decode().some(value=>value>0));
    assert.match(operators,/\/Image-\d+ Do/);
  } else {
    assert.ok(node.Resources().lookup(PDFName.of('Font')));
    assert.match(operators,/<44656661756C742074657874> Tj/i);
  }
});

test('StarNote places under-content highlighting on PDF paper below overlapping native ink',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {readPdf}=await import('../src/pdf.js');
  const {PDFDocument,PDFName,decodePDFRawStream,rgb}=await import('../src/vendor/pdf-lib.mjs');
  const original=await PDFDocument.create();
  original.addPage([200,200]).drawRectangle({x:10,y:145,width:140,height:20,color:rgb(.25,.5,.75)});
  const originalBytes=await original.save();
  const paper={pdf:await readPdf(originalBytes),index:0,originalBytes};
  const ink=stroke([[15,40],[120,40]],[2,2],'#213547',1);
  const highlight={...stroke([[15,40],[120,40]],[10,10],'#ffff00',.5,true),behindContent:true};
  const model=documentModel('Underlay',[sheet([200,200],paper,[ink,highlight])]);
  const out=await exportStarNote(model);
  assert.deepEqual(out.objectEncoding.map(row=>row.method),['native-layer','pdf-layer']);
  const [page]=(await importStarNote(await unzip(out.bytes),model.name)).pages;
  assert.ok(page.paper);
  assert.deepEqual(page.annotations.map(item=>item.color),[ink.color]);
  const background=page.paper.pdf;
  const node=background.getPage(page.paper.index).node;
  const contents=node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(background.context.lookup(ref)).decode())).join('');
  assert.match(contents,/0\.25 0\.5 0\.75 rg[\s\S]*\/\S+ Do/);
  const states=node.Resources().lookup(PDFName.of('ExtGState')).entries();
  assert.ok(states.some(([,state])=>String(state.get(PDFName.of('BM')))==='/Multiply' &&
    Number(state.get(PDFName.of('ca')).toString())===.5));
});

test('StarNote keeps multiply ink in the PDF below later editable strokes', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {PDFDocument,PDFName,decodePDFRawStream,rgb}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  pdf.addPage([320,460]).drawRectangle({x:20,y:335,width:220,height:30,color:rgb(.4,.5,.6)});
  const originalBytes=await pdf.save();
  const lower=stroke([[20,100],[220,100]],[2,2],'#332211',1);
  const highlight=stroke([[20,100],[220,100]],[10,10],'#ffff00',.4,true);
  const upper=stroke([[20,110],[220,110]],[3,3],'#112233',1);
  const separate={...stroke([[20,200],[90,200]],[.4,.8],'#704103',1),brush:'pencil'};
  const earlier=stroke([[5,100],[30,100]],[1,1],'#552200',1);
  highlight.points=[[80,100],[220,100]];
  const model=documentModel('Multiply QA',[
    sheet([320,460],{pdf,index:0,originalBytes},[separate,earlier,lower,highlight,upper]),
  ],originalBytes);
  const out=await exportStarNote(model);
  assert.equal(out.flattenedObjects,3);
  assert.deepEqual(out.objectEncoding.map(({method})=>method),
    ['native-layer','pdf-layer','pdf-layer','pdf-layer','native-layer']);
  assert.deepEqual(out.objectEncoding.map(({overlappingModelObject})=>overlappingModelObject),
    [undefined,3,4,undefined,undefined]);
  const [page]=(await importStarNote(await unzip(out.bytes),'Multiply QA')).pages;
  assert.equal(page.annotations.length,2);
  for (const [index,expected] of [separate,upper].entries()) {
    const actual=page.annotations[index];
    assert.equal(actual.brush,expected.brush);
    assert.equal(actual.color,expected.color);
    assert.ok(Math.abs(actual.width-expected.width)<1e-6);
    actual.points.forEach((point,i)=>point.forEach((value,axis)=>
      assert.ok(Math.abs(value-expected.points[i][axis])<1e-5)));
  }
  const background=page.paper.pdf;
  const node=background.getPage(page.paper.index).node;
  const resources=node.Resources();
  const operators=node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(background.context.lookup(ref)).decode())).join('');
  assert.match(operators,/0\.4 0\.5 0\.6 rg/);
  assert.match(operators,/0\.2 0\.13333333333333333 0\.06666666666666667 rg/);
  assert.equal(resources.lookup(PDFName.of('XObject')).entries().length,1);
  const states=resources.lookup(PDFName.of('ExtGState')).entries();
  assert.ok(states.some(([,state])=>String(state.get(PDFName.of('BM')))==='/Multiply' &&
    Number(state.get(PDFName.of('ca')).toString())===.4));
});

test('StarNote paints legacy grid above opaque paper and below multiply ink in the rebuilt PDF', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {PDFName,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const highlight=stroke([[20,100],[220,100]],[10,10],'#ffff00',.4,true);
  const model=documentModel('Legacy grid',[{
    ...sheet([320,460],null,[highlight]),
    paperTemplate:'notability-legacy-grid',paperBackgroundColor:'#ffffff',paperBackgroundOpacity:1,
  }]);
  const out=await exportStarNote(model);
  assert.deepEqual(out.pdfBackgrounds.map(({method})=>method),['rebuilt']);
  assert.deepEqual(out.objectEncoding.map(({method})=>method),['pdf-layer']);
  const [page]=(await importStarNote(await unzip(out.bytes),'Legacy grid')).pages;
  assert.equal(page.annotations.length,0);
  const {pdf,index}=page.paper;
  const node=pdf.getPage(index).node;
  const operators=node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('\n');
  const states=node.Resources().lookup(PDFName.of('ExtGState')).entries();
  const multiply=states.find(([,state])=>String(state.get(PDFName.of('BM')))==='/Multiply');
  assert.ok(multiply,'expected a Multiply graphics state');
  const fill=operators.indexOf('\nf\n');
  const firstGridStroke=operators.indexOf('\nS\n');
  const lastGridStroke=operators.lastIndexOf('\nS\n');
  const ink=operators.indexOf(`${multiply[0]} gs\n`);
  assert.ok(fill>=0 && firstGridStroke>fill,'expected the paper fill before the grid strokes');
  assert.ok(ink>lastGridStroke,'expected multiply ink after the grid strokes');
});

test('StarNote preserves rotated translucent PNGs in the PDF layer and rejects unknown crops', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {backplate}=await import('../src/starnote-art.js');
  const {stroke}=await import('../src/model.js');
  const {PDFName,decodePDFRawStream}=await import('../src/vendor/pdf-lib.mjs');
  const image={kind:'image',sourceId:'rotated-picture',rect:[20,40,80,100],
    bytes:await backplate(0x801637aa),rotation:90,opacity:.5};
  const lower=stroke([[25,45],[50,60]],[2,2],'#000000',1);
  const upper=stroke([[50,60],[75,85]],[3,3],'#123456',1);
  const sample=picture=>documentModel('Picture QA',[sheet([320,460],null,[lower,picture,upper])]);
  const output=await exportStarNote(sample(image));
  assert.deepEqual(output.objectEncoding.map(({method})=>method),['pdf-layer','pdf-layer','native-layer']);
  assert.equal(output.flattenedObjects,2);
  assert.equal(output.nativeImages,0);
  const [page]=(await importStarNote(await unzip(output.bytes),'Picture QA')).pages;
  assert.equal(page.annotations.length,1);
  const [ink]=page.annotations;
  assert.equal(ink.color,upper.color);
  assert.ok(Math.abs(ink.width-upper.width)<1e-6);
  ink.points.forEach((point,i)=>point.forEach((coordinate,axis)=>
    assert.ok(Math.abs(coordinate-upper.points[i][axis])<1e-5)));
  const {pdf,index}=page.paper;
  const node=pdf.getPage(index).node;
  const resources=node.Resources();
  const [[,picture]]=resources.lookup(PDFName.of('XObject')).entries();
  assert.ok(pdf.context.lookup(picture).dict.has(PDFName.of('SMask')));
  assert.ok(resources.lookup(PDFName.of('ExtGState')).entries().some(([,state])=>
    state.get(PDFName.of('ca'))?.asNumber()===.5));
  const operators=node.Contents().asArray().map(ref=>new TextDecoder().decode(
    decodePDFRawStream(pdf.context.lookup(ref)).decode())).join('');
  assert.match(operators,/1 0 0 1 20 420 cm/);
  assert.match(operators,/0\.0*\d+ -1 1 0\.0*\d+ 0 0 cm/);
  await assert.rejects(exportStarNote(sample({...image,crop:{left:5}})),{
    objectIssue:{page:1,type:'image',object:2,sourceObjectId:'rotated-picture',
      reason:'StarNote 实验导出暂无法保留此图片的编码、方向或裁切'},
  });
});

test('StarNote fallback identifies a damaged image on the original output page', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {backplate}=await import('../src/starnote-art.js');
  const {stroke}=await import('../src/model.js');
  const bytes=(await backplate(0xff1637aa)).slice(0,33);
  const image={kind:'image',sourceId:'damaged-picture',rect:[20,40,80,100],bytes};
  const separate=stroke([[20,200],[90,200]],[1,1],'#000000',1);
  const highlight=stroke([[30,60],[60,60]],[8,8],'#ffff00',.4,true);
  const model=documentModel('Damaged picture QA',[
    sheet([320,460]),sheet([320,460],null,[separate,image,highlight]),
  ]);
  await assert.rejects(exportStarNote(model), error=>{
    assert.deepEqual({...error.objectIssue,reason:undefined},
      {page:2,type:'image',object:2,sourceObjectId:'damaged-picture',reason:undefined});
    assert.match(error.objectIssue.reason,/^无法保留图片：/);
    return true;
  });
});

test('StarNote fallback identifies the source shape when PDF rendering fails', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const separate=stroke([[20,200],[90,200]],[1,1],'#000000',1);
  const shape={kind:'shape',sourceId:'invalid-shape',points:[[20,20],[80,20],[40,40],[80,80],[20,80]],
    closed:true,width:2,color:'#112233',opacity:2};
  const model=documentModel('Invalid shape',[sheet([320,460]),sheet([320,460],null,[separate,shape])]);
  await assert.rejects(exportStarNote(model),error=>{
    const {reason,...location}=error.objectIssue;
    assert.deepEqual(location,{page:2,type:'shape',object:2,sourceObjectId:'invalid-shape'});
    assert.match(reason,/opacity/i);
    return true;
  });
});

test('StarNote rejects truncated or checksum-invalid PNGs before writing native image records', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {backplate}=await import('../src/starnote-art.js');
  const bytes=await backplate(0xff1637aa);
  const damaged=bytes.slice();
  damaged[damaged.length-1]^=1;
  for (const invalid of [bytes.slice(0,33),damaged]) {
    const image={kind:'image',sourceId:'native-picture',rect:[20,40,80,100],bytes:invalid};
    const model=documentModel('Native picture QA',[sheet([320,460]),sheet([320,460],null,[image])]);
    await assert.rejects(exportStarNote(model),{
      objectIssue:{page:2,type:'image',object:1,sourceObjectId:'native-picture',reason:'图片数据截断或校验失败'},
    });
  }
});

test('StarNote reports an omitted PDF destination while preserving notebook links', async () => {
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {stroke}=await import('../src/model.js');
  const {PDFDocument,PDFName}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  const source=pdf.addPage([320,460]);
  const destination=pdf.addPage([320,460]);
  source.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Dest:[destination.ref,'Fit'],
  })));
  const native=stroke([[30,60],[60,60]],[1,1],'#000000',1);
  const highlight=stroke([[30,70],[60,70]],[8,8],'#ffff00',.4,true);
  const link={rect:[30,60,60,80],target:0,area:[0,0,320,460]};
  const first={...sheet([320,460],null,[native]),links:[link]};
  const second={...sheet([320,460],{pdf,index:0},[highlight]),links:[link,link]};
  const model=documentModel('Linked pages QA',[first,second]);
  model.pageOrder=[2,1];
  const out=await exportStarNote(model);
  assert.equal(out.omittedLinks,1);
  assert.deepEqual(out.omittedPageLinks,[{page:1,count:1}]);
  assert.ok(out.warnings.includes('1 条页面跳转链接未随笔记导出'));
  const {pages}=await importStarNote(await unzip(out.bytes),'Linked pages QA');
  assert.equal(pages.length,2);
  assert.ok(pages[0].paper);
  const rebuilt=pages[0].paper.pdf;
  const annotations=rebuilt.getPage(0).node.Annots();
  assert.equal(annotations.size(),3);
  assert.equal(annotations.lookup(1).lookup(PDFName.of('Dest')).get(0),rebuilt.getPage(1).ref);
  const annotation=rebuilt.context.lookup(annotations.get(0));
  assert.equal(annotation.has(PDFName.of('Dest')),false);
  assert.deepEqual(annotation.lookup(PDFName.of('Rect')).asArray().map(n=>n.asNumber()),[10,20,40,50]);
  assert.equal(pages[1].annotations.length,1);
  assert.equal(pages[1].annotations[0].color,native.color);
});

test('StarNote reports missing and empty recordings without dropping the remaining pages',async()=>{
  const info=field(1,concat([
    field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),
    field(20,jsonBytes({pageNameList:['p']})),
  ]));
  const recording=(id,path)=>field(1,concat([
    field(1,id),field(14,jsonBytes({type:2,relativePath:path,audioDuration:1000})),
  ]));
  const objects=concat([recording('missing'),recording('empty','/empty.m4a'),recording('available','/available.m4a')]);
  const archive=zipStore([
    ['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',objects]])],
    ['doc/resource/data/empty.m4a',new Uint8Array()],['doc/resource/data/available.m4a',Uint8Array.of(1)],
  ]);
  const result=await convert(new File([archive],'Recording QA.note'),'goodnotes');
  assert.equal(result.report.omittedRecordings,3);
  assert.deepEqual(result.report.recordingCounts,{parsed:1,exported:0,omittedAtImport:2});
  assert.deepEqual(result.report.omittedSourceRecordings.map(({page,sourceObjectId})=>[page,sourceObjectId]),[[1,'missing'],[1,'empty']]);
  assert.match(result.note,/3 段录音未随笔记导出/);
  const {importGoodNotes}=await import('../src/goodnotes.js');
  assert.equal((await importGoodNotes(await unzip(result.bytes),'Recording QA')).pages.length,1);
});

test('StarNote to Notability traces same-named recordings and explains rejected metadata',async()=>{
  const info=field(1,concat([
    field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),
    field(20,jsonBytes({pageNameList:['p']})),
  ]));
  const recording=(id,duration)=>field(1,concat([
    field(1,id),field(2,1700000000000),field(14,jsonBytes({
      type:2,relativePath:'/clip.m4a',title:'A & B',audioDuration:duration,
    })),
  ]));
  const objects=concat([recording('first',4500),recording('second',4500),recording('invalid',0)]);
  const audio=Uint8Array.of(1,2,3);
  const archive=zipStore([
    ['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',objects]])],
    ['doc/resource/data/clip.m4a',audio],
  ]);
  const out=await convert(new File([archive],'Recording trace QA.note'),'note',{includeRecordings:true});
  assert.deepEqual(out.report.recordingCounts,{parsed:3,exported:2,omittedAtImport:0});
  assert.equal(out.report.omittedRecordings,1);
  const [first,second,rejected]=out.report.recordingEncoding;
  assert.deepEqual([first,second].map(entry=>[entry.page,entry.sourceObjectId,entry.targetFile,entry.durationSeconds]),
    [[1,'first','录音 1.m4a',4.5],[1,'second','录音 2.m4a',4.5]]);
  assert.equal(first.timingPreserved,false);
  assert.equal(first.pageAssociationPreserved,false);
  assert.equal(rejected.sourceObjectId,'invalid');
  assert.equal(rejected.reason,'录音时长缺失或无效');
  const files=await unzip(out.bytes);
  const {importNotability}=await import('../src/notability.js');
  const restored=await importNotability(files,'Recording trace QA');
  assert.equal(restored.pages.length,1);
  assert.deepEqual(restored.recordings.map(({name,bytes})=>({name,bytes})),
    [{name:first.targetFile,bytes:audio},{name:second.targetFile,bytes:audio}]);
  assert.equal(restored.recordings[0].title,'A & B');
  assert.equal(restored.recordings[0].duration,4.5);
  const library=[...files].find(([path])=>path.endsWith('/Recordings/library.plist'))[1];
  const xml=new TextDecoder().decode(library);
  assert.equal((xml.match(/<key>duration<\/key>\s*<real>4\.5<\/real>/g)??[]).length,2);
  assert.equal((xml.match(/<string>A &amp; B<\/string>/g)??[]).length,2);
});

test('StarNote recovers unique active page order and dimensions without guessing ambiguous ranks',async()=>{
  const row=(id,rank,deleted=0)=>field(1,concat([field(1,id),field(4,rank,5),field(5,deleted),
    field(6,jsonBytes({left:0,top:0,right:508,bottom:254}))]));
  const archive=rank=>zipStore([
    ['doc/note/pb/note_info',field(1,concat([field(12,jsonBytes({pageInfoMap:{a:{width:'254',height:'508'}}})),
      field(20,jsonBytes({pageNameList:[]}))]))],
    ['doc/virtual/page/pb/v',concat([row('b',rank),row('deleted',1,1),row('a',1)])]
  ]);
  const bytes=archive(2);
  assert.equal(await identifyNoteArchive(bytes),'starnote');
  const model=await importStarNote(await unzip(bytes),'order');
  assert.deepEqual(model.pages.map(p=>p.size.map(Math.round)),[[72,144],[144,72]]);
  await assert.rejects(identifyNoteArchive(archive(1)),/页序/);
});

test('StarNote to HiNote recovers missing size and keeps native ink on blank paper',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {importHiNote}=await import('../src/hinote.js');
  const {stroke}=await import('../src/model.js');
  const ink=stroke([[10,20],[50,60]],[2,2],'#000000',1);
  const {bytes}=await exportStarNote(documentModel('ink',[sheet([320,460],null,[ink])]));
  const files=await unzip(bytes);
  const path=[...files.keys()].find(p=>p.endsWith('/note/pb/note_info'));
  const info=new Wire(files.get(path)).sub(1);
  files.set(path,field(1,concat([field(12,jsonBytes({pageInfoMap:{}})),field(20,info.data(20))])));
  const result=await convert(new File([zipStore([...files])],'ink.note'),'hinote',{editableHiNote:true});
  const saved=await importHiNote(await unzip(result.bytes),'ink');
  assert.equal(saved.pages[0].annotations[0].kind,'stroke');
  assert.equal(result.report.readbackVerification.convertedPathComparison.matchedRecords,1);
  assert.ok(result.report.readbackVerification.convertedPathComparison.comparedPoints>ink.points.length);
  files.delete([...files.keys()].find(p=>p.includes('/virtual/page/pb/')));
  await assert.rejects(identifyNoteArchive(zipStore([...files])),/第 1 页尺寸无效/);
});

test('StarNote ignores stale deleted page IDs and resolves cross-page excerpts in order',async()=>{
  const {backplate}=await import('../src/starnote-art.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  pdf.addPage([72,144]);
  const png=await backplate(0xff010203);
  const size={width:254,height:508};
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{a:size,b:size}})),
    field(20,jsonBytes({pageNameList:['a','gone','b']}))]));
  const row=(id,...fields)=>field(1,concat([field(1,id),...fields]));
  const box={left:5,top:10,right:100,bottom:50};
  const shape=(id,type,...fields)=>row(id,field(7,jsonBytes(box)),field(12,type),...fields);
  const ref=field(26,jsonBytes({shapeReferenceBean:{pageId:'b',shapeId:'quote'}}));
  const bytes=zipStore([
    ['doc/note/pb/note_info',info],
    ['doc/virtual/page/pb/v',concat([row('gone',field(3,2),field(5,1)),row('gone',field(3,1)),
      row('a',field(9,'geo_layout')),row('b',field(9,'import_pdf'),field(10,'document/doc/resource/content/p.pdf'),field(11,jsonBytes({pageIndex:0})))])],
    ['doc/resource/content/p.pdf',await pdf.save()],['doc/resource/data/img.png',png],
    ['doc/template/json/a.template_json',jsonBytes({properties:{fillAttr:{color:0},imageAttr:{relativePath:'resource/data/img.png'}}})],
    ['doc/shape/gone#x#1.zip',Uint8Array.of(1)],
    ['doc/shape/a#x#1.zip',zipStore([['a',concat([shape('ref',2000,ref),shape('char',48,field(9,jsonBytes({textSize:30})),field(10,'字')),
      shape('link',33,field(10,jsonBytes({key:'NOTE',docBean:{title:'Title'}})))])]])],
    ['doc/shape/b#x#1.zip',zipStore([['b',shape('quote',42,field(14,jsonBytes({relativePath:'img.png'})))]])]
  ]);
  assert.equal(await identifyNoteArchive(bytes),'starnote');
  const model=await importStarNote(await unzip(bytes),'fixture');
  assert.equal(model.pages.length,2);
  const [a,b]=model.pages;
  assert.ok(a.paper.pdf.getPage(0).node.Contents());
  assert.equal(b.paper.index,0);
  assert.equal(a.annotations[0].bytes,b.annotations[0].bytes);
  assert.deepEqual(a.annotations.slice(1).map(x=>x.text),['字','Title']);
  assert.ok(model.sourceObjects.every(o=>o.status==='parsed'));

  const files=await unzip(bytes);
  const missing=shape('missing',2000,field(26,jsonBytes({shapeReferenceBean:{pageId:'b',shapeId:'missing'}})));
  const badBounds=row('bad-bounds',field(7,jsonBytes({...box,left:'5'})),field(12,2000),ref);
  const badText=shape('bad-text',48,field(9,jsonBytes({textSize:0})),field(10,'字'));
  const goodText=shape('good-text',48,field(10,'字'));
  const duplicate=shape('duplicate-ref',2000,field(26,jsonBytes({shapeReferenceBean:{pageId:'b',shapeId:'duplicate'}})));
  const repeatedImage=shape('duplicate',42,field(14,jsonBytes({relativePath:'img.png'})));
  files.set('doc/shape/a#x#1.zip',zipStore([['a',concat([missing,refShape(),badBounds,badText,goodText,duplicate])]]));
  files.set('doc/shape/b#x#2.zip',zipStore([['b',concat([repeatedImage,repeatedImage])]]));
  function refShape() { return shape('ref',2000,ref); }

  await assert.rejects(importStarNote(files,'fixture'),{
    objectIssue:{page:1,type:'StarNote 对象 2000',sourceObjectId:'bad-bounds',reason:'跨页引用无效'},
  });
  const collected=await importStarNote(files,'fixture',{collectObjectFailures:true});
  assert.deepEqual(collected.pages[0].annotations.map(o=>o.sourceId),['ref','good-text']);
  assert.deepEqual(collected.sourceObjects.filter(o=>o.status==='failed').map(o=>[o.sourceId,o.outputs]),
    [['missing',0],['bad-bounds',0],['bad-text',0],['duplicate-ref',0]]);
  await assert.rejects(convert(new File([zipStore([...files])],'fixture.note'),'pdf'),({report})=>{
    assert.equal(report.visualPreservation,'failed');
    assert.deepEqual(report.failureObjects.map(o=>[o.page,o.sourceObjectId]),
      [[1,'missing'],[1,'bad-bounds'],[1,'bad-text'],[1,'duplicate-ref']]);
    assert.match(report.failureObjects[0].reason,/未找到对应图片/);
    assert.match(report.failureObjects.at(-1).reason,/对应多张图片/);
    return true;
  });
  files.set('doc/shape/a#x#1.zip',zipStore([['a',missing]]));
  await assert.rejects(importStarNote(files,'fixture'),{
    objectIssue:{page:1,type:'StarNote 对象 2000',sourceObjectId:'missing',reason:'跨页引用未找到对应图片'},
  });
});

test('StarNote recognition uses glyph color and strips device paths from font names',async()=>{
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const glyph=(id,color)=>field(1,concat([field(1,id),field(4,0xff000000),field(12,48),
    field(7,jsonBytes({left:10,top:30,right:60,bottom:35})),field(10,'一'),
    field(9,jsonBytes({textSize:60,fontFace:'font/测试楷体.ttf'})),field(23,color)]));
  const model=await importStarNote(new Map([['doc/note/pb/note_info',info],
    ['doc/shape/p#key#1.zip',zipStore([['p',concat([glyph('red',0xffb33333),glyph('blue',0xff2b4faf),glyph('default',0)])]])]]),'glyph');
  const items=model.pages[0].annotations;
  assert.deepEqual(items.map(a=>a.color),['#b33333','#2b4faf','#000000']);
  assert.ok(items.every(a=>a.fontKey==='测试楷体' && a.opacity===1));
  const source=new File([zipStore([...new Map([
    ['doc/note/pb/note_info',info],
    ['doc/shape/p#key#1.zip',zipStore([['p',concat([glyph('red',0xffb33333),glyph('blue',0xff2b4faf),glyph('default',0)])]])],
  ])])],'Recognition.note');
  const output=await convert(source,'starnote',{roundTrip:true});
  const reopened=await importStarNote(await unzip(output.bytes),'Recognition');
  assert.equal(output.report.readbackVerification.status,'passed');
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.sourceType),[48,48,48]);
  assert.deepEqual(reopened.pages[0].annotations.map(item=>item.starRecognition),items.map(item=>item.starRecognition));
  assert.equal(output.report.readbackVerification.verifiedNativeRecognitionRecords,3);
  assert.deepEqual(output.report.recognitionText.items.map(item=>item.method),Array(3).fill('native-recognition'));
  assert.ok(!output.report.warnings.some(message=>message.includes('转为普通文本')));
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const companion=await PDFDocument.create();
  companion.addPage(model.pages[0].size).drawRectangle({x:3,y:model.pages[0].size[1]-10,width:14,height:1});
  const appearancePdf=new Blob([await companion.save()]);
  for (const target of ['note','freenotes','goodnotes']) {
    const {report}=await convert(source,target,{editableText:true,appearancePdf});
    assert.equal(report.readbackVerification.status,'passed');
    assert.deepEqual(report.appearancePages[0].objects.map(item=>item.detail),Array(3).fill('recognition-glyph'));
    assert.equal(report.recognitionText.companionPdfObjects,3);
    assert.equal(report.recognitionText.renderedPdfObjects,0);
    assert.equal(report.nativeObjects.text,0);
    assert.equal(report.readbackVerification.companionPageRendering[0].result,
      typeof OffscreenCanvas==='undefined' ? 'not-compared' : 'pixel-match');
  }
  if (typeof OffscreenCanvas!=='undefined') {
    for (const target of ['note','freenotes','goodnotes']) {
      const {report}=await convert(source,target,{editableText:true});
      assert.equal(report.readbackVerification.status,'passed');
      assert.equal(report.nativeObjects.text,0);
      assert.deepEqual(report.readbackVerification.pdfBackgroundReferencePages,[1]);
      assert.deepEqual(report.recognitionText.items.map(item=>item.method),Array(3).fill('pdf-appearance'));
      assert.ok(report.objectEncoding.every(item=>/字形边界/.test(item.reason)));
      assert.equal(report.recognitionText.renderedPdfObjects,3);
      assert.equal(report.recognitionText.companionPdfObjects,0);
      assert.ok(report.recognitionText.items.every(item=>item.sourceFont==='测试楷体'));
      assert.ok(report.warnings.some(message=>message.includes('字形可能有差异')));
    }
  } else {
    const notes=await convert(source,'goodnotes');
    assert.equal(notes.report.recognitionText.ordinaryText,3);
    assert.ok(notes.report.warnings.some(message=>message.includes('3 个手写识别文字对象转为普通文本')));
  }
});

test('StarNote companion lifts a matching Notability ballpoint and keeps an obscured one in the PDF',async t=>{
  if (typeof OffscreenCanvas==='undefined') return t.skip('PDF rendering unavailable');
  const {stroke}=await import('../src/model.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {importNotability}=await import('../src/notability.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const size=[300,400];
  const pen=y=>stroke([[30,y],[130,y]],[1.6,1.6],'#000000',1);
  const caption={kind:'text',text:'Original caption',fontKey:'Helvetica',fontSize:14,rect:[20,20,160,48]};
  const model=documentModel('StarNote companion ink',[sheet(size,null,[caption,pen(100),pen(140)])]);
  const source=await exportStarNote(model);
  const input=new File([source.bytes],'Companion ink.note');
  const pdf=await PDFDocument.create();
  const page=pdf.addPage(size);
  page.drawText(caption.text,{x:20,y:365,size:14});
  const capsule=y=>
    ` 30 ${y+.8} m 130 ${y+.8} l 130.442 ${y+.8} 130.8 ${y+.442} 130.8 ${y} c
    130.8 ${y-.442} 130.442 ${y-.8} 130 ${y-.8} c 30 ${y-.8} l
    29.558 ${y-.8} 29.2 ${y-.442} 29.2 ${y} c 29.2 ${y+.442} 29.558 ${y+.8} 30 ${y+.8} c h f `;
  const circle=(x,y)=>`${x+.8} ${y} m
    ${x+.8} ${y+.442} ${x+.442} ${y+.8} ${x} ${y+.8} c
    ${x-.442} ${y+.8} ${x-.8} ${y+.442} ${x-.8} ${y} c
    ${x-.8} ${y-.442} ${x-.442} ${y-.8} ${x} ${y-.8} c
    ${x+.442} ${y-.8} ${x+.8} ${y-.442} ${x+.8} ${y} c h `;
  const compound=circle(30,300)+'30 300.8 m 30 299.2 l 130 299.2 l 130 300.8 l h '+circle(130,300)+'f ';
  page.node.addContentStream(pdf.context.register(pdf.context.flateStream(
    '0 g '+compound+capsule(260)+'1 g 60 258 30 4 re f')));
  const appearancePdf=new Blob([await pdf.save()]);
  const {bytes,report}=await convert(input,'note',{appearancePdf,editableText:false});
  const [appearance]=report.appearancePages;
  assert.equal(appearance.restoredInk?.length,1);
  assert.equal(appearance.flattenedObjects,2);
  assert.equal(appearance.retainedInk?.[0]?.reason,'foreground-overlap');
  assert.equal(report.objectTraceCoverage.status,'complete');
  const [back]=(await importNotability(await unzip(bytes),'Companion ink')).pages;
  assert.equal(back.annotations.length,1);
  assert.ok(Math.abs(back.annotations[0].points[0][1]-100)<.01);
  assert.ok(Math.abs(back.annotations[0].width-1.6)<.01);
  assert.ok(back.paper);
});

test('StarNote scaled text decodes spaces and uses the local font scale only once',async()=>{
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:2100,height:2970}}})),field(20,jsonBytes({pageNameList:['p']}))]));
  const text=field(1,concat([field(1,'theorem'),field(12,16),field(7,jsonBytes({left:10,top:30,right:610,bottom:102})),
    field(8,jsonBytes({values:[.6,0,20,0,.6,30,0,0,1]})),field(9,jsonBytes({textSize:84,textWidth:1000})),field(10,'A&nbsp;B&#160;C&#xa0;D')]));
  const model=await importStarNote(new Map([['doc/note/pb/note_info',index],['doc/shape/p#x#1.zip',zipStore([['p',text]])]]),'test');
  const [item]=model.pages[0].annotations;
  assert.equal(item.text,'A B C D');
  assert.ok(Math.abs(item.fontSize-84*.6*72/254)<1e-6);
  assert.equal(item.starFixedText,true);
});

test('FreeNotes to StarNote preserves source PDF on unsupported text pages only',async()=>{
  const {PDFDocument,PDFName}=await import('../src/vendor/pdf-lib.mjs');
  const {stroke}=await import('../src/model.js');
  const text={kind:'text',text:'旋转文字',fontKey:'PingFangSC-Regular',fontSize:14,
    rect:[15,20,120,44],color:'#213547',opacity:1,rotation:15};
  const ink=stroke([[15,100],[120,100]],[2,2],'#213547',1);
  const model=documentModel('FreeNotes text fallback',[
    sheet([200,300],null,[text]),sheet([300,200],null,[ink]),sheet([250,350],null,[ink]),
  ]);
  const files=await unzip((await exportFreeNotes(model)).bytes);
  const [maskedLayer]=[...files.keys()].filter(path=>path.includes('/FNPages/') && new Wire(files.get(path)).data(3).length);
  const layer=new Wire(files.get(maskedLayer));
  const record=layer.sub(3), originalInk=record.sub(2).data(1);
  const mask=field(5,field(2,field(1,101)));
  files.set(maskedLayer,field(3,concat([field(1,'masked-stroke'),field(2,field(1,concat([originalInk,mask])))])));
  const source=new File([zipStore([...files])],model.name+'.freenotes');
  await assert.rejects(convert(source,'starnote'),error=>{
    assert.match(error.message,/无法保留局部擦除蒙版/);
    assert.deepEqual(error.report.failureObjects.map(({page,type})=>[page,type]),[[2,'FreeNotes 笔迹']]);
    return true;
  });
  const pdf=await PDFDocument.create();
  const first=pdf.addPage([200,300]);
  const second=pdf.addPage([300,200]);
  const third=pdf.addPage([250,350]);
  second.drawRectangle({x:15,y:95,width:40,height:2});
  const blank=new Blob([await pdf.save()]);
  await assert.rejects(convert(source,'starnote',{appearancePdf:blank}),error=>{
    assert.match(error.message,/PDF 对应页没有绘制内容/);
    assert.deepEqual(error.report.failureObjects.map(({page,type})=>[page,type]),[
      [2,'FreeNotes 笔迹'],[1,'text'],[1,'FreeNotes 手写 PDF'],
    ]);
    return true;
  });
  first.drawRectangle({x:15,y:258,width:60,height:12});
  first.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Dest:[third.ref,'Fit'],
  })));
  second.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type:'Annot',Subtype:'Link',Rect:[10,20,40,50],Dest:[first.ref,'Fit'],
  })));
  const output=await convert(source,'starnote',{appearancePdf:new Blob([await pdf.save()])});
  assert.equal(output.report.readbackVerification.status,'passed');
  assert.deepEqual(output.report.appearancePages.map(({page,flattenedObjects})=>[page,flattenedObjects]),[[1,1],[2,1]]);
  assert.equal(output.report.pdfBackgroundObjects,2);
  assert.deepEqual(output.report.appearancePages.map(page=>page.objects[0].type),['text','FreeNotes 笔迹']);
  assert.equal(output.report.omittedLinks,0);
  assert.equal(output.report.objectTraceCoverage.status,'complete');
  const {pages}=await importStarNote(await unzip(output.bytes),model.name);
  assert.deepEqual(pages.map(page=>page.size.map(Math.round)),[[200,300],[300,200],[250,350]]);
  assert.ok(pages[0].paper);
  assert.equal(pages[0].annotations.length,0);
  assert.equal(pages[1].annotations.length,0);
  for (const [start,end] of [[0,2],[1,0]]) {
    const {pdf:linked,index}=pages[start].paper;
    const link=linked.context.lookup(linked.getPage(index).node.Annots().get(0));
    assert.equal(link.lookup(PDFName.of('Dest')).get(0),pages[end].paper.pdf.getPage(pages[end].paper.index).ref);
  }
  assert.equal(pages[2].annotations[0].kind,'stroke');
  assert.ok(Math.abs(pages[2].annotations[0].width-ink.width)<0.01);
  assert.ok(pages[2].annotations[0].points.every(([x,y],i)=>Math.hypot(x-ink.points[i][0],y-ink.points[i][1])<0.01));
});

test('StarNote keeps the complete transformed solid, including hidden edges, and traces split exports',async()=>{
  const feature=(coordinates,hidden=false)=>({geometry:{type:'LineString',coordinates},
    properties:{strokeAttr:{enableColor:true,width:2,color:0xff203040},
      ...(hidden ? {lineStyle:{type:1,editable:false,dashLineIntervals:[6,6],phase:2}} : {})}});
  const collection={version:4,universalShapeType:'cube',features:[
    feature([[30,40],[140,40],[140,150],[30,150],[30,40]]),
    feature([[30,40],[70,10],[180,10],[140,40]]),
    feature([[180,10],[180,120],[140,150]]),
    feature([[70,10],[70,120],[180,120]],true),feature([[70,120],[30,150]],true),
  ]};
  const info=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:500,height:500}}})),
    field(20,jsonBytes({pageNameList:['p']}))]));
  const row=field(1,concat([field(1,'solid'),field(12,40),field(7,jsonBytes({left:20,top:20,right:280,bottom:280})),
    field(8,jsonBytes({values:[1,.15,20,-.1,1,50,0,0,1]})),
    field(20,jsonBytes({featureCollection:JSON.stringify(collection)}))]));
  const bytes=zipStore([['doc/note/pb/note_info',info],['doc/shape/p#r#1.zip',zipStore([['rows',row]])]]);
  const source=await importStarNote(await unzip(bytes),'Solid');
  const paths=source.pages[0].annotations;
  assert.ok(paths.length>10);
  for (const target of ['starnote','note','freenotes','goodnotes']) {
    const output=await convert(new File([bytes],'Solid.note'),target,{roundTrip:target==='starnote'});
    const summary=output.report.starGeometry;
    assert.equal(summary.sourceShapes,1);
    assert.equal(summary.items[0].modelParts,paths.length);
    assert.equal(summary.items[0].shapeType,'cube');
    assert.equal(summary.items[0].clientEditing,'not-tested');
    if (target!=='starnote') {
      assert.equal(summary.splitShapes,1);
      assert.equal(summary.reusedShapes,0);
      assert.match(output.note,/拆为多条记录/);
      continue;
    }
    assert.equal(summary.reusedShapes,1);
    assert.doesNotMatch(output.note,/部分几何图形按笔迹路径重建/);
    assert.equal(summary.items[0].nativeRecords,1);
    assert.equal(output.report.readbackVerification.shapeComparison.comparedRecords,1);
    const back=await importStarNote(await unzip(output.bytes),'Solid');
    assert.equal(back.sourceObjects.filter(o=>o.sourceType===40).length,1);
    assert.deepEqual(back.pages[0].annotations.map(i=>i.points),paths.map(i=>i.points));
    assert.deepEqual(back.pages[0].annotations[0].starGeometryPart.native.fields,paths[0].starGeometryPart.native.fields);
    paths.at(-1).points[0][0]+=1;
    await assert.rejects(verifyExportReadback(output.bytes,target,source.name,source,output.report.objectEncoding,
      output.report.pdfBackgrounds),error=>error.objectIssues?.some(issue=>/几何定义/.test(issue.reason)));
    const {exportStarNote}=await import('../src/starnote-export.js');
    const edited=await exportStarNote(source);
    assert.equal(edited.nativeShapes,0);
    const changed=await importStarNote(await unzip(edited.bytes),'Edited');
    assert.ok(Math.abs(changed.pages[0].annotations.at(-1).points[0][0]-paths.at(-1).points[0][0])<.001);
  }
});

test('StarNote keeps a multi-part feature together under a later PDF object',async()=>{
  const {exportStarNote}=await import('../src/starnote-export.js');
  const features=[30,260].map(y=>({geometry:{type:'LineString',coordinates:[[20,y],[150,y]]},
    properties:{strokeAttr:{enableColor:true,width:2,color:0xff102030}}}));
  const model=await starFixture(40,{},[field(20,jsonBytes({featureCollection:JSON.stringify({
    version:4,universalShapeType:'coordinate_axis',features})}))]);
  model.pages[0].annotations.push({kind:'stroke',points:[[10,5],[10,12]],width:2,line:'solid',
    color:'#806020',opacity:1,blend:true});
  const output=await exportStarNote(model);
  assert.equal(output.nativeShapes,0);
  assert.equal(output.flattenedObjects,3);
  assert.ok(output.objectEncoding.every(trace=>trace.method==='pdf-layer'));
  const back=await importStarNote(await unzip(output.bytes),'Layered');
  assert.ok(back.pages[0].paper);
  assert.equal(back.pages[0].annotations.length,0);
});

test('StarNote fixed text uses the source box and keeps independent ink in Notability, FreeNotes and Goodnotes',async()=>{
  const {importGoodNotes}=await import('../src/goodnotes.js');
  const {importNotability}=await import('../src/notability.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const {makePdf,readPdf,samePdfPage}=await import('../src/pdf.js');
  const size=[72,72];
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap:{p:{width:254,height:254},q:{width:254,height:254}}})),
    field(20,jsonBytes({pageNameList:['p','q']}))]));
  const label=(id,text)=>field(1,concat([field(1,id),field(12,16),
    field(7,jsonBytes({left:20,top:25,right:200,bottom:100})),field(4,0xff000000),
    field(9,jsonBytes({textSize:24,fontFace:'Helvetica'})),field(10,text)]));
  const fixed=label('fixed','A&nbsp; B');
  const regular=label('regular','Normal');
  const collection={universalShapeType:'line',features:[{geometry:{type:'LineString',coordinates:[[40,190],[170,190]]},
    properties:{strokeAttr:{enableColor:true,width:4,color:0xff000000}}}]};
  const line=field(1,concat([field(1,'line'),field(12,40),field(7,jsonBytes({left:40,top:188,right:170,bottom:192})),
    field(20,jsonBytes({featureCollection:JSON.stringify(collection)}))]));
  const input=new File([zipStore([['doc/note/pb/note_info',index],
    ['doc/shape/p#r#1.zip',zipStore([['rows',concat([fixed,line])]])],
    ['doc/shape/q#r#1.zip',zipStore([['rows',regular]])]])],'Fixed layout.note');
  const pdf=await PDFDocument.create();
  const first=pdf.addPage(size);
  first.drawText('A  B',{x:6,y:58,size:7});
  first.drawLine({start:{x:11,y:18},end:{x:48,y:18}});
  pdf.addPage(size).drawText('Normal',{x:6,y:58,size:7});
  const pdfBytes=await pdf.save();
  for(const [target,read] of [['note',importNotability],['freenotes',importFreeNotes],['goodnotes',importGoodNotes]]) {
    const options={editableText:true};
    const result=await convert(input,target,options);
    const restored=await read(await unzip(result.bytes),'Fixed layout');
    assert.equal(result.report.readbackVerification.status,'passed');
    assert.equal(restored.pages[0].annotations.length,1);
    assert.ok(['stroke','shape'].includes(restored.pages[0].annotations[0].kind));
    assert.equal(restored.pages[1].annotations.length,1);
    assert.equal(result.report.objectEncoding.find(row=>row.sourceObjectId==='fixed').method,'pdf-background');
    assert.equal(restored.pages[1].annotations[0].text,'Normal');
    const companion=await convert(input,target,{...options,appearancePdf:new Blob([pdfBytes])});
    const back=await read(await unzip(companion.bytes),'Fixed layout');
    assert.equal(companion.report.readbackVerification.status,'passed');
    assert.deepEqual(companion.report.appearancePages.map(page=>page.page),[1]);
    assert.equal(companion.report.appearancePages[0].objects[0].detail,'text-fixed-layout');
    const [rendering]=companion.report.readbackVerification.companionPageRendering;
    assert.equal(rendering.page,1);
    assert.equal(rendering.sourcePage,1);
    assert.equal(rendering.result,typeof OffscreenCanvas==='undefined' ? 'not-compared' : 'pixel-match',target);
    assert.equal(back.pages[0].annotations.length,0);
    const reference=await readPdf(pdfBytes);
    const paper=target==='goodnotes'
      ? await readPdf(await makePdf(documentModel('Reference',[sheet(size,{pdf:reference,index:0})]),[1],6/11))
      : reference;
    assert.ok(await samePdfPage(back.pages[0].paper,paper,0),target);
    assert.equal(back.pages[1].annotations[0].text,'Normal');
  }
});

test('Goodnotes keeps disjoint StarNote ink, geometry and images below a fixed label editable',async()=>{
  const {exportGoodNotes,importGoodNotes}=await import('../src/goodnotes.js');
  const {stroke}=await import('../src/model.js');
  const pen=(id,points,extra={})=>({...stroke(points,points.map(()=>1),'#214365',1),sourceId:id,...extra});
  const before=pen('before',[[18,140],[64,140]]);
  const shape=pen('rectangle',[[20,80],[60,80],[60,115],[20,115],[20,80]],{sourceType:40,starGeometry:'rectangle'});
  const overlap=pen('overlap',[[104,30],[160,30]]);
  const tape=pen('tape',[[110,45],[170,45]],{sourceType:39,width:22,tapePattern:'TAPE_FILL_STYLE_PURE_COLOR'});
  const text={kind:'text',sourceType:16,sourceId:'fixed',starFixedText:true,text:'A  B',
    fontSize:11,fontKey:'Helvetica',rect:[100,20,179,60],color:'#000000',opacity:1};
  const after=pen('after',[[108,30],[164,30]]);
  const png=Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJB8AAAAASUVORK5CYII='),c=>c.charCodeAt(0));
  const image={kind:'image',sourceId:'image',bytes:png,rect:[15,16,36,38]};
  const model={...documentModel('StarNote layer order',[sheet([200,180],null,[before,shape,image,overlap,tape,text,after])]),sourceFormat:'starnote'};
  const result=await exportGoodNotes(model);
  const reopened=await importGoodNotes(await unzip(result.bytes),model.name);
  const trace=Object.fromEntries(result.objectEncoding.map(row=>[row.sourceObjectId,row.method]));
  // The Helvetica PDF fallback does not clip text to its source rectangle.
  const independent=typeof OffscreenCanvas==='undefined' ? 'pdf-background' : 'native-layer';
  assert.deepEqual(trace,{before:independent,rectangle:independent,image:independent,
    overlap:'pdf-background',tape:'pdf-background',fixed:'pdf-background',after:'native-layer'});
  const page=reopened.pages[0];
  assert.ok(page.paper);
  const lifted=independent==='native-layer';
  assert.deepEqual(page.annotations.map(item=>item.kind).sort(),lifted?['image','shape','stroke','stroke']:['stroke']);
  const pens=page.annotations.filter(item=>item.kind==='stroke');
  for(const [i,source] of (lifted?[before,after]:[after]).entries()) {
    assert.deepEqual(pens[i].points,source.points);
    assert.equal(pens[i].width,source.width);
  }
});

test('StarNote companion PDF preserves pages with unverified Notability fonts even with native text enabled',async()=>{
  const {importNotability}=await import('../src/notability.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const pageInfoMap={p:{width:1000,height:1000},q:{width:1000,height:1000}};
  const index=field(1,concat([field(12,jsonBytes({pageInfoMap})),field(20,jsonBytes({pageNameList:['p','q']}))]));
  const caption=field(1,concat([field(1,'caption'),field(12,16),field(7,jsonBytes({left:60,top:80,right:600,bottom:210})),
    field(9,jsonBytes({textSize:30,fontFace:'CustomFont-Regular'})),field(10,'Source typography')]));
  const safeCaption=field(1,concat([field(1,'safe-caption'),field(12,16),field(7,jsonBytes({left:60,top:260,right:600,bottom:390})),
    field(9,jsonBytes({textSize:30,fontFace:'Helvetica'})),field(10,'Editable typography')]));
  const collection={universalShapeType:'line',features:[{geometry:{type:'LineString',coordinates:[[100,150],[300,150]]},
    properties:{strokeAttr:{enableColor:true,width:4,color:0xff000000}}}]};
  const line=field(1,concat([field(1,'line'),field(12,40),field(7,jsonBytes({left:100,top:148,right:300,bottom:152})),
    field(20,jsonBytes({featureCollection:JSON.stringify(collection)}))]));
  const source=new File([zipStore([['doc/note/pb/note_info',index],
    ['doc/shape/p#r#1.zip',zipStore([['rows',caption]])],['doc/shape/q#r#1.zip',zipStore([['rows',concat([line,safeCaption])]])]])],'Type.note');
  const pdf=await PDFDocument.create();
  const size=[1000*72/254,1000*72/254];
  pdf.addPage(size).drawText('Source typography',{x:17,y:253,size:8.5});
  const second=pdf.addPage(size);
  second.drawLine({start:{x:28,y:241},end:{x:85,y:241}});
  second.drawText('Editable typography',{x:17,y:201,size:8.5});
  const appearancePdf=new Blob([await pdf.save()]);
  for(const target of ['note','freenotes']) {
    const out=await convert(source,target,{appearancePdf,editableText:false});
    assert.deepEqual(out.report.appearancePages.map(p=>p.page),[1,2]);
    assert.equal(out.report.appearancePages[0].objects[0].sourceObjectId,'caption');
    assert.equal(out.report.readbackVerification.status,'passed');
    const read=target==='note'?importNotability:importFreeNotes;
    const back=await read(await unzip(out.bytes),'Type');
    assert.equal(back.pages[0].annotations.length,0);
    assert.ok(back.pages[0].paper);
    assert.equal(back.pages[1].annotations.length,0);
    const enabled=await convert(source,target,{appearancePdf,editableText:true});
    if (target==='note') {
      assert.equal(enabled.report.nativeObjects.text,1);
      assert.deepEqual(enabled.report.appearancePages.map(p=>p.page),[1]);
      const native=await read(await unzip(enabled.bytes),'Type');
      assert.equal(native.pages[1].annotations.find(o=>o.kind==='text').text,'Editable typography');
      assert.equal(enabled.report.appearancePages[0].objects[0].detail,'font-unverified');
      assert.equal(enabled.report.fontVerification.companionPdfTextObjects,1);
      const swapped=await PDFDocument.create();
      for (const page of await swapped.copyPages(pdf,[1,0])) swapped.addPage(page);
      await assert.rejects(convert(source,target,{appearancePdf:new Blob([await swapped.save()]),editableText:true}),
        error=>error.report.failureObjects.some(issue=>issue.page===1 && issue.matchedSourcePage===2));
      const withoutPdf=await convert(source,target,{editableText:true});
      const fonts=withoutPdf.report.fontVerification;
      assert.equal(fonts.nativeTextWithUnverifiedFonts,0);
      assert.equal(fonts.renderedPdfTextObjects,1);
      assert.equal(fonts.companionPdfTextObjects,0);
      assert.deepEqual(fonts.fallbackReasons,[{reason:'font-unverified',objects:1,fonts:['CustomFont-Regular']}]);
      const captionRecord=fonts.objects.find(o=>o.sourceObjectId==='caption');
      assert.equal(captionRecord.output,'pdf-background');
      assert.deepEqual(captionRecord.encodedFonts,[]);
      assert.equal(withoutPdf.report.nativeObjects.text,1);
    } else {
      assert.equal(enabled.report.nativeObjects.text,2);
    }
  }
});

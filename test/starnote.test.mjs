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

import {convert} from '../src/converter.js';
import {documentModel,sheet} from '../src/model.js';
import {field} from '../src/wire.js';
import {concat,jsonBytes,unzip} from '../src/archive.js';
import {importStarNote} from '../src/starnote.js';
import {exportFreeNotes} from '../src/freenotes.js';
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
  const a=m.pages[0].annotations;
  assert.deepEqual(a.map(i=>i.sourceId),['plate','caption','geometry','geometry']);
  assert.deepEqual(a[2].points[0],[12,24].map(n=>n*(72/254)));
  for(const exporter of [exportGoodNotes,exportFreeNotes,exportNotability]) {
    const out=await exporter(m,{editableText:true});
    assert.deepEqual([out.nativeImages,out.nativeText,out.nativeStrokes],[1,1,2]);
  }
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
  const feature={geometry:{type:'LineString',coordinates:[[10,50],[110,50]]},properties:{strokeAttr:{enableColor:true,width:10,roundCorner:false,color:0x80ffff00}}};
  for(const type of [15,0]){
    const m=await starFixture(40,{KEY_NEW_SUB_SHAPE_TYPE:type,KEY_UNDER_CONTENT:true},[field(20,jsonBytes({featureCollection:JSON.stringify({features:[feature]})}))]);
    const [ink]=m.pages[0].annotations;
    assert.equal(ink.points.length,type===15?14:2);
    assert.equal(!!ink.behindContent,type===15);
    if(type===15){
      const edges=ink.points.flatMap(([x],i)=>[-1,1].map(sign=>x+sign*ink.width*ink.widthFactors[i]/2));
      assert.ok(Math.abs(Math.min(...edges)-10*72/254)<1e-6);
      assert.ok(Math.abs(Math.max(...edges)-110*72/254)<1e-6);
    }
  }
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

test('Goodnotes → StarNote exports a distinct .note archive and reads back native ink', async () => {
  const {stroke}=await import('../src/model.js');
  const {outputName}=await import('../src/formats.js');
  const ink=stroke([[12,24],[30,49],[101,60]],[1,3,2],'#123456',1);
  const source=await exportGoodNotes(documentModel('ink',[sheet([320,460],null,[ink]),sheet([460,320])]));
  const file=new File([source.bytes],'ink.goodnotes');
  const result=await convert(file,'starnote');
  assert.equal(outputName(file.name,'starnote',new Set()),'ink-StarNote.note');
  assert.equal(await identifyNoteArchive(result.bytes),'starnote');
  const model=await importStarNote(await unzip(result.bytes),'ink');
  assert.deepEqual(model.pages.map(p=>p.size.map(Math.round)),[[320,460],[460,320]]);
  assert.deepEqual(model.pages.map(p=>p.annotations.length),[1,0]);
  const [actual]=model.pages[0].annotations;
  assert.equal(actual.color,ink.color);
  assert.deepEqual(actual.points.map(p=>p.map(Math.round)),ink.points);
  assert.ok(Math.abs(actual.width-3)<1e-5);
  assert.ok(Math.abs(actual.widthFactors[0]-1/3)<1e-4);
  assert.equal(result.report.objectEncoding[0].targetObjects[0].targetObjectId,actual.sourceId);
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
  assert.equal(out.widthChanges.length,1);
  assert.equal(out.widthChanges[0].minimum,0);
  assert.deepEqual(out.widthChanges[0].before,[1,3,2]);
  assert.ok(out.widthChanges[0].after.every((width,i)=>Math.abs(width-read.annotations[0].width*read.annotations[0].widthFactors[i])<1e-8));
});

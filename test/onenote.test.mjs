import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {readStore,encodeOneNoteProperties,encodeRawOneNoteProperties,cloneOneNoteProperties,decodeOneNoteProperties,inspectOneNoteProperties,encodeFileNode,encodeObjectDeclaration2,encodeGlobalIdTableStart,encodeGlobalIdTableEntry,encodeGlobalIdTableEnd,encodeObjectGroupStart,encodeObjectGroupEnd,encodeRootObjectReference,encodeRevisionManifestListStart,encodeRevisionManifestStart6,encodeRevisionManifestEnd,encodeRevisionManifest,encodeRevisionManifestList,encodeObjectSpaceManifestList,encodeObjectGroupListReference,encodeRevisionManifestListReference,encodeObjectSpaceManifestListReference,encodeTransactionLogFragment,encodeFileNodeFragment,buildOneNoteObjectGroupCandidate,buildOneNoteInkObjectGroupCandidate,inspectOneNoteObjectGroupCandidate,buildOneNoteAppendedObjectGroupCandidate,buildOneNoteRevisionVisibilityCandidate} from '../src/onenote-store.js';
import {exportHiNote} from '../src/hinote-export.js';
import {sourceKind,targets,formatCapabilities} from '../src/formats.js';
import {zipStore} from '../src/archive.js';

const oneNoteSample=process.env.ONENOTE_SAMPLE ? await readFile(process.env.ONENOTE_SAMPLE) : null;
const complexOneNoteSample=process.env.ONENOTE_COMPLEX_SAMPLE ? await readFile(process.env.ONENOTE_COMPLEX_SAMPLE) : null;

test('OneNote section export is an opt-in target with its own filename',async()=>{
  const {outputName}=await import('../src/formats.js');
  assert.equal(sourceKind('sample.one'),'onenote');
  assert.equal(sourceKind('notebook.onepkg'),'onenote');
  assert.ok(!targets('onenote').includes('onenote'));
  assert.ok(targets('onenote').includes('goodnotes'));
  assert.ok(!targets('goodnotes').includes('onenote'));
  assert.ok(targets('goodnotes',{experimentalOneNote:true}).includes('onenote'));
  assert.ok(!targets('onenote',{experimentalOneNote:true}).includes('onenote'));
  assert.equal(outputName('sample.goodnotes','onenote',new Set()),'sample-OneNote.one');
  assert.deepEqual(formatCapabilities.onenote,{import:true,export:false,nativeRoundTrip:false,editableModel:true,
    experimental:true,nativeTextAppend:true,nativeInkAppend:true,nativeImages:false,nativeDelete:false,
    nativePageCreation:false,packageWrite:false,clientVerified:false,experimentalSectionExport:true});
});

test('OneNote page traversal preserves known containers and identifies unknown children',async()=>{
  const {readOneNotePage}=await import('../src/onenote.js');
  const root={props:()=>({7200:['outline']})};
  const objects=new Map([
    ['outline',{type:0x6000c,props:()=>({7200:['paragraph']})}],
    ['paragraph',{type:0x6000d,props:()=>({7199:['text']})}],
    ['text',{type:0x6000e,props:()=>({7202:Uint8Array.of(65,0)})}],
  ]);
  const read=()=>readOneNotePage({objects},root,new Map(),{warnings:[],sourceObjectAudit:[]},3);
  assert.equal(read().annotations[0].text,'A');
  objects.set('text',{type:0x6ffff,props:()=>({})});
  assert.throws(read,{
    objectIssue:{page:3,type:'OneNote 对象类型 458751',sourceObjectId:'text',reason:'无法识别页面对象'},
  });
});

test('OneNote package combines native sections in package order',{skip:!oneNoteSample},async()=>{
  const {importOneNotePackage}=await import('../src/onenote.js');
  const packageBytes=zipStore([['sections/10.one',oneNoteSample],['sections/2.one',oneNoteSample]]);
  const model=await importOneNotePackage(packageBytes,'package');
  assert.equal(model.pages.length,4);
  assert.equal(model.recordings.length,2);
  assert.deepEqual(model.recordings.map(item=>item.page),[1,3]);
  assert.equal(model.nativeSource.kind,'package');
  assert.deepEqual(model.nativeSource.sections.map(section=>section.path),['sections/2.one','sections/10.one']);
  assert.ok(model.nativeSource.sections.every(section=>section.bytes.length===oneNoteSample.length));
  assert.ok(model.sourceObjectAudit.length > 0);
  assert.equal(Math.min(...model.sourceObjectAudit.map(item=>item.page)),1);
  assert.equal(Math.max(...model.sourceObjectAudit.map(item=>item.page)),4);
  const {convert}=await import('../src/converter.js');
  const result=await convert(new File([packageBytes],'package.onepkg'),'goodnotes',{includeRecordings:true});
  assert.equal(result.pages,4);
  assert.equal(result.report.source,'onenote');
  assert.equal(result.report.modelObjects.total,310);
});

test('OneNote importer marks the shared model source format',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=await importOneNote(oneNoteSample,'sample');
  assert.equal(model.sourceFormat,'onenote');
  assert.equal(model.nativeSource.format,'onenote');
  assert.equal(model.nativeSource.kind,'section');
  assert.deepEqual(Buffer.from(model.nativeSource.bytes),oneNoteSample);
});

test('OneNote sample keeps page order, native object counts and recording bytes',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  assert.equal(model.pages.length,2);
  assert.deepEqual(model.pages.map(page=>page.annotations.filter(item=>item.kind==='text').map(item=>item.text)),[
    [
      '第一页','2026年12月28日 星期一','15:51','你好这是测试文本','abc','这是朝时字体',
      '• 这是朝时字体','1. 11','2. 22','3. 33','4. 44','标题一','标题二','标题三',
      '标题四','标题五','表格','2343242342','332424','112','32314','4324324',
      '开始录音: 2026年12月28日 星期一 16:37','这是一个公式？？？何时','这是一个链接',
      '☐ 待办事项','★ ☐ 重要','? ☐ 问题','☐ 后续','☐ 定义','▲ ☐ 自定义标记',
    ],
    ['第二页测试笔记迁移','2026年12月28日 星期一','15:51'],
  ]);
  assert.deepEqual(model.pages.map(page=>page.annotations.reduce((counts,item)=>{
    counts[item.kind]=(counts[item.kind]??0)+1; return counts;
  },{})),[{text:31,stroke:115,image:6},{text:3}]);
  assert.equal(model.recordings.length,1);
  assert.equal(model.recordings[0].name,'音频 1.m4a');
  assert.equal(model.recordings[0].bytes.length,72248);
  assert.ok(Math.abs(model.recordings[0].duration-6.826666666666667)<1e-9);
  assert.equal(model.pages[0].embeddedFiles.length,1);
  assert.equal(model.pages[0].embeddedFiles[0].name,'音频 1.mp4');
  assert.ok(model.pages[0].embeddedFiles[0].rect.every(Number.isFinite));
  assert.ok(Math.abs(model.pages[0].embeddedFiles[0].rect[0]-672)<.01);
  assert.ok(Math.abs(model.pages[0].embeddedFiles[0].rect[1]-869.25)<.01);
  assert.equal(model.pages[0].embeddedFiles[0].iconBytes.length,1067);
});

test('OneNote sample exposes an object audit for editable and decomposed content',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const counts=Object.groupBy(model.sourceObjectAudit, item=>item.type);
  assert.ok(counts.text?.length >= 1);
  assert.ok(counts.ink?.length >= 1);
  assert.ok(counts.picture?.every(item=>item.representation==='editable-image'));
  assert.ok(counts.table?.some(item=>item.status==='decomposed' && item.representation==='text-and-lines'));
  assert.ok(counts.formula?.some(item=>item.representation==='editable-text'));
  assert.ok(counts.attachment?.some(item=>item.representation==='recording-or-attachment'));
  assert.ok(model.sourceObjectAudit.every(item=>Number.isInteger(item.page) && item.sourceId && item.status && item.representation));
});

test('OneStore rejects an empty or non-OneNote section',()=>{
  assert.throws(()=>readStore(new Uint8Array()),/OneNote/);
  assert.throws(()=>readStore(new Uint8Array(1024)),/需要原生 .one 分区/);
});

test('OneStore property encoder round trips scalar, reference and nested values',()=>{
  const bytes=encodeOneNoteProperties([
    {id:1,type:'empty',value:null},
    {id:2,type:'bool',value:true},
    {id:3,type:'u8',value:7},
    {id:4,type:'u16',value:513},
    {id:5,type:'u32',value:0x12345678},
    {id:6,type:'bytes',value:Uint8Array.of(9,8,7)},
    {id:7,type:'object',value:11},
    {id:8,type:'objects',value:[12,13]},
    {id:9,type:'set',value:[{id:10,type:'u32',value:99}]},
  ]);
  const values=decodeOneNoteProperties(bytes);
  assert.equal(values[1],null);
  assert.equal(values[2],true);
  assert.equal(values[3],7);
  assert.equal(values[4],513);
  assert.equal(values[5],0x12345678);
  assert.deepEqual([...values[6]],[9,8,7]);
  assert.deepEqual(values[7],[11]);
  assert.deepEqual(values[8],[12,13]);
  assert.equal(values[9][0]['10'],99);
  assert.deepEqual(inspectOneNoteProperties(bytes).map(item=>[item.id,item.rawType]),[
    [1,1],[2,2],[3,3],[4,4],[5,5],[6,7],[7,8],[8,9],[10,5],[9,17],
  ]);
});

test('OneStore FileNode encoders preserve native header and body fields',()=>{
  const group=encodeObjectGroupStart('00112233445566778899aabbccddeeff');
  const groupView=new DataView(group.buffer,group.byteOffset,group.byteLength);
  assert.equal(groupView.getUint32(0,true)>>>31,1);
  assert.equal(groupView.getUint32(0,true)>>>27&15,0);
  assert.equal(groupView.getUint32(0,true)&1023,0xb4);
  assert.deepEqual([...group.subarray(4,20)],Array.from(Uint8Array.from({length:16},(_,i)=>i*0x11)));
  const entry=encodeGlobalIdTableEntry(7,'ffeeddccbbaa99887766554433221100');
  assert.equal(new DataView(entry.buffer,entry.byteOffset,entry.byteLength).getUint32(0,true)&1023,0x24);
  const declaration=encodeObjectDeclaration2({compactId:0x01020304,jcid:0x06070809,propertyOffset:0x1000,propertySize:0x80});
  const declarationWord=new DataView(declaration.buffer,declaration.byteOffset,declaration.byteLength).getUint32(0,true);
  assert.equal(declarationWord&1023,0xa4);
  assert.equal(declarationWord>>>27&15,1);
  assert.deepEqual([...declaration.subarray(7,17)], [4,3,2,1,9,8,7,6,0,1]);
  for(const [refCount,tag,countWidth] of [[1,0xc4,1],[256,0xc5,4]]) {
    const propertyBytes=new TextEncoder().encode('abc');
    const readOnly=encodeObjectDeclaration2({compactId:1,jcid:0x120048,tag:0xc4,refCount,
      propertyOffset:0x1000,propertySize:propertyBytes.length,propertyBytes,cbFormat:0});
    const view=new DataView(readOnly.buffer);
    assert.equal(view.getUint32(0,true)&1023,tag);
    assert.deepEqual([...readOnly.subarray(19,19+countWidth)],countWidth===1?[1]:[0,1,0,0]);
    assert.equal(Buffer.from(readOnly.subarray(19+countWidth)).toString('hex'),'900150983cd24fb0d6963f7d28e17f72');
  }
  const root=encodeRootObjectReference('00112233445566778899aabbccddeeff',10,1);
  assert.deepEqual([...root.subarray(4)],Array.from(Uint8Array.from({length:16},(_,i)=>i*0x11)).concat([1,0,0,0,10,0,0,0]));
  const fragment=encodeFileNodeFragment([group,entry],{listId:4,sequence:2,padTo:128});
  assert.equal(fragment.length,128);
  assert.deepEqual([...fragment.subarray(0,8)],[0xc4,0xf4,0xf7,0xf5,0xb1,0x7a,0x56,0xa4]);
  assert.equal(new DataView(fragment.buffer,fragment.byteOffset+8,4).getUint32(0,true),4);
  assert.equal(new DataView(fragment.buffer,fragment.byteOffset+12,4).getUint32(0,true),2);
  assert.deepEqual([...fragment.subarray(-8)],[0x4b,0xba,0x33,0x82,0xc3,0x15,0xc2,0x8b]);
  const manifestList=encodeRevisionManifestListStart('00112233445566778899aabbccddeeff',1);
  assert.equal(new DataView(manifestList.buffer).getUint32(0,true)&1023,0x14);
  assert.equal(manifestList.length,28);
  const revision=encodeRevisionManifestStart6({revisionGuid:'ffeeddccbbaa99887766554433221100',parentGuid:'00000000000000000000000000000000'});
  assert.equal(new DataView(revision.buffer).getUint32(0,true)&1023,0x1e);
  assert.equal(revision.length,50);
  const revisionBodyView=new DataView(revision.buffer,revision.byteOffset,revision.byteLength);
  assert.equal(revisionBodyView.getUint32(4+16,true),1);
  assert.equal(revisionBodyView.getUint32(4+16+16,true),0);
  assert.equal(revisionBodyView.getUint32(4+16+16+4,true),0);
  assert.equal(revisionBodyView.getUint32(4+16+16+8,true),1);
  assert.equal(new DataView(encodeRevisionManifestEnd().buffer).getUint32(0,true)&1023,0x1c);
  const groupRef=encodeObjectGroupListReference({listOffset:0x2000,listSize:0x100,guid:'00112233445566778899aabbccddeeff'});
  assert.equal(new DataView(groupRef.buffer).getUint32(0,true)&1023,0xb0);
  const revisionBody=encodeRevisionManifest({revisionGuid:'ffeeddccbbaa99887766554433221100',parentGuid:'00000000000000000000000000000000',objectGroupReferences:[{listOffset:0x2000,listSize:0x100,guid:'00112233445566778899aabbccddeeff'}],roots:[{guid:'00112233445566778899aabbccddeeff',role:1}]});
  const revisionTags=[]; for(let at=0;at<revisionBody.length;){const word=new DataView(revisionBody.buffer,revisionBody.byteOffset+at,4).getUint32(0,true); revisionTags.push(word&1023); at+=(word>>>10)&8191;}
  assert.deepEqual(revisionTags,[0x1e,0xb0,0x5a,0x1c]);
  const revisionList=encodeRevisionManifestList({listGuid:'00112233445566778899aabbccddeeff',revisions:[{revisionGuid:'ffeeddccbbaa99887766554433221100',parentGuid:'00000000000000000000000000000000'}]});
  assert.deepEqual([new DataView(revisionList.buffer).getUint32(0,true)&1023,new DataView(revisionList.buffer,revisionList.byteOffset+28,4).getUint32(0,true)&1023],[0x14,0x1e]);
  const spaceList=encodeObjectSpaceManifestList({spaceGuid:'00112233445566778899aabbccddeeff',revisionListOffset:0x2000,revisionListSize:0x100});
  assert.deepEqual([new DataView(spaceList.buffer).getUint32(0,true)&1023,new DataView(spaceList.buffer,spaceList.byteOffset+24,4).getUint32(0,true)&1023],[0x0c,0x10]);
  assert.equal(new DataView(encodeRevisionManifestListReference({listOffset:0x2000,listSize:0x100}).buffer).getUint32(0,true)&1023,0x10);
  assert.equal(new DataView(encodeObjectSpaceManifestListReference({listOffset:0x2000,listSize:0x100,spaceGuid:'00112233445566778899aabbccddeeff'}).buffer).getUint32(0,true)&1023,0x08);
  const transaction=encodeTransactionLogFragment([{srcId:4,switch:9}]);
  assert.equal(transaction.length,28);
  assert.deepEqual([...transaction.slice(-12)],Array(12).fill(0).fill(255,0,8));
});

test('OneStore property streams put the context flag on the object-space header',()=>{
  const bytes=encodeOneNoteProperties([
    {id:1,type:'object',value:0x101},
    {id:2,type:'space',value:0x202},
    {id:3,type:'context',value:0x303},
  ]);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  // Read the native framing directly, independently from our decoder.
  assert.equal(view.getUint32(0,true),1);
  assert.equal(view.getUint32(4,true),0x101);
  assert.equal(view.getUint32(8,true),0x40000001);
  assert.equal(view.getUint32(12,true),0x202);
  assert.equal(view.getUint32(16,true),1);
  assert.equal(view.getUint32(20,true),0x303);
  assert.equal(view.getUint16(24,true),3);
  assert.deepEqual(decodeOneNoteProperties(bytes),{'1':[0x101],'2':[0x202],'3':[0x303]});
});

test('OneStore decodes native context streams without a flag on the object header',()=>{
  const bytes=Uint8Array.from([
    0,0,0,0, // empty object stream
    0,0,0,64, // empty object-space stream, context stream present
    1,0,0,0, 7,2,0,0, // one context reference
    1,0, 1,0,0,48, // one type-12 property
  ]);
  assert.deepEqual(decodeOneNoteProperties(bytes),{'1':[0x207]});
});

test('OneStore builds a validated text object-group candidate',{skip:!oneNoteSample},()=>{
  const store=readStore(new Uint8Array(oneNoteSample));
  const template=[...store.spaces.values()].flatMap(space=>[...space.objects.values()])
    .find(object=>object.type===0x6000e);
  const candidate=buildOneNoteObjectGroupCandidate({source:new Uint8Array(oneNoteSample),templateSourceId:template.id,
    text:'候选文本',guid:'00112233445566778899aabbccddeeff',compactIndex:0x1234});
  assert.equal(candidate.canWrite,false);
  assert.equal(candidate.nodes.map(node=>node.tag).join(','),'180,34,36,40,164,184');
  assert.ok(candidate.checks.propertyAligned&&candidate.checks.fragmentAligned);
  assert.equal(candidate.compactId,0x123401);
  assert.equal(candidate.fileEnd,candidate.fragmentOffset+candidate.fragmentSize);
  assert.ok(candidate.propertyBytes.length>0&&candidate.fragmentBytes.length>0);
  const inspected=inspectOneNoteObjectGroupCandidate(candidate);
  assert.deepEqual(inspected.tags,[0xb4,0x22,0x24,0x28,0xa4,0xb8]);
  assert.equal(inspected.hasTextProperty,true);
  assert.equal(inspected.declarationMatchesCandidate,true);
});

test('OneStore ink object-group candidate preserves source stroke styles and sample count',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const bytes=new Uint8Array(oneNoteSample),model=importOneNote(bytes,'sample');
  const stroke=model.pages[0].annotations.find(item=>item.kind==='stroke');
  const ids=stroke.sourceId.split('/'),templateContainerId=ids.slice(0,2).join('/'),sourcePathId=ids.slice(2).join('/');
  const store=readStore(bytes),spaceId=[...store.spaces].find(([,space])=>space.objects.has(templateContainerId))[0];
  const candidate=buildOneNoteInkObjectGroupCandidate({source:bytes,spaceId,templateContainerId,
    strokes:[{...stroke,sourcePathId}],guid:'112233445566778899aabbccddeeff00',compactIndex:0x2345});
  assert.equal(candidate.canWrite,false);
  assert.equal(candidate.pathIds.length,1);
  assert.deepEqual(candidate.strokePropertiesIds,[store.spaces.get(spaceId).objects.get(sourcePathId).props()[13321][0]]);
  assert.equal(candidate.checks.pointCountsMatch,true);
  assert.equal(candidate.checks.stylesResolved,true);
  const page=[...store.spaces.get(spaceId).objects.values()].find(object=>object.type===0x6000b);
  const revision=buildOneNoteRevisionVisibilityCandidate({source:bytes,spaceId,pageId:page.id,
    inkTemplateContainerId:templateContainerId,inkStrokes:[{...stroke,sourcePathId}],
    objectGuid:'2233445566778899aabbccddeeff0011',revisionGuid:'33445566778899aabbccddeeff001122',compactIndex:0x3456});
  const reopened=importOneNote(revision.bytes,'ink candidate');
  assert.equal(reopened.pages[0].annotations.filter(item=>item.kind==='stroke').length,
    model.pages[0].annotations.filter(item=>item.kind==='stroke').length+1);
  const addedStroke=reopened.pages[0].annotations.filter(item=>item.kind==='stroke').at(-1);
  assert.equal(addedStroke.points.length,stroke.points.length);
  assert.ok(Math.abs(addedStroke.points[0][0]-stroke.points[0][0])<0.02&&Math.abs(addedStroke.points[0][1]-stroke.points[0][1])<0.02);
  const varied={...stroke,color:'#c43322',width:4,opacity:.75,points:stroke.points.map(([x,y])=>[x+3,y-4])};
  const multi=buildOneNoteRevisionVisibilityCandidate({source:bytes,spaceId,pageId:page.id,
    inkTemplateContainerId:templateContainerId,inkStrokes:[{...stroke,sourcePathId},{...varied,sourcePathId}],
    objectGuid:'445566778899aabbccddeeff00112233',revisionGuid:'5566778899aabbccddeeff0011223344',compactIndex:0x3567});
  const multiRead=importOneNote(multi.bytes,'multi ink');
  const multiAdded=multiRead.pages[0].annotations.filter(item=>item.kind==='stroke').slice(-2);
  assert.equal(multiAdded.length,2);
  assert.ok(Math.abs(multiAdded[1].points[0][0]-varied.points[0][0])<0.02);
  assert.ok(Math.abs(multiAdded[1].points[0][1]-varied.points[0][1])<0.02);
  assert.equal(multiAdded[1].color,varied.color);
  assert.ok(Math.abs(multiAdded[1].width-varied.width)<0.02);
  assert.ok(Math.abs(multiAdded[1].opacity-varied.opacity)<0.01);
  const {appendOneNoteStrokes}=await import('../src/onenote-export.js');
  const appended=appendOneNoteStrokes(model,{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:templateContainerId,strokes:[stroke]});
  assert.equal(appended.strokeCount,1);
  assert.equal(appended.modelReadbackVerified,true);
  assert.equal(appended.clientVerified,false);
  assert.throws(()=>appendOneNoteStrokes(model,{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:templateContainerId,
    strokes:[{...stroke,points:stroke.points.map(([x,y])=>[x,y]),color:'#000000',width:1,opacity:1},
      {...stroke,points:stroke.points.map(([x,y])=>[x,y+stroke.points.length+1e4]),color:'#000000',width:1,opacity:1}]}),
    /超出目标页面边界/);
  assert.ok(candidate.nodes.some(node=>node.tag===0xa4));
  assert.ok(candidate.propertyBytes.length>0&&candidate.fragmentBytes.length>0);
  const inspect=inspectOneNoteObjectGroupCandidate(candidate);
  assert.ok(inspect.tags.includes(0xa4));
  assert.ok(inspect.tags.includes(0xc4));
  assert.ok(candidate.propertyOffsets.container<candidate.propertyOffsets.inkData);
  assert.equal(candidate.propertyOffsets.paths.length,1);
  assert.equal(candidate.propertyOffsets.strokeProperties.length,1);
  const pathAt=candidate.propertyOffsets.paths[0]-candidate.propertyOffset;
  const pathSize=candidate.propertyOffsets.strokeProperties[0]-candidate.propertyOffsets.paths[0];
  const pathEntries=inspectOneNoteProperties(candidate.propertyBytes.subarray(pathAt,pathAt+pathSize));
  const originalPath=store.spaces.get(spaceId).objects.get(sourcePathId);
  const newStrokeId=pathEntries.find(entry=>entry.id===13338).value;
  assert.equal(newStrokeId.length,16);
  assert.notDeepEqual(newStrokeId,originalPath.props()[13338]);
  const containerAt=candidate.propertyOffsets.container-candidate.propertyOffset;
  const containerEnd=candidate.propertyOffsets.inkData-candidate.propertyOffset;
  const containerProps=decodeOneNoteProperties(candidate.propertyBytes.subarray(containerAt,containerEnd));
  const boundView=new DataView(new ArrayBuffer(4));
  boundView.setUint32(0,containerProps[13470],true);
  assert.ok(Math.abs(boundView.getFloat32(0,true)-Math.min(...stroke.points.map(([x])=>x))/36)<.001);
  const encodedPath=pathEntries.find(entry=>entry.id===13323).value;
  const decoded=decodeInkValues(encodedPath,{count:2,x:0,y:1});
  assert.equal(decoded.count,stroke.points.length);
  assert.ok(Math.abs(decoded.x[0]*72/2540-stroke.points[0][0])<0.02);
  assert.ok(Math.abs(decoded.y[0]*72/2540-stroke.points[0][1])<0.02);
  assert.match(candidate.reason,/尚未接入活动修订或页面对象树/);
});

test('OneNote native append preserves an editable highlighter on the source page',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteStrokes,inspectOneNotePageTrees}=await import('../src/onenote-export.js');
  const model=importOneNote(new Uint8Array(oneNoteSample),'highlighter append');
  const source=model.pages.flatMap((page,pageIndex)=>(page.annotations??[]).map(item=>({item,pageIndex})))
    .find(({item})=>item.kind==='stroke'&&item.highlighter&&item.sourceId?.split('/').length===4);
  assert.ok(source,'sample needs an editable native highlighter template');
  const sourceIds=source.item.sourceId.split('/');
  const containerId=sourceIds.slice(0,2).join('/');
  const page=source.pageIndex;
  const pageId=inspectOneNotePageTrees(model)[page].pageId;
  const appended=appendOneNoteStrokes(model,{experimentalCandidate:true,parentSourceId:pageId,templateSourceId:containerId,strokes:[{
    kind:'stroke',sourceId:source.item.sourceId,points:source.item.points.map(([x,y])=>[x,y]),
    color:source.item.color,width:source.item.width,
    opacity:source.item.opacity,highlighter:true,blend:true,
  }]});
  const restored=importOneNote(appended.bytes,'highlighter append readback');
  const added=restored.pages[page].annotations.filter(item=>item.kind==='stroke').at(-1);
  assert.equal(appended.modelReadbackVerified,true);
  assert.equal(appended.clientVerified,false);
  assert.equal(added.highlighter,true);
  assert.equal(added.blend,true);
  assert.equal(added.color,source.item.color);
  assert.ok(Math.abs(added.width-source.item.width)<.02);
  assert.ok(Math.abs(added.opacity-source.item.opacity)<1/255+.001);
  assert.equal(added.points.length,source.item.points.length);
  assert.ok(restored.pages[page].annotations.some(item=>item.sourceId?.startsWith(added.sourceId.split('/')[0]+'/')));
});

test('shared-model bridge writes native OneNote text and ink and reports unsupported images',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteModelObjects,inspectOneNotePageTrees}=await import('../src/onenote-export.js');
  const model=importOneNote(new Uint8Array(oneNoteSample),'shared model bridge');
  const tree=inspectOneNotePageTrees(model);
  const firstText=model.pages[0].annotations.find(item=>item.kind==='text'&&item.text);
  const firstStroke=model.pages[0].annotations.find(item=>item.kind==='stroke'&&item.sourceId?.split('/').length===4);
  const store=readStore(new Uint8Array(oneNoteSample));
  const textTemplate=[...store.spaces.values()].flatMap(space=>[...space.objects.values()]).find(o=>o.type===0x6000e);
  assert.ok(firstText&&firstStroke&&textTemplate);
  const result=appendOneNoteModelObjects({...model,sourceFormat:'goodnotes'},model,{experimentalCandidate:true,
    parentSourceId:tree[0].pageId,templateSourceId:textTemplate.id,inkTemplateSourceId:firstStroke.sourceId.split('/').slice(0,2).join('/'),
    includeKinds:['text','stroke','image'],
  });
  assert.equal(result.written.length,model.pages[0].annotations.filter(item=>['text','stroke'].includes(item.kind)).length);
  assert.equal(result.coverage.ratio,Number((result.written.length/result.coverage.sourceObjects).toFixed(4)));
  assert.ok(result.unsupported.every(item=>item.kind==='image'));
  const reread=importOneNote(result.bytes,'bridge round trip');
  assert.equal(reread.pages[0].annotations.filter(item=>item.kind==='text').length,
    model.pages[0].annotations.filter(item=>item.kind==='text').length+model.pages[0].annotations.filter(item=>item.kind==='text').length);
  assert.equal(reread.pages[0].annotations.filter(item=>item.kind==='stroke').length,
    model.pages[0].annotations.filter(item=>item.kind==='stroke').length*2);
  for(const entry of result.written.filter(item=>item.kind==='text')) {
    const before=model.pages[0].annotations.find(item=>item.sourceId===entry.sourceId);
    const after=reread.pages[0].annotations.find(item=>item.sourceId===entry.targetSourceId);
    assert.ok(before&&after&&Math.abs(after.rect[0]-before.rect[0])<.02&&Math.abs(after.rect[1]-before.rect[1])<.02);
  }
});

const goodnotesSample=process.env.GOODNOTES_SAMPLE?await readFile(process.env.GOODNOTES_SAMPLE).catch(()=>null):null;
test('Goodnotes shared-model ink writes into OneNote within coordinate tolerance',{skip:!goodnotesSample||!oneNoteSample},async()=>{
  const {importGoodNotes}=await import('../src/goodnotes.js');
  const {unzip}=await import('../src/archive.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteModelObjects,inspectOneNotePageTrees}=await import('../src/onenote-export.js');
  const goodnotes=await importGoodNotes(await unzip(new Uint8Array(goodnotesSample)),'Goodnotes bridge sample');
  const target=importOneNote(new Uint8Array(oneNoteSample),'OneNote bridge target');
  const targetPage=target.pages[0],template=[...readStore(new Uint8Array(oneNoteSample)).spaces.values()]
    .flatMap(space=>[...space.objects.values()]).find(object=>object.type===0x6000e);
  const inkTemplate=targetPage.annotations.find(item=>item.kind==='stroke'&&item.sourceId?.split('/').length===4);
  const page=goodnotes.pages.find(page=>page.annotations.some(item=>item.kind==='stroke'));
  assert.ok(page,'Goodnotes sample needs a page with native ink');
  const scale=Math.min(targetPage.size[0]/page.size[0],targetPage.size[1]/page.size[1]);
  const offsetX=(targetPage.size[0]-page.size[0]*scale)/2,offsetY=(targetPage.size[1]-page.size[1]*scale)/2;
  const strokes=page.annotations.filter(item=>item.kind==='stroke'&&item.points.every(([x,y])=>
    offsetX+x*scale>=0&&offsetY+y*scale>=0&&offsetX+x*scale<=targetPage.size[0]&&offsetY+y*scale<=targetPage.size[1])).slice(0,20);
  const source={...goodnotes,pages:[{...page,annotations:strokes}]};
  assert.ok(strokes.length>0,'Goodnotes sample needs at least one stroke in the target page bounds');
  const result=appendOneNoteModelObjects(source,target,{experimentalCandidate:true,parentSourceId:inspectOneNotePageTrees(target)[0].pageId,
    templateSourceId:template.id,inkTemplateSourceId:inkTemplate.sourceId.split('/').slice(0,2).join('/'),includeKinds:['stroke']});
  assert.equal(result.coverage.sourceObjects,strokes.length);
  assert.ok(result.written.length>=strokes.length-2);
  assert.equal(result.written.length+result.unsupported.length,strokes.length);
  const restored=importOneNote(result.bytes,'Goodnotes bridge readback');
  for(const row of result.written) assert.ok(restored.pages[0].annotations.some(item=>item.sourceId===row.targetSourceId));
});

test('OneStore lays out an unreachable appended object-group candidate',{skip:!oneNoteSample},()=>{
  const source=new Uint8Array(oneNoteSample),store=readStore(source);
  const template=[...store.spaces.values()].flatMap(space=>[...space.objects.values()]).find(object=>object.type===0x6000e);
  const candidate=buildOneNoteObjectGroupCandidate({source,templateSourceId:template.id,text:'追加候选',
    guid:'11223344556677889900aabbccddeeff',compactIndex:0x2345});
  const output=buildOneNoteAppendedObjectGroupCandidate({source,candidate});
  assert.equal(output.canWrite,false);
  assert.equal(output.checks.headerLengthMatches,true);
  assert.equal(output.checks.transactionLogReparsed,true);
  assert.equal(output.checks.candidateRemainsUnreachable,true);
  assert.equal(output.appendedList,null);
  assert.ok(output.fileLength>source.length);
  assert.equal(readStore(output.bytes).spaces.size,store.spaces.size);
});

test('OneStore builds a revision visibility candidate',{skip:!oneNoteSample},()=>{
  const source=new Uint8Array(oneNoteSample),store=readStore(source);
  const space=[...store.spaces.values()].find(item=>item.objects.size>100);
  const template=[...space.objects.values()].find(object=>object.type===0x6000e &&
    new TextDecoder('utf-16le').decode(object.props()[7202]??new Uint8Array()).includes('你好这是测试文本'));
  const revision=store.revisionLists.find(list=>list.revisions.some(item=>item.roots?.some(root=>space.roots.has(root.role))));
  const active=[...revision.revisions].reverse().find(item=>item.role===1);
  const output=buildOneNoteRevisionVisibilityCandidate({source,spaceId:space.id,templateSourceId:template.id,text:'修订候选',
    objectGuid:'223344556677889900aabbccddeeff11',revisionGuid:'3344556677889900aabbccddeeff1122',compactIndex:0x3456});
  assert.equal(output.canWrite,false);
  assert.equal(output.checks.rootRepointed,true);
  assert.equal(output.checks.appendedRevisionList,true);
  assert.equal(output.checks.objectGroupIncluded,true);
  const reparsed=readStore(output.bytes);
  const revisionNodes=reparsed.fileNodeLists.find(list=>list.rootOffset===output.offsets.revision).nodes;
  const groupIndex=revisionNodes.findIndex(node=>node.tag===0xb0&&node.data.offset===output.offsets.group);
  assert.ok(groupIndex>=0);
  const override=revisionNodes[groupIndex+1];
  assert.equal(override.tag,0x84);
  assert.equal(Buffer.from(override.bodyBytes.subarray(0,12)).toString('hex'),'ffffffffffffffff00000000');
  // This candidate declares one object with one reference.
  assert.equal(new DataView(override.bodyBytes.buffer).getUint32(20,true),0x99f8b879);
  assert.equal(Buffer.from(output.bytes.subarray(212,228)).toString('hex'),output.revisionGuid);
  assert.equal(reparsed.spaces.size,store.spaces.size);
  assert.equal(reparsed.header.expectedFileLength,output.sizes.file);
  assert.ok(reparsed.fileNodeLists.length>=store.fileNodeLists.length);
});

test('OneStore publishes a minimal new text object into a page tree',{skip:!oneNoteSample},async()=>{
  const source=new Uint8Array(oneNoteSample),store=readStore(source);
  const space=[...store.spaces.values()].find(item=>[...item.objects.values()].some(object=>object.type===0x6000b));
  const page=[...space.objects.values()].find(object=>object.type===0x6000b);
  const template=[...space.objects.values()].find(object=>object.type===0x6000e &&
    new TextDecoder('utf-16le').decode(object.props()[7202]??new Uint8Array()).includes('你好这是测试文本'));
  const output=buildOneNoteRevisionVisibilityCandidate({source,spaceId:space.id,pageId:page.id,templateSourceId:template.id,
    text:'新增页面文本',objectGuid:'11223344556677889900aabbccddeeff',revisionGuid:'aabbccddeeff00112233445566778899',compactIndex:0x2233});
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(output.bytes,'OneNote 页面新增候选');
  const found=model.pages.flatMap(item=>item.annotations??[]).find(item=>item.kind==='text'&&item.text==='新增页面文本');
  assert.equal(found?.sourceId,'11223344556677889900aabbccddeeff/1');
});

test('OneStore retains raw property entries for future object writing',{skip:!oneNoteSample},()=>{
  const store=readStore(new Uint8Array(oneNoteSample));
  const text=[...store.spaces.values()].flatMap(space=>[...space.objects.values()]).find(object=>object.type===0x6000e);
  assert.ok(text);
  const entries=text.rawPropertyEntries();
  assert.ok(entries.some(entry=>entry.id===7202 && entry.rawType===7));
  assert.ok(entries.every(entry=>Number.isInteger(entry.id)&&Number.isInteger(entry.rawType)));
  assert.ok(text.declaration);
  assert.equal(text.declaration.jcid,text.type);
  assert.ok(text.declaration.compactId>0);
  assert.equal(text.declaration.propertyReference.size,text.payload.length);
});

test('OneStore raw property re-encoding preserves native scalar types',{skip:!oneNoteSample},()=>{
  const store=readStore(new Uint8Array(oneNoteSample));
  const text=[...store.spaces.values()].flatMap(space=>[...space.objects.values()]).find(object=>object.type===0x6000e);
  const original=text.rawPropertyEntries();
  const roundTrip=inspectOneNoteProperties(encodeRawOneNoteProperties(original));
  assert.deepEqual(roundTrip.map(entry=>[entry.id,entry.rawType]),original.map(entry=>[entry.id,entry.rawType]));
  assert.deepEqual([...roundTrip.find(entry=>entry.id===7202).value],[...original.find(entry=>entry.id===7202).value]);
});

test('OneStore raw property re-encoding preserves repeated native property IDs',()=>{
  const entries=[{id:13619,rawType:5,value:7},{id:13616,rawType:5,value:8},
    {id:13619,rawType:5,value:9}];
  const decoded=inspectOneNoteProperties(encodeRawOneNoteProperties(entries));
  assert.deepEqual(decoded.map(entry=>entry.id),entries.map(entry=>entry.id));
  assert.deepEqual(decoded.slice(0,3).map(entry=>entry.value),[7,8,9]);
});

test('OneStore clones a text property set while replacing 7202',{skip:!oneNoteSample},()=>{
  const store=readStore(new Uint8Array(oneNoteSample));
  const text=[...store.spaces.values()].flatMap(space=>[...space.objects.values()]).find(object=>object.type===0x6000e);
  const replacement=new TextEncoder().encode('clone');
  const utf16=new Uint8Array(replacement.length*2);
  for(let i=0;i<replacement.length;i++){utf16[i*2]=replacement[i];}
  const cloned=inspectOneNoteProperties(cloneOneNoteProperties(text.rawPropertyEntries(),{7202:utf16}));
  assert.deepEqual([...cloned.find(entry=>entry.id===7202).value],[...utf16]);
  const preservedId=13356;
  assert.equal(cloned.find(entry=>entry.id===preservedId).value[0],text.rawProps()[preservedId][0]);
});

test('OneStore keeps object-group boundaries separate from revision roots',{skip:!oneNoteSample},()=>{
  const store=readStore(new Uint8Array(oneNoteSample));
  assert.ok(store.objectGroups.length>0);
  assert.ok(store.revisionRoots.length>0);
  assert.ok(store.objectGroups.every(group=>group.end && group.roots.length===0));
  assert.ok(store.revisionRoots.every(root=>Number.isInteger(root.fragmentOffset)&&Number.isInteger(root.nodeOffset)));
});

import {decodeInkValues,encodeInkValues,oneNoteText} from '../src/onenote.js';
import {inputExtensions,supportsNoteAudio} from '../src/formats.js';
import {convert} from '../src/converter.js';
import {documentModel,sheet,stroke} from '../src/model.js';
import {exportNotability,importNotability} from '../src/notability.js';
import {unzip} from '../src/archive.js';
import {makePdf,readPdf} from '../src/pdf.js';
import {PDFName} from '../src/vendor/pdf-lib.mjs';
import {exportFreeNotes,importFreeNotes} from '../src/freenotes.js';
import {exportOneNote,exportOneNoteInPlace,exportOneNotePackage,exportOneNotePackageInPlace,appendOneNoteText,appendOneNoteTexts,analyzeOneNoteExport,inspectOneNotePageTrees,inspectOneNoteWritePlan,inspectOneNoteRevisionWritePlan,inspectOneNoteStorageLayout,inspectOneNoteTextEdit,reviseOneNoteText,verifyPreservedOneNote,verifyPreservedOneNotePackage} from '../src/onenote-export.js';

test('native OneNote preservation is byte exact and refuses implicit writes',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  assert.throws(()=>exportOneNote(model),/尚未实现/);
  const output=exportOneNote(model,{preserveSource:true});
  assert.equal(output.format,'one');
  assert.deepEqual(Buffer.from(output.bytes),oneNoteSample);
  assert.deepEqual(verifyPreservedOneNote(model,output),{format:'onenote',byteExact:true,changed:false});
});

test('OneNote rejects unsafe append text writeback',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  assert.throws(()=>appendOneNoteText(model,{experimentalCandidate:true,
    parentSourceId:'3c4a1f9794ac4c09a64b3f21372eaf5c/16',
    templateSourceId:'3c4a1f9794ac4c09a64b3f21372eaf5c/17',
    text:'新增文本',
  }),/必须创建新的 RevisionManifest/);
});

test('OneNote page tree inspection exposes native page roots and text chains',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const trees=inspectOneNotePageTrees(model);
  assert.equal(trees.length,2);
  assert.ok(trees.every(tree=>tree.pageId && tree.roots.length>0));
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children)]);
  const types=trees.map(tree=>flatten(tree.roots).map(node=>node.type));
  assert.ok(types.every(list=>list.includes(0x6000c)));
  assert.ok(types[0].includes(0x6000d));
  assert.ok(types[0].includes(0x6000e));
});

test('OneNote write plan separates existing text updates from unsupported creation',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const existing=model.pages[0].annotations.find(item=>item.kind==='text'&&item.sourceId);
  const changed={...model,pages:model.pages.map((page,index)=>index? page:{...page,annotations:[
    ...page.annotations.map(item=>item.sourceId===existing.sourceId?{...item,text:item.text+'X'}:item),
    {kind:'text',text:'new',rect:[10,10,50,30]},
  ]})};
  const plan=inspectOneNoteWritePlan(changed);
  assert.equal(plan.format,'onenote');
  assert.equal(plan.counts['update-text'],1);
  assert.equal(plan.pages[0].objects.filter(item=>item.action==='create'&&item.kind==='text').length,1);
  assert.ok(plan.counts.keep>0);
  assert.equal(plan.canCreatePage,false);
  assert.ok(plan.pages[0].unsupported.some(item=>item.action==='create'));
});

test('OneNote rejects unsafe multiple text writeback',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  assert.throws(()=>appendOneNoteTexts(model,{experimentalCandidate:true,
    parentSourceId:'3c4a1f9794ac4c09a64b3f21372eaf5c/16',
    templateSourceId:'3c4a1f9794ac4c09a64b3f21372eaf5c/17',
    texts:['批量文本一','批量文本二'],
  }),/必须创建新的 RevisionManifest/);
});

test('experimental OneNote page text append writes and rereads a visible object',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteText}=await import('../src/onenote-export.js');
  const model=importOneNote(oneNoteSample,'sample');
  const store=readStore(oneNoteSample);
  const space=[...store.spaces.values()].find(item=>[...item.objects.values()].some(object=>object.type===0x6000b));
  const page=[...space.objects.values()].find(object=>object.type===0x6000b);
  const template=[...space.objects.values()].find(object=>object.type===0x6000e &&
    new TextDecoder('utf-16le').decode(object.props()[7202]??new Uint8Array()).includes('你好这是测试文本'));
  const output=appendOneNoteText(model,{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:template.id,text:'导出接口新增文本'});
  const reopened=importOneNote(output.bytes,'appended');
  assert.equal(output.verified,false);
  assert.equal(output.canWrite,false);
  assert.equal(output.modelReadbackVerified,true);
  assert.equal(output.independentReaderVerified,false);
  assert.equal(output.clientVerified,false);
  assert.equal(output.experimental,true);
  assert.ok(reopened.pages.flatMap(item=>item.annotations??[]).some(item=>item.text==='导出接口新增文本'));
});

test('OneNote native append APIs fail closed until client compatibility is verified',async()=>{
  const {appendOneNoteText,appendOneNoteStrokes,appendOneNoteModelObjects}=await import('../src/onenote-export.js');
  const model={pages:[],nativeSource:{format:'onenote',kind:'section',bytes:new Uint8Array()}};
  assert.throws(()=>appendOneNoteText(model,{}),/仍被 OneNote 客户端拒绝/);
  assert.throws(()=>appendOneNoteStrokes(model,{}),/仍被 OneNote 客户端拒绝/);
  assert.throws(()=>appendOneNoteModelObjects(model,model,{}),/未通过 OneNote 客户端验证/);
});

test('experimental OneNote page text append keeps earlier revisions visible',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteText}=await import('../src/onenote-export.js');
  const original=importOneNote(oneNoteSample,'sample');
  const store=readStore(oneNoteSample);
  const space=[...store.spaces.values()].find(item=>[...item.objects.values()].some(object=>object.type===0x6000b));
  const page=[...space.objects.values()].find(object=>object.type===0x6000b);
  const template=[...space.objects.values()].find(object=>object.type===0x6000e &&
    new TextDecoder('utf-16le').decode(object.props()[7202]??new Uint8Array()).includes('你好这是测试文本'));
  const first=appendOneNoteText(original,{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:template.id,text:'第一条连续追加'});
  const second=appendOneNoteText(importOneNote(first.bytes,'first'),{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:template.id,text:'第二条连续追加'});
  const reopened=importOneNote(second.bytes,'second');
  const texts=reopened.pages.flatMap(item=>item.annotations??[]).map(item=>item.text);
  assert.ok(texts.includes('第一条连续追加'));
  assert.ok(texts.includes('第二条连续追加'));
  const storage=readStore(second.bytes);
  const groupLists=storage.fileNodeLists.filter(list=>list.nodes.some(node=>node.tag===0xb4));
  assert.equal(new Set(groupLists.map(list=>list.listId)).size,groupLists.length,
    '连续新增对象组必须使用独立的 FileNodeList 编号');
  assert.ok(groupLists.slice(-2).every(list=>list.nodes.some(node=>node.tag===0x22)&&
    list.nodes.some(node=>node.tag===0x24)), '新增对象组必须包含自己的 Global ID Table');
});

test('experimental OneNote text appends are placed below existing page content',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const {appendOneNoteTexts}=await import('../src/onenote-export.js');
  const model=importOneNote(oneNoteSample,'sample');
  const store=readStore(oneNoteSample);
  const space=[...store.spaces.values()].find(item=>[...item.objects.values()].some(object=>object.type===0x6000b));
  const page=[...space.objects.values()].find(object=>object.type===0x6000b);
  const template=[...space.objects.values()].find(object=>object.type===0x6000e &&
    new TextDecoder('utf-16le').decode(object.props()[7202]??new Uint8Array()).includes('你好这是测试文本'));
  const sourceStyle=model.pages.flatMap(item=>item.annotations??[]).find(item=>item.sourceId===template.id);
  const output=appendOneNoteTexts(model,{experimentalCandidate:true,parentSourceId:page.id,templateSourceId:template.id,
    texts:['页面底部追加 A','页面底部追加 B']});
  const reopened=importOneNote(output.bytes,'appended-position');
  const added=reopened.pages[0].annotations.filter(item=>['页面底部追加 A','页面底部追加 B'].includes(item.text));
  assert.equal(added.length,2);
  assert.ok(added[0].rect[1]>Math.max(...model.pages[0].annotations.map(item=>item.rect?.[3]??0)));
  assert.ok(added[1].rect[1]>added[0].rect[3]);
  const written=readStore(output.bytes);
  const writtenSpace=[...written.spaces.values()].find(item=>item.objects.has(added[0].sourceId));
  assert.ok(added.every(item=>item.fontKey===sourceStyle.fontKey));
  assert.ok(added.every(item=>item.fontSize===sourceStyle.fontSize));
  assert.ok(added.every(item=>item.color===sourceStyle.color));
  for(const item of added) {
    const object=writtenSpace.objects.get(item.sourceId);
    assert.equal(object.props()[7202].length,(item.text.length+1)*2);
    assert.deepEqual([...object.props()[7202].slice(-2)],[0,0]);
    assert.equal(object.props()[7698],undefined,'new text should not inherit a donor run boundary');
    assert.equal(object.props()[7699]?.length,1,'new text should use one preserved native character style');
    assert.equal(object.props()[13400],undefined,'new text should not inherit embedded object references');
  }
});

test('OneNote revision write plan covers the complete native update chain',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const plan=inspectOneNoteRevisionWritePlan(model);
  assert.equal(plan.format,'onenote');
  assert.equal(plan.canWrite,false);
  assert.equal(plan.spaces.length,3);
  assert.ok(plan.spaces.every(space=>space.activeRevision && space.objectGroupReferenceCount>0));
  assert.deepEqual(plan.requiredNodeTypes,[
    'ObjectGroupList','RevisionManifest','RevisionManifestList','ObjectSpaceManifestList','page-root','file-node-fragment-chain',
  ]);
  assert.ok(plan.spaces.every(space=>space.requiredUpdates.every(update=>update.required)));
  assert.ok(plan.storageLists.length >= 3);
  assert.ok(plan.storageLists.every(list => Number.isInteger(list.listId) && list.fragments.length > 0));
  assert.ok(plan.storageLists.some(list => list.parentListOffset === 1024 && list.depth === 1));
  assert.ok(plan.storageLists.every(list => list.transactionCountMatches === true));
  assert.ok(plan.storageLists.filter(list => list.parentNodeOffset!==null)
    .every(list => list.parentNodeOffset>=1024 && list.parentNodeFragmentOffset>=1024));
  assert.ok(plan.objectAllocationAudit.length>0);
  assert.ok(plan.objectAllocationAudit.every(group=>group.compactIdsUnique && group.globalIndicesCoverDeclarations));
});

test('OneNote storage layout reports physical gaps without treating them as reusable chunks',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const layout=inspectOneNoteStorageLayout(model);
  assert.equal(layout.format,'onenote');
  assert.equal(layout.officialFreeChunkListDecoded,true);
  assert.equal(layout.officialFreeChunkListPresent,false);
  assert.deepEqual(layout.officialFreeChunkFragments,[]);
  assert.deepEqual(layout.officialFreeChunks,[]);
  assert.ok(layout.transactionLogFragments.length>0);
  assert.ok(layout.transactionLogFragments.every(fragment=>fragment.next));
  assert.ok(layout.transactionNodeCountEntries.length>0);
  assert.equal(layout.canAllocateNativeFragment,false);
  assert.ok(layout.occupied.length>0);
  assert.ok(layout.gaps.every(gap=>gap.size>0 && Number.isInteger(gap.start)));
  assert.equal(layout.largestGap?.size,Math.max(...layout.gaps.map(gap=>gap.size)));
});

test('OneNote export analysis distinguishes editable text from unsupported model changes',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const item=model.pages[0].annotations.find(a=>a.kind==='text'&&a.text==='表格');
  const changed={...model,pages:model.pages.map((page,index)=>index? page:{...page,annotations:page.annotations.map(a=>a.sourceId===item.sourceId?{...a,text:'表单'}:a)})};
  const report=analyzeOneNoteExport(changed);
  assert.equal(report.canCreateNative,false);
  assert.equal(report.canEditExistingText,true);
  assert.deepEqual(report.edits.map(edit=>[edit.from,edit.to]),[['表格','表单']]);
  assert.equal(report.coverage.sourceObjects,155);
  assert.equal(report.coverage.writableExistingText,34);
  assert.equal(report.coverage.writableRatio,0.2194);
  assert.equal(report.unsupportedByKind.stroke,115);
  assert.equal(report.unsupportedByKind.image,6);
  assert.equal(report.blockingUnsupported.length,0);
  const movedStroke={...changed,pages:changed.pages.map((page,index)=>index? page:{...page,
    annotations:page.annotations.map(a=>a.kind==='stroke'?{...a,points:a.points.map(([x,y])=>[x+1,y])}:a)})};
  const movedReport=analyzeOneNoteExport(movedStroke);
  assert.equal(movedReport.canEditExistingText,false);
  assert.ok(movedReport.blockingUnsupported.some(reason=>reason.includes('修改stroke对象')));
  const added={...changed,pages:changed.pages.map((page,index)=>index? page:{...page,annotations:[...page.annotations,{kind:'text',text:'新增',rect:[1,1,10,10]}]})};
  const rejected=analyzeOneNoteExport(added);
  assert.equal(rejected.canEditExistingText,false);
  assert.ok(rejected.unsupported.some(reason=>reason.includes('新增文本对象')));
});

test('OneNote conversion report exposes native writeback coverage',{skip:!oneNoteSample},async()=>{
  const {report}=await convert(new File([oneNoteSample],'sample.one'),'goodnotes');
  assert.equal(report.oneNoteExportAnalysis.pages.model,2);
  assert.deepEqual(report.oneNoteExportAnalysis.objects.model,{text:34,stroke:115,image:6,shape:0,other:0,total:155});
  assert.equal(report.oneNoteExportAnalysis.coverage.writableExistingText,34);
  assert.equal(report.oneNoteExportAnalysis.coverage.writableRatio,0.2194);
  assert.equal(report.oneNoteExportAnalysis.canCreateNative,false);
  assert.equal(report.readbackVerification.pages,2);
});

test('native OneNote package preservation rebuilds every original section',{skip:!oneNoteSample},async()=>{
  const {importOneNotePackage}=await import('../src/onenote.js');
  const {unzip}=await import('../src/archive.js');
  const packageBytes=zipStore([['sections/10.one',oneNoteSample],['sections/2.one',oneNoteSample]]);
  const model=await importOneNotePackage(packageBytes,'package');
  assert.throws(()=>exportOneNotePackage(model),/尚未实现/);
  const output=exportOneNotePackage(model,{preserveSource:true});
  const files=await unzip(output.bytes);
  assert.deepEqual([...files.keys()],['sections/2.one','sections/10.one']);
  assert.ok([...files.values()].every(bytes=>Buffer.from(bytes).equals(oneNoteSample)));
  assert.deepEqual(await verifyPreservedOneNotePackage(model,output),{
    format:'onenote',package:true,sectionCount:2,
    sectionBytes:oneNoteSample.length*2,archiveBytes:output.bytes.length,
    byteExact:true,changed:false
  });
});

test('OneNote package in-place export edits existing text per native section',{skip:!oneNoteSample},async()=>{
  const {importOneNotePackage}=await import('../src/onenote.js');
  const packageBytes=zipStore([['sections/10.one',oneNoteSample],['sections/2.one',oneNoteSample]]);
  const model=await importOneNotePackage(packageBytes,'package');
  const targets=['表格','第二页测试笔记迁移'].map(text=>model.pages.flatMap(page=>page.annotations??[]).find(item=>item.text===text));
  assert.ok(targets.every(item=>item?.sourceId));
  const replacements=['表单','第二页测试笔记转移'];
  const changed={...model,pages:model.pages.map(page=>({...page,annotations:page.annotations.map(item=>{
    const at=targets.indexOf(item); return at<0?item:{...item,text:replacements[at]};
  })}))};
  const output=await exportOneNotePackageInPlace(changed,{allowMultipleTextEdits:true});
  assert.equal(output.verified,true);
  const reopened=await importOneNotePackage(output.bytes,'reopened');
  const texts=reopened.pages.flatMap(page=>page.annotations??[]).map(item=>item.text);
  assert.ok(texts.includes('表单'));
  assert.ok(texts.includes('第二页测试笔记转移'));
  assert.deepEqual(output.changedSections.map(item=>item.path),['sections/2.one']);
});

test('experimental OneNote in-place UTF-16 revision remains readable',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const output=reviseOneNoteText(model,'表格','表单');
  assert.equal(output.bytes.length,oneNoteSample.length);
  assert.equal(importOneNote(output.bytes,'revised').pages[0].annotations.some(item=>item.text==='表单'),true);
  assert.throws(()=>reviseOneNoteText(model,'表格','表'),/长度不变/);
});

test('OneNote in-place revision resolves the exact editable source object',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const item=model.pages[0].annotations.find(a=>a.kind==='text'&&a.text==='表格');
  assert.ok(item?.sourceId);
  const output=reviseOneNoteText(model,'表格','表单',{sourceId:item.sourceId});
  assert.equal(importOneNote(output.bytes,'revised').pages[0].annotations.some(a=>a.text==='表单'),true);
  assert.throws(()=>reviseOneNoteText(model,'表格','表单',{sourceId:'missing/99'}),/找不到指定/);
});

test('explicit model in-place export writes one changed source object',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const item=model.pages[0].annotations.find(a=>a.kind==='text'&&a.text==='表格');
  const changed={...model,pages:model.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(a=>a===item?{...a,text:'表单'}:a)}:page)};
  assert.throws(()=>exportOneNoteInPlace(changed),/显式启用/);
  const output=exportOneNoteInPlace(changed,{allowSingleTextEdit:true});
  assert.equal(importOneNote(output.bytes,'revised').pages[0].annotations.some(a=>a.text==='表单'),true);
  assert.equal(output.verified,true);
  const styled={...changed,pages:changed.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(a=>a.sourceId===item.sourceId?{...a,fontSize:a.fontSize+1}:a)}:page)};
  assert.throws(()=>exportOneNoteInPlace(styled,{allowSingleTextEdit:true}),/对象属性已改变/);
  const removed={...changed,pages:changed.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.filter(a=>a.sourceId!==item.sourceId)}:page)};
  assert.throws(()=>exportOneNoteInPlace(removed,{allowSingleTextEdit:true}),/不允许删除文本对象/);
  const added={...changed,pages:changed.pages.map((page,index)=>index===0?{...page,annotations:[...page.annotations,{kind:'text',text:'新对象',sourceId:'new/1'}]}:page)};
  assert.throws(()=>exportOneNoteInPlace(added,{allowSingleTextEdit:true}),/不允许新增文本对象/);
  const shorter={...model,pages:model.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(a=>a===item?{...a,text:'表'}:a)}:page)};
  assert.throws(()=>exportOneNoteInPlace(shorter,{allowSingleTextEdit:true}),/保持 UTF-16 长度/);
  const shortOutput=exportOneNoteInPlace(shorter,{allowSingleTextEdit:true,allowShorterText:true});
  assert.equal(importOneNote(shortOutput.bytes,'short').pages[0].annotations.some(a=>a.text==='表'),true);
  const inspection=inspectOneNoteTextEdit(model,'表格','表单',{sourceId:item.sourceId});
  assert.deepEqual([inspection.originalCodeUnits,inspection.targetCodeUnits,inspection.canRewriteInPlace,inspection.requiresFileChunkRelocation],[2,2,true,false]);
  assert.equal(inspection.availableTailBytes,6);
  assert.equal(inspection.fileNodeFragmentSize,8192);
  assert.equal(inspection.fileNodeFragmentFreeBytes,2);
  assert.equal(inspection.requiresNewFileNodeFragment,false);
  const growth=inspectOneNoteTextEdit(model,'表格','表格内容很多字',{sourceId:item.sourceId});
  assert.equal(growth.requiresFileChunkRelocation,true);
  assert.equal(growth.requiresNewFileNodeFragment,true);
  const grown={...model,pages:model.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(a=>a===item?{...a,text:'表格内容'}:a)}:page)};
  const grownOutput=exportOneNoteInPlace(grown,{allowSingleTextEdit:true});
  assert.equal(grownOutput.bytes.length,oneNoteSample.length);
  assert.equal(importOneNote(grownOutput.bytes,'grown').pages[0].annotations.some(a=>a.text==='表格内容'),true);
  const longText='表格内容很多字';
  const longModel={...model,pages:model.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(a=>a===item?{...a,text:longText}:a)}:page)};
  assert.throws(()=>exportOneNoteInPlace(longModel,{allowSingleTextEdit:true}),/需要重建文件节点/);
});

test('explicit model in-place export writes multiple existing text objects sequentially',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const model=importOneNote(oneNoteSample,'sample');
  const items=['表格','你好这是测试文本'].map(text=>model.pages[0].annotations.find(item=>item.kind==='text' && item.text===text));
  assert.ok(items.every(item=>item?.sourceId));
  const replacements=['表单','您好这是测试文本'];
  const changed={...model,pages:model.pages.map((page,index)=>index===0?{...page,annotations:page.annotations.map(item=>{
    const position=items.indexOf(item);
    return position<0?item:{...item,text:replacements[position]};
  })}:page)};
  assert.throws(()=>exportOneNoteInPlace(changed,{allowSingleTextEdit:true}),/多个文本对象/);
  const output=exportOneNoteInPlace(changed,{allowSingleTextEdit:true,allowMultipleTextEdits:true});
  const reopened=importOneNote(output.bytes,'multiple-revised');
  const texts=reopened.pages[0].annotations.filter(item=>item.kind==='text').map(item=>item.text);
  assert.ok(texts.includes(replacements[0]));
  assert.ok(texts.includes(replacements[1]));
  assert.equal(output.edits.length,2);
  assert.equal(output.method,'model-in-place-utf16-multiple');
});

test('OneNote picker and converter route native sections to OneStore',async()=>{
  assert.ok(inputExtensions.includes('one') && inputExtensions.includes('onepkg') && !inputExtensions.includes('onenote'));
  assert.ok(supportsNoteAudio('onenote'));
  await assert.rejects(convert(new File([new Uint8Array(1024)],'test.ONE'),'note'),/OneNote/);
});

test('OneNote mixed math and text maintain code point offsets after a list prefix',()=>{
  const styles=new Map([[1,{props:()=>({7173:true,13313:true})}],[2,{props:()=>({7179:28})}]]);
  const p={7698:Uint8Array.of(2,0,0,0),7699:[1,2]};
  const item=oneNoteText('𝑥正文',p,styles,'• ');
  assert.deepEqual(item.runs.map(r=>[r.start,r.end,r.italic,r.math,r.fontSize]),[[2,3,true,true,11],[3,5,false,undefined,14]]);
  p[7698][0]=1;
  assert.throws(()=>oneNoteText('𝑥正文',p,styles),/范围/);
});

test('OneNote field codes stay out of editable text and URI actions survive page scaling',async()=>{
  const url='https://example.org/a(b)',field='﷟HYPERLINK "'+url+'"';
  const item=oneNoteText(field+'链接',{7698:Uint8Array.of(field.length,0,0,0),7699:[1,2]},new Map([[2,{props:()=>({7700:true})}]]));
  assert.equal(item.text,'链接');
  assert.equal(item.runs[0].href,url);
  const page=sheet([300,400]);page.links=[{url,rect:[1,2,11,12]}];
  const pdf=await readPdf(await makePdf(documentModel('links',[page]),[1],2));
  const annot=pdf.getPage(0).node.Annots().lookup(0);
  assert.equal(annot.lookup(PDFName.of('A')).lookup(PDFName.of('URI')).decodeText(),url);
  assert.deepEqual(annot.lookup(PDFName.of('Rect')).asArray().map(n=>n.asNumber()),[2,776,22,796]);
});

test('OneNote internal hyperlink placeholders remain metadata instead of false external links',async()=>{
  const field='﷟HYPERLINK "link"';
  const item=oneNoteText(field+'内部链接',{7698:Uint8Array.of(field.length,0,0,0),7699:[1,2]},new Map([[2,{props:()=>({7700:true})}]]));
  assert.equal(item.text,'内部链接');
  assert.equal(item.internalHref,'link');
  assert.equal(item.runs[0].internalHref,'link');
});

test('OneNote highlighter above text stays editable without flattening either object',async()=>{
  const page=sheet([610,800],null,[{kind:'text',text:'Title',fontSize:14,rect:[30,30,130,54]},{...stroke([[30,40],[90,40]],[10,10],'#ffee00',128/255,true),highlighter:true}]);
  const result=await exportNotability({...documentModel('qa',[page]),sourceFormat:'onenote'},{editableText:true});
  assert.equal(result.flattenedObjects,0);
  const restored=await importNotability(await unzip(result.bytes),'qa');
  assert.ok(restored.pages[0].annotations.some(a=>a.blend && a.opacity===128/255));
  assert.ok(restored.pages[0].annotations.some(a=>a.text==='Title'));
});

test('Huawei prefers editable ink over text for OneNote and honors explicit overrides',async()=>{
  const text={kind:'text',text:'A',fontSize:14,rect:[10,20,100,40],color:'#000000'};
  const marker={...stroke([[20,30],[80,30]],[9,9],'#ffff00',.5,true),highlighter:true};
  const model={...documentModel('Ink',[sheet([200,300],null,[text,marker])]),sourceFormat:'onenote'};
  const out=await exportHiNote(model);
  assert.deepEqual([out.nativeText,out.nativeStrokes,out.flattenedObjects],[1,1,0]);
  assert.equal((await exportHiNote(model,{editableHiNote:false})).flattenedObjects,2);
  assert.equal((await exportHiNote({...model,sourceFormat:'goodnotes'})).flattenedObjects,2);
});

test('FreeNotes opt-in preserves OneNote recording metadata and excludes hidden pages',async()=>{
  const model={...documentModel('Audio',[sheet([200,300]),sheet([200,300])]),sourceFormat:'onenote',pageOrder:[2]};
  const clip={name:'sample.m4a',title:'声音',recordedAt:1700000000123,duration:6.825,bytes:Uint8Array.of(1,2,3)};
  model.recordings=[{...clip,page:1},{...clip,page:2}];
  for(const includeRecordings of [false,true]) {
    const out=await exportFreeNotes(model,{includeRecordings});
    const restored=await importFreeNotes(await unzip(out.bytes),'Audio');
    assert.equal(restored.recordings.length,Number(includeRecordings));
    assert.equal(out.recordingEncoding[0].status,'omitted');
    if(includeRecordings) assert.deepEqual(restored.recordings[0],{...clip,name:out.recordingEncoding[1].targetFile});
  }
});

test('OneNote soft wraps reserve height and highlight only the styled text in FreeNotes',async()=>{
  const {textHeight}=await import('../src/onenote.js');
  const styles=new Map([[1,{props:()=>({7179:200,7177:true,7181:65535})}]]);
  const item=oneNoteText('一二三四五六',{7699:[1]},styles,'• ');
  assert.equal(textHeight(item,310),270);
  assert.equal(item.originalFontSize,100);
  const page=sheet([610,800],null,[{...item,rect:[20,30,330,300]}]);
  const out=await exportFreeNotes({...documentModel('layout',[page]),sourceFormat:'onenote'});
  const restored=await importFreeNotes(await unzip(out.bytes),'layout');
  const text=restored.pages[0].annotations[0];
  assert.equal(text.text,item.text);
  assert.equal(text.backgroundColor,undefined);
  assert.equal(text.runs.at(-1).highlightColor,'#ffff00');
  assert.equal(text.highlightColor,undefined);
  assert.equal(text.runs[0].start,2);
});

test('FreeNotes preserves distinct OneNote pen widths and visible fine highlights in canvas units',async()=>{
  const make=(y,d,marker)=>({...stroke([[22,y],[100,y]],[d,d],'#86ff56',marker?128/255:1,marker),highlighter:marker});
  const inks=[make(20,.75,false),make(40,2.83,false),make(60,.75,true),make(80,14.17,true)];
  const model={...documentModel('ink',[sheet([1180,1946],null,inks)]),sourceFormat:'onenote'};
  const before=structuredClone(inks);
  const out=await exportFreeNotes(model);
  assert.deepEqual(inks,before);
  assert.equal(out.flattenedObjects,0);
  assert.equal(out.nativeStrokes,4);
  assert.equal(out.adjustedStrokes,4);
  const restored=await importFreeNotes(await unzip(out.bytes),'ink');
  const pens=restored.pages[0].annotations.sort((a,b)=>a.points[0][1]-b.points[0][1]);
  assert.deepEqual(pens.map(p=>p.sourceHighlighter),[undefined,undefined,'freenotes','freenotes']);
  assert.ok(pens[0].width<pens[1].width);
  assert.ok(pens[2].width>inks[2].width && pens[3].width<inks[3].width);
  for(const [i,pen] of pens.entries()) {
    assert.equal(pen.opacity,inks[i].opacity);
    assert.ok(Math.abs(pen.points[0][1]-inks[i].points[0][1])<.001);
    assert.ok(out.widthChanges.find(c=>c.object===i+1 && c.rendererCompensation));
  }
});

test('FreeNotes writes OneNote highlighters as the editable highlighter tool',async()=>{
  const marker={...stroke([[20,30],[100,30]],[10,10],'#ffee00',.5,true),highlighter:true};
  const model={...documentModel('editable highlighter',[sheet([200,300],null,[marker])]),sourceFormat:'onenote'};
  const out=await exportFreeNotes(model);
  const restored=await importFreeNotes(await unzip(out.bytes),'editable highlighter');
  const [item]=restored.pages[0].annotations;
  assert.equal(out.flattenedObjects,0);
  assert.equal(item.sourceHighlighter,'freenotes');
  assert.equal(item.highlighter,true);
  assert.ok(Math.abs(item.opacity-.5)<1/255);
});

test('OneNote tag states preserve checkbox status and scope highlights to the body',async()=>{
  const all=new Map([[1,{props:()=>({13412:3})}],[2,{props:()=>({13412:13})}],
    [3,{props:()=>({13415:7,13413:65535,13414:0})}]]);
  const state=(id,status)=>({13448:[id],13424:status});
  const item=oneNoteText('任务',{13449:[state(1,1),state(2,1),state(3,1)]},all);
  assert.equal(item.text,'☑ ★ 任务');
  assert.deepEqual(item.tags.map(t=>t.completed),[true,undefined,undefined]);
  assert.equal(item.highlightColor,undefined);
  assert.equal(item.runs[0].start,4);
  assert.equal(item.runs[0].highlightColor,'#ffff00');
  assert.equal(oneNoteText('',{13449:[state(1,0)]},all).text.trim(),'☐');
  const model={...documentModel('tags',[sheet([300,400],null,[{...item,rect:[10,20,250,40]}])]),sourceFormat:'onenote'};
  for(const [write,read] of [[exportFreeNotes,importFreeNotes],[exportNotability,importNotability]]) {
    const result=await write(model,{editableText:true});
    const restored=await read(await unzip(result.bytes),'tags');
    assert.ok(restored.pages[0].annotations.some(a=>a.kind==='text' && a.text===item.text));
  }
});

test('OneNote internal link does not extend into plain text after the field',()=>{
  const field='﷟HYPERLINK "link"';
  const p={7698:Uint8Array.of(field.length,0,0,0,field.length+1,0,0,0),7699:[1,2,1]};
  const item=oneNoteText(field+'甲乙',p,new Map([[2,{props:()=>({7700:true})}]]));
  assert.deepEqual(item.runs.map(r=>r.internalHref),['link',undefined]);
});

test('OneNote ink decoder follows declared dimension order',()=>{
  const zigzag=value=>{let n=(value<<1)^(value>>31),out=[];do{let byte=n&127;n>>>=7;if(n)byte|=128;out.push(byte)}while(n);return out};
  const encoded=[zigzag(9),...zigzag(10),...zigzag(1),...zigzag(2),...zigzag(20),...zigzag(2),...zigzag(3),...zigzag(30),...zigzag(2),...zigzag(3)];
  const decoded=decodeInkValues(Uint8Array.from(encoded),{count:3,x:2,y:0});
  assert.deepEqual(decoded,{count:3,x:[30,32,35],y:[10,11,13]});
});

test('OneNote ink value encoder exactly round trips signed dimension channels',()=>{
  const channels=[[0,10,11,-5,300],[7,7,9,100,-100],[1000,-1000,0,0,42]];
  const bytes=encodeInkValues(channels);
  assert.equal(bytes[0],30); // Signed count of all 15 channel values.
  assert.deepEqual(encodeInkValues([[1,0],[4,2],[10,7]]),Uint8Array.of(12,2,3,8,5,20,7));
  assert.deepEqual(decodeInkValues(bytes,{count:3,x:2,y:0}),{count:5,x:channels[2],y:channels[0]});
});

test('OneNote ink decoder rejects a present but malformed dimension table',()=>{
  const zigzag=value=>{let n=(value<<1)^(value>>31),out=[];do{let byte=n&127;n>>>=7;if(n)byte|=128;out.push(byte)}while(n);return out};
  const encoded=Uint8Array.from([zigzag(2),...zigzag(1),...zigzag(1)]);
  assert.equal(decodeInkValues(encoded,{count:3,x:0,y:1}),null);
});

test('OneNote picture signatures distinguish supported and unsupported image payloads',async()=>{
  const {pictureKind}=await import('../src/onenote.js');
  assert.equal(pictureKind(Uint8Array.from([137,80,78,71,13,10,26,10])),'png');
  assert.equal(pictureKind(Uint8Array.from([255,216,255])),'jpg');
  assert.equal(pictureKind(new TextEncoder().encode('GIF89a')),'gif');
  assert.equal(pictureKind(new TextEncoder().encode('RIFF1234WEBP')),'webp');
  assert.equal(pictureKind(Uint8Array.of(1,2,3)),null);
});

test('Embedded files match recording traces by page and ID without exposing payloads',async()=>{
  const {describeEmbeddedFiles}=await import('../src/converter.js');
  const file={sourceId:'same',name:'clip.mp4',mimeType:'video/mp4',bytes:Uint8Array.of(1),iconBytes:Uint8Array.of(2)};
  const pages=[{embeddedFiles:[file]},{embeddedFiles:[file,{...file,sourceId:'doc',name:'a.docx',mimeType:'application/octet-stream'}]}];
  const recordings=[1,2].map(page=>({page,sourceId:'same'}));
  const files=describeEmbeddedFiles({pages,recordings},[
    {page:2,sourceObjectId:'same',status:'exported',targetFile:'clip.m4a'},
    {page:1,sourceObjectId:'same',status:'omitted',reason:'disabled'},
  ]);
  assert.deepEqual(files.map(f=>f.status),['omitted','exported','omitted']);
  assert.equal(files[0].reason,'disabled');
  assert.equal(files[1].targetFile,'clip.m4a');
  assert.match(files[2].reason,/普通附件/);
  assert.ok(files.every(f=>!('bytes' in f || 'iconBytes' in f)));
});

test('OneNote sample round trips native objects and original audio when supported',{skip:!oneNoteSample},async()=>{
  const {importOneNote}=await import('../src/onenote.js');
  const original=importOneNote(oneNoteSample,'sample').recordings[0].bytes;
  for(const target of ['note','freenotes','goodnotes','starnote']) {
    const {report,bytes}=await convert(new File([oneNoteSample],'sample.one'),target,{includeRecordings:true});
    const audio=target==='note'||target==='freenotes';
    assert.equal(report.nativeObjects.total,155,target);
    assert.deepEqual(report.embeddedFileCounts,{parsed:1,exported:Number(audio),omitted:Number(!audio)});
    assert.equal(report.readbackVerification.readbackRecordings,Number(audio));
    const [file]=report.embeddedFiles;
    assert.equal(file.size,original.length);
    if(!audio) { assert.ok(file.reason); continue; }
    const restored=await (target==='note'?importNotability:importFreeNotes)(await unzip(bytes),'sample');
    assert.deepEqual(restored.recordings[0].bytes,original);
    assert.equal(file.targetFile,restored.recordings[0].name);
    assert.equal(file.pageAssociationPreserved,false);
  }
});

test('FreeNotes preserves ordinary embedded file bytes and page metadata in its archive',async()=>{
  const model={...documentModel('附件',[sheet([300,400])]),sourceFormat:'onenote'};
  model.pages[0].embeddedFiles=[{page:1,sourceId:'file-1',name:'资料.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',bytes:Uint8Array.of(9,8,7),rect:[12,34,48,70]}];
  const out=await exportFreeNotes(model);
  assert.equal(out.embeddedFileEncoding[0].status,'exported');
  const restored=await importFreeNotes(await unzip(out.bytes),'附件');
  assert.deepEqual(restored.embeddedFiles[0].bytes,Uint8Array.of(9,8,7));
  assert.equal(restored.embeddedFiles[0].name,'资料.docx');
  assert.equal(restored.embeddedFiles[0].mimeType,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.deepEqual(restored.embeddedFiles[0].rect,[12,34,48,70]);
});

test('Notability preserves ordinary embedded file bytes and page metadata in its archive',async()=>{
  const model={...documentModel('附件',[sheet([300,400])]),sourceFormat:'onenote'};
  model.pages[0].embeddedFiles=[{page:1,sourceId:'file-1',name:'资料.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',bytes:Uint8Array.of(9,8,7),rect:[12,34,48,70]}];
  const out=await exportNotability(model);
  assert.equal(out.embeddedFileEncoding[0].status,'exported');
  const restored=await importNotability(await unzip(out.bytes),'附件');
  assert.deepEqual(restored.embeddedFiles[0].bytes,Uint8Array.of(9,8,7));
  assert.equal(restored.embeddedFiles[0].name,'资料.docx');
  assert.equal(restored.embeddedFiles[0].mimeType,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  assert.deepEqual(restored.embeddedFiles[0].rect,[12,34,48,70]);
  assert.equal(out.embeddedFileEncoding[0].clientVisible,'unverified');
});

import {deflateRawSync} from 'node:zlib';
import {cabinetSections} from '../src/onenote-cab.js';

function cabinet(entries,compressed=true) {
  const header=Buffer.alloc(44);
  header.write('MSCF');
  header.writeUInt32LE(44,16);
  header.set([3,1,1,0],24);
  header.writeUInt16LE(entries.length,28);
  header.writeUInt16LE(Number(compressed),42);
  let offset=0;
  const rows=entries.map(([path,data])=>{
    const row=Buffer.alloc(17+Buffer.byteLength(path));
    row.writeUInt32LE(data.length);
    row.writeUInt32LE(offset,4);
    row.writeUInt16LE(0x5821,10);
    row.writeUInt16LE(0xa0,14);
    row.write(path,16);
    offset+=data.length;
    return row;
  });
  header.writeUInt32LE(44+Buffer.concat(rows).length,36);
  const raw=Buffer.concat(entries.map(([,data])=>data)),blocks=[];
  for(let at=0;at<raw.length;at+=32768) {
    const part=raw.subarray(at,at+32768),dictionary=raw.subarray(Math.max(0,at-32768),at);
    const data=compressed?Buffer.concat([Buffer.from('CK'),deflateRawSync(part,{dictionary})]):part;
    const block=Buffer.alloc(8+data.length);
    block.writeUInt16LE(data.length,4);
    block.writeUInt16LE(part.length,6);
    block.set(data,8);
    let sum=block.readUInt32LE(4),i=8;
    while(i+4<=block.length) { sum^=block.readUInt32LE(i); i+=4; }
    if(i<block.length) sum^=block.readUIntBE(i,block.length-i);
    block.writeUInt32LE(sum>>>0);
    blocks.push(block);
  }
  header.writeUInt16LE(blocks.length,40);
  const result=Buffer.concat([header,...rows,...blocks]);
  result.writeUInt32LE(result.length,8);
  return result;
}

test('CAB keeps MSZIP history across files and validates checksums and offsets',async()=>{
  const history=Buffer.from(Array.from({length:32768},(_,i)=>i*17%251));
  const entries=[['index.onetoc2',history],['组\\2.ONE',history.subarray(100)],['10.one',Buffer.from('abc')]];
  for(const compressed of [true,false]) {
    const bytes=cabinet(entries,compressed);
    const files=await cabinetSections(bytes);
    assert.deepEqual([...files.keys()],['组/2.ONE','10.one']);
    assert.deepEqual(Buffer.from(files.get('组/2.ONE')),entries[1][1]);
    assert.equal(Buffer.from(files.get('10.one')).toString(),'abc');
    bytes[bytes.length-1]^=1;
    await assert.rejects(cabinetSections(bytes),/校验/);
    bytes[bytes.length-1]^=1;
    bytes.writeUInt32LE(0xffffffff,48);
    await assert.rejects(cabinetSections(bytes),/无效/);
    bytes.writeUInt16LE(3,42);
    await assert.rejects(cabinetSections(bytes),/MSZIP/);
  }
});

test('CAB with native OneStore sections exports independent Goodnotes objects',{skip:!oneNoteSample},async()=>{
  const bytes=cabinet([['10.one',oneNoteSample],['2.one',oneNoteSample]]);
  const {report}=await convert(new File([bytes],'book.ONEPKG'),'goodnotes');
  assert.deepEqual(report.sections.map(s=>[s.path,s.firstPage]),[['2.one',1],['10.one',3]]);
  assert.deepEqual(report.embeddedFiles.map(f=>f.page),[1,3]);
  assert.ok(report.warnings.some(w=>w.startsWith('第 3 页 OneNote 表格')));
  assert.equal(report.readbackVerification.pages,4);
  assert.deepEqual(report.readbackVerification.readbackObjectKinds,{text:68,stroke:230,image:12,shape:0});
});

test('OneNote attachments survive FreeNotes → Notability → FreeNotes with identical bytes and page slots',async()=>{
  const model=documentModel('qa',[sheet([300,400]),sheet([300,400])]);
  model.pageOrder=[2,1];
  for(const [i,page] of model.pages.entries()) page.embeddedFiles=[0,1].map(j=>({name:'a..docx',sourceId:j?'shared':null,
    bytes:Uint8Array.of(i,j,42),rect:[10+i,20,46,56],mimeType:'application/octet-stream'}));
  let bytes=(await exportFreeNotes(model)).bytes;
  for(const [from,to,read] of [['freenotes','note',importNotability],['note','freenotes',importFreeNotes]]) {
    const out=await convert(new File([bytes],'qa.'+from),to);
    bytes=out.bytes;
    assert.equal(out.report.readbackVerification.verifiedAttachments,4);
    assert.deepEqual(out.report.embeddedFileCounts,{parsed:4,exported:4,omitted:0});
    assert.equal(out.report.attachmentCounts.omitted,0);
    assert.ok(out.report.embeddedFiles.every(f=>f.clientVisible==='unverified' && !('bytes' in f)));
    assert.match(out.note,/原生附件显示尚未验证/);
    const restored=await read(await unzip(bytes),'qa');
    assert.deepEqual(restored.pages.map(p=>p.embeddedFiles.map(f=>[f.page,...f.bytes])),
      [[[1,1,0,42],[1,1,1,42]],[[2,0,0,42],[2,0,1,42]]]);
  }
  const {report}=await convert(new File([bytes],'qa.freenotes'),'goodnotes');
  assert.equal(report.omittedAttachments.length,4);
  assert.equal(report.embeddedFileCounts.omitted,4);
});

test('OneNote separates translucent pen opacity from marker compositing',async()=>{
  const {decodeInk}=await import('../src/onenote.js');
  const style={13325:0x42c80000,13332:128};
  const all=new Map([[1,{props:()=>style}]]);
  const path={props:()=>({13321:[1],13323:encodeInkValues([[100,300],[100,100]])})};
  const ordinary=decodeInk({},path,all,[0,0]);
  style[13331]=9;
  const marker=decodeInk({},path,all,[0,0]);
  assert.equal(ordinary.opacity,127/255);
  assert.equal(marker.opacity,ordinary.opacity);
  assert.equal(ordinary.blend,false);
  assert.equal(ordinary.highlighter,undefined);
  assert.equal(marker.blend,true);
  assert.equal(marker.highlighter,true);
});

test('standalone OneNote writer preserves rectangular and round marker tips independently',{skip:!process.env.ONENOTE_BLANK_SCHEMA},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const make=(y,oneNoteMarkerTip)=>({...stroke([[12,y],[60,y]],[12,12],'#ffee00',128/255,true),oneNoteMarkerTip});
  const rectangular={tip:1,widthRatio:.2,heightRatio:1,ignorePressure:true};
  const round={tip:0,widthRatio:1,heightRatio:1,ignorePressure:false};
  const doc=documentModel('Marker geometry',[sheet([72,72],null,[make(16,rectangular),make(40,round)])]);
  const out=writeOneNoteSectionCandidate(doc,{blank:await readFile(process.env.ONENOTE_BLANK_SCHEMA),paper:[null]});
  const [a,b]=importOneNote(out.bytes).pages[0].annotations;
  assert.equal(a.oneNoteMarkerTip.tip,1);
  assert.equal(a.oneNoteMarkerTip.ignorePressure,true);
  assert.ok(Math.abs(a.oneNoteMarkerTip.widthRatio-.2)<1e-6);
  assert.equal(a.oneNoteMarkerTip.heightRatio,1);
  assert.deepEqual(b.oneNoteMarkerTip,round);
  for(const item of [a,b]) {
    assert.equal(item.highlighter,true);
    assert.equal(item.opacity,128/255);
    assert.ok(Math.abs(item.width-12)<1e-5);
  }
});

test('OneNote maps declared pressure to editable diameters and respects the inherited origin',async()=>{
  const {decodeInk}=await import('../src/onenote.js');
  const dims=Buffer.alloc(96);
  dims.write('759f3fb5e0049844a7eec30dbb5a9011',0,'hex');
  dims.write('2d500773f4f9184eb3f22ce1b1a3610c',32,'hex');
  dims.writeInt32LE(10,48);
  dims.writeInt32LE(30,52);
  dims.write('8f6a8a59c052a04b93afaf357411a561',64,'hex');
  const style={13322:dims,13325:0x42c80000};
  const all=new Map([[1,{props:()=>style}]]);
  const path={props:()=>({13321:[1],13323:Uint8Array.of(18,0,0,0,20,20,20,0,100,100)})};
  const read=()=>decodeInk({},path,all,[23,41]);
  const ink=read();
  assert.deepEqual(ink.points[0],[23,41]);
  assert.deepEqual(ink.pressureData.samples,[10,20,30]);
  const expected=[.25,1,1.75].map(f=>f*100*72/2540);
  const check=item=>item.widthFactors.forEach((factor,i)=>assert.ok(Math.abs(item.width*factor-expected[i])<.001));
  check(ink);
  const {exportGoodNotes,importGoodNotes}=await import('../src/goodnotes.js');
  const model={...documentModel('pressure',[sheet([300,400],null,[ink])]),sourceFormat:'onenote'};
  const out=await exportGoodNotes(model);
  const restored=await importGoodNotes(await unzip(out.bytes),'pressure');
  const [pen]=restored.pages[0].annotations;
  assert.equal(pen.kind,'stroke');
  assert.equal(pen.widthFactors.length,3);
  check(pen);
  style[13332]=128;
  assert.deepEqual(read().widthFactors,[1,1,1]);
  delete style[13332];
  dims.writeInt32LE(10,52);
  assert.deepEqual(read().widthFactors,[1,1,1]);
  assert.equal(decodeInkValues(Uint8Array.of(4,0,0),{count:2,x:0,y:0}),null);
});

test('OneStore preserves the active index relationships used by native page visibility',{skip:!oneNoteSample},async()=>{
  const {readStore}=await import('../src/onenote-store.js');
  const store=readStore(oneNoteSample);
  assert.ok(store.objectSpaceManifests.length>=3);
  assert.ok(store.revisionManifests.length>=3);
  assert.ok(store.objectGroupReferences.length>=5);
  for (const reference of store.indexReferences) {
    assert.ok(reference.reference.size>0);
    assert.ok(reference.fragment);
    assert.ok(reference.children.length>0);
  }
  assert.ok(store.objectSpaceManifests.some(item=>item.children.some(child=>child.tag===0x10)));
  assert.ok(store.revisionManifests.some(item=>item.children.some(child=>child.tag===0x14)));
  assert.ok(store.revisionManifests.some(item=>item.children.some(child=>child.tag===0xb0)));
  assert.ok(store.revisionLists.length>=3);
  assert.ok(store.revisionLists.every(list=>list.revisions.length>0));
  assert.ok(store.revisionLists.flatMap(list=>list.revisions).some(revision=>revision.objectGroupReferences.length>0));
  assert.ok(store.revisionLists.flatMap(list=>list.revisions).every(revision=>
    revision.id.guid.length===32 && revision.parent.guid.length===32 && Number.isInteger(revision.role)));
});

test('OneStore handles multi-manifest and multi-fragment native sections',{skip:!complexOneNoteSample},async()=>{
  const store=readStore(new Uint8Array(complexOneNoteSample));
  assert.ok(store.fileNodeFragments.length>20);
  assert.ok(store.revisionLists.flatMap(list=>list.revisions).length>=6);
  assert.ok(store.objectGroups.length>=10);
  assert.equal(store.header.freeChunkList.isNil,true);
  assert.equal(store.freeChunks.length,0);
  assert.ok(store.transactionLogFragments.length>0);
  assert.ok(store.revisionLists.every(list=>list.revisions.some(revision=>revision.objectGroupReferences.length>0)));
  const references=store.revisionLists.flatMap(list=>list.revisions.flatMap(r=>r.objectGroupReferences));
  assert.equal(references.length,store.objectGroupReferences.length);
  assert.ok(store.revisionLists.some(list=>list.revisions.some(r=>r.fragmentOffset!==list.reference.offset ||
    r.objectGroupReferences.some(g=>g.fragmentOffset!==list.reference.offset))));
  assert.ok(store.fileNodeLists.length>20);
  assert.ok(store.fileNodeLists.every(list=>list.transactionCountMatches===true));
  assert.ok(store.fileNodeLists.some(list=>list.fragments.length>1));
});

test('OneStore transaction commit matches the native first transaction',()=>{
  const bytes=encodeTransactionLogFragment([{srcId:16,switch:0}]);
  assert.equal(Buffer.from(bytes).toString('hex'),'10000000000000000100000042ee9919ffffffffffffffff00000000');
});

const standaloneSchema=process.env.ONENOTE_BLANK_SCHEMA ? await readFile(process.env.ONENOTE_BLANK_SCHEMA) : null;

test('converter exports and rereads an opt-in OneNote section',{skip:!standaloneSchema},async()=>{
  const {convert}=await import('../src/converter.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  pdf.addPage([28,18]);
  const file=new File([await pdf.save()],'source.pdf');
  await assert.rejects(convert(file,'onenote'),/显式启用/);
  await assert.rejects(convert(file,'onenote',{experimentalOneNote:true}),/空白 OneNote/);
  const {report}=await convert(file,'onenote',{
    experimentalOneNote:true,
    oneNoteTemplate:new File([standaloneSchema],'blank.one'),
    renderOneNotePaper:async()=>Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABwAAAASCAAAAABtbOE4AAAADklEQVR4nGNgGAWjAAQAAgoAAcb156UAAAAASUVORK5CYII=','base64'),
  });
  assert.equal(report.readbackVerification.status,'passed');
  assert.equal(report.readbackVerification.pages,1);
  assert.equal(report.oneNoteEncoding.paperEncoding[0].method,'background-image');
});
test('standalone OneNote preserves attachment bytes and page association',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const a={name:'附件.txt',sourceId:'a',bytes:Uint8Array.of(11,22,33),rect:[18,36,54,72]};
  const b={name:'录音.m4a',sourceId:'b',bytes:Uint8Array.of(4,5,6)};
  const m={pages:[{size:[240,300],annotations:[],embeddedFiles:[a]},{size:[240,300],annotations:[]}],pageOrder:[2,1,2],recordings:[b]};
  const out=writeOneNoteSectionCandidate(m,{blank:standaloneSchema,paper:[null,null],experimentalAttachments:true});
  const restored=importOneNote(out.bytes);
  assert.deepEqual(restored.pages.map(p=>p.embeddedFiles?.map(f=>f.name)??[]),[[b.name],[a.name],[]]);
  assert.deepEqual(restored.pages[0].embeddedFiles[0].bytes,b.bytes);
  assert.deepEqual(restored.pages[1].embeddedFiles[0].bytes,a.bytes);
  assert.deepEqual(restored.pages[1].embeddedFiles[0].rect,a.rect);
  assert.deepEqual(out.report.attachmentEncoding.map(o=>o.placement),['first-page','source-page']);
});
test('standalone OneNote preserves native ruled paper without a background image',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const paper={paperTemplate:'onenote-ruled',paperSpacing:18,paperFirstLine:108,paperLineColor:'#caebfd',
    paperMargin:36,paperMarginColor:'#ff5050',paperBackgroundColor:'#eef8f6',paperBackgroundOpacity:1};
  const model={pages:[{size:[240,300],annotations:[],...paper}]};
  const {bytes}=writeOneNoteSectionCandidate(model,{blank:standaloneSchema,paper:[null]});
  const [page]=importOneNote(bytes).pages;
  for(const [key,value] of Object.entries(paper)) assert.equal(page[key],value,key);
  assert.equal(page.backgroundImages,undefined);
  const record=[...readStore(bytes).spaces.values()].flatMap(s=>[...s.objects.values()]).find(o=>o.type===0x6000b);
  for(const id of [7379,7380,7381,7382,7384,7466]) assert.equal(record.rawPropertyEntries().find(e=>e.id===id).rawType,5);
});
test('experimental standalone writer rejects missing schema',async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  assert.throws(()=>writeOneNoteSectionCandidate({pages:[{size:[72,72]}]}),/blank schema/);
});

test('experimental standalone writer isolates native unfilled rectangles',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const rectangle={kind:'shape',closed:true,points:[[10,20],[50,20],[50,60],[10,60]],width:1,color:'#008060',fillOpacity:0};
  const crossed={...rectangle,points:[[10,20],[50,60],[50,20],[10,60]]};
  const options={blank:standaloneSchema,paper:[png],hideCanvasTitle:true};
  const model={pages:[{size:[72,72],annotations:[rectangle,crossed]}]};
  assert.equal(writeOneNoteSectionCandidate(model,options).report.nativeRectangles,0);
  const candidate=writeOneNoteSectionCandidate(model,{...options,experimentalShapes:true});
  assert.equal(candidate.report.nativeRectangles,1);
  assert.equal(candidate.report.outlinedShapes,1);
  const ink=[...readStore(candidate.bytes).spaces.values()].flatMap(s=>[...s.objects.values()].filter(o=>o.type===0x60014));
  assert.deepEqual(ink.map(o=>o.props()[7503]),[12,undefined]);
  const geometry=Buffer.from(ink[0].props()[7594]);
  assert.equal(geometry.length,88);
  assert.ok(Math.abs(geometry.readFloatLE(0)*36-40)<.001);
  assert.ok(Math.abs(geometry.readFloatLE(16)*36-10)<.001);
  assert.throws(()=>writeOneNoteSectionCandidate({pages:[{size:[72,72],annotations:[{...rectangle,fillOpacity:.1}]}]},
    {...options,experimentalShapes:true}),/Filled shapes require explicit conversion/);
});

test('experimental fill ink keeps foreground separate from paper',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const fill={kind:'shape',closed:true,points:[[10,10],[60,10],[60,50],[40,50],[40,25],[30,25],[30,50],[10,50]],width:0,opacity:0,fill:'#336699',fillOpacity:.4};
  const options={blank:standaloneSchema,paper:[png],experimentalFillInk:true,hideCanvasTitle:true};
  const model={pages:[{size:[72,72],annotations:[fill]}]};
  const candidate=writeOneNoteSectionCandidate(model,options);
  assert.equal(candidate.report.filledShapesAsInk,1);
  assert.deepEqual(candidate.report.fillConversions,[{page:1,sourcePage:1,modelObject:1,sourceObjectId:undefined,
    method:'ink-approximation',strokeCount:candidate.report.fillInkStrokes,opacity:.4,appVerification:'not-tested'}]);
  const pictures=[...readStore(candidate.bytes).spaces.values()].flatMap(s=>[...s.objects.values()].filter(o=>o.type===0x60011));
  assert.deepEqual(pictures.map(o=>o.props()[7443]),[true]);
  const strokes=importOneNote(candidate.bytes,'Fill QA').pages[0].annotations.filter(o=>o.kind==='stroke');
  assert.equal(strokes.length,candidate.report.fillInkStrokes);
  for(const stroke of strokes){
    assert.equal(stroke.kind,'stroke');
    assert.equal(stroke.color,fill.fill);
    assert.ok(Math.abs(stroke.opacity-fill.fillOpacity)<.004);
    for(let i=1;i<stroke.points.length;i++){
      const [x0,y0]=stroke.points[i-1],[x1,y1]=stroke.points[i];
      if(Math.min(y0,y1)>26)assert.ok(Math.max(x0,x1)<30||Math.min(x0,x1)>40);
    }
  }
  assert.throws(()=>writeOneNoteSectionCandidate({pages:[{...model.pages[0],annotations:[{...fill,closed:false}]}]},options),/Unsupported OneNote fill geometry/);
  const outlined={...fill,width:2,opacity:1,color:'#112233',points:[[10,10],[60,10],[60,50],[10,50]]};
  const combined=writeOneNoteSectionCandidate({pages:[{...model.pages[0],annotations:[outlined]}]},
    {...options,experimentalShapes:true});
  const objects=importOneNote(combined.bytes,'Fill QA').pages[0].annotations;
  assert.equal(combined.report.nativeRectangles,1);
  assert.equal(objects.at(-1).kind,'shape');
  assert.equal(objects.at(-1).color,outlined.color);
  assert.ok(objects.slice(0,-1).every(ink=>ink.kind==='stroke' && ink.color===outlined.fill));
  const invisible=[{...outlined,opacity:0,fillOpacity:0},
    {kind:'stroke',points:[[12,20],[40,20]],width:2,opacity:0,color:'#000000'},
    {...outlined,width:0,fillOpacity:0}];
  const clean=writeOneNoteSectionCandidate({pages:[{...model.pages[0],annotations:[...invisible,outlined]}]},
    {...options,experimentalShapes:true});
  assert.equal(clean.report.invisibleInkObjectsOmitted,3);
  assert.equal(clean.report.fillConversions[0].modelObject,4);
  assert.equal(importOneNote(clean.bytes).pages[0].annotations.length,objects.length);
});

test('OneNote fill approximation respects curved subpaths and enclosed holes',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const command=(code,...points)=>({code,points});
  const path=[command('M',[10,10]),command('Q',[35,0],[60,10]),command('L',[60,60]),
    command('L',[10,60]),command('Z'),command('M',[25,25]),command('L',[25,45]),
    command('C',[31,45],[40,45],[45,45]),command('L',[45,25]),command('Z')];
  const fill={kind:'shape',path,closed:false,width:0,fill:'#335577',fillOpacity:1};
  const out=writeOneNoteSectionCandidate({pages:[{size:[90,90],annotations:[fill]}]},
    {blank:standaloneSchema,paper:[null],experimentalFillInk:true});
  const [page]=importOneNote(out.bytes).pages;
  assert.equal(page.backgroundImages,undefined);
  assert.equal(out.report.filledShapesAsInk,1);
  assert.equal(page.annotations.length,out.report.fillInkStrokes);
  assert.ok(page.annotations.some(stroke=>stroke.points.some(([,y])=>y<9)));
  const outlined=writeOneNoteSectionCandidate({pages:[{size:[90,90],annotations:[{
    ...fill,width:1,color:'#112233',opacity:1,
  }]}]},{blank:standaloneSchema,paper:[null],experimentalFillInk:true});
  const restored=importOneNote(outlined.bytes).pages[0].annotations;
  const outlines=restored.filter(item=>item.color==='#112233');
  assert.equal(outlines.length,2);
  assert.equal(outlined.report.outlinedShapes,1);
  assert.ok(outlines.every(item=>item.kind==='stroke' &&
    item.points[0].every((value,index)=>value===item.points.at(-1)[index])));
  for (const {kind,points} of page.annotations) {
    assert.equal(kind,'stroke');
    for(let i=1;i<points.length;i++) {
      const [[a,y],[b,z]]=points.slice(i-1,i+1);
      if(Math.min(y,z)>26&&Math.max(y,z)<44)assert.ok(Math.max(a,b)<25||Math.min(a,b)>45);
    }
  }
});

test('OneNote native polygons round trip through Goodnotes, Notability, FreeNotes, and StarNote',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {exportGoodNotes,importGoodNotes}=await import('../src/goodnotes.js');
  const {exportNotability,importNotability}=await import('../src/notability.js');
  const {exportStarNote}=await import('../src/starnote-export.js');
  const {importStarNote}=await import('../src/starnote.js');
  const {unzip}=await import('../src/archive.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const rect={kind:'shape',closed:true,points:[[30,35],[90,35],[90,85],[30,85]],width:.75,color:'#008060',opacity:1};
  const triangle={...rect,points:[[130,35],[155,85],[105,85]]};
  const options={blank:standaloneSchema,paper:[png],hideCanvasTitle:true,experimentalShapes:true};
  const original=writeOneNoteSectionCandidate({pages:[{size:[200,200],annotations:[rect,triangle]}]},options);
  const model=importOneNote(original.bytes);
  const shapes=model.pages[0].annotations.filter(o=>o.kind==='shape');
  assert.equal(original.report.nativePolygons,1);
  assert.deepEqual(shapes.map(o=>o.points.length),[4,3]);
  assert.equal(model.sourceObjectAudit.filter(o=>o.representation==='editable-shape').length,2);
  const noGeometry=writeOneNoteSectionCandidate(model,{...options,experimentalShapes:false});
  assert.equal(importOneNote(noGeometry.bytes).pages[0].annotations.filter(o=>o.kind==='shape').length,0);
  for(const [write,read] of [[exportGoodNotes,importGoodNotes],[exportNotability,importNotability]]){
    const result=await write(model);
    assert.equal(result.nativeShapes,2);
    const migrated=await read(await unzip(result.bytes),'shape QA');
    const restored=migrated.pages[0].annotations.filter(o=>o.kind==='shape');
    assert.deepEqual(restored.map(o=>o.points.length),[4,3]);
    for(let i=0;i<2;i++){
      assert.equal(restored[i].color,shapes[i].color);
      assert.ok(Math.abs(restored[i].width-shapes[i].width)<.01);
      for(const [j,[x,y]] of restored[i].points.entries()){
        assert.ok(Math.hypot(x-shapes[i].points[j][0],y-shapes[i].points[j][1])<.1);
      }
    }
    const reverse=writeOneNoteSectionCandidate({pages:[{...migrated.pages[0],annotations:restored}]},options);
    assert.equal(reverse.report.nativeRectangles+reverse.report.nativePolygons,2);
    assert.equal(importOneNote(reverse.bytes).pages[0].annotations.filter(o=>o.kind==='shape').length,2);
  }
  const onlyShapes={...model,pages:[{...model.pages[0],annotations:shapes}]};
  const slanted={...rect,points:[[30,100],[90,100],[110,150],[50,150]]};
  const slantedModel=importOneNote(writeOneNoteSectionCandidate({pages:[{size:[200,200],annotations:[slanted]}]},options).bytes);
  const polygon=slantedModel.pages[0].annotations.find(o=>o.kind==='shape');
  assert.ok(polygon);
  const star=await exportStarNote({...onlyShapes,pages:[{...onlyShapes.pages[0],annotations:[...shapes,polygon]}]});
  assert.equal(star.nativeShapes,3);
  const starModel=await importStarNote(await unzip(star.bytes),'shape QA');
  assert.deepEqual(starModel.pages[0].annotations.map(o=>o.starGeometry),['rectangle','triangle','parallelogram']);
  const starBack=writeOneNoteSectionCandidate(starModel,options);
  assert.equal(importOneNote(starBack.bytes).pages[0].annotations.filter(o=>o.kind==='shape').length,3);
  const {exportFreeNotes,importFreeNotes}=await import('../src/freenotes.js');
  const free=await exportFreeNotes(onlyShapes);
  assert.equal(free.nativeShapes,2);
  assert.equal(free.nativeStrokes,0);
  const freeModel=await importFreeNotes(await unzip(free.bytes),'shape QA');
  assert.deepEqual(freeModel.pages[0].annotations.map(o=>o.freeNotesPolygon),['rectangle','triangle']);
  for(const [i,item] of freeModel.pages[0].annotations.entries()) assert.ok(Math.abs(item.width-shapes[i].width)<1e-8);
  const freeResaved=await exportFreeNotes(freeModel);
  assert.equal(freeResaved.nativeShapes,2);
  assert.equal(freeResaved.nativeStrokes,0);
  const freeReopened=await importFreeNotes(await unzip(freeResaved.bytes),'shape QA');
  assert.deepEqual(freeReopened.pages[0].annotations.map(o=>o.freeNotesPolygon),['rectangle','triangle']);
  assert.deepEqual(freeReopened.pages[0].annotations.map(o=>o.points),freeModel.pages[0].annotations.map(o=>o.points));
  const freeBack=writeOneNoteSectionCandidate(freeReopened,options);
  assert.equal(importOneNote(freeBack.bytes).pages[0].annotations.filter(o=>o.kind==='shape').length,2);
});

test('standalone OneNote output keeps dash gaps and sampled pressure in ink',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const ink={kind:'stroke',points:[[10,10],[30,10]],color:'#123456',width:2,widthFactors:[.5,1],opacity:1,
    line:'dashed',dashPattern:[4,3],dashPhase:2};
  const dot={...ink,points:[[15,20],[25,20]],widthFactors:undefined,line:'dotted',dashPattern:[0,5],dashPhase:0};
  const {bytes,report}=writeOneNoteSectionCandidate({pages:[{size:[72,72],annotations:[ink,dot]}]},
    {blank:standaloneSchema,paper:[png],hideCanvasTitle:true,experimentalPressure:true});
  assert.equal(report.patternedInkObjects,2);
  assert.equal(report.patternedInkSegments,7);
  const restored=importOneNote(bytes).pages[0].annotations.filter(o=>o.kind==='stroke');
  const bounds=restored.map(o=>[Math.round(o.points[0][0]),Math.round(o.points.at(-1)[0])]);
  assert.deepEqual(bounds,[[10,12],[15,19],[22,26],[29,30],[15,15],[20,20],[25,25]]);
  assert.ok(Math.abs(restored[0].width*restored[0].widthFactors[0]-1)<.001);
  assert.ok(Math.abs(restored[3].width*restored[3].widthFactors.at(-1)-2)<.001);
});

test('standalone OneNote output keeps editable rich text with UTF-16 style boundaries',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const item={kind:'text',text:'甲😀乙3',fontSize:12,rect:[10,5,100,35],runs:[
    {start:0,end:2,bold:true,highlightColor:'#ffcc00',color:'#113355'},
    {start:2,end:3,italic:true,underline:true,fontKey:'Arial',fontSize:16},
    {start:3,end:4,script:'super',originalFontSize:12,fontSize:7.44},
  ]};
  const {bytes}=writeOneNoteSectionCandidate({pages:[{size:[110,110],annotations:[item]}]},
    {blank:standaloneSchema,paper:[png],hideCanvasTitle:true});
  const actual=importOneNote(bytes).pages[0].annotations.find(o=>o.kind==='text');
  assert.equal(actual.text,item.text);
  assert.deepEqual(actual.runs.map(o=>[o.start,o.end,o.bold,o.italic,o.highlightColor]),
    [[0,2,true,false,'#ffcc00'],[2,3,false,true,undefined],[3,4,false,false,undefined]]);
  assert.equal(actual.runs[1].fontKey,'Arial');
  assert.equal(actual.runs[1].fontSize,16);
  assert.equal(actual.runs[2].script,'super');
  const ink={kind:'stroke',points:[[10,10],[60,10]],color:'#ffff00',width:8,opacity:.5,blend:true,behindContent:true};
  const layered=writeOneNoteSectionCandidate({pages:[{size:[110,110],annotations:[item,ink]}]},
    {blank:standaloneSchema,paper:[png],hideCanvasTitle:true});
  const layeredPage=importOneNote(layered.bytes).pages[0];
  assert.equal(layeredPage.backgroundImages.length,1);
  assert.deepEqual(layeredPage.annotations.map(o=>o.kind),['stroke','text']);
});

test('OneNote background images remain paper through notebook conversion',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {convert}=await import('../src/converter.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const image={kind:'image',bytes:png,rect:[10,10,20,20]};
  const options={blank:standaloneSchema,paper:[png],hideCanvasTitle:true};
  const original=writeOneNoteSectionCandidate({pages:[{size:[100,100],annotations:[image]}]},options);
  const model=importOneNote(original.bytes);
  assert.equal(model.pages[0].backgroundImages.length,1);
  assert.equal(model.pages[0].annotations.length,1);
  assert.equal(model.sourceObjectAudit.filter(o=>o.representation==='background-image').length,1);
  const roundTrip=importOneNote(writeOneNoteSectionCandidate(model,{...options,paper:[null]}).bytes);
  assert.equal(roundTrip.pages[0].backgroundImages.length,1);
  assert.equal(roundTrip.pages[0].annotations.length,1);
  assert.deepEqual(roundTrip.pages[0].size,model.pages[0].size);
  assert.deepEqual(roundTrip.pages[0].backgroundImages[0].bytes,model.pages[0].backgroundImages[0].bytes);
  for(const target of ['goodnotes','note','freenotes']){
    const output=await convert(new File([original.bytes],'Paper.one'),target,{});
    assert.equal(output.report.nativeObjects.image,1);
    assert.equal(output.report.readbackVerification.status,'passed');
    assert.deepEqual(output.report.readbackVerification.pdfBackgroundReferencePages,[1]);
  }
});

test('experimental standalone writer creates independent pages and picture resources',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf2sAAAAASUVORK5CYII=','base64');
  const model={pages:[{title:'Independent A',size:[72,72],annotations:[]},{title:'Independent B',size:[72,72],annotations:[
    {kind:'stroke',points:[[10,10],[40,40]],width:3,color:'#ffff00',opacity:.5,blend:true},
    {kind:'stroke',points:[[10,40],[40,50]],width:3,widthFactors:[.5,1],color:'#000000',opacity:1},
    {kind:'text',text:'Font QA',fontSize:16.6,rect:[10,5,60,30]},
  ]}]};
  const input=Buffer.from(standaloneSchema);
  const {bytes}=writeOneNoteSectionCandidate(model,{blank:input,paper:[png,png]});
  assert.deepEqual(input,standaloneSchema);
  assert.notDeepEqual(bytes.subarray(16,32),new Uint8Array(input.subarray(16,32)));
  const store=readStore(bytes);
  assert.equal(store.spaces.size,3);
  assert.equal(store.files.size,2);
  assert.deepEqual(store.fileNodes.filter(n=>n.tag===0x72).map(n=>new DataView(n.bodyBytes.buffer,n.bodyBytes.byteOffset).getUint32(4,true)),[0x80039,0x80039]);
  const result=importOneNote(bytes);
  assert.deepEqual(result.pages.map(p=>p.title),['Independent A','Independent B']);
  assert.deepEqual(result.pages.map(p=>p.annotations.length),[0,3]);
  assert.deepEqual(result.pages.map(p=>p.annotations.filter(o=>o.kind==='image').length),[0,0]);
  assert.deepEqual(result.pages.map(p=>p.backgroundImages.length),[1,1]);
  assert.deepEqual(result.pages.map(p=>p.annotations.filter(o=>o.kind==='stroke').length),[0,2]);
  assert.equal(result.pages[1].annotations.find(o=>o.text==='Font QA').fontSize,16.5);
  const pictures=[...store.spaces.values()].flatMap(s=>[...s.objects.values()].filter(o=>o.type===0x60011));
  assert.deepEqual(pictures.map(o=>o.props()[7443]),[true,true]);
  assert.equal(result.pages[1].annotations.filter(o=>o.pressureData).length,0);
  const hidden=writeOneNoteSectionCandidate(model,{blank:input,paper:[png,png],hideCanvasTitle:true});
  const hiddenPages=[...readStore(hidden.bytes).spaces.values()].flatMap(s=>[...s.objects.values()].filter(o=>o.type===0x6000b));
  assert.deepEqual(hiddenPages.map(o=>o.props()[7519]),[undefined,undefined]);
  assert.deepEqual(hiddenPages.map(o=>Buffer.from(o.props()[7484]).toString('utf16le')),['Independent A\0','Independent B\0']);
  const hiddenResult=importOneNote(hidden.bytes);
  assert.deepEqual(hiddenResult.pages.map(p=>p.title),['Independent A','Independent B']);
  const reordered=writeOneNoteSectionCandidate({...model,pageOrder:[2,1,2]},
    {blank:input,paper:[png,png],hideCanvasTitle:true});
  const reorderedResult=importOneNote(reordered.bytes);
  assert.deepEqual(reorderedResult.pages.map(p=>p.title),['Independent B','Independent A','Independent B']);
  const ids=reorderedResult.pages.map(p=>p.annotations.find(o=>o.kind==='text')?.sourceId);
  assert.ok(ids[0] && ids[2] && ids[0]!==ids[2]);
  assert.throws(()=>writeOneNoteSectionCandidate({...model,pageOrder:[3]},{blank:input,paper:[png,png]}),/page order/);
  assert.deepEqual(hiddenResult.pages.map(p=>p.annotations.length),[0,3]);
  assert.equal(hiddenResult.pages[1].annotations.find(o=>o.kind==='text').text,'Font QA');
  const pressure=writeOneNoteSectionCandidate(model,{blank:input,paper:[png,png],experimentalPressure:true});
  assert.equal(pressure.report.variableWidthStrokes,1);
  assert.equal(importOneNote(pressure.bytes).pages[1].annotations.filter(o=>o.pressureData?.mapped).length,1);
});

test('FreeNotes keeps a fill-only shape and its separate outline in the native layer',async()=>{
  const points=[[25,30],[95,30],[95,80],[25,80]];
  const fill={kind:'shape',shapeType:'polygon',points,closed:true,width:0,opacity:0,
    color:'#946643',fill:'#946643',fillOpacity:.2,sourceId:'fill'};
  const outline={...fill,width:2,opacity:1,color:'#112233',fillOpacity:0,sourceId:'outline'};
  for(const sourceFormat of ['goodnotes','onenote']) {
    const model={...documentModel('Separate fill',[sheet([320,480],null,[fill,outline])]),sourceFormat};
    const out=await exportFreeNotes(model);
    assert.equal(out.flattenedObjects,0);
    assert.deepEqual(out.objectEncoding.map(t=>[t.sourceObjectId,t.method]),[['fill','native-layer'],['outline','native-layer']]);
    const read=await importFreeNotes(await unzip(out.bytes),'Separate fill');
    const actual=new Map(read.pages[0].annotations.map(o=>[o.targetObjectId,o]));
    for(const [index,trace] of out.objectEncoding.entries()) {
      assert.ok(trace.targetObjects.length);
      for(const target of trace.targetObjects) {
        const item=actual.get(target.targetObjectId);
        assert.equal(item.kind,'stroke');
        assert.equal(item.color,index?outline.color:fill.fill);
        assert.ok(Math.abs(item.opacity-(index?1:fill.fillOpacity))<1/255);
        assert.equal(item.freeNotesToolCode,index?1:2);
      }
    }
  }
});

test('standalone OneNote stores web link fields separately from text and reports unmapped links',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {readStore}=await import('../src/onenote-store.js');
  const first='https://example.com/路径?q=😀', second='http://example.org/';
  const text='😀甲乙丙丁戊己庚';
  const item={kind:'text',text,fontSize:12,rect:[10,10,250,35],internalHref:'old page',runs:[
    {start:0,end:1,href:first,bold:true}, {start:1,end:2,href:first,italic:true},
    {start:2,end:3,href:second}, {start:4,end:5,internalHref:'old page'},
    {start:5,end:6,href:'https://example.com/"bad'}, {start:7,end:8,href:first},
  ]};
  const result=writeOneNoteSectionCandidate({pages:[sheet([320,480],null,[item])]},
    {blank:standaloneSchema,paper:[null]});
  assert.deepEqual(result.report.linkEncoding.map(o=>[o.start,o.end,o.status,o.reason]),[
    [0,1,'encoded',undefined],[1,2,'encoded',undefined],[2,3,'encoded',undefined],
    [4,5,'omitted','internal-target-unmapped'],[5,6,'omitted','unsupported-web-address'],[7,8,'encoded',undefined],
  ]);
  const page=importOneNote(result.bytes).pages[0];
  const actual=page.annotations.find(o=>o.kind==='text');
  assert.equal(actual.text,text);
  assert.deepEqual(actual.runs.flatMap(o=>Array(o.end-o.start).fill(o.href)),
    [first,first,second,undefined,undefined,undefined,undefined,first]);
  assert.equal(actual.runs[0].bold,true);
  assert.equal(actual.runs[1].italic,true);
  const hasLinkField=o=>o.type===0x6000e && o.props()[7202] &&
    new TextDecoder('utf-16le').decode(o.props()[7202]).startsWith('﷟HYPERLINK ');
  const space=[...readStore(result.bytes).spaces.values()].find(s=>[...s.objects.values()].some(hasLinkField));
  const native=[...space.objects.values()].find(hasLinkField).props();
  const raw=new TextDecoder('utf-16le').decode(native[7202]);
  assert.equal(raw,'﷟HYPERLINK "'+first+'"😀甲﷟HYPERLINK "'+second+'"乙丙丁戊己﷟HYPERLINK "'+first+'"庚\0');
  const offsets=new DataView(native[7698].buffer,native[7698].byteOffset,native[7698].byteLength);
  assert.equal(offsets.getUint32(4,true)-offsets.getUint32(0,true),2);
  assert.deepEqual(native[7699].map(id=>space.objects.get(id).props()[7702]===true),
    [true,false,false,true,false,false,false,false,false,true,false]);
});

test('OneNote marker tint trial preserves effective multiply strength at native marker opacity',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const fill={kind:'shape',closed:true,points:[[10,10],[60,10],[60,50],[10,50]],
    width:0,opacity:0,fill:'#112233',fillOpacity:.1};
  const model={pages:[sheet([100,100],null,[fill,{...fill,fillOpacity:.8}])]};
  const candidate=writeOneNoteSectionCandidate(model,{blank:standaloneSchema,paper:[null],
    experimentalFillInk:true,experimentalFillMarkerTint:true});
  const [tinted,normal]=candidate.report.fillConversions;
  assert.equal(tinted.opacity,.1);
  assert.equal(tinted.markerTint.opacity,128/255);
  assert.equal(normal.markerTint,undefined);
  const [mark,other]=importOneNote(candidate.bytes).pages[0].annotations;
  assert.equal(mark.color,tinted.markerTint.color);
  assert.equal(mark.opacity,128/255);
  assert.equal(mark.oneNoteMarkerTip.tip,0);
  assert.equal(other.color,fill.fill);
  assert.equal(other.opacity,.8);
  for(let i=1;i<7;i+=2){
    const strength=(color,alpha)=>(255-parseInt(color.slice(i,i+2),16))*alpha;
    assert.ok(Math.abs(strength(mark.color,mark.opacity)-strength(fill.fill,fill.fillOpacity))<=.26);
  }
});

test('editable fill rows do not join through an off-center hole between scanlines',async()=>{
  const {filledShapeInk}=await import('../src/shape-ink.js');
  const contour=points=>[...points.map((point,index)=>({code:index?'L':'M',points:[point]})),{code:'Z',points:[]}];
  const outer=contour([[0,0],[20,0],[20,14],[0,14]]);
  // A hole on the right where the first two scanlines formerly joined.
  const hole=contour([[18,1.5],[18,1.85],[19.8,1.85],[19.8,1.5]]);
  const ink=path=>filledShapeInk({path,fill:'#112233',fillOpacity:.2});
  assert.equal(ink(outer).length,1);
  const pieces=ink([...outer,...hole]);
  assert.equal(pieces.length,2);
  assert.equal(pieces[0].points.length,2);
  assert.equal(pieces.reduce((n,p)=>n+p.points.length,0),20);
});

test('FreeNotes resaves native curved geometry only when it matches the source path',async()=>{
  const curve=Array.from({length:65},(_,i)=>{const t=i/64;return [20+80*t,25+100*t*(1-t)];});
  const ellipse=(rx,ry,y)=>Array.from({length:129},(_,i)=>{
    const a=i*Math.PI/64,u=rx*Math.cos(a),v=ry*Math.sin(a);
    return [80+u*.8-v*.6,y+u*.6+v*.8];
  });
  const items=[curve,ellipse(23,11,125),ellipse(14,14,180).map((_,i)=>{
    const a=i*Math.PI/64;return [80+14*Math.cos(a),180+14*Math.sin(a)];
  })].map((points,i)=>({...stroke(points,points.map(()=>2),'#214365',1),freeNotesCurveType:[1002,2002,2003][i]}));
  const edited={...items[0],points:items[0].points.map(([x,y],i)=>[x+130,y+(i===16?4:0)])};
  const model={...documentModel('Curves',[sheet([320,480],null,[...items,edited])]),sourceFormat:'freenotes'};
  const out=await exportFreeNotes(model);
  assert.equal(out.nativeShapes,3);
  assert.equal(out.flattenedObjects,0);
  assert.deepEqual(out.objectEncoding.map(t=>t.targetObjects[0].kind),['shape','shape','shape','stroke']);
  const page=(await importFreeNotes(await unzip(out.bytes),'Curves')).pages[0];
  assert.deepEqual(page.annotations.map(a=>a.freeNotesCurveType),[1002,2002,2003,undefined]);
  for(const [i,item] of items.entries()) {
    assert.ok(Math.abs(item.width-page.annotations[i].width)<1e-7);
    assert.ok(item.points.every(([x,y],j)=>Math.hypot(x-page.annotations[i].points[j][0],y-page.annotations[i].points[j][1])<1e-7));
  }
});

test('FreeNotes curved highlights write separate native OneNote ink with round marker tips',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const line=stroke([[10,10],[20,20]],[2,2],'#113355',1);
  const points=Array.from({length:129},(_,i)=>[80+23*Math.cos(i*Math.PI/64),110+19*Math.sin(i*Math.PI/64)]);
  const marker={...stroke(points,points.map(()=>8),'#ffee00',128/255),sourceId:'ellipse',freeNotesCurveType:2002,
    freeNotesToolCode:2,sourceHighlighter:'freenotes',highlighter:true};
  const result=writeOneNoteSectionCandidate({pages:[sheet([320,480],null,[line,marker,line])]},
    {blank:standaloneSchema,paper:[null]});
  assert.deepEqual(result.report.curveEncoding,[{page:1,sourcePage:1,modelObject:2,sourceObjectId:'ellipse',
    sourceGeometry:'ellipse',method:'editable-ink',shapeHandlesPreserved:false,strokeCount:1,appVerification:'not-tested'}]);
  const page=importOneNote(result.bytes).pages[0];
  assert.equal(page.backgroundImages,undefined);
  assert.equal(page.annotations.length,3);
  const item=page.annotations[1];
  assert.equal(item.highlighter,true);
  assert.equal(item.blend,true);
  assert.equal(item.oneNoteMarkerTip.tip,0);
  assert.equal(item.opacity,marker.opacity);
  assert.equal(item.color,marker.color);
  assert.ok(Math.abs(item.width-12)<1e-5);
  assert.equal(item.points.length,points.length);
  const store=readStore(result.bytes);
  assert.equal([...store.spaces.values()].flatMap(s=>[...s.objects.values()]).filter(o=>o.type===0x60014).length,3);
});

test('OneNote generates shifted ruled paper separately from editable ink',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const item=stroke([[10,20],[40,20]],[1,1],'#123456',1);
  const standard={...sheet([240,300],null,[item]),paperTemplate:'onenote-ruled',paperSpacing:18,paperFirstLine:108};
  const shifted={...standard,paperFirstLine:125};
  const model={pages:[standard,shifted],pageOrder:[2,1]};
  const {bytes,report}=writeOneNoteSectionCandidate(model,{blank:standaloneSchema,paper:[null,null]});
  assert.deepEqual(report.paperEncoding,[
    {page:1,sourcePage:2,method:'background-image',omitted:[]},
    {page:2,sourcePage:1,method:'native-page-properties',omitted:[]},
  ]);
  const restored=importOneNote(bytes);
  assert.deepEqual(restored.pages.map(p=>p.paperTemplate),[undefined,'onenote-ruled']);
  assert.ok(restored.pages.every(p=>p.annotations.length===1 && p.annotations[0].kind==='stroke'));
  const [background]=restored.pages[0].backgroundImages;
  assert.ok(background.rect.every((v,i)=>Math.abs(v-[0,0,240,300][i])<2e-5));
  assert.equal(restored.pages[1].backgroundImages,undefined);
  const {inflateSync}=await import('node:zlib');
  const data=Buffer.from(background.bytes);
  const compressed=[];
  for(let at=8;at<data.length;){
    const length=data.readUInt32BE(at);
    if(data.toString('ascii',at+4,at+8)==='IDAT')compressed.push(data.subarray(at+8,at+8+length));
    at+=length+12;
  }
  const rows=inflateSync(Buffer.concat(compressed));
  const width=data.readUInt32BE(16),pitch=1+Math.ceil(width/4);
  assert.deepEqual([width,data.readUInt32BE(20)],[480,600]);
  assert.deepEqual([216,249,250,251,286].map(y=>rows[y*pitch+1]),[0,0,0x55,0,0x55]);
  const edited={...restored,pages:restored.pages.map((p,i)=>i===1?{...p,paperSpacing:24}:p)};
  assert.ok(analyzeOneNoteExport(edited).blockingUnsupported.some(message=>message.includes('修改页面属性')));
});

test('OneNote PDF paper is rendered once for repeated pages and leaves foreground independent',{skip:!standaloneSchema},async()=>{
  const {exportOneNoteSectionCandidate}=await import('../src/onenote-export.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {PDFDocument,degrees,rgb}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();
  const raw=pdf.addPage([240,360]);
  raw.setRotation(degrees(90));
  raw.setCropBox(20,40,180,280);
  raw.drawRectangle({x:30,y:50,width:20,height:30,color:rgb(1,0,0)});
  const item=stroke([[30,40],[80,40]],[3,3],'#ff8800',1);
  const model={pages:[sheet([360,240],{pdf,index:0},[item])],pageOrder:[1,1]};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABwAAAASCAAAAABtbOE4AAAADklEQVR4nGNgGAWjAAQAAgoAAcb156UAAAAASUVORK5CYII=','base64');
  let calls=0;
  const result=await exportOneNoteSectionCandidate(model,{blank:standaloneSchema,renderPaper:async (bytes,info)=>{
    calls++;
    assert.deepEqual(info,{size:[280,180],rect:[40,20,320,200],sourcePage:1});
    const prepared=await PDFDocument.load(bytes);
    assert.equal(prepared.getPageCount(),1);
    const [page]=prepared.getPages();
    assert.equal(page.getRotation().angle,90);
    assert.deepEqual(page.getCropBox(),{x:20,y:40,width:180,height:280});
    return png;
  }});
  assert.equal(calls,1);
  assert.deepEqual(result.report.paperEncoding.map(e=>e.method),['background-image','background-image']);
  for(const page of importOneNote(result.bytes).pages){
    assert.equal(page.backgroundImages.length,1);
    assert.deepEqual(page.backgroundImages[0].rect.map(Math.round),[40,20,320,200]);
    assert.deepEqual(page.annotations.map(a=>a.kind),['stroke']);
    assert.equal(page.annotations[0].color,item.color);
  }
  await assert.rejects(()=>exportOneNoteSectionCandidate(model,{blank:standaloneSchema,renderPaper:()=>png.subarray(0,20)}),
    /有效的 PNG 或 JPEG/);
  const corrupt=Buffer.from(png);
  corrupt[45]^=1;
  for(const image of [png.subarray(0,-12),corrupt])
    await assert.rejects(()=>exportOneNoteSectionCandidate(model,{blank:standaloneSchema,renderPaper:()=>image}),
      {objectIssue:{page:1,sourcePage:1,type:'OneNote PDF 底纸',reason:'渲染器未返回有效的 PNG 或 JPEG'}});
  const wrongAspect={...model,pages:[sheet([240,360],{pdf,index:0},[item])]};
  await assert.rejects(()=>exportOneNoteSectionCandidate(wrongAspect,{blank:standaloneSchema,renderPaper:()=>png}),/图像比例/);
  await assert.rejects(()=>exportOneNoteSectionCandidate(model,{blank:standaloneSchema}),
    {objectIssue:{page:1,sourcePage:1,type:'OneNote PDF 底纸',reason:'缺少本地 PDF 底纸渲染器'}});
});

test('OneNote writes rotated translucent pictures as separate PNG objects',{skip:!standaloneSchema},async()=>{
  const {exportOneNoteSectionCandidate}=await import('../src/onenote-export.js');
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABwAAAASCAAAAABtbOE4AAAADklEQVR4nGNgGAWjAAQAAgoAAcb156UAAAAASUVORK5CYII=','base64');
  const picture={kind:'image',bytes:png,rect:[50,40,68,68],rotation:90,opacity:.5,sourceId:'picture'};
  const publicInk=stroke([[20,30],[40,50]],[2,2],'#123456',1);
  const model={pages:[sheet([200,200],null,[publicInk,picture])],pageOrder:[1,1]};
  let calls=0;
  const written=await exportOneNoteSectionCandidate(model,{blank:standaloneSchema,renderPicture:(bytes,options)=>{
    calls++;
    assert.equal(bytes,png);
    assert.deepEqual([options.width,options.height,options.rotation,options.opacity],[18,28,90,.5]);
    assert.deepEqual(options.size.map(Math.round),[28,18]);
    return png;
  }});
  assert.equal(calls,1);
  assert.deepEqual(written.report.pictureEncoding.map(r=>[r.page,r.object,r.rotationBaked,r.opacityBaked]),[[1,2,true,true],[2,2,true,true]]);
  for(const page of importOneNote(written.bytes).pages){
    assert.deepEqual(page.annotations.map(a=>a.kind),['stroke','image']);
    assert.deepEqual(page.annotations[1].rect.map(Math.round),[45,45,73,63]);
    assert.equal(page.backgroundImages,undefined);
  }
  assert.equal(picture.rotation,90);
  assert.throws(()=>writeOneNoteSectionCandidate(model,{blank:standaloneSchema,paper:[null]}),/image transform requires rendering/);
});

test('OneNote reports unsupported text appearance without flattening the text',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const plain={kind:'text',text:'Editable',rect:[20,20,120,45],fontSize:14};
  const rotated={...plain,text:'Rotated',sourceId:'rotated',rect:[50,70,150,100],rotation:20,
    backgroundColor:'#ffeeaa',backgroundOpacity:.7,align:'right',lineHeight:17,letterSpacing:1,
    runs:[{start:0,end:3,opacity:.5,bold:true}]};
  const model={pages:[sheet([200,200],null,[plain,rotated])],pageOrder:[1,1]};
  const result=writeOneNoteSectionCandidate(model,{blank:standaloneSchema,paper:[null]});
  assert.deepEqual(result.report.textEncoding.map(x=>[x.page,x.modelObject,x.sourceObjectId,x.method,x.unsupported]),
    [1,2].map(page=>[page,2,'rotated','editable-text',['rotation','opacity','box-background','line-height','letter-spacing']]));
  for(const page of importOneNote(result.bytes).pages){
    assert.deepEqual(page.annotations.map(a=>[a.kind,a.text]),[['text','Editable'],['text','Rotated']]);
    assert.equal(page.annotations[1].align,'right');
    assert.equal(page.annotations[1].runs[0].bold,true);
    assert.equal(page.backgroundImages,undefined);
  }
});

test('OneNote reads native text alignment and leaves unknown values unmapped',async()=>{
  const {oneNoteText}=await import('../src/onenote.js');
  for(const [value,align] of [[0,'left'],[1,'center'],[2,'right'],[9,undefined]])
    assert.equal(oneNoteText('Text',{[0x3477]:value},new Map()).align,align);
});

test('OneNote preserves native minimum line spacing without shrinking larger text',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote,textHeight}=await import('../src/onenote.js');
  const item={kind:'text',text:'A\nB',fontSize:14,rect:[20,20,140,92],oneNoteMinimumLineHeight:36};
  const out=writeOneNoteSectionCandidate({pages:[sheet([200,200],null,[item])]}, {blank:standaloneSchema,paper:[null]});
  const [actual]=importOneNote(out.bytes).pages[0].annotations;
  assert.equal(actual.text,item.text);
  assert.equal(actual.lineHeight,36);
  assert.equal(actual.oneNoteMinimumLineHeight,36);
  assert.equal(textHeight(actual,120),72);
  assert.equal(textHeight({...actual,fontSize:40},120),108);
});

test('OneNote renders an embedded PDF into a separate foreground picture',{skip:!standaloneSchema},async()=>{
  const {exportOneNoteSectionCandidate}=await import('../src/onenote-export.js');
  const {importOneNote}=await import('../src/onenote.js');
  const {PDFDocument}=await import('../src/vendor/pdf-lib.mjs');
  const pdf=await PDFDocument.create();pdf.addPage([28,18]);
  const image={kind:'image',bytes:await pdf.save(),rect:[20,30,48,48],sourceId:'pdf-image'};
  const model={pages:[sheet([160,160],null,[image])]};
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABwAAAASCAAAAABtbOE4AAAADklEQVR4nGNgGAWjAAQAAgoAAcb156UAAAAASUVORK5CYII=','base64');
  const out=await exportOneNoteSectionCandidate(model,{blank:standaloneSchema,renderPaper:(bytes,info)=>{
    assert.equal(bytes,image.bytes);
    assert.deepEqual(info,{size:[28,18],sourcePage:1,object:1});
    return png;
  }});
  const [page]=importOneNote(out.bytes).pages;
  assert.deepEqual(page.annotations.map(o=>o.kind),['image']);
  assert.deepEqual(page.annotations[0].rect.map(Math.round),image.rect);
  assert.equal(page.backgroundImages,undefined);
  assert.equal(out.report.pictureEncoding[0].method,'rasterized-pdf-image');
  await assert.rejects(()=>exportOneNoteSectionCandidate(model,{blank:standaloneSchema}),/缺少本地 PDF 图片渲染器/);
});

test('OneNote retains straight-edged sampled polygons with isolated fill and rejects bent edges',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const vertices=[[30,30],[110,30],[130,90],[50,90]];
  const points=vertices.flatMap(([x,y],i)=>Array.from({length:12},(_,n)=>{
    const [a,b]=vertices[(i+1)%vertices.length];return [x+(a-x)*n/12,y+(b-y)*n/12];
  }));
  const shape={kind:'shape',closed:true,points,width:1,opacity:1,color:'#102030',fill:'#778899',fillOpacity:.2};
  const bent={...shape,fillOpacity:0,points:points.map(([x,y],i)=>[x+140,y+(i===5?2:0)])};
  const out=writeOneNoteSectionCandidate({pages:[sheet([320,200],null,[shape,bent])]},
    {blank:standaloneSchema,paper:[null],experimentalShapes:true,experimentalFillInk:true});
  assert.equal(out.report.nativePolygons,1);
  assert.equal(out.report.filledShapesAsInk,1);
  assert.equal(out.report.outlinedShapes,1);
  const items=importOneNote(out.bytes).pages[0].annotations;
  const index=items.findIndex(o=>o.kind==='shape');
  assert.ok(index>0);
  assert.deepEqual(items[index].points.map(p=>p.map(Math.round)),vertices);
  assert.ok(items.slice(0,index).every(o=>o.kind==='stroke'&&o.color===shape.fill));
  assert.equal(items.at(-1).kind,'stroke');
});

test('OneNote does not straighten an arc whose dense samples look locally collinear',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const points=Array.from({length:1001},(_,i)=>{const t=i/1000;return [20+100*t,20+2*t*(1-t)];});
  points.push([120,90],[20,90]);
  const shape={kind:'shape',closed:true,points,width:1,opacity:1,color:'#112233'};
  const output=writeOneNoteSectionCandidate({pages:[sheet([200,200],null,[shape])]},
    {blank:standaloneSchema,paper:[null],experimentalShapes:true});
  assert.equal(output.report.nativeRectangles+output.report.nativePolygons,0);
  const [ink]=importOneNote(output.bytes).pages[0].annotations;
  assert.equal(ink.kind,'stroke');
  assert.ok(Math.abs(ink.points[500][1]-20.5)<.02);
});

test('OneNote assigns a thin polygon to its nearest distinct controls',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const points=[[20,20],[60,20],[60,20.11],[20,20.11]];
  const shape={kind:'shape',points,closed:true,width:.2,color:'#102030',opacity:1};
  const {bytes}=writeOneNoteSectionCandidate({pages:[sheet([200,200],null,[shape])]},
    {blank:standaloneSchema,paper:[null],experimentalShapes:true});
  const [actual]=importOneNote(bytes).pages[0].annotations;
  assert.equal(actual.kind,'shape');
  assert.ok(actual.points.every(([x,y],i)=>Math.hypot(x-points[i][0],y-points[i][1])<.001));
});

test('OneNote exports outlines when shape vertices merge on the ink grid',{skip:!standaloneSchema},async()=>{
  const {writeOneNoteSectionCandidate}=await import('../src/onenote-section.js');
  const {importOneNote}=await import('../src/onenote.js');
  const shapes=[
    [[20,20],[60,20],[60,20.001],[20,20.001]],
    [[20,40],[60,40],[60,40.001]],
  ].map(points=>({kind:'shape',points,closed:true,width:.2,color:'#102030',opacity:1}));
  const {bytes,report}=writeOneNoteSectionCandidate({pages:[sheet([200,200],null,shapes)]},
    {blank:standaloneSchema,paper:[null],experimentalShapes:true});
  assert.equal(report.nativeRectangles,0);
  assert.equal(report.nativePolygons,0);
  assert.equal(report.outlinedShapes,2);
  const items=importOneNote(bytes).pages[0].annotations;
  assert.deepEqual(items.map(item=>item.kind),['stroke','stroke']);
  assert.deepEqual(items.map(item=>item.points.length),[5,4]);
});

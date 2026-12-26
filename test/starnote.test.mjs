import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {zipStore} from '../src/archive.js';
import {identifyNoteArchive} from '../src/note-kind.js';
import {sourceKind,targets} from '../src/formats.js';
test('StarNote is input-only and ambiguous .note suffix is classified by contents',async()=>{
 assert.equal(sourceKind('anything.note'),null); assert.equal(sourceKind('example.starnote'),'starnote');
 assert.equal(targets('starnote').includes('starnote'),false);
 const star=zipStore([['extraInfo',new TextEncoder().encode('{"version":2}')],['sample.note',new Uint8Array()]]);
 assert.equal(await identifyNoteArchive(star),'starnote');
 assert.equal(await identifyNoteArchive(zipStore([['Document/Session.plist',new Uint8Array([1])]])),'note');
 await assert.rejects(identifyNoteArchive(zipStore([['other.txt',new Uint8Array([1])]])));
});
test('private StarNote sample can be identified when present',async()=>{
 try { const bytes=new Uint8Array(await readFile(new URL('../../参考笔记/starnote原生文件导出.note',import.meta.url))); assert.equal(await identifyNoteArchive(bytes),'starnote'); }
 catch(error) { if(error.code==='ENOENT') return; throw error; }
});

import {field} from '../src/wire.js';
import {concat,jsonBytes,unzip} from '../src/archive.js';
import {importStarNote} from '../src/starnote.js';
import {exportFreeNotes} from '../src/freenotes.js';
import {exportGoodNotes} from '../src/goodnotes.js';
import {exportNotability} from '../src/notability.js';
import {drawFeatures} from '../src/starnote-geometry.js';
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
  const a=m.pages[0].annotations;
  assert.deepEqual(a.map(i=>i.sourceId),['plate','caption','geometry','geometry']);
  assert.deepEqual(a[2].points[0],[12,24].map(n=>n*(72/254)));
  for(const exporter of [exportGoodNotes,exportFreeNotes,exportNotability]) {
    const out=await exporter(m,{editableText:true});
    assert.deepEqual([out.nativeImages,out.nativeText,out.nativeStrokes],[1,1,2]);
  }
});

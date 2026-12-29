import assert from 'node:assert/strict';
import test from 'node:test';
import {unzip} from '../src/archive.js';
import {documentModel, sheet, stroke} from '../src/model.js';
import {exportNotability, importNotability} from '../src/notability.js';
import {readPlist, UID, writePlist} from '../src/plist.js';

function session(files) {
  const key=[...files.keys()].find(path=>path.endsWith('/Session.plist'));
  const archive=readPlist(files.get(key));
  const hash=archive.$objects.find(object=>object?.curvesstyles);
  const resolve=value=>value instanceof UID ? archive.$objects[value.index] : value;
  return {key,archive,hash,resolve};
}

test('Notability retains native review tape style, pattern index and control points on default export', async()=>{
  const pen=stroke([[12,18],[44,18]],[2,2],'#211184',1);
  const tape={...stroke([[20,60],[80,60]],[8,8],'#90dedd',1),tapePattern:'TAPE_FILL_STYLE_BIAS'};
  const original=documentModel('Review tape',[sheet([610,800],null,[pen,tape])]);
  const files=await unzip((await exportNotability(original,{nativeTape:true})).bytes);
  const source=session(files);
  assert.deepEqual([...source.resolve(source.hash.curvesstyles)],[3,6]);
  const sourcePoints=source.resolve(source.hash.curvespoints);
  // Match the native fixture's four-point curve structure. The collinear
  // handles need not be placed at one-third and two-thirds of the path.
  new DataView(sourcePoints.buffer,sourcePoints.byteOffset,sourcePoints.byteLength).setFloat32(5*8,9,true);
  files.set(source.key,writePlist(source.archive));

  const model=await importNotability(files,original.name);
  model.sourceFormat='note';
  const output=await exportNotability(model);
  assert.equal(output.nativeTapes,1);
  assert.deepEqual(output.brushChanges,[]);
  assert.equal(output.objectEncoding[1].targetObjects[0].kind,'tape');
  assert.equal(output.objectEncoding[1].targetObjects[0].nativeCurveReused,true);
  const exported=await unzip(output.bytes);
  const target=session(exported);
  assert.deepEqual([...target.resolve(target.hash.curvesstyles)],[3,6]);
  assert.deepEqual({...readPlist(target.resolve(target.hash.reviewPattern)).reviewPattern},{1:1});
  assert.deepEqual(target.resolve(target.hash.curvespoints).subarray(4*8),sourcePoints.subarray(4*8));

  const reopened=await importNotability(exported,original.name);
  assert.equal(reopened.pages[0].annotations.length,2);
  const [,actual]=reopened.pages[0].annotations;
  assert.equal(actual.reviewPattern,1);
  assert.deepEqual(actual.points,model.pages[0].annotations[1].points);
  assert.equal(actual.width,tape.width);
  assert.equal(actual.color,tape.color);
});

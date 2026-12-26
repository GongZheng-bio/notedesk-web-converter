// Run locally with node scripts/audit-marginnote.mjs <file.marginpkg> [saved.freenotes saved.goodnotes saved.note].
// Report only counts, never note text, image data or source identifiers.
import {readFile} from 'node:fs/promises';
import {unzip} from '../src/archive.js';
import {importMarginNote} from '../src/marginnote.js';
import {convert} from '../src/converter.js';
import {importFreeNotes} from '../src/freenotes.js';
import {importGoodNotes} from '../src/goodnotes.js';
import {importNotability} from '../src/notability.js';

const file=new File([await readFile(process.argv[2])],'audit.marginpkg');
const model=await importMarginNote(await unzip(file),'audit',{editable:true});
const near=(a,b)=>a?.length===b?.length&&a.every((v,i)=>Math.abs(v-b[i])<=0.1);
const inside=([x,y,r,b],[l,t,u,v])=>x>=l&&y>=t&&r<=u&&b<=v;
const overlaps=([x,y,r,b],[l,t,u,v])=>x<u&&y<v&&r>l&&b>t;
for(const [index,page] of model.pages.entries()) {
  if(!page.cards) continue;
  const cards=page.cards;
  const collisions=cards.filter(({rect},i)=>cards.slice(i+1).some(c=>overlaps(rect,c.rect))).length;
  const outside=page.annotations.filter(a=>a.rect&&!cards.some(c=>inside(a.rect,c.rect))).length;
  console.log({page:index+1,cards:cards.length,anchors:cards.filter(c=>c.anchor).length,
    edges:page.mindLinks.length,collisions,outside});
  if(collisions||outside) process.exitCode=1;
}
const saved=process.argv.slice(3);
for(const [target,read] of Object.entries({freenotes:importFreeNotes,goodnotes:importGoodNotes,note:importNotability})) {
  const path=saved.find(p=>p.toLowerCase().endsWith('.'+target));
  if(saved.length&&!path) throw Error('Missing file for '+target);
  const bytes=path?await readFile(path):(await convert(file,target)).bytes;
  const {pages}=await read(await unzip(bytes),'audit');
  const stats={target,pages:pages.length,text:0,textRectChanges:0,originChanges:0,maxOriginDelta:0,mapRectChanges:0,fontSizeChanges:0,image:0,stroke:0,resampled:0,widthChanges:0,colorChanges:0,opacityChanges:0,unmatched:0,extra:0};
  for(const [i,p] of model.pages.entries()) {
    const actual=[...(pages[i]?.annotations??[])];
    for(const item of p.annotations) {
      const exact=item.kind==='text'?actual.findIndex(a=>a.kind==='text'&&a.text===item.text&&near(a.rect,item.rect)):-1;
      const at=exact>=0?exact:actual.findIndex(a=>{
        if(a.kind!==item.kind) return false;
        if(a.kind==='text') return a.text===item.text;
        if(a.kind==='image') return near(a.rect,item.rect)&&Buffer.from(a.bytes).equals(item.bytes);
        if(a.kind!=='stroke'||!near(a.points[0],item.points[0])) return false;
        let j=0;
        for(const point of a.points) if(near(point,item.points[j])&&++j===item.points.length) return true;
        return false;
      });
      if(at<0) {stats.unmatched++;continue;}
      const [match]=actual.splice(at,1);
      stats[item.kind]++;
      if(item.kind==='text') {
        if(!near(item.rect,match.rect)) {
          stats.textRectChanges++;
          stats.maxOriginDelta=Math.max(stats.maxOriginDelta,...item.rect.slice(0,2).map((v,k)=>Math.abs(v-match.rect[k])));
          if(i===model.sourcePages) stats.mapRectChanges++;
          if(!near(item.rect.slice(0,2),match.rect.slice(0,2))) stats.originChanges++;
        }
        if(Math.abs(item.fontSize-match.fontSize)>0.1) stats.fontSizeChanges++;
      }
      if(item.kind==='stroke') {
        if(item.points.length!==match.points.length) stats.resampled++;
        if(Math.abs(item.width-match.width)>0.01) stats.widthChanges++;
        if(item.color.toLowerCase()!==match.color.toLowerCase()) stats.colorChanges++;
        if(Math.abs(item.opacity-match.opacity)>0.01) stats.opacityChanges++;
      }
    }
    stats.extra+=actual.length;
  }
  stats.maxOriginDelta=Number(stats.maxOriginDelta.toFixed(4));
  console.log(stats);
  if(stats.originChanges||stats.extra||stats.unmatched||pages.length!==model.pages.length) process.exitCode=1;
}

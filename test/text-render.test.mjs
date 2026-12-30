import test from 'node:test';
import assert from 'node:assert/strict';
import {canvasTextFont,drawRichText} from '../src/text-render.js';
import {readRtf,writeRtf} from '../src/objects.js';

function context() {
  return {
    font:'',globalAlpha:1,fillStyle:'',drawn:[],rectangles:[],
    measureText(text) {
      const size=Number(this.font.match(/([\d.]+)px/)[1]);
      return {width:Array.from(text).length*size*.5,fontBoundingBoxAscent:size*.8,fontBoundingBoxDescent:size*.2};
    },
    fillText(text,x,y) {this.drawn.push({text,x,y,font:this.font,color:this.fillStyle,alpha:this.globalAlpha});},
    fillRect(x,y,w,h) {this.rectangles.push({x,y,w,h,color:this.fillStyle});},
  };
}
const base={kind:'text',text:'甲😀乙丙',fontSize:20,fontKey:'Example Font',color:'#000000',opacity:1};

test('RTF and PDF text layout retain distinct character highlights and explicit resets',()=>{
  const item={...base,highlightColor:'#ffff00',runs:[
    {start:1,end:2,highlightColor:null},{start:2,end:3,highlightColor:'#00ff00'},
  ]};
  const roundtrip=readRtf(new TextEncoder().encode(writeRtf(item)));
  assert.equal(roundtrip.text,item.text);
  assert.equal(roundtrip.highlightColor,item.highlightColor);
  assert.deepEqual(roundtrip.runs.map(({start,end,highlightColor})=>({start,end,highlightColor})),item.runs);
  const ctx=context();
  drawRichText(ctx,roundtrip,300,100);
  assert.deepEqual(ctx.rectangles.map(({x,w,color})=>[x,w,color]),[
    [0,10,'#ffff00'],[20,10,'#00ff00'],[30,10,'#ffff00'],
  ]);
});

test('PingFang archive faces are tried before generic fonts in PDF text',()=>{
  assert.match(canvasTextFont({fontKey:'PingFangSC-Regular'},20),/^20px "PingFang SC", Arial/);
  assert.match(canvasTextFont({fontKey:'PingFangSC-Semibold'},20),/^600 20px "PingFang SC", Arial/);
  assert.match(canvasTextFont({fontKey:'PingFangHK-Semibold',bold:true},20),/^600 20px "PingFang HK", Arial/);
  assert.match(canvasTextFont({fontKey:'PingFangHK-Light',italic:true},20),/^italic 300 20px "PingFang HK", Arial/);
  const ctx=context();
  drawRichText(ctx,{...base,fontKey:'PingFangTC-Regular',runs:[{start:0,end:1,bold:true}]},300,100);
  assert.match(ctx.drawn[0].font,/^bold 20px "PingFang TC", Arial/);
});

test('rich text keeps font names and applies absolute alpha exactly once',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,opacity:.25,fontKey:'中文字体-Test',runs:[
    {start:1,end:2,opacity:.8},{start:2,end:3,opacity:0},
  ]},300,100);
  assert.match(ctx.drawn[0].font,/"中文字体-Test"/);
  assert.deepEqual(ctx.drawn.map(x=>x.alpha),[.25,.8,0,.25]);
  const transparent=context();
  drawRichText(transparent,{...base,opacity:0,runs:[{start:1,end:2,opacity:.6}]},300,100);
  assert.deepEqual(transparent.drawn.map(x=>x.alpha),[0,.6,0]);
});

test('rich text preserves Unicode runs, color, font, size and decorations',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,runs:[{start:1,end:2,fontSize:30,color:'#ff0000',bold:true,underline:true},
    {start:2,end:3,fontKey:'Other Font',italic:true,strikethrough:true,opacity:.4}]},300,100);
  assert.deepEqual(ctx.drawn.map(x=>x.text),['甲','😀','乙','丙']);
  assert.equal(ctx.drawn[1].color,'#ff0000');
  assert.match(ctx.drawn[1].font,/bold 30px/);
  assert.match(ctx.drawn[2].font,/italic 20px "Other Font"/);
  assert.equal(ctx.drawn[2].alpha,.4);
  assert.equal(ctx.drawn[3].color,'#000000');
  assert.equal(ctx.drawn[3].alpha,1);
  assert.equal(ctx.rectangles.length,2);
  assert.ok(ctx.drawn.every(x=>x.y===ctx.drawn[0].y));
});

test('rich text wraps, retains explicit line breaks and fits within the box',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,text:'ABCD\r\nEF\rGH',align:'right',runs:[{start:0,end:1,bold:true}]},20,100);
  assert.equal(ctx.drawn.map(x=>x.text).join(''),'ABCDEFGH');
  assert.ok(new Set(ctx.drawn.map(x=>x.y)).size>=4);
  assert.ok(ctx.drawn.every(x=>x.x>=0 && x.y<=100));
  const small=context();drawRichText(small,{...base,text:'A\nB\nC',runs:[]},20,12);
  assert.equal(small.drawn.length,3);
  assert.ok(small.drawn.every(x=>x.y<=12));
});

test('PDF text layout honors explicit line height and applies text opacity once',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,text:'甲\n乙',lineHeight:38,opacity:.5},120,100);
  assert.equal(ctx.drawn[1].y-ctx.drawn[0].y,38);
  assert.deepEqual(ctx.drawn.map(glyph=>glyph.alpha),[.5,.5]);
});

test('RTF retains supplementary Unicode and explicit style resets',()=>{
  const item={...base,bold:true,underline:true,
    runs:[{start:1,end:3,fontKey:'第二字体',fontSize:28,color:'#123456',bold:false,underline:false,italic:true}]};
  const rtf=readRtf(new TextEncoder().encode(writeRtf(item)));
  assert.equal(rtf.text,item.text);
  assert.equal(rtf.runs[0].start,1);assert.equal(rtf.runs[0].end,3);
  assert.equal(rtf.runs[0].bold,false);assert.equal(rtf.runs[0].underline,false);
  assert.equal(rtf.runs[0].fontKey,'第二字体');
});

test('PDF layout resolves common Apple font names and embedded face traits',()=>{
  for (const [fontKey,prefix] of [
    ['HelveticaNeue-Medium','500 18px "Helvetica Neue"'],
    ['Helvetica-BoldOblique','italic bold 18px "Helvetica"'],
    ['Arial-BoldItalicMT','italic bold 18px "Arial"'],
    ['TimesNewRomanPSMT','18px "Times New Roman"'],
    ['CourierNewPS-ItalicMT','italic 18px "Courier New"'],
    ['STSongti-SC-Black','900 18px "Songti SC"'],
    ['STSongti-TC-Light','300 18px "Songti TC"'],
    ['STKaitiSC-Bold','bold 18px "Kaiti SC"'],
    ['STHeitiTC-Light','18px "Heiti TC"'],
    ['STHeitiSC-Medium','bold 18px "Heiti SC"'],
    ['HiraginoSansGB-W6','bold 18px "Hiragino Sans GB"'],
    ['HiraginoSansGB-W3','18px "Hiragino Sans GB"'],
    ['PingFangSC-Ultralight','100 18px "PingFang SC"'],
    ['AppleColorEmoji','18px "Apple Color Emoji"'],
    ['ELEYANG-Spring-Regular','18px "ELEYANG-Spring-Regular"'],
  ]) assert.ok(canvasTextFont({fontKey},18).startsWith(prefix),fontKey);
});

test('equivalent adjacent styles keep shaping pairs together and fit narrow glyphs',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,text:'AV',runs:[
    {start:0,end:1,fontSize:16},{start:1,end:2,fontSize:16},
  ]},32,30);
  assert.deepEqual(ctx.drawn.map(item=>item.text),['AV']);
  const narrow=context();
  drawRichText(narrow,{...base,text:'甲',align:'center'},4,30);
  assert.ok(narrow.drawn[0].x>=0);
  assert.ok(narrow.measureText('甲').width<=4);
});

test('PDF text wraps joined emoji and combining marks as whole graphemes',()=>{
  const ctx=context();
  drawRichText(ctx,{...base,text:'甲👩‍🔬é乙',runs:[{start:1,end:4,color:'#123456'}]},32,120);
  assert.deepEqual(ctx.drawn.map(({text})=>text),['甲','👩‍🔬','é乙']);
  assert.equal(ctx.drawn[1].color,'#123456');
  assert.ok(ctx.drawn[0].y<ctx.drawn[1].y && ctx.drawn[1].y<ctx.drawn[2].y);
});

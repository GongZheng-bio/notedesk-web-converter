// Rich-text ranges use Unicode code points in the shared document model.
const flags = ['bold','italic','underline','strikethrough','fontKey','fontSize','color','opacity','highlightColor'];
export function hasCharacterHighlight(item) {
  return item.kind==='text' && Boolean(item.highlightColor || item.runs?.some(run=>run.highlightColor));
}
const pingFangWeights = {Ultralight:100,Thin:200,Light:300,Regular:400,Medium:500,Semibold:600};
export function canvasTextFont(style,size) {
  const face=String(style.fontKey??'').replace(/[^\p{L}\p{N} _-]/gu,'');
  // Apple archives use PostScript names, while CSS resolves font families.
  const pingFang=/^PingFang(SC|TC|HK)-(Ultralight|Thin|Light|Regular|Medium|Semibold)$/.exec(face);
  const named=/^(HelveticaNeue|Helvetica|Arial|TimesNewRomanPS|CourierNewPS|Georgia|Menlo|AvenirNext)(?:-(Regular|Medium|Bold|Italic|Oblique|BoldItalic|BoldOblique))?(?:MT)?$/.exec(face);
  const family=pingFang ? 'PingFang '+pingFang[1] : named ? ({
    HelveticaNeue:'Helvetica Neue',TimesNewRomanPS:'Times New Roman',CourierNewPS:'Courier New',
    AvenirNext:'Avenir Next',
  }[named[1]]??named[1]) : face==='AppleColorEmoji' ? 'Apple Color Emoji' : face;
  const namedWeight=named?.[2]??'';
  // Goodnotes records its bold PingFang text with both the Semibold face
  // and an RTF bold flag. The named face already supplies that weight.
  const weight=(style.bold || namedWeight.startsWith('Bold')) && pingFang?.[2]!=='Semibold' ? 'bold ' :
    pingFang && pingFang[2]!=='Regular' ? pingFangWeights[pingFang[2]]+' ' :
    namedWeight==='Medium' ? '500 ' : '';
  const italic=style.italic || /Italic|Oblique/.test(namedWeight);
  return (italic?'italic ':'')+weight+size+'px '+
    (family?JSON.stringify(family)+', ':'')+'Arial, "PingFang SC", "Hiragino Sans GB", "Heiti TC", "Apple Color Emoji", sans-serif';
}

function layoutRichText(ctx,item,width,height) {
  const baseSize=Math.min(10000,Math.max(1,item.fontSize||16));
  const characters=Array.from(item.text), runs=item.runs??[];
  const styles=[item], styled=[];
  let runIndex=0, activeRun, activeStyle=0;
  for(let i=0;i<characters.length;i++) {
    while(runIndex<runs.length && runs[runIndex].end<=i) runIndex++;
    const run=runs[runIndex], active=run && run.start<=i && i<run.end ? run : null;
    if(active!==activeRun) {
      activeRun=active;
      if(active) {
        const style={...item};
        for(const key of flags) if(active[key]!==undefined) style[key]=active[key];
        // Keep shaping pairs together when adjacent ranges paint identically.
        const previous=styles[activeStyle];
        if (!flags.every(key=>previous[key]===style[key])) {
          styles.push(style);activeStyle=styles.length-1;
        }
      } else activeStyle=0;
    }
    const ch=characters[i];
    if(ch==='\r' && characters[i+1]==='\n') continue;
    styled.push({ch:ch==='\r'?'\n':ch,style:activeStyle});
  }
  function layout(ratio) {
    const metrics=styles.map(style=>{
      const size=Math.min(10000,Math.max(1,style.fontSize||baseSize))*ratio;
      ctx.font=canvasTextFont(style,size);
      const m=ctx.measureText('Mg');
      return {font:ctx.font,size,ascent:m.fontBoundingBoxAscent||size*.82,
        descent:m.fontBoundingBoxDescent||size*.18};
    });
    const lines=[];
    let line;
    function newLine(style=0) {
      const m=metrics[style];
      line={glyphs:[],width:0,ascent:m.ascent,descent:m.descent,size:m.size};
      lines.push(line);
    }
    newLine();
    for(const glyph of styled) {
      const m=metrics[glyph.style];
      if(glyph.ch==='\n') {newLine(glyph.style);continue;}
      ctx.font=m.font;
      let segment=line.glyphs.at(-1);
      const extend=segment?.style===glyph.style && segment.ch.length<256;
      let content=extend ? segment.ch+glyph.ch : glyph.ch;
      let advance=ctx.measureText(content).width-(extend ? segment.advance : 0);
      if(line.glyphs.length && line.width+advance>width) {
        newLine(glyph.style);segment=null;content=glyph.ch;
        advance=ctx.measureText(content).width;
      }
      if(segment && extend) {segment.ch=content;segment.advance+=advance;}
      else line.glyphs.push({...glyph,advance});
      line.width+=advance;
      line.ascent=Math.max(line.ascent,m.ascent);line.descent=Math.max(line.descent,m.descent);
      line.size=Math.max(line.size,m.size);
    }
    const fixedPitch=Number.isFinite(item.lineHeight) && item.lineHeight>0 ? item.lineHeight*ratio : null;
    for(const line of lines) {
      const naturalHeight=Math.max(line.size*1.18,line.ascent+line.descent);
      line.height=fixedPitch ?? naturalHeight;
    }
    return {lines,metrics,height:lines.reduce((sum,line)=>sum+line.height,0),
      width:lines.reduce((max,line)=>Math.max(max,line.width),0)};
  }
  let ratio=Math.min(1,height/baseSize), result=layout(ratio);
  for(let attempt=0;attempt<20 && (result.height>height || result.width>width);attempt++) {
    // Even an isolated glyph may exceed the width of a narrow text box.
    ratio*=Math.max(.5,Math.min(.95,height/result.height,width/result.width));result=layout(ratio);
  }
  return {...result,styles};
}

export function richTextLineBreaksChange(ctx,before,after,width,height,encodedWidth,encodedHeight) {
  const lines=(item,w,h)=>layoutRichText(ctx,item,w,h).lines.map(line=>line.glyphs.map(glyph=>glyph.ch).join(''));
  const source=lines(before,width,height), encoded=lines(after,encodedWidth,encodedHeight);
  return source.length!==encoded.length || source.some((line,index)=>line!==encoded[index]);
}

export function drawRichText(ctx,item,width,height) {
  const {lines,metrics,styles}=layoutRichText(ctx,item,width,height);
  ctx.textBaseline='alphabetic';ctx.textAlign='left';
  let y=0;
  for(const line of lines) {
    let x=item.align==='center'?(width-line.width)/2:item.align==='right'?width-line.width:0;
    const baseline=y+(line.height-line.ascent-line.descent)/2+line.ascent;
    for(const glyph of line.glyphs) {
      const style=styles[glyph.style], m=metrics[glyph.style];
      if (style.highlightColor) {
        ctx.globalAlpha=1;
        ctx.fillStyle=style.highlightColor;
        ctx.fillRect(x,baseline-m.ascent,glyph.advance,m.ascent+m.descent);
      }
      ctx.font=m.font;ctx.fillStyle=style.color??'#000000';
      // Runs store absolute alpha, just like the base text color.
      ctx.globalAlpha=Math.max(0,Math.min(1,style.opacity??1));
      ctx.fillText(glyph.ch,x,baseline);
      if(style.underline) ctx.fillRect(x,baseline+m.size*.07,glyph.advance,m.size*.055);
      if(style.strikethrough) ctx.fillRect(x,baseline-m.size*.3,glyph.advance,m.size*.055);
      x+=glyph.advance;
    }
    y+=line.height;
  }
  ctx.globalAlpha=1;
}

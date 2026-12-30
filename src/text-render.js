// Rich-text ranges use Unicode code points in the shared document model.
const flags = ['bold','italic','underline','strikethrough','fontKey','fontSize','color','opacity','highlightColor'];
export function hasCharacterHighlight(item) {
  return item.kind==='text' && Boolean(item.highlightColor || item.runs?.some(run=>run.highlightColor));
}
const appleWeights={Ultralight:100,Thin:200,Light:300,Regular:400,Medium:500,Semibold:600,Bold:700,Black:900};
const fontFamilies={HelveticaNeue:'Helvetica Neue',TimesNewRomanPS:'Times New Roman',CourierNewPS:'Courier New',
  AvenirNext:'Avenir Next',AppleColorEmoji:'Apple Color Emoji'};

// PostScript names in note archives can differ from the CSS family and weight.
function canvasFace(face) {
  const chinese=/^(PingFang|STSongti|STKaiti|STHeiti)-?(SC|TC|HK)-(Ultralight|Thin|Light|Regular|Medium|Semibold|Bold|Black)$/.exec(face);
  if (chinese) {
    const [,name,region,variant]=chinese;
    // Heiti SC/TC Light and Medium are the regular and bold faces on macOS.
    const weight=name==='STHeiti' ? (variant==='Medium'?700:400) : appleWeights[variant];
    return {family:name.replace(/^ST/,'')+' '+region,weight};
  }
  if (face==='HiraginoSansGB-W3' || face==='HiraginoSansGB-W6') {
    return {family:'Hiragino Sans GB',weight:face.endsWith('W6')?700:400};
  }
  const named=/^(HelveticaNeue|Helvetica|Arial|TimesNewRomanPS|CourierNewPS|Georgia|Menlo|AvenirNext)(?:-(Regular|Medium|Bold|Italic|Oblique|BoldItalic|BoldOblique))?(?:MT)?$/.exec(face);
  const family=named?.[1]??face;
  const variant=named?.[2]??'';
  return {family:Object.hasOwn(fontFamilies,family)?fontFamilies[family]:family,
    weight:variant.startsWith('Bold')?700:appleWeights[variant]??400,italic:/Italic|Oblique/.test(variant)};
}

export function canvasTextFont(style,size) {
  const face=String(style.fontKey??'').replace(/[^\p{L}\p{N} _-]/gu,'');
  const {family,weight,italic}=canvasFace(face);
  // Semibold PingFang already includes the bold trait from the archived RTF.
  const effectiveWeight=style.bold && weight<600 ? 700 : weight;
  const prefix=effectiveWeight===700 ? 'bold ' : effectiveWeight===400 ? '' : effectiveWeight+' ';
  return (style.italic || italic?'italic ':'')+prefix+size+'px '+
    (family?JSON.stringify(family)+', ':'')+'Arial, "PingFang SC", "Hiragino Sans GB", "Heiti TC", "Apple Color Emoji", sans-serif';
}

const graphemeSegmenter=typeof Intl.Segmenter==='function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;

function layoutRichText(ctx,item,width,height) {
  const baseSize=Math.min(10000,Math.max(1,item.fontSize||16));
  const runs=item.runs??[];
  const styles=[item], styled=[];
  let i=0, runIndex=0, activeRun, activeStyle=0;
  function styleAt(i) {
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
    return activeStyle;
  }
  const graphemes=graphemeSegmenter?.segment(item.text)??Array.from(item.text.matchAll(/\r\n|./gsu),([segment])=>({segment}));
  for (const {segment} of graphemes) {
    if (segment==='\r\n' || segment==='\r' || segment==='\n') {
      styled.push([{ch:'\n',style:styleAt(i+segment.length-1)}]);
      i+=segment.length;
      continue;
    }
    const parts=[];
    // Style offsets are code points, but a line may only break between graphemes.
    for (const ch of segment) {
      const style=styleAt(i++), last=parts.at(-1);
      if (last?.style===style) last.ch+=ch;
      else parts.push({ch,style});
    }
    styled.push(parts);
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
    function measure(parts,last) {
      const extend=last?.style===parts[0].style && last.ch.length<256;
      let advance=extend ? -last.advance : 0;
      const segments=parts.map((part,index)=>{
        ctx.font=metrics[part.style].font;
        const ch=extend && index===0 ? last.ch+part.ch : part.ch;
        const width=ctx.measureText(ch).width;
        advance+=width;
        return {ch,style:part.style,advance:width};
      });
      return {segments,advance,extend};
    }
    for(const parts of styled) {
      const first=parts[0];
      if(first.ch==='\n') {newLine(first.style);continue;}
      let measured=measure(parts,line.glyphs.at(-1));
      if(line.glyphs.length && line.width+measured.advance>width) {
        newLine(first.style);
        measured=measure(parts);
      }
      if(measured.extend) line.glyphs.pop();
      for (const segment of measured.segments) line.glyphs.push(segment);
      line.width+=measured.advance;
      for(const {style} of parts) {
        const m=metrics[style];
        line.ascent=Math.max(line.ascent,m.ascent);line.descent=Math.max(line.descent,m.descent);
        line.size=Math.max(line.size,m.size);
      }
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

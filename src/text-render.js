// Rich-text ranges use Unicode code points in the shared document model.
const flags = ['bold','italic','underline','strikethrough','fontKey','fontSize','color','opacity'];
function font(style,size) {
  const face=String(style.fontKey??'').replace(/[^\p{L}\p{N} _-]/gu,'');
  return (style.italic?'italic ':'')+(style.bold?'bold ':'')+size+'px '+
    (face?JSON.stringify(face)+', ':'')+'Arial, "PingFang SC", "Hiragino Sans GB", "Heiti TC", "Apple Color Emoji", sans-serif';
}

export function drawRichText(ctx,item,width,height) {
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
        styles.push(style);activeStyle=styles.length-1;
      } else activeStyle=0;
    }
    const ch=characters[i];
    if(ch==='\r' && characters[i+1]==='\n') continue;
    styled.push({ch:ch==='\r'?'\n':ch,style:activeStyle});
  }
  function layout(ratio) {
    const metrics=styles.map(style=>{
      const size=Math.min(10000,Math.max(1,style.fontSize||baseSize))*ratio;
      ctx.font=font(style,size);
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
    for(const line of lines) line.height=Math.max(line.size*1.18,line.ascent+line.descent);
    return {lines,metrics,height:lines.reduce((sum,line)=>sum+line.height,0)};
  }
  let ratio=Math.min(1,height/baseSize), result=layout(ratio);
  for(let attempt=0;attempt<20 && result.height>height;attempt++) {
    ratio*=Math.max(.5,Math.min(.95,height/result.height));result=layout(ratio);
  }
  ctx.textBaseline='alphabetic';ctx.textAlign='left';
  let y=0;
  for(const line of result.lines) {
    let x=item.align==='center'?(width-line.width)/2:item.align==='right'?width-line.width:0;
    const baseline=y+(line.height-line.ascent-line.descent)/2+line.ascent;
    for(const glyph of line.glyphs) {
      const style=styles[glyph.style], m=result.metrics[glyph.style];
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

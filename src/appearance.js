// Only render resources supplied for this conversion. No font files enter the archive.
const fontKeys = new Map([['杨任东竹石体','YRDZST-Regular'],['墨韵书法体','墨韵书法体'],['素写手书体','素写手书体']]);

function drawGlyph(ctx, item, family, w, h) {
  ctx.font = '256px '+family;
  const m = ctx.measureText(item.text);
  const width = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  if (!(width > 0 && height > 0)) return false;
  ctx.scale(w/width,h/height);
  ctx.fillStyle = item.color;
  ctx.globalAlpha = item.opacity ?? 1;
  ctx.fillText(item.text,m.actualBoundingBoxLeft,m.actualBoundingBoxAscent);
  return true;
}

function tapeBounds(item) {
  let left=Infinity, top=Infinity, right=-Infinity, bottom=-Infinity;
  for (const [x,y] of item.points) {
    left=Math.min(left,x); top=Math.min(top,y); right=Math.max(right,x); bottom=Math.max(bottom,y);
  }
  const r=item.width/2;
  return [left-r,top-r,right+r,bottom+r];
}

function drawTape(ctx,item,tile,[left,top,right,bottom],w,h) {
  ctx.scale(w/(right-left),h/(bottom-top));
  ctx.translate(-left,-top);
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.lineWidth = item.width;
  ctx.strokeStyle = item.color;
  ctx.globalAlpha = item.opacity;
  ctx.beginPath();
  ctx.moveTo(...item.points[0]);
  for (const point of item.points) ctx.lineTo(...point);
  ctx.stroke();
  // The preview has rounded ends. Repeat only its rectangular interior,
  // anchored to page coordinates so crossing strokes share the same print.
  const pattern = ctx.createPattern(tile,'repeat');
  const scale = item.width/tile.height;
  pattern.setTransform(new DOMMatrix().scale(scale));
  ctx.globalCompositeOperation='source-atop';
  ctx.fillStyle=pattern;
  ctx.fillRect(left,top,right-left,bottom-top);
  return true;
}

export async function applyAppearance(pages, files, warnings) {
  const fonts=new Map(), textures=new Map();
  let glyphs=0, tapes=0, pixels=0;
  try {
    for (const file of files) {
      const name=file.name.replace(/\.[^.]+$/,'');
      const key=fontKeys.get(name) ?? name;
      try {
        if (/\.(ttf|otf)$/i.test(file.name) && pages.some(p=>p.annotations.some(a=>a.glyphBounds && a.fontKey===key))) {
          if (fonts.has(key)) continue;
          const face = await new FontFace('LocalGlyph'+fonts.size,await file.arrayBuffer()).load();
          globalThis.fonts.add(face);
          fonts.set(key,face);
        } else if (/^tapeTexture\d+\.png$/i.test(file.name)) {
          const image=await createImageBitmap(file);
          try {
            if (image.width>4096 || image.height>4096) throw Error();
            const inset=image.width>2*image.height ? Math.ceil(image.height/2) : 0;
            const tile=new OffscreenCanvas(image.width-2*inset,image.height);
            tile.getContext('2d').drawImage(image,-inset,0);
            textures.set(name,tile);
          } finally { image.close(); }
        } else warnings.push(file.name+' 未匹配到可用素材');
      } catch { warnings.push(file.name+' 加载失败，保留可编辑对象'); }
    }
    const result=[];
    for (const page of pages) {
      const annotations=[];
      for (const item of page.annotations) {
        const font=item.glyphBounds && fonts.get(item.fontKey);
        const tile=item.brush==='tape' && textures.get(item.texture);
        if (!font && !tile) { annotations.push(item); continue; }
        const rect=font ? item.glyphBounds : tapeBounds(item);
        const w=Math.ceil((rect[2]-rect[0])*6), h=Math.ceil((rect[3]-rect[1])*6);
        try {
          if (!(w>0 && h>0 && w<=8192 && h<=8192 && pixels+w*h<=32000000)) throw Error();
          pixels+=w*h;
          const canvas=new OffscreenCanvas(w,h), ctx=canvas.getContext('2d');
          if (!(font ? drawGlyph(ctx,item,font.family,w,h) : drawTape(ctx,item,tile,rect,w,h))) throw Error();
          const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
          annotations.push({kind:'image',rect,bytes,...(item.rotation ? {rotation:item.rotation} : {})});
          if (font) glyphs++; else tapes++;
        } catch { annotations.push(item); }
      }
      result.push({...page,annotations});
    }
    if (glyphs) warnings.push(glyphs+' 个字使用本地字体转成独立图片，不能直接改字');
    if (tapes) warnings.push(tapes+' 条胶带按原路径铺印花并转成独立图片');
    return {pages:result,glyphs,tapes};
  } finally { for (const face of fonts.values()) globalThis.fonts.delete(face); }
}

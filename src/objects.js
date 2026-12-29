import {UID, readPlist} from './plist.js';
import {hexColor} from './model.js';

export function frame(x,y,w,h) {
  if (![x,y,w,h].every(n=>Number.isFinite(n)&&Math.abs(n)<1e7)||w<=0||h<=0) throw Error('对象的位置或尺寸无效');
  return [x,y,x+w,y+h];
}
export function keyedValues(raw) {
  const plist = readPlist(raw), objects = plist.$objects;
  if (!Array.isArray(objects)) throw Error('文字档案缺少对象表');
  const value = item => {
    if (!(item instanceof UID)) return item;
    if (item.index >= objects.length) throw Error('文字档案引用无效');
    return item.index ? objects[item.index] : null;
  };
  return {value, root: value(plist.$top?.root ?? plist.$top?.$0)};
}
export function freeText(raw, scale) {
  const {value,root} = keyedValues(raw);
  const text = value(root?.NSString);
  if (typeof text !== 'string') throw Error('无法读取自由笔记文字');
  const attrs = value(root.NSAttributes);
  function readStyle(entry) {
    const dict = value(entry);
    const keys = value(dict?.['NS.keys']) ?? [], values = value(dict?.['NS.objects']) ?? [];
    const props = Object.fromEntries(keys.map((key, i) => [value(key), value(values[i])]));
    const font = props.NSFont ?? {}, ink = props.NSColor ?? {};
    const component = key => Math.max(0, Math.min(1, value(ink[key]) ?? value(ink.UIWhite) ?? 0));
    const color = ['UIRed','UIGreen','UIBlue'].reduce((rgb, key) => rgb * 256 + Math.round(component(key) * 255), 0);
    const fontKey = value(font.NSName ?? font.UIFontName) ?? 'PingFangSC-Regular';
    const fontSize = (value(font.NSSize ?? font.UIFontPointSize) ?? 16) / scale;
    const style = {fontKey, fontSize, color:hexColor(color), opacity:value(ink.UIAlpha) ?? 1};
    const bg=props.NSBackgroundColor;
    if(bg && value(bg.UIAlpha)===1 && bg.UIRed!=null)
      style.highlightColor=hexColor(['UIRed','UIGreen','UIBlue'].reduce((n,k)=>n*256+Math.round(value(bg[k])*255),0));
    const height=value(props.NSParagraphStyle?.NSMinLineHeight ?? props.NSParagraphStyle?.NSMinimumLineHeight);
    if(height>0) style.lineHeight=height/scale;
    if (/bold/i.test(fontKey)) style.bold = true;
    if (/italic|oblique/i.test(fontKey)) style.italic = true;
    if (props.NSUnderline) style.underline = true;
    if (props.NSStrikethrough) style.strikethrough = true;
    return {style, align:({1:'right', 2:'center', 3:'justify'})[value(props.NSParagraphStyle?.NSAlignment)] ?? 'left'};
  }
  if (!root.NSAttributeInfo) {
    const {style, align} = readStyle(attrs);
    return {kind:'text', text, ...style, align};
  }
  const styles = (value(attrs?.['NS.objects']) ?? []).map(readStyle);
  const info = value(root.NSAttributeInfo);
  const bytes = info instanceof Uint8Array ? info : value(info?.['NS.data']);
  const invalid = () => Error('自由笔记富文本范围无效');
  if (!(bytes instanceof Uint8Array) || !styles.length) throw invalid();
  const offsets = new Map([[0, 0]]);
  let units = 0, codePoints = 0;
  for (const character of text) {
    units += character.length;
    offsets.set(units, ++codePoints);
  }
  let cursor = 0, position = 0, base;
  const runs = [];
  function readIndex() {
    let result = 0;
    for (let shift = 0; shift <= 28 && cursor < bytes.length; shift += 7) {
      const byte = bytes[cursor++];
      result += (byte & 127) * 2 ** shift;
      if (byte < 128) return result;
    }
    throw invalid();
  }
  while (cursor < bytes.length) {
    const length = readIndex(), index = readIndex(), end = position + length;
    const entry = styles[index];
    if (!length || !entry || !offsets.has(end)) throw invalid();
    base ??= entry;
    if (entry !== base && JSON.stringify(entry.style) !== JSON.stringify(base.style)) {
      runs.push({start:offsets.get(position), end:offsets.get(end), ...entry.style,
        ...(base.style.highlightColor && !entry.style.highlightColor ? {highlightColor:null}:{}),
        bold:entry.style.bold ?? false, italic:entry.style.italic ?? false, underline:entry.style.underline ?? false,
        strikethrough:entry.style.strikethrough ?? false});
    }
    position = end;
  }
  if (position !== units) throw invalid();
  base ??= styles[0];
  return {kind:'text', text, ...base.style, align:base.align, ...(runs.length ? {runs} : {})};
}

const rtfTokens = /\\(?:([a-z]+)(-?\d+)? ?|'([0-9a-f]{2})|([^\r\n]))|([{}])|([^\\{}\r\n])/gi;
const rtfDecoder = new TextDecoder('windows-1252');
const rtfAlign = {ql:'left',qc:'center',qr:'right',qj:'justify'};
const rtfFlags = {b:'bold',i:'italic',ul:'underline',strike:'strikethrough'};

export function readRtf(raw) {
  // Cocoa encodes hard breaks as a backslash followed by a physical newline.
  const input = rtfDecoder.decode(raw).replace(/\\(\r\n?|\n)/g, '\\line ');
  if (!input.startsWith('{\\rtf')) throw Error('Goodnotes 文字样式无效');
  const destinations = new Set(['fonttbl','colortbl','stylesheet','info','pict','object','generator','fldinst','listtable','listoverridetable']);
  const fonts = new Map(), colors = [];
  // Cocoa RTF can declare ANSI 1252 but switch to double-byte fonts mid-line.
  const fontDecoders = new Map(), bytes = [];
  let defaultDecoder = rtfDecoder;
  function flushBytes() {
    if (!bytes.length) return;
    const decoder = fontDecoders.get(state.font) ?? defaultDecoder;
    append(decoder.decode(Uint8Array.from(bytes)));
    bytes.length = 0;
  }
  const stack = [], spans = [];
  const defaults = {font:0,fontSize:16,colorIndex:0,highlightIndex:0,bold:false,italic:false,underline:false,strikethrough:false,align:'left'};
  let state = {destination:'',uc:1,fontName:'',fontId:null,...defaults};
  let fallback = 0, defaultFont = 0, red = 0, green = 0, blue = 0;
  function append(value) {
    if (state.destination === 'fonttbl') {
      if (value === ';') {
        if (state.fontId !== null) fonts.set(state.fontId,state.fontName.trim());
        state.fontName = '';
      } else state.fontName += value;
    } else if (state.destination === 'colortbl') {
      if (value === ';') { colors.push(hexColor(red*65536+green*256+blue)); red=green=blue=0; }
    } else if (!state.destination) {
      if (spans.at(-1)?.state !== state) spans.push({state,chars:[]});
      spans.at(-1).chars.push(value);
    }
  }
  for (const [,word,number,hex,symbol,brace,literal] of input.matchAll(rtfTokens)) {
    if (hex && !state.destination) {
      if (fallback) fallback--;
      else bytes.push(parseInt(hex,16));
      continue;
    }
    flushBytes();
    if (brace === '{') { stack.push(state); state = {...state}; continue; }
    if (brace === '}') { state = stack.pop() ?? state; continue; }
    if (word === 'uc') { state = {...state,uc:Math.max(0,Math.min(32,Number(number)||0))}; continue; }
    if (word === 'u') { append(String.fromCharCode(Number(number)&65535)); fallback=state.uc; continue; }
    if (word && destinations.has(word)) { state={...state,destination:word}; continue; }
    if (symbol === '*') { state={...state,destination:'skip'}; continue; }
    if (word) {
      const n = number === undefined ? 1 : Number(number);
      if (word === 'ansicpg' && (n===936 || n===950)) defaultDecoder=new TextDecoder(n===936?'gbk':'big5');
      if (state.destination === 'fonttbl' && word === 'f') state.fontId=n;
      if (state.destination === 'fonttbl' && word === 'fcharset' && state.fontId!==null) {
        const encoding = {134:'gbk',136:'big5'}[n];
        if (encoding) fontDecoders.set(state.fontId,new TextDecoder(encoding));
      }
      if (state.destination === 'colortbl') {
        if (word === 'red') red=n;
        if (word === 'green') green=n;
        if (word === 'blue') blue=n;
      }
      if (state.destination) continue;
      if (word === 'deff') { defaultFont=n; state={...state,font:n}; }
      else if (word === 'f') state={...state,font:n};
      else if (word === 'sl' && n<0) state={...state,lineHeight:-n/20};
      else if (word === 'fs' && n>0) state={...state,fontSize:n/2};
      else if (word === 'cf') state={...state,colorIndex:n};
      else if (word === 'highlight') state={...state,highlightIndex:n};
      else if (Object.hasOwn(rtfFlags,word)) state={...state,[rtfFlags[word]]:Boolean(n)};
      else if (word === 'ulnone') state={...state,underline:false};
      else if (Object.hasOwn(rtfAlign,word)) state={...state,align:rtfAlign[word]};
      else if (word === 'plain') state={...state,...defaults,font:defaultFont,align:state.align};
      else if (word === 'pard') state={...state,align:'left'};
      else if (word === 'line'||word === 'par') append('\n');
      else if (word === 'tab') append('\t');
      continue;
    }
    const ch = hex ? rtfDecoder.decode(Uint8Array.of(parseInt(hex,16)))
      : symbol === '~' ? '\u00a0' : symbol && '{}\\'.includes(symbol) ? symbol : literal;
    if (ch !== undefined) { if (fallback) fallback--; else append(ch); }
  }
  flushBytes();
  // Cocoa terminates the last paragraph even in single-line boxes.
  const cocoa=input.includes('\\cocoartf');
  if(cocoa && spans.at(-1)?.chars.at(-1)==='\n') spans.at(-1).chars.pop();
  const lineHeight=spans[0]?.state.lineHeight;
  const align = spans[0]?.state.align ?? 'left';
  let text = '', offset = 0, base;
  const runs = [];
  for (const {state,chars} of spans) {
    const content = chars.join('');
    if (!content) continue;
    const face = fonts.get(state.font);
    const highlightColor=state.highlightIndex>0 ? colors[state.highlightIndex] : undefined;
    const style = {fontSize:state.fontSize,color:colors[state.colorIndex] ?? '#000000',
      ...(highlightColor ? {highlightColor} : {}),
      // NoteDesk uses Helvetica as its default placeholder. Cocoa RTF
      // also uses it explicitly for Latin prefixes alongside CJK runs.
      ...(face && (face!=='Helvetica' || cocoa || fonts.size>1) ? {fontKey:face} : {}),
      ...(state.bold ? {bold:true} : {}),...(state.italic ? {italic:true} : {}),...(state.underline ? {underline:true} : {}),
      ...(state.strikethrough ? {strikethrough:true} : {})};
    base ??= style;
    const end = offset+Array.from(content).length;
    if (JSON.stringify(style)!==JSON.stringify(base)) runs.push({start:offset,end,...style,fontKey:face||'Helvetica',
      ...(base.highlightColor && !highlightColor ? {highlightColor:null} : {}),
      bold:state.bold,italic:state.italic,underline:state.underline,strikethrough:state.strikethrough});
    text += content; offset=end;
  }
  return {kind:'text',text,opacity:1,...(base??{fontSize:16,color:'#000000'}),
    ...(lineHeight?{lineHeight}:{}),...(align!=='left'?{align}:{}),...(runs.length?{runs}:{})};
}

export function writeRtf(item) {
  const fonts = new Map(), colors = new Map();
  const escape = text => text.split('').map(ch => {
    if (ch === '\n') return '\\line ';
    if (ch === '\t') return '\\tab ';
    const n = ch.charCodeAt(0);
    if (n>=32 && n<=126 && !'{}\\'.includes(ch)) return ch;
    return '\\u'+(n>32767?n-65536:n)+'?';
  }).join('');
  function controls(style) {
    const face = (style.fontKey||'Helvetica').replaceAll(';','');
    const color = style.color||'#000000';
    if (!fonts.has(face)) fonts.set(face,fonts.size);
    if (!colors.has(color)) colors.set(color,colors.size+1);
    const highlight=style.highlightColor;
    if (highlight && !colors.has(highlight)) colors.set(highlight,colors.size+1);
    const size = Math.round(Math.max(2,Math.min(20000,style.fontSize*2)));
    const highlighting=highlight || item.highlightColor ? '\\highlight'+(colors.get(highlight)??0) : '';
    return '\\f'+fonts.get(face)+'\\fs'+size+'\\cf'+colors.get(color)+highlighting+
      '\\b'+Number(Boolean(style.bold))+'\\i'+Number(Boolean(style.italic))+'\\ul'+Number(Boolean(style.underline))+
      '\\strike'+Number(Boolean(style.strikethrough))+' ';
  }
  const base = controls(item), text = Array.from(item.text), chunks = [];
  let cursor=0;
  for (const run of item.runs??[]) {
    if (!Number.isInteger(run.start)||!Number.isInteger(run.end)||run.start<cursor||run.end<=run.start||run.end>text.length) {
      throw Error('Goodnotes 富文本范围无效');
    }
    chunks.push(escape(text.slice(cursor,run.start).join('')),'{',controls({...item,...run}),escape(text.slice(run.start,run.end).join('')),'}');
    cursor=run.end;
  }
  chunks.push(escape(text.slice(cursor).join('')));
  const fontTable = Array.from(fonts,([face,i])=>'{\\f'+i+' '+escape(face)+';}').join('');
  const colorTable = Array.from(colors.keys(),color=>{
    const [r,g,b]=color.slice(1).match(/../g).map(n=>parseInt(n,16));
    return '\\red'+r+'\\green'+g+'\\blue'+b+';';
  }).join('');
  const align = Object.keys(rtfAlign).find(key=>rtfAlign[key]===item.align)??'ql';
  const lineHeight=Number.isFinite(item.lineHeight) ? Math.round(item.lineHeight*20) : 0;
  const spacing=lineHeight>0 ? '\\sl-'+lineHeight+'\\slmult0' : '';
  return '{\\rtf1\\ansi\\uc1{\\fonttbl'+fontTable+'}{\\colortbl;'+colorTable+'}\\'+align+spacing+base+chunks.join('')+'}';
}

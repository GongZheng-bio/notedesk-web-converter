// Read Huawei's XML-like text fragments without DOM APIs in the worker.
export function hiText(item,unit) {
  const stack=[], runs=[];
  let style={fontSize:8*unit,color:'#000000',opacity:1}, text='', end=0;
  const append=s=>{
    if(!s) return;
    const start=end;
    text+=s;
    end+=Array.from(s).length;
    runs.push({...style,start,end});
  };
  for(const [token] of (item.html??'').matchAll(/<[^>]*>|[^<]+/g)) {
    if(!token.startsWith('<')) {
      append(token.replace(/&(lt|gt|amp|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi,(_,k)=>{
        if(k[0]!=='#') return ({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' '})[k.toLowerCase()];
        const n=Number(k.slice(1).replace(/^x/i,'0x'));
        return n<=0x10ffff?String.fromCodePoint(n):'�';
      }));
      continue;
    }
    const tag=token.match(/^<\/?([\w]+)/)?.[1].toLowerCase();
    if(tag==='br'){append('\n');continue;}
    if(token.startsWith('</')) {style=stack.pop()??style;continue;}
    if(token.endsWith('/>')) continue;
    if(stack.length>128) throw Error('华为文字标签嵌套过深');
    stack.push(style);
    style={...style};
    const key=({b:'bold',strong:'bold',i:'italic',em:'italic',u:'underline',s:'strikethrough',strike:'strikethrough'})[tag];
    if(typeof key==='string') style[key]=true;
    const size=Number(token.match(/\bsize\s*=\s*["']([\d.]+)/i)?.[1]);
    if(size>0 && size*unit<=10000) style.fontSize=size*unit;
    const c=token.match(/\bcolor\s*=\s*["']#([\da-f]{2})?([\da-f]{6})["']/i);
    if(c){style.color='#'+c[2];style.opacity=c[1]?parseInt(c[1],16)/255:1;}
  }
  const value=item.contentText||text;
  const {start, end:unused, ...base}=runs[0]??style;
  return {...base,text:value,runs:value===text && runs.length>1?runs:undefined};
}

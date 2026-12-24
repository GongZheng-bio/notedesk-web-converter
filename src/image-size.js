// Read dimensions without decoding large attachments.
export function imageSize(bytes) {
  if (bytes[0] !== 255 || bytes[1] !== 216) return pngSize(bytes);
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  let i=2;
  while(i<bytes.length && bytes[i++]===255) {
    while(bytes[i]===255) i++;
    const marker=bytes[i++];
    if(i+2>bytes.length || marker===218 || marker===217) break;
    const length=view.getUint16(i);
    if(length<2 || i+length>bytes.length) break;
    if([192,193,194].includes(marker) && length>=8) {
      const height=view.getUint16(i+3), width=view.getUint16(i+5);
      return width && height && width*height<=64000000 ? [width,height] : null;
    }
    i+=length;
  }
  return null;
}

function pngSize(bytes) {
  if (bytes.length < 33 || ![137,80,78,71,13,10,26,10].every((n,i) => n === bytes[i])) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452) return null;
  const width = data.getUint32(16), height = data.getUint32(20);
  return width && height && width * height <= 64000000 ? [width,height] : null;
}


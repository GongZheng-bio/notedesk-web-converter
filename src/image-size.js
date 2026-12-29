import {crc32} from './archive.js';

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

export function hasCompletePictureData(bytes, extension, {verifyChecksum=true}={}) {
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if (extension==='jpg') {
    // Locate the start of the compressed scan without interpreting metadata
    // payloads as markers. JPEG files can contain padding after EOI.
    for (let at=2;at+4<=bytes.length;) {
      if (bytes[at++]!==255) return false;
      while (bytes[at]===255) at++;
      const marker=bytes[at++];
      if (at+2>bytes.length) return false;
      const length=view.getUint16(at);
      if (length<2 || at+length>bytes.length) return false;
      at+=length;
      if (marker===218) {
        for (let end=at+1;end+1<bytes.length;end++) {
          if (bytes[end]===255 && bytes[end+1]===217) return true;
        }
        return false;
      }
      if (marker===217) return false;
    }
    return false;
  }
  let hasImageData=false;
  for (let at=8;at+12<=bytes.length;) {
    const length=view.getUint32(at), type=view.getUint32(at+4);
    const end=at+8+length;
    if (end+4>bytes.length || (verifyChecksum && crc32(bytes.subarray(at+4,end))!==view.getUint32(end))) return false;
    if (type===0x49444154 && length) hasImageData=true; // IDAT
    if (type===0x49454e44) return hasImageData && length===0; // IEND
    at=end+4;
  }
  return false;
}


export function jpeg2000Size(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const box = (type, start, end) => {
    for (let at=start; at+8<=end;) {
      const declaredSize=data.getUint32(at), kind=data.getUint32(at+4);
      const size=declaredSize===0 ? end-at : declaredSize;
      if (size<8 || at+size>end) return;
      if (kind===type) return [at+8,at+size];
      at+=size;
    }
  };
  if (bytes.length >= 12 && data.getUint32(0)===12 && data.getUint32(4)===0x6a502020 &&
      data.getUint32(8)===0x0d0a870a) {
    const codestream=box(0x6a703263,0,bytes.length);
    // Require the codestream start and end markers before passing through compressed bytes.
    if (!codestream || codestream[1]-codestream[0]<6 || data.getUint32(codestream[0])!==0xff4fff51 ||
        data.getUint16(codestream[1]-2)!==0xffd9) return null;
    const parent=box(0x6a703268,0,bytes.length);
    const header=parent && box(0x69686472,...parent);
    if (header && header[1]-header[0]>=14) {
      const width=data.getUint32(header[0]+4), height=data.getUint32(header[0]);
      if (width && height && width*height<=64000000) {
        return [width,height];
      }
    }
  }
  return null;
}

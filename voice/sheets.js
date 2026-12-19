// Store only watch sheets derived directly from Muse. This private prefix
// inherits the same expiry as the ESP32 packs without sharing their keys.
const path = id => 'v1/idle/watch/v4/'+id+'.png'
const maxBytes = edge => edge==='preview' ? 160000 : edge===224 ? 1875000 : 1200000
const integer = n => Number.isInteger(n) && n>0 && n<=65535
const fingerprint = async data => {
  const hash = await crypto.subtle.digest('SHA-256',data)
  return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')
}

function checked(edge,data,info) {
  if (data.length<33 || data.length>maxBytes(edge)) return null
  const header = new DataView(data.buffer,data.byteOffset,data.length)
  if (header.getUint32(0)!==0x89504e47 || header.getUint32(4)!==0x0d0a1a0a ||
      header.getUint32(8)!==13 || header.getUint32(12)!==0x49484452 ||
      header.getUint32(16)!==(edge==='preview' ? 224 : edge*3) ||
      header.getUint32(20)!==(edge==='preview' ? 224 : edge*4)) return null
  const {palette,feather,sideFrames,sides,sourceWidth,sourceHeight} = info
  const sheet = {data,edge}
  if (edge===224) {
    if (info.edge!==edge || feather!==6 || typeof sides!=='string' || !/^L?R?T?B?$/.test(sides) ||
        !Number.isInteger(sideFrames) || sideFrames<0 || sideFrames>12) return null
    Object.assign(sheet,{feather,sides,sideFrames})
  }
  if (/^[a-f0-9]{12}$/.test(palette)) sheet.palette=palette
  if (integer(sourceWidth) && integer(sourceHeight)) Object.assign(sheet,{sourceWidth,sourceHeight})
  return sheet
}

export function converted(edge,result) {
  if (typeof result?.png!=='string' || result.png.length>maxBytes(edge)*4/3) return null
  try { return checked(edge,Uint8Array.from(atob(result.png),c=>c.charCodeAt(0)),result) }
  catch { return null }
}

export async function storeSheet(bucket,id,sheet) {
  const {data,...info}=sheet
  try {
    const sha=await fingerprint(data)
    const written=await bucket.put(path(id),data,{
      httpMetadata:{contentType:'image/png',cacheControl:'private, no-store'},
      customMetadata:{id,sha,info:JSON.stringify(info)}
    })
    return !!written
  } catch { return false } // Storage failures must not block a valid download.
}

export async function loadSheet(bucket,id,edge) {
  try {
    const file=await bucket.get(path(id))
    if (!file) return null
    const meta=file.customMetadata
    if (!meta || meta.id!==id || !integerSize(file.size,edge)) {
      await file.body?.cancel()
      return null
    }
    const data=new Uint8Array(await file.arrayBuffer())
    if (data.length!==file.size || await fingerprint(data)!==meta.sha) return null
    const info=JSON.parse(meta.info)
    if (info.edge!==edge) return null
    return checked(edge,data,info)
  } catch { return null }
}

function integerSize(n,edge) {
  return Number.isInteger(n) && n>=33 && n<=maxBytes(edge)
}

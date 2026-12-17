const enc = new TextEncoder()
export const hex = bytes => Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
export const random = () => hex(crypto.getRandomValues(new Uint8Array(32)))
export const digest = async s => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s))))
export async function vault(secret, device, saved) {
  if (!/^[0-9a-f]{64}$/.test(secret)) throw Error('Missing key')
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(secret.match(/../g), s => parseInt(s,16)),
    'AES-GCM', false, ['encrypt','decrypt'])
  const iv = saved ? saved.iv : crypto.getRandomValues(new Uint8Array(12))
  const algorithm = {name:'AES-GCM',iv,additionalData:enc.encode('muse-watch/device/v1')}
  if (saved) return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(algorithm,key,saved.data)))
  return {iv, data: await crypto.subtle.encrypt(algorithm,key,enc.encode(JSON.stringify(device)))}
}

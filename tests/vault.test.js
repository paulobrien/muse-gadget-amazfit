import {test} from 'node:test'
import assert from 'node:assert/strict'
import { vault,random } from '../voice/vault.js'
import {encode,decode} from '../lib/voice.js'
test('authenticated vault rejects modified ciphertext or a different key',async()=>{
  const key = random()
  const secret = {access_token:random()}
  const saved = await vault(key,secret)
  assert.deepEqual(await vault(key,null,saved),secret)
  await assert.rejects(vault(random(),null,saved))
  new Uint8Array(saved.data)[0] ^= 1
  await assert.rejects(vault(key,null,saved))
})
test('base64 is standard for padded and complete chunks',()=>{
  for (const n of [1,2,3,201,1949,1950,1951]){
    const b=crypto.getRandomValues(new Uint8Array(n))
    assert.equal(encode(b),Buffer.from(b).toString('base64'))
    const out=new Uint8Array(n)
    assert.equal(decode(encode(b),out,0),n)
    assert.deepEqual(out,b)
  }
})

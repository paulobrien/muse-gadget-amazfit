// Zeus also bundles intermediate sources. Keep docs, tests and local files out.
import { copyFileSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { transformSync } from 'esbuild'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { makeArt } from './art.js'

const mode = process.argv[2]
const bip=process.argv[3]==='--bip'
const clip = bip ? undefined : process.argv[3]
const target=bip?'bip-max':'active-3-premium'
const label=bip?'Amazfit Bip Max':'Amazfit Active 3 Premium'
if (clip && mode !== 'build') throw Error('Personal clips are local-build only')
if (mode !== 'build' && mode !== 'preview') throw Error('Choose build or preview')
const root = fileURLToPath(new URL('../', import.meta.url))
const stage = mkdtempSync(join(tmpdir(), 'muse-watch-'))
const files = [
  ...(bip ? ['page/setup.js'] : []),
  'app.js', 'app.json', 'app-service/hourly.js', 'lib/hourly.js', 'package.json', 'lib/session.js', 'lib/activity.js', 'lib/view.js', 'page/index.js',
  'app-side/index.js', 'app-side/relay.js', 'app-side/endpoint.js', 'lib/voice.js', 'lib/audio-wire.js', 'lib/outfit.js', 'lib/bridge.js', 'lib/packet.js',
  ...['package.json', 'LICENSE.txt', 'dist/zml-app.js', 'dist/zml-page.js', 'dist/zml-side.js']
    .map(file => 'node_modules/@zeppos/zml/' + file),
  'assets/active-3-premium/icon.png', 'assets/active-3-premium/signal.png'
]
try {
  for (const file of files) {
    const name=file.replace('assets/active-3-premium/','assets/'+target+'/')
    mkdirSync(dirname(join(stage, name)), { recursive: true })
    // The device preview compiler accepts older JS than the release compiler.
    // Lower ZML class fields and optional chaining only in the temporary copy.
    const src = join(root, file)
    const dst = join(stage, name)
    if (bip && file==='app.json') {
      const manifest=JSON.parse(readFileSync(src,'utf8'))
      const version=JSON.parse(readFileSync(join(root,'scripts/bip-version.json'),'utf8'))
      Object.assign(manifest.app,{appName:'Muse Lab',appId:20891,version})
      manifest.i18n['en-US'].appName='Muse Lab'
      const module=manifest.targets['active-3-premium'].module
      module.page.pages=['page/setup','page/index']
      manifest.targets={[target]:{module,platforms:[{name:target,deviceSource:11206915}],designWidth:432}}
      writeFileSync(dst,JSON.stringify(manifest,null,2))
      continue
    }
    if (file==='app-side/endpoint.js') {
      const content=readFileSync(bip?join(root,'app-side/endpoint.bip.js'):src,'utf8').trim()
      const endpoint=bip?'muse-watch-bip-max':'muse-watch-voice'
      if (!/^export const endpoint = 'https:\/\/[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev'$/.test(content) ||
          !content.includes('https://'+endpoint+'.')) throw Error('Unexpected relay for '+target)
      writeFileSync(dst,content)
      continue
    }
    if (file.startsWith('node_modules/') && file.endsWith('.js')) {
      const output = transformSync(readFileSync(src, 'utf8'), {
        target: 'es2019', format: 'esm', sourcefile: file
      })
      writeFileSync(dst, output.code)
    } else {
      copyFileSync(src, dst)
    }
  }
  await makeArt(join(stage, 'assets',target),clip)
  const command = mode === 'build' ? 'zeus build' : 'zeus preview -t "'+label+'"'
  const run = spawnSync(command, { cwd: stage, stdio: 'inherit', shell: true })
  if (run.error) throw run.error
  if (run.status !== 0) throw Error('Zeus ' + mode + ' failed')
  if (mode === 'build') {
    const out = join(stage, 'dist')
    const bundles = readdirSync(out).filter(file => file.endsWith('.zab'))
    if (bundles.length !== 1) throw Error('Expected one fresh watch bundle')
    mkdirSync(join(root, 'dist'), { recursive: true })
    copyFileSync(join(out, bundles[0]), join(root, 'dist', bip ? 'Muse-bip.zab' : clip ? 'Muse-personal.zab' : 'Muse.zab'))
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}

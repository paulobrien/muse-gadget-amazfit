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
const label=bip?'Amazfit Bip Max':'Amazfit Active 3 Premium'
if (clip && mode !== 'build') throw Error('Personal clips are local-build only')
if (mode !== 'build' && mode !== 'preview') throw Error('Choose build or preview')
const root = fileURLToPath(new URL('../', import.meta.url))
const stage = mkdtempSync(join(tmpdir(), 'muse-watch-'))
const files = [
  'page/setup.js','setting/index.js','setting/bip.js','setting/view.js','lib/relay-settings.js',
  'app.js', 'app.json', 'app-service/hourly.js', 'lib/hourly.js', 'package.json', 'lib/session.js', 'lib/activity.js', 'lib/view.js', 'page/index.js',
  'app-side/index.js', 'app-side/relay.js', 'app-side/endpoint-config.js', 'app-side/bip.js','app-side/profile.js', 'lib/voice.js', 'lib/audio-wire.js', 'lib/outfit.js', 'lib/bridge.js', 'lib/packet.js',
  ...['package.json', 'LICENSE.txt', 'dist/zml-app.js', 'dist/zml-page.js', 'dist/zml-side.js']
    .map(file => 'node_modules/@zeppos/zml/' + file),
  'assets/active-3-premium/icon.png', 'assets/active-3-premium/signal.png'
]
try {
  for (const file of files) {
    const name=file
    mkdirSync(dirname(join(stage, name)), { recursive: true })
    // The device preview compiler accepts older JS than the release compiler.
    // Lower ZML class fields and optional chaining only in the temporary copy.
    const src = join(root, file)
    const dst = join(stage, name)
    if (file.startsWith('node_modules/') && file.endsWith('.js')) {
      const output = transformSync(readFileSync(src, 'utf8'), {
        target: 'es2019', format: 'esm', sourcefile: file
      })
      writeFileSync(dst, output.code)
    } else {
      copyFileSync(src, dst)
    }
  }
  const primary=join(stage,'assets','active-3-premium')
  await makeArt(primary,clip)
  const secondary=join(stage,'assets','bip-max')
  mkdirSync(secondary,{recursive:true})
  for (const file of ['icon.png','signal.png']) copyFileSync(join(primary,file),join(secondary,file))
  await makeArt(secondary,clip,264)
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

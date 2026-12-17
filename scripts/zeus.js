// Zeus also bundles intermediate sources. Keep docs, tests and local files out.
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const mode = process.argv[2]
if (mode !== 'build' && mode !== 'preview') throw Error('Choose build or preview')
const root = fileURLToPath(new URL('../', import.meta.url))
const stage = mkdtempSync(join(tmpdir(), 'muse-mic-'))
const files = [
  'app.js', 'app.json', 'package.json', 'lib/session.js', 'lib/view.js', 'page/index.js',
  'app-side/index.js', 'lib/bridge.js', 'lib/packet.js',
  ...['package.json', 'LICENSE.txt', 'dist/zml-app.js', 'dist/zml-page.js', 'dist/zml-side.js']
    .map(file => 'node_modules/@zeppos/zml/' + file),
  'assets/active-3-premium/icon.png', 'assets/active-3-premium/signal.png'
]
try {
  for (const file of files) {
    mkdirSync(dirname(join(stage, file)), { recursive: true })
    copyFileSync(join(root, file), join(stage, file))
  }
  const command = mode === 'build' ? 'zeus build' : 'zeus preview -t "Amazfit Active 3 Premium"'
  const run = spawnSync(command, { cwd: stage, stdio: 'inherit', shell: true })
  if (run.error) throw run.error
  if (run.status !== 0) throw Error('Zeus ' + mode + ' failed')
  if (mode === 'build') {
    const out = join(stage, 'dist')
    const bundles = readdirSync(out).filter(file => file.endsWith('.zab'))
    if (bundles.length !== 1) throw Error('Expected one fresh watch bundle')
    mkdirSync(join(root, 'dist'), { recursive: true })
    copyFileSync(join(out, bundles[0]), join(root, 'dist', 'Muse-Mic.zab'))
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}

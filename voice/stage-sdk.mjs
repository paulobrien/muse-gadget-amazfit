// Wrangler invokes this in the isolated voice/ template. No adjacent repository,
// Windows environment, mutable upstream branch or project credentials needed.
import {execFileSync} from 'node:child_process'
import {readFileSync, mkdtempSync, mkdirSync, existsSync, lstatSync, readdirSync, copyFileSync, rmSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'

const here=dirname(fileURLToPath(import.meta.url))
const rev=readFileSync(join(here,'sdk-revision.txt'),'utf8').trim()
if (!/^[0-9a-f]{40}$/.test(rev)) throw Error('Invalid SDK pin')
const url='https://github.com/facebookincubator/muse-gadget-sdk.git'
const tmp=mkdtempSync(join(tmpdir(),'muse-sdk-'))
const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false',...args],{
  cwd:tmp,encoding:'utf8',env:{...process.env,GIT_TERMINAL_PROMPT:'0'}
})
try {
  git('init','--quiet')
  git('fetch','--quiet','--no-tags','--depth=1',url,rev)
  if(git('rev-parse','FETCH_HEAD').trim()!==rev) throw Error('Wrong SDK revision')
  git('checkout',rev,'--','LICENSE','linux/src/musegadget')
  const dest=join(here,'.sdk')
  const ensure=p=>{
    if (!existsSync(p)) mkdirSync(p)
    if (!lstatSync(p).isDirectory()) throw Error('Unsafe staging path')
  }
  ensure(dest)
  const files=new Set(git('ls-files','-z').split('\0').filter(f=>f==='LICENSE'||f.endsWith('.py')))
  if (!files.has('LICENSE') || !files.has('linux/src/musegadget/ble_server.py')) throw Error('Incomplete SDK')
  for(const file of files){
    let base=dest
    for(const piece of file.split('/').slice(0,-1)){base=join(base,piece);ensure(base)}
    const from=join(tmp,file), to=join(dest,file)
    if(!lstatSync(from).isFile() || (existsSync(to) && !lstatSync(to).isFile())) throw Error('Unexpected staging entry')
    copyFileSync(from,to)
  }
  // Do not silently include removed modules from a previous SDK revision.
  for (const f of readdirSync(join(dest,'linux/src/musegadget'),{recursive:true})) {
    if(f.endsWith('.py') && !files.has('linux/src/musegadget/'+f.replaceAll('\\','/')))
      throw Error('Stale SDK file. Use a clean checkout.')
  }
  console.log('Staged pinned Muse Linux SDK '+rev+' and licence.')
} finally { rmSync(tmp,{recursive:true,force:true}) }

// Generate only the selected 5 s loop. Nothing here downloads an avatar.
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { mkdirSync, existsSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const require = createRequire(import.meta.url)
const cli = join(homedir(), 'AppData/Roaming/npm/node_modules/@zeppos/zeus-cli')
const sharp = existsSync(join(cli,'node_modules/sharp')) ? require(join(cli,'node_modules/sharp')) : require('sharp')
const size = 184, count = 30, fps = 6
function svg(w,h,content) {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${content}</svg>`)
}
function star(x,y,r,color) {
  return `<path transform="translate(${x} ${y}) scale(${r})" fill="${color}" d="M0 -1 Q.12 -.12 1 0 Q.12 .12 0 1 Q-.12 .12 -1 0 Q-.12 -.12 0 -1"/>`
}

const moon = svg(size,size,`
  <defs>
    <linearGradient id="sky" x2="0.35" y2="1">
      <stop stop-color="#a591fa"/><stop offset=".54" stop-color="#6546ce"/><stop offset="1" stop-color="#271355"/>
    </linearGradient>
    <radialGradient id="aura">
      <stop offset=".70" stop-color="#402092"/><stop offset="1" stop-color="#18043d" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="184" height="184" fill="black"/>
  <circle cx="92" cy="92" r="92" fill="url(#aura)"/>
  <circle cx="92" cy="92" r="77" fill="url(#sky)" />
  ${star(37,58,7,'#fff2f8')}${star(143,111,4,'#fff')}${star(129,39,5,'#ffe9a7')}
  <circle cx="48" cy="47" r="1.8" fill="#fff"/><circle cx="148" cy="73" r="1.8" fill="#ede0ff"/>
`)

// The public version has its own little comet. Its tail, ears and eyes move independently.
function comet(t) {
  const lift = Math.sin(t)*4
  const blink = 1-0.94*Math.pow(Math.max(0,Math.cos(t-2.1)),95)
  const paw = 7*Math.cos(t*2)
  return svg(size,size,`
  <defs>
    <radialGradient id="body" cx=".35" cy=".3" r=".73"><stop stop-color="#ffffff"/>
      <stop offset=".63" stop-color="#fff2eb"/><stop offset="1" stop-color="#eaaed3"/></radialGradient>
    <linearGradient id="scarf" x2=".4" y2="1"><stop stop-color="#b4fff8"/><stop offset="1" stop-color="#3ebbc0"/></linearGradient>
  </defs>
  <g transform="translate(0 ${lift})">
    <path fill="#50c8ce" d="M101 132 Q138 ${101+paw} 170 ${122+paw} Q153 ${118+paw} 164 ${140+paw} Q132 120 111 141"/>
    <ellipse cx="91" cy="136" rx="38" ry="28" fill="url(#body)"/>
    <path d="M56 122 Q91 134 126 122 L124 136 Q90 151 57 136Z" fill="url(#scarf)"/>
    <g fill="url(#body)">
      <ellipse cx="52" cy="140" rx="12" ry="16" transform="rotate(29 52 140)"/>
      <ellipse cx="137" cy="129" rx="12" ry="18" transform="rotate(${40+paw*2} 137 129)"/>
      <path d="M39 80 Q42 60 55 55 Q53 ${28-lift} 68 34 L85 45 Q102 42 111 47 Q139 22 137 61 Q150 73 146 97 Q142 129 92 129 Q31 129 39 80Z"/>
    </g>
    <g fill="#ffabb9"><ellipse cx="59" cy="103" rx="10" ry="5"/><ellipse cx="124" cy="103" rx="10" ry="5"/></g>
    <g transform="translate(${2*Math.sin(t)} 92) scale(1 ${blink})">
      <g fill="#2a143a"><ellipse cx="70" cy="0" rx="6" ry="8"/><ellipse cx="113" cy="0" rx="6" ry="8"/></g>
      <g fill="white"><circle cx="68" cy="-3" r="2.1"/><circle cx="111" cy="-3" r="2.1"/></g>
    </g>
    <path fill="none" stroke="#421c41" stroke-width="3.2" stroke-linecap="round" d="M85 102 Q92 110 98 102"/>
    ${star(92,61,10,'#ffae50')}${star(38,51,4+2*Math.sin(t*2),'white')}
  </g>`)
}

function decode(path) {
  if (process.platform !== 'win32' || !statSync(path).isFile() || !/\.mp4$/i.test(path)) throw Error('Supply a local Muse MP4')
  const result = spawnSync(process.env.FFMPEG || 'ffmpeg.exe', [
    '-nostdin','-v','error','-protocol_whitelist','file','-max_pixels','2073600','-f','mov','-i',resolve(path),
    '-map','0:v:0','-an','-frames:v',String(count),'-vf',
    'fps='+fps+',scale=368:368:force_original_aspect_ratio=decrease,pad=368:368:(ow-iw)/2:(oh-ih)/2:white',
    '-pix_fmt','rgb24','-f','rawvideo','pipe:1'
  ], { windowsHide:true, maxBuffer:16*1024*1024, timeout:30000 })
  if (result.status !== 0 || result.stdout.length !== 368*368*3*count)
    throw Error('Need FFmpeg and at least five seconds of square, white-background Muse animation')
  return result.stdout
}

// Flood only near-white pixels connected to the border. Preserve highlights inside
// the silhouette, soften the edge at double resolution and fade the bottom hem.
async function portrait(data, index) {
  const w = 368, n = w*w, frame = data.subarray(index*n*3,(index+1)*n*3)
  const outside = new Uint8Array(n), queue = new Uint32Array(n)
  let end = 0
  function visit(i) {
    if (outside[i] || Math.min(frame[i*3],frame[i*3+1],frame[i*3+2]) < 249) return
    outside[i] = 1
    queue[end++] = i
  }
  for(let i=0;i<w;i++){ visit(i); visit(n-1-i); visit(i*w); visit(i*w+w-1) }
  for(let j=0;j<end;j++){
    const i=queue[j]
    if(i%w) visit(i-1)
    if(i%w<w-1) visit(i+1)
    if(i>=w) visit(i-w)
    if(i<n-w) visit(i+w)
  }
  if (end<n*.05 || end>n*.96) throw Error('Unexpected Muse clip background')
  const alpha = Buffer.alloc(n)
  for (let i=w+1;i<n-w-1;i++) {
    const x=i%w, y=Math.floor(i/w)
    if (outside[i] || !x || x===w-1) continue
    const edge = outside[i-1]+outside[i+1]+outside[i-w]+outside[i+w]
    const fade = Math.min(1,(w-1-y)/35, x/12, (w-1-x)/12)
    alpha[i] = Math.round(255*fade*Math.max(0,1-edge*.36))
  }
  const full = await sharp(frame,{raw:{width:w,height:w,channels:3}})
    .joinChannel(alpha,{raw:{width:w,height:w,channels:1}}).png().toBuffer()
  return sharp(full).resize(size,size).png().toBuffer()
}

function lights(kind,i) {
  const colors = { calm:'#c9aaff', listen:'#ff836e', think:'#ba9aff', speak:'#71f4cf', tap:'#ffda8f' }
  const c = colors[kind]
  let scene=''
  if (kind==='calm' || kind==='tap') {
    const r=kind==='calm' ? 1 : [1.3,1.65,1.28,0.86][i]
    scene=star(39,36,12*r,c)+star(15,52,6*r,'#fff7eb')+star(49,79,6*r,'#8871fb')+
      '<circle fill="#ffda91" cx="19" cy="82" r="2.6"/><circle fill="#ac8af6" cx="59" cy="16" r="2.2"/>'
  } else {
    for(let k=0;k<5;k++){
      const high=kind==='think' ? (k===i ? 25 : 8) : 12+Math.round(44*Math.sin((k+i)*.82)**2)
      scene+='<rect rx="4" x="'+(5+k*13)+'" y="'+(54-high/2)+'" width="8" height="'+high+'" fill="'+c+'"/>'
    }
  }
  return svg(72,108,scene)
}

export async function makeArt(dest, clip, edge=224) {
  const folder = join(dest,'muse')
  mkdirSync(folder,{recursive:true})
  const data = clip ? decode(clip) : null
  for (let i=0;i<count;i++) {
    const input = data ? await portrait(data,i) : comet(i*Math.PI*2/count)
    const full=await sharp(moon).composite([{input}]).removeAlpha().png().toBuffer()
    await sharp(full).resize(edge-12,edge-12).extend({top:6,left:6,bottom:6,right:6,
      background:'#000000'}).png().toFile(join(folder,'frame_'+i+'.png'))
  }
  for(const kind of ['calm','listen','think','speak','tap']){
    for(let i=0;i<(kind==='calm'?1:kind==='tap'?4:5);i++){
      for(const side of ['l','r']){
        const icon = sharp(lights(kind,i))
        if(side==='r') icon.flop()
        await icon.png().toFile(join(folder,side+kind+i+'.png'))
      }
    }
  }
}

// Rasterise the launcher icon from its own vector source at the original watch size.
export async function makeIcon() {
  const source = fileURLToPath(new URL('./icon.svg',import.meta.url))
  const target = fileURLToPath(new URL('../assets/active-3-premium/icon.png',import.meta.url))
  await sharp(source,{density:288}).resize(124,124).png().toFile(target)
}

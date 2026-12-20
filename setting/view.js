import { scoped, SELECTED, DRAFT, CHECK, RESULT, PIN, originOf, readState, requestCheck, canSave, saveOrigin } from '../lib/relay-settings.js'

const purple='#7557ce'
const text=(value,style={})=>Text({style:{fontSize:'14px',lineHeight:'21px',...style}},value)
const button=(label,onClick)=>Button({label,onClick,style:{
  background:purple,color:'#ffffff',fontSize:'16px',borderRadius:'20px',
  width:'100%',marginTop:'14px',padding:'12px'
}})

export function showSettings(model) {
AppSettingsPage({
  build(props) {
    const storage=scoped(props.settingsStorage,model)
    const selected=originOf(storage.getItem(SELECTED))
    const pin=storage.getItem(PIN)
    const draft=storage.getItem(DRAFT)
    const value=draft==null ? selected : draft
    const url=originOf(value)
    const check=readState(storage,CHECK), result=readState(storage,RESULT)
    const pending=url && check.url===url && (check.at!==result.at || result.url!==url)
    const verified=canSave(storage,url)
    const locked=!!pin && pin!==url
    const status=!url ? (value ? 'Enter an HTTPS workers.dev address without a path.' : 'Paste the Worker URL from your own Cloudflare account.') :
      locked ? 'This installation is linked. Use the original relay to keep its phone approval.' :
      pending ? 'Checking… Keep Muse open on your watch. If needed, reopen it and tap Check again.' :
      verified ? (selected===url ? 'Relay reached · Address saved' : 'Relay reached. Confirm the address before saving.') :
      result.url===url && !result.ok ? 'Cannot reach a compatible relay. Check the address and retry.' :
      'Open Muse on the watch, then test the connection.'
    const items=[
      text('Muse',{fontSize:'28px',fontWeight:'bold',color:purple,lineHeight:'40px'}),
      text(model==='bip'?'Bip Max relay':'Active 3 Premium relay',{fontSize:'19px',fontWeight:'bold',marginTop:'18px'}),
      text(selected || 'No relay saved',{marginTop:'6px',marginBottom:'16px'}),
      TextInput({label:'Relay URL',value,placeholder:'https://worker.account.workers.dev',
        onChange:next=>{
          const input=String(next || '').trim()
          // Avoid persisting arbitrary pasted text such as a token.
          storage.setItem(DRAFT,originOf(input) || (input ? 'Invalid address' : ''))
        }}),
      text(status,{marginTop:'12px',color:verified?'#248162':purple})
    ]
    if (url && !locked) items.push(button('Test connection',()=>requestCheck(storage,url)))
    if (verified && url!==selected) items.push(button('Use this relay',()=>saveOrigin(storage,url)))
    if (selected && value!==selected) items.push(button('Restore saved address',()=>storage.setItem(DRAFT,selected)))
    items.push(text('Only use a relay you control. It handles recordings and replies. Never paste a Muse token or an admin key here.',{marginTop:'24px',fontSize:'13px'}))
    return View({style:{padding:'20px'}},items)
  }
})
}

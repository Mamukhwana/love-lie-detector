// This document has a fixed, fragment-free address, no referrer and no game UI.
// Never forward arbitrary event data or read the parent page's location.
const names = new Map([
  ['visit','page_view'],['start','round_start'],['finish','round_complete'],
  ['question','question_set'],['invitation','invitation_created'],['live','host_live']
])
const modes=new Set(['solo','guest','together','host'])
const cleanPage = {page_location:location.origin+'/',page_title:'Love Lie Detector',page_referrer:''}
let consent=false,measurement=''
function tag(){window.dataLayer.push(arguments)}
async function enable(){
  if(consent)return
  consent=true
  try{
    const result=await fetch('/api/config',{cache:'no-store',credentials:'omit',redirect:'error'})
    const {measurementId:id}=await result.json()
    if(!consent||!/^G-[A-Z0-9]{6,16}$/.test(id))return
    measurement=id
    window.dataLayer=[]
    tag('consent','default',{analytics_storage:'granted',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'})
    tag('js',new Date())
    tag('config',id,{...cleanPage,send_page_view:false,allow_google_signals:false,
      allow_ad_personalization_signals:false,cookie_prefix:'lld',cookie_domain:'none',
      cookie_expires:2592000,cookie_update:false,cookie_flags:'SameSite=Strict;Secure'})
    const script=document.createElement('script')
    script.async=true
    script.referrerPolicy='no-referrer'
    script.src='https://www.googletagmanager.com/gtag/js?id='+id
    document.head.append(script)
    window.parent.postMessage({type:'metrics-ready'},location.origin)
  }catch{/* A blocked tag never prevents local game play. */}
}

window.addEventListener('message',({origin,source,data})=>{
  if(origin!==location.origin||source!==window.parent||source===window||!data)return
  if(data.type==='metrics-consent'){enable();return}
  if(data.type==='metrics-revoke'){
    consent=false
    if(measurement)window['ga-disable-'+measurement]=true
    return
  }
  if(!consent||!measurement||data.type!=='metrics-event'||!names.has(data.event)||!modes.has(data.mode))return
  const payload={...cleanPage,send_to:measurement,game_mode:data.mode}
  if(data.event==='question'){
    if(!['preset','custom'].includes(data.kind))return
    payload.question_type=data.kind
  }
  tag('event',names.get(data.event),payload)
})

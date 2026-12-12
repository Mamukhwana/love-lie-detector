import {track} from './metrics.js'
import {startLive} from './live.js'

// Host and viewer have separate video elements. Neither is a tracking source.
function mount({root,role,link,name,onActive}){
  const host=role==='host'
  root.className='presence '+role
  root.hidden=false
  const frame=document.createElement('div')
  frame.className='live-frame'
  const video=document.createElement('video')
  video.id=host?'hostPreview':'hostVideo'
  video.muted=video.autoplay=video.playsInline=true
  video.disablePictureInPicture=true
  video.setAttribute('aria-label',host?'Your live preview':name+' on live video')
  const tag=document.createElement('span')
  tag.textContent=host?'You':name
  frame.append(video,tag)
  const info=document.createElement('div')
  const label=document.createElement('strong')
  label.textContent=host?'Live video':'Join '+name
  const status=document.createElement('div')
  status.className='live-detail'
  status.setAttribute('role','status')
  const startText=host?'Go live':'Join live'
  const toggle=document.createElement('button')
  toggle.type='button';toggle.className='live-toggle'
  info.append(label,status)
  root.replaceChildren(frame,info,toggle)

  let counted=false,controller=null,active=false,closed=false,waiting=false,onStage=false
  function set({state,detail}){
    if(closed)return
    if(host&&state==='connected'&&!counted){track('live',{mode:'host'});counted=true}
    active=['starting','waiting','connected'].includes(state)
    waiting=state==='starting'||state==='waiting'
    root.dataset.state=state
    status.textContent=detail
    label.textContent=host?'Live video':name
    tag.textContent=(state==='connected'?'● Live · ':'')+(host?'You':name)
    frame.hidden=host?!active:state!=='connected'
    toggle.textContent=active?(host?'Stop live':'Leave live'):startText
    if(onStage){
      label.textContent=state==='connected'?'Sharing video':'Live camera on'
      root.hidden=!active
    }
    onActive?.(active,state)
  }
  function join(){
    if(closed||active)return
    counted=false
    controller=startLive({link,role,video,onState:set})
  }
  toggle.onclick=()=>active?controller.stop():join()
  function hidden(){
    if(document.hidden&&active&&host){
      controller.stop()
      status.textContent='Sharing stopped when you switched apps. Tap Go live again.'
    }
  }
  document.addEventListener('visibilitychange',hidden)
  if(host)set({state:'idle',detail:'Share muted video with the invitation holder. Only invite someone you trust. A direct connection can reveal your network address. If needed, encrypted video travels through a relay.'})
  else join()
  return {
    get waiting(){return waiting},
    get stream(){
      const stream=video.srcObject
      return host&&active&&stream?.getVideoTracks()[0]?.readyState==='live'?stream:null
    },
    moveToStage(){
      if(!host||!active)return
      onStage=true
      label.textContent=root.dataset.state==='connected'?'Sharing video':'Live camera on'
      document.getElementById('stage').append(root)
      video.play().catch(()=>{if(!closed&&video.paused)controller.stop()})
    },
    close(){
      closed=true
      document.removeEventListener('visibilitychange',hidden)
      controller?.stop()
      root.replaceChildren()
      root.hidden=true
      if(host)root.remove()
    }
  }
}

export function publish(container,link,onActive){
  const root=document.createElement('section')
  container.append(root)
  return mount({root,role:'host',link,onActive})
}
export function watch(link,name){
  return mount({root:document.getElementById('watch'),role:'guest',link,name})
}

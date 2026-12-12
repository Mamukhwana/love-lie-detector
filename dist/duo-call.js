import {createMedia} from './duo-media.js'
import {openWire} from './duo-wire.js'
import {tracker} from './loader.js'
import {measure} from './round.js'
import {other,validCount} from './duo-state.js'

// Lifetime of the camera is the whole game. Peer transports may come and go.
export function createCall({link,role,count,local,remote,canvas,peerName,
    onStatus,onPaired,onMessage,onSoundBlocked,onReading,needsFace}){
  let wire,stream,media,audio,stopped=false,closed=false,muted=false
  let model,raf,previous=-1,started=0,last=0,attempt=0,generation=0
  let paired=false,ourVideo=false,theirVideo=false,otherCount=0,ready=false
  let retryTimer,joinTimer,mediaTimer,aloneTimer,connectionDeadline
  const id=crypto.randomUUID()
  let accepted=null
  function send(value,drop=false){return wire?.send(value,drop)??false}
  function status(msg,retry=false){if(!stopped)onStatus(msg,retry)}
  function clearRemote(){
    clearTimeout(mediaTimer)
    clearTimeout(aloneTimer)
    clearTimeout(joinTimer)
    paired=ourVideo=theirVideo=false
    media?.stop();media=null
    remote.srcObject=null
    if(ready){ready=false;onPaired(false)}
  }
  function disconnect(){
    generation++
    clearTimeout(retryTimer)
    clearRemote()
    wire?.close();wire=null
  }
  function release(){
    stopped=true
    clearTimeout(connectionDeadline)
    disconnect()
    cancelAnimationFrame(raf)
    for(const t of stream?.getTracks()||[]){t.onended=null;t.stop()}
    local.srcObject=null
    stream=null
    audio?.close().catch(()=>{});audio=null
  }
  function fail(message){
    if(stopped||closed)return
    release()
    onStatus(message,true)
  }
  function reconnect(reason){
    if(closed||stopped)return
    disconnect()
    if(++attempt>5||reason?.includes('invitation has ended'))return fail(reason)
    status('Reconnecting the call…')
    retryTimer=setTimeout(connect,Math.min(6000,650*2**(attempt-1)))
  }
  function check(){
    if(ready||!paired||!ourVideo||!theirVideo||!otherCount)return
    clearTimeout(mediaTimer)
    ready=true;attempt=0
    status('Live')
    onPaired(true,otherCount)
  }
  function startMedia(){
    if(media||!paired||!stream)return
    try{
      media=createMedia({role,stream,local,remote,canvas,audioContext:audio,
        send:value=>send({type:'media',value},['video','audio','path'].includes(value.type)),
        onSoundBlocked,onError:fail,
        onReady(ok){
          if(stopped||closed||!paired)return
          ourVideo=ok
          send({type:'videoReady',ok})
          if(!ok&&ready){reconnect('The video stalled. Rejoin the call.');return}
          check()
        }
      })
      media.setMuted(muted)
    }catch{fail('The call could not start. Open the link directly in Safari or Chrome.')}
  }
  function receive(value){
    if(!paired||!value)return
    if(value.type==='hello'){
      if(value.role!==other(role)||!validCount(value.count)||typeof value.id!=='string'||value.id.length!==36)return
      if(accepted&&accepted!==value.id)return fail('A different session joined. Leave and rejoin together to start a new game.')
      accepted=value.id
      otherCount=value.count
      startMedia()
      return
    }
    if(!media)return
    if(value.type==='videoReady'){
      theirVideo=value.ok===true
      if(!theirVideo&&ready)return reconnect('Video interrupted. Rejoin the call.')
      check()
    }else if(value.type==='media')media.receive(value.value)
    else if(value.type==='game'&&value.value&&typeof value.value==='object')onMessage(value.value)
  }
  function connect(){
    if(closed||stopped||!stream)return
    const mine=++generation
    status(attempt?'Reconnecting the call…':'Connecting to the room…')
    wire=openWire({link,
      onOpen(){if(mine===generation)status('Room open. Checking for '+peerName+'…')},
      onPeer(present){
        if(mine!==generation)return
        clearRemote()
        if(!present){
          status(accepted?'Call paused. '+peerName+' can reconnect.':'Room ready. '+peerName+' needs to tap Join game.')
          aloneTimer=setTimeout(()=>fail('The other player hasn’t joined yet. Check the invitation and rejoin.'),120000)
          return
        }
        paired=true
        status('Connecting both cameras…')
        send({type:'hello',role,count,id})
        mediaTimer=setTimeout(()=>reconnect('No video received. Check your connection and retry.'),16000)
      },
      onMessage(value){if(mine===generation)receive(value)},
      onClose(reason){if(mine===generation)reconnect(reason)}
    })
  }
  async function detect(now){
    if(closed||stopped)return
    const mine=started
    if(now-last>=55&&local.readyState>=2&&local.videoWidth&&local.currentTime!==previous){
      last=now;previous=local.currentTime
      if(needsFace()&&ready){
        try{
          const result=await model.detectForVideo(local,performance.now())
          if(closed||stopped||mine!==started)return
          if(needsFace()&&ready)onReading(measure(result,local.videoWidth,local.videoHeight,true),media?.readPitch()??null,now)
        }catch{
          if(stopped||closed||mine!==started)return
          if(!model.usesGL)return fail('Face tracking stopped. Rejoin to retry this question.')
          try{model=await tracker.fallback()}catch{return fail('Could not load the face tracker. Please retry.')}
        }
      }
    }
    if(!closed&&!stopped&&mine===started)raf=requestAnimationFrame(detect)
  }
  async function start(){
    if(closed||stream)return
    stopped=false;attempt=0
    const mine=++started
    const current=()=>!closed&&!stopped&&mine===started
    connectionDeadline=setTimeout(()=>fail('Camera or tracker startup took too long. Allow access, then rejoin.'),60000)
    if(!navigator.mediaDevices?.getUserMedia||!(window.AudioContext||window.webkitAudioContext))
      return fail('Open this link directly in a browser with camera and microphone support.')
    try{
      status('Allow camera and microphone access')
      audio=new (window.AudioContext||window.webkitAudioContext)()
      audio.resume().catch(()=>{})
      const capture=await navigator.mediaDevices.getUserMedia({
        video:{facingMode:{ideal:'user'},width:{ideal:720},height:{ideal:540},frameRate:{ideal:24,max:30}},
        audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}
      })
      if(!current()){capture.getTracks().forEach(t=>t.stop());return}
      stream=capture
      if(!stream.getVideoTracks().length||!stream.getAudioTracks().length)return fail('The call needs both your camera and microphone.')
      for(const t of stream.getTracks())t.onended=()=>fail('Your camera or microphone stopped. Rejoin when ready.')
      stream.getAudioTracks()[0].enabled=!muted
      local.muted=true;local.srcObject=stream
      await local.play()
      if(!current())return
      status('Preparing face tracking…')
      try{model=await tracker.prepare()}catch{if(current())fail('Face tracking could not load. Check your connection and retry.');return}
      if(!current())return
      clearTimeout(connectionDeadline)
      previous=-1
      raf=requestAnimationFrame(detect)
      connect()
    }catch(e){
      if(!current())return
      fail(e.name==='NotAllowedError'?'Allow camera and microphone access in your browser settings, then rejoin.':
        'Could not start your camera and mic. Close other camera apps and rejoin.')
    }
  }
  return {
    start,
    send(value,drop=false){return send({type:'game',value},drop)},
    get delay(){return Math.min(650,Math.max(0,(wire?.rtt||0)/2))},
    mute(value){muted=value;media?.setMuted(muted);if(stream)stream.getAudioTracks()[0].enabled=muted},
    async sound(){return await media?.enableSound()},
    pause(){if(!stopped&&!closed)fail('Sharing paused when you left this screen. Rejoin to continue.')},
    stop(){closed=true;release()}
  }
}

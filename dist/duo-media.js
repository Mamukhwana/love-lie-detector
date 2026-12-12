import {analyseVoice} from './audio.js'

// All messages, including fallback media and SDP, travel inside the room's
// encrypted envelope. WebRTC and the relay share the original capture.
const rate = 12000
const maxBytes = 48 * 1024
const worklets = new WeakMap()

// Capture off the UI thread so landmark inference cannot starve the mic.
// Reconnects can reuse the same context and registered processor.
function prepareMic(audio) {
  if (worklets.has(audio)) return worklets.get(audio)
  const code=`registerProcessor('duo-mic',class extends AudioWorkletProcessor {
    constructor(){
      super()
      this.buffer=new Float32Array(2048)
      this.used=0
      this.port.onmessage=()=>this.closed=true
    }
    process(inputs){
      if(this.closed)return false
      const block=inputs[0]?.[0]
      if(block)for(const sample of block){
        this.buffer[this.used++]=sample
        if(this.used===this.buffer.length){
          this.port.postMessage(this.buffer)
          this.used=0
        }
      }
      return true
    }
  })`
  const url=URL.createObjectURL(new Blob([code],{type:'text/javascript'}))
  const ready=audio.audioWorklet.addModule(url).finally(()=>URL.revokeObjectURL(url))
  worklets.set(audio,ready)
  return ready
}
const encode = bytes => {
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192)
    raw += String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(raw)
}
function decode(data,limit) {
  if (typeof data !== 'string' || data.length > Math.ceil(limit/3)*4) return null
  try {
    const raw = atob(data)
    return raw.length > limit ? null : Uint8Array.from(raw,c => c.charCodeAt(0))
  } catch { return null }
}

// Reject oversized dimensions before asking the browser to decode a JPEG.
function validFrame(bytes) {
  if (bytes?.[0] !== 255 || bytes[1] !== 216) return false
  for (let i=2; i+8<bytes.length && bytes[i]===255;) {
    const marker=bytes[i+1], size=bytes[i+2]*256+bytes[i+3]
    if (size<2 || i+2+size>bytes.length) return false
    if (marker===192 || marker===194) {
      const h=bytes[i+5]*256+bytes[i+6], w=bytes[i+7]*256+bytes[i+8]
      return w>0 && h>0 && Math.max(w,h)<=384 && Math.min(w,h)<=288
    }
    if (marker===218) return false
    i+=2+size
  }
  return false
}

export function createMedia({role,stream,local,remote,canvas,audioContext:audio,send,onReady,onError,onSoundBlocked}) {
  const host=role==='host', mic=stream.getAudioTracks()[0]
  const preview=document.createElement('canvas'), capture=preview.getContext('2d',{alpha:false})
  const output=canvas.getContext('2d',{alpha:false})
  let stopped=false, encoderBusy=false, decoderBusy=false, mode=null
  let directAt=-Infinity, relayAt=-Infinity, peerDirectUntil=0, announceAt=0
  let pc, descriptionAt, signalledAt=0, negotiating=false, frameCallback, lastTime=-1
  let source, analyser, buffer, processor, speaker, nextSound=0, soundBlocked=false
  const playing=new Set()
  const incoming=new MediaStream()
  remote.autoplay=remote.playsInline=remote.muted=true
  canvas.hidden=true

  // Receiving a picture in one direction says nothing about the other.
  // Only stop the outgoing relay after the peer acknowledges decoded RTC video.
  function announce(now) {
    send({type:'path',direct:mode==='direct' && now-directAt<1500})
    announceAt=now+1000
  }
  function setMode(next) {
    if (stopped || mode===next) return
    mode=next
    canvas.hidden=mode!=='relay'
    speaker?.disconnect()
    if (mode==='direct') {
      for (const node of playing) node.stop()
      playing.clear()
      nextSound=0
      speaker?.connect(audio.destination)
    }
    announce(Date.now())
    onReady(!!mode,mode||'relay')
  }
  function videoFrame() {
    if (stopped) return
    directAt=Date.now()
    setMode('direct')
    if (!stopped && remote.requestVideoFrameCallback)
      frameCallback=remote.requestVideoFrameCallback(videoFrame)
  }

  // Downsample mono microphone input to bounded 16-bit PCM chunks. The
  // processor's output stays silent so the local microphone never loops back.
  function microphone(input) {
    if (stopped || !mic.enabled || document.hidden || Date.now()<peerDirectUntil) return
    const ratio=audio.sampleRate/rate
    const length=Math.round(input.length/ratio)
    const bytes=new Uint8Array(length*2), pcm=new DataView(bytes.buffer)
    for (let i=0, start=0; i<length; i++) {
      const end=Math.min(input.length,Math.round((i+1)*ratio))
      let sum=0
      for (let j=start; j<end; j++) sum+=input[j]
      const value=sum/Math.max(1,end-start)
      pcm.setInt16(2*i,Math.round(Math.max(-1,Math.min(1,value))*32767),true)
      start=end
    }
    send({type:'audio',data:encode(bytes)})
  }
  async function startMic() {
    if (audio.audioWorklet && globalThis.AudioWorkletNode) {
      try {
        await prepareMic(audio)
        if (stopped) return
        processor=new AudioWorkletNode(audio,'duo-mic',{channelCount:1,channelCountMode:'explicit'})
        processor.port.onmessage=event=>microphone(event.data)
      } catch { /* Older WebViews can block worklet modules. */ }
    }
    if (stopped) return
    if (!processor) {
      processor=audio.createScriptProcessor(2048,1,1)
      processor.onaudioprocess=event=>microphone(event.inputBuffer.getChannelData(0))
    }
    source.connect(processor)
    processor.connect(audio.destination)
  }
  function checkAudio() {
    if (stopped) return
    if (audio.state==='running') soundBlocked=false
    else if (!soundBlocked) {
      soundBlocked=true
      onSoundBlocked?.()
    }
  }
  function sound(data) {
    if (mode==='direct' || playing.size>=12 || audio.state!=='running') return
    const bytes=decode(data,6400)
    if (!bytes?.length || bytes.length%2 || nextSound>audio.currentTime+.24) return
    const samples=audio.createBuffer(1,bytes.length/2,rate)
    const channel=samples.getChannelData(0), pcm=new DataView(bytes.buffer)
    for (let i=0; i<channel.length; i++) channel[i]=pcm.getInt16(i*2,true)/32768
    const node=audio.createBufferSource()
    node.buffer=samples
    node.connect(audio.destination)
    node.onended=()=>{ playing.delete(node); node.disconnect() }
    playing.add(node)
    // Queue only a small jitter buffer. Late packets never delay the game.
    if (nextSound<audio.currentTime+.005) nextSound=audio.currentTime+.055
    node.start(nextSound)
    nextSound+=samples.duration
  }

  async function transmit() {
    const {videoWidth:w,videoHeight:h}=local
    if (encoderBusy || local.readyState<2 || !w || !h || !capture) return
    encoderBusy=true
    try {
      const scale=Math.min(1,384/Math.max(w,h),288/Math.min(w,h))
      const width=Math.max(1,Math.floor(w*scale)),height=Math.max(1,Math.floor(h*scale))
      if (preview.width!==width || preview.height!==height) {
        preview.width=width
        preview.height=height
      }
      capture.drawImage(local,0,0,width,height)
      const blob=await new Promise(resolve=>preview.toBlob(resolve,'image/jpeg',.62))
      if (stopped || !blob || blob.size>maxBytes) return
      const bytes=new Uint8Array(await blob.arrayBuffer())
      if (!stopped && !document.hidden && Date.now()>=peerDirectUntil)
        send({type:'video',data:encode(bytes)})
    } catch {
      if (!stopped && !pc) onError('Could not share your camera. Rejoin the call.')
    } finally { encoderBusy=false }
  }
  async function picture(data) {
    if (decoderBusy || !output || Date.now()-directAt<1500) return
    const bytes=decode(data,maxBytes)
    if (!validFrame(bytes)) return
    let image
    decoderBusy=true
    try {
      if (globalThis.createImageBitmap) image=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}))
      else {
        image=new Image()
        image.src='data:image/jpeg;base64,'+data
        await image.decode()
      }
      if (stopped || Date.now()-directAt<1500 || document.hidden) return
      if (canvas.width!==image.width || canvas.height!==image.height) {
        canvas.width=image.width
        canvas.height=image.height
      }
      output.drawImage(image,0,0)
      relayAt=Date.now()
      setMode('relay')
    } catch { /* A corrupt frame is disposable. */ }
    finally { image?.close?.(); decoderBusy=false }
  }

  function closePeer() {
    if (!pc) return
    pc.ontrack=null
    pc.close()
    pc=null
    speaker?.disconnect()
    remote.cancelVideoFrameCallback?.(frameCallback)
    remote.srcObject=null
    peerDirectUntil=0
  }
  function track({track}) {
    if (stopped || !pc) return
    incoming.addTrack(track)
    if (track.kind==='audio') {
      speaker=audio.createMediaStreamSource(new MediaStream([track]))
      if (mode==='direct') speaker.connect(audio.destination)
      return
    }
    remote.srcObject=incoming
    remote.play().catch(()=>{}) // Relay remains active if direct playback fails.
    if (remote.requestVideoFrameCallback) frameCallback=remote.requestVideoFrameCallback(videoFrame)
  }
  async function negotiate(message) {
    if (!pc || negotiating || pc.remoteDescription) return
    negotiating=true
    try {
      if (message) {
        const {type,sdp}=message
        if (type!==(host?'answer':'offer') || typeof sdp!=='string' || sdp.length>32768 ||
            sdp.match(/^m=/gm)?.length!==2 || !/^m=audio /m.test(sdp) || !/^m=video /m.test(sdp)) return
        if (host && pc.signalingState!=='have-local-offer') return
        await pc.setRemoteDescription({type,sdp})
        if (stopped || host) return
      }
      const description=host?await pc.createOffer():await pc.createAnswer()
      if (stopped) return
      await pc.setLocalDescription(description)
      descriptionAt=Date.now()
    } catch { closePeer() }
    finally { negotiating=false }
  }

  function tick() {
    if (stopped || document.hidden) return
    const now=Date.now()
    if (pc && !remote.requestVideoFrameCallback && remote.readyState>=2 &&
        remote.videoWidth && lastTime!==remote.currentTime) {
      lastTime=remote.currentTime
      videoFrame()
    }
    // Give the relay time to take over before interrupting a timed answer.
    if (mode && now-Math.max(directAt,relayAt)>4500) setMode(null)
    if (now>=announceAt) announce(now)
    if (now>=peerDirectUntil) transmit()
    if (pc && descriptionAt!=null && now>=signalledAt && now-descriptionAt<24000 &&
        (host?!pc.remoteDescription:now>=peerDirectUntil) &&
        (pc.iceGatheringState==='complete' || now-descriptionAt>1700)) {
      const {type,sdp}=pc.localDescription
      if (sdp.length<=32768) send({type,sdp})
      signalledAt=now+1700
    }
  }
  function receive(message) {
    if (stopped || !message) return
    if (message.type==='offer' || message.type==='answer') return negotiate(message)
    if (message.type==='path') peerDirectUntil=message.direct===true?Date.now()+3300:0
    if (document.hidden) return
    if (message.type==='video') return picture(message.data)
    if (message.type==='audio') sound(message.data)
  }

  source=audio.createMediaStreamSource(stream)
  analyser=audio.createAnalyser()
  analyser.fftSize=2**Math.ceil(Math.log2(audio.sampleRate*.04))
  buffer=new Float32Array(analyser.fftSize)
  source.connect(analyser)
  startMic().catch(()=>{if (!stopped) onError('Could not start call audio. Open the invitation in Safari or Chrome.')})
  audio.addEventListener('statechange',checkAudio)
  checkAudio()
  try {
    pc=new RTCPeerConnection({iceServers:[{urls:'stun:stun.cloudflare.com:3478'}]})
    pc.ontrack=track
    for (const t of stream.getTracks()) pc.addTrack(t,stream)
    if (host) negotiate()
  } catch { closePeer() }
  const timer=setInterval(tick,125)
  tick()
  return {
    receive,
    async enableSound(){
      if (stopped) return false
      soundBlocked=false
      try { await audio.resume() } catch {}
      checkAudio()
      return audio.state==='running'
    },
    readPitch(){
      if (stopped || !mic.enabled || audio.state!=='running') return null
      analyser.getFloatTimeDomainData(buffer)
      return analyseVoice(buffer,audio.sampleRate).hz
    },
    setMuted(muted){ if (!stopped) mic.enabled=!muted },
    stop(){
      if (stopped) return
      stopped=true
      clearInterval(timer)
      closePeer()
      audio.removeEventListener('statechange',checkAudio)
      source.disconnect()
      analyser.disconnect()
      if (processor?.port) {
        processor.port.onmessage=null
        processor.port.postMessage('stop')
      } else if (processor) processor.onaudioprocess=null
      processor?.disconnect()
      for (const node of playing) { node.stop(); node.disconnect() }
      playing.clear()
      canvas.hidden=true
      canvas.width=canvas.height=preview.width=preview.height=0
    }
  }
}

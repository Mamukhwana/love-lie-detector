import test from 'node:test'
import assert from 'node:assert/strict'
import {resolveObjectURL} from 'node:buffer'
import {createMedia} from '../dist/duo-media.js'

const flush=()=>new Promise(done=>setImmediate(done))
const jpeg=Uint8Array.of(255,216,255,224,0,4,1,1,255,192,0,8,8,0,240,1,64,1,255,217)
const sdp='v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=video 9 UDP/TLS/RTP/SAVPF 97\r\n'
function setup(t,{direct=false,blocked=false,worklet=false}={}) {
  t.mock.timers.enable({apis:['Date','setInterval'],now:5000})
  function install(name,value) {
    const before=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>before?Object.defineProperty(globalThis,name,before):delete globalThis[name])
  }
  class Stream {
    constructor(tracks=[]){this.tracks=tracks}
    addTrack(track){this.tracks.push(track)}
    getTracks(){return this.tracks}
    getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio')}
  }
  install('MediaStream',Stream)
  const sessions=[],peers=[]
  class Peer {
    iceGatheringState='complete'
    tracks=[]
    constructor(){peers.push(this)}
    addTrack(track){ this.tracks.push(track) }
    async createOffer(){return {type:'offer',sdp}}
    async createAnswer(){return {type:'answer',sdp}}
    async setLocalDescription(description) {
      this.localDescription=description
      this.signalingState=description.type==='offer'?'have-local-offer':'stable'
    }
    async setRemoteDescription(description){
      this.remoteDescription=description
      this.ontrack({track:{kind:'audio'}})
      this.ontrack({track:{kind:'video'}})
    }
    close(){this.closed=true}
  }
  install('RTCPeerConnection',direct?Peer:undefined)
  let processorClass
  if(worklet){
    install('AudioWorkletProcessor',class {port={}})
    install('registerProcessor',(name,klass)=>{processorClass=klass})
    install('AudioWorkletNode',class {
      constructor(context){
        this.port={}
        const mic=context.workletMic=new processorClass()
        this.port.postMessage=data=>mic.port.onmessage({data})
        mic.port.postMessage=data=>this.port.onmessage({data})
      }
      connect(){}
      disconnect(){}
    })
  }
  const canvas=()=>({
    draw:t.mock.fn(),
    getContext(){return {drawImage:this.draw}},
    toBlob(fn,type){fn(new Blob([jpeg],{type}))}
  })
  install('document',{createElement:canvas,hidden:false})
  const bitmap={width:320,height:240,close:t.mock.fn()}
  const decode=t.mock.fn(async()=>bitmap)
  install('createImageBitmap',decode)
  function player(role) {
    const mic={kind:'audio',enabled:true,stop:t.mock.fn()}
    const video={kind:'video',enabled:true,stop:t.mock.fn()}
    const stream=new Stream([mic,video])
    const local={videoWidth:960,videoHeight:720,readyState:4}
    const remote={play:async()=>{},requestVideoFrameCallback(fn){this.frame=fn;return 5}}
    const messages=[],states=[],nodes=[],sources=[],errors=[]
    const node=()=>({connect:t.mock.fn(),disconnect:t.mock.fn()})
    const processor=node()
    const tone=Float32Array.from({length:2048},(_,i)=>.6*Math.sin(i*2*Math.PI*200/48000))
    const audio=new EventTarget()
    if(worklet)audio.audioWorklet={async addModule(url){
      const code=await resolveObjectURL(url).text()
      await import('data:text/javascript,'+encodeURIComponent(code))
    }}
    Object.assign(audio,{
      sampleRate:48000,
      currentTime:5,
      state:blocked?'suspended':'running',
      destination:{},
      async resume(){audio.state='running'},
      createMediaStreamSource(stream){const n={...node(),stream};sources.push(n);return n},
      createAnalyser(){return {...node(),getFloatTimeDomainData:dest=>dest.set(tone)}},
      createScriptProcessor(){return processor},
      createBuffer(channels,length,rate) {
        const values=new Float32Array(length)
        return {duration:length/rate,getChannelData:()=>values}
      },
      createBufferSource(){
        const n={...node(),start:t.mock.fn(),stop:t.mock.fn()}
        nodes.push(n)
        return n
      }
    })
    const soundPrompt=t.mock.fn()
    const screen=canvas()
    const media=createMedia({role,stream,local,remote,canvas:screen,audioContext:audio,
      send:value=>{messages.push(value);return true},
      onReady:(ready,path)=>states.push([ready,path]),onError:e=>errors.push(e),onSoundBlocked:soundPrompt})
    sessions.push(media)
    const process=()=>processor.onaudioprocess({inputBuffer:{getChannelData:()=>tone}})
    const last=type=>messages.filter(m=>m.type===type).at(-1)
    return {mic,video,stream,remote,screen,media,messages,states,errors,nodes,sources,audio,
      blocked:soundPrompt,process,last,processor,peer:peers.at(-1)}
  }
  t.after(()=>sessions.forEach(s=>s.stop()))
  return {player,decode,bitmap}
}

test('both directions play video and PCM when RTC is missing, with separate mic and speaker paths',async t=>{
  const {player}=setup(t)
  const a=player('host'),b=player('guest')
  await flush()
  for(const [sender,receiver] of [[a,b],[b,a]]) {
    assert.deepEqual(receiver.states,[])
    await receiver.media.receive(sender.last('video'))
    assert.deepEqual(receiver.states,[[true,'relay']])
    assert.equal(receiver.screen.hidden,false)
    assert.equal(receiver.screen.draw.mock.callCount(),1)
    sender.process()
    receiver.media.receive(sender.last('audio'))
    const node=receiver.nodes[0]
    assert.equal(node.start.mock.callCount(),1)
    assert.ok(node.buffer.getChannelData(0).some(value=>value>.5))
    assert.equal(node.connect.mock.calls[0].arguments[0],receiver.audio.destination)
    assert.ok(sender.sources[0].connect.mock.calls.every(c=>c.arguments[0]!==sender.audio.destination))
    assert.ok(Math.abs(sender.media.readPitch()-200)<5)
    sender.media.setMuted(true)
    assert.equal(sender.mic.enabled,false)
    assert.equal(sender.media.readPitch(),null)
    const n=sender.messages.length
    sender.process()
    assert.equal(sender.messages.length,n)
    sender.media.setMuted(false)
    assert.equal(sender.mic.enabled,true)
  }
  t.mock.timers.tick(4600)
  assert.deepEqual(a.states.at(-1),[false,'relay'])
  assert.deepEqual(b.states.at(-1),[false,'relay'])
})

test('only a decoded RTC frame can suppress relay, and suppression expires on a stalled path',async t=>{
  const {player}=setup(t,{direct:true})
  const a=player('host'),b=player('guest')
  await flush()
  t.mock.timers.tick(150)
  await b.media.receive(a.last('offer'))
  t.mock.timers.tick(150)
  await a.media.receive(b.last('answer'))
  for (const side of [a,b]) {
    assert.deepEqual(side.peer.tracks,[side.mic,side.video])
    assert.equal(side.remote.muted,true)
    assert.equal(side.remote.srcObject.getTracks().length,2)
    assert.deepEqual(side.states,[])
  }
  await b.media.receive(a.last('video'))
  b.remote.frame()
  assert.deepEqual(b.states,[[true,'relay'],[true,'direct']])
  assert.equal(b.screen.hidden,true)
  assert.equal(b.sources[1].connect.mock.calls[0].arguments[0],b.audio.destination)
  a.media.receive(b.last('path'))
  a.process()
  assert.equal(a.last('audio'),undefined)
  b.process()
  assert.ok(b.last('audio'))
  t.mock.timers.tick(3600)
  a.process()
  assert.ok(a.last('audio'))
  await b.media.receive(a.last('video'))
  assert.deepEqual(b.states.at(-1),[true,'relay'])
  b.media.stop()
  assert.ok(b.peer.closed)
  assert.equal(b.remote.srcObject,null)
  assert.equal(b.video.stop.mock.callCount(),0)
  assert.equal(b.mic.stop.mock.callCount(),0)
})

test('invalid frames never reach decoding, a blocked context can resume, and ending discards late frames',async t=>{
  const {player,decode,bitmap}=setup(t,{blocked:true})
  const guest=player('guest')
  await flush()
  assert.equal(guest.blocked.mock.callCount(),1)
  assert.equal(await guest.media.enableSound(),true)
  const huge=jpeg.slice()
  huge[13]=255
  for (const data of ['!',btoa(String.fromCharCode(...huge)),'x'.repeat(70000)]) {
    await guest.media.receive({type:'video',data})
    await guest.media.receive({type:'audio',data})
  }
  assert.equal(decode.mock.callCount(),0)
  const delayed=Promise.withResolvers()
  decode.mock.mockImplementation(()=>delayed.promise)
  const pending=guest.media.receive(guest.last('video'))
  guest.media.stop()
  delayed.resolve(bitmap)
  await pending
  assert.equal(guest.processor.onaudioprocess,null)
  assert.equal(bitmap.close.mock.callCount(),1)
  assert.equal(guest.screen.draw.mock.callCount(),0)
  assert.equal(guest.errors.length,0)
})

test('audio worklet batches microphone samples, mutes immediately and stops on leave',async t=>{
  const {player}=setup(t,{worklet:true})
  const host=player('host')
  await flush()
  const input=[[new Float32Array(128).fill(.25)]]
  const process=()=>host.audio.workletMic.process(input)
  for(let i=0;i<15;i++)assert.equal(process(),true)
  assert.equal(host.last('audio'),undefined)
  process()
  assert.equal(atob(host.last('audio').data).length,1024)
  const before=host.messages.length
  host.media.setMuted(true)
  for(let i=0;i<16;i++)process()
  assert.equal(host.messages.length,before)
  host.media.stop()
  assert.equal(process(),false)
})

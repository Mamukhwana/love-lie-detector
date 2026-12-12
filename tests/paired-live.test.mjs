import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {onRequest} from '../functions/api/challenge.js'
import {createChallenge,openChallenge,readSignal,writeSignal} from '../dist/exchange.js'
import {startLive} from '../dist/live.js'

// The two clients share only the actual challenge handler and its SQLite tables.
// Keep encryption, message types, role proofs and the polling loop under test.
async function pair(t) {
  const origin='https://game.example'
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()})
  function install(key,value) {
    const saved=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>saved ? Object.defineProperty(globalThis,key,saved) : delete globalThis[key])
  }
  const db=new DatabaseSync(':memory:')
  const DB={
    prepare(sql) {
      let args=[]
      return {
        bind(...values){args=values;return this},
        async first(){return db.prepare(sql).get(...args)||null},
        async run(){return {meta:db.prepare(sql).run(...args)}}
      }
    },
    batch(statements){return Promise.all(statements.map(q=>q.run()))}
  }
  const wire=[]
  install('location',{origin})
  install('fetch',async (url,options)=>{
    assert.equal(url,'/api/challenge')
    wire.push(options.body)
    const request=new Request(new URL(url,origin),{...options,headers:{...options.headers,Origin:origin}})
    return onRequest({request,env:{DB}})
  })

  const peers=[],cameras=[]
  const track=()=>({kind:'video',readyState:'live',stop(){this.readyState='ended'}})
  class Stream {
    constructor(tracks){this.tracks=tracks}
    getTracks(){return this.tracks}
    getVideoTracks(){return this.tracks}
  }
  const media={async getUserMedia({audio}){
    assert.equal(audio,false)
    const camera=track()
    cameras.push(camera)
    return new Stream([camera])
  }}
  install('navigator',{mediaDevices:media})
  install('MediaStream',Stream)
  class Peer {
    connectionState='new'
    iceGatheringState='complete'
    constructor(){peers.push(this)}
    addTransceiver(track,opts){this.sender=track;this.transceiver=opts}
    getTransceivers(){return [this.transceiver]}
    async setLocalDescription(desc){this.localDescription=desc}
    async createOffer(){return this.describe('offer')}
    async createAnswer(){return this.describe('answer')}
    describe(type){return {type,sdp:'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na='+this.transceiver.direction+'\r\n'}}
    async setRemoteDescription(desc){
      this.remoteDescription=desc
      if(desc.type==='offer'){
        this.transceiver={direction:'sendrecv'}
        this.ontrack({track:track()})
      }else{
        // Only report a link after both descriptions have crossed the API.
        for(const pc of peers.filter(p=>p.connectionState==='new')){
          pc.connectionState='connected'
          pc.onconnectionstatechange()
        }
      }
    }
    close(){this.connectionState='closed'}
  }
  install('RTCPeerConnection',Peer)
  const links=await createChallenge({host:'A',guest:'B',questions:['First?','Second?']})
  const guest=await openChallenge(links.guestLink)
  assert.equal(guest.role,'guest')
  const pending=new Set(),sessions=[]
  // Let real WebCrypto operations complete between ticks of the virtual clock.
  function wrap(fn){
    return (...args)=>{
      const p=fn(...args).finally(()=>pending.delete(p))
      pending.add(p)
      return p
    }
  }
  const signals={readSignal:wrap(readSignal),writeSignal:wrap(writeSignal)}
  async function settle(){
    await nextTurn()
    while(pending.size){await Promise.all([...pending]);await nextTurn()}
  }
  async function until(check){
    for(let i=0;i<100;i++){
      await settle()
      if(check())return
      t.mock.timers.tick(100)
    }
    assert.fail('Live session stalled: '+JSON.stringify(sessions.map(s=>s.latest)))
  }
  function start(role){
    const player={video:{play:async()=>{},readyState:4,videoWidth:640,videoHeight:480}}
    const link=links[role+'Link']
    const onState=event=>player.latest=event
    const session=startLive({link,role,onState,video:player.video},signals)
    player.stop=session.stop
    sessions.push(player)
    return player
  }
  t.after(async()=>{for(const s of sessions)s.stop();await settle();db.close()})
  return {links,wire,cameras,media,peers,start,settle,until}
}

for(const first of ['guest','host']){
  test(first+' joins first: both sides connect through encrypted signalling and either can end video',async t=>{
    const {links,wire,cameras,peers,start,until,settle}=await pair(t)
    const second=first==='host'?'guest':'host'
    const a=start(first)
    await settle()
    assert.equal(a.latest.state,'waiting')
    const b=start(second)
    await until(()=>a.latest.state==='connected' && b.latest.state==='connected')
    const offer=await readSignal(links.guestLink), answer=await readSignal(links.hostLink)
    assert.equal(offer.type,'offer')
    assert.equal(answer.type,'answer')
    assert.equal(answer.id,offer.id)
    assert.ok(!wire.join('').includes(offer.id))
    assert.ok(!wire.join('').includes('m=video'))
    assert.equal(cameras.length,1)
    assert.equal(peers[0].sender,cameras[0])
    assert.equal(peers[1].sender,undefined)
    assert.equal(peers[1].remoteDescription.sdp,offer.sdp)
    assert.equal(peers[0].remoteDescription.sdp,answer.sdp)
    assert.ok(a.video.srcObject && b.video.srcObject)
    a.stop()
    await until(()=>b.latest.state==='ended')
    assert.equal(a.video.srcObject,null)
    assert.equal(b.video.srcObject,null)
    assert.equal(cameras[0].readyState,'ended')
    assert.ok(peers.every(pc=>pc.connectionState==='closed'))
  })
}

test('host interrupted before the offer can restart with the original waiting guest',async t=>{
  const {links,cameras,media,start,until,settle}=await pair(t)
  const guest=start('guest')
  await settle()
  const permission=Promise.withResolvers()
  const open=media.getUserMedia
  media.getUserMedia=()=>permission.promise
  const interrupted=start('host')
  interrupted.stop()
  permission.resolve(await open({audio:false}))
  await settle()
  assert.equal(cameras[0].readyState,'ended')
  assert.equal(await readSignal(links.guestLink),null)
  media.getUserMedia=open
  const host=start('host')
  await until(()=>guest.latest.state==='connected' && host.latest.state==='connected')
  guest.stop()
  await until(()=>host.latest.state==='ended')
  assert.equal(cameras[1].readyState,'ended')
})

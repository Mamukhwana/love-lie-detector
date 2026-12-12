import test from 'node:test'
import assert from 'node:assert/strict'
import {startLive} from '../dist/live.js'

const flush = () => new Promise(resolve => setImmediate(resolve))
const sdp = direction => 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=' + direction + '\r\n'
function setup(t) {
  const peers = [], requests = [], written = [], mailbox = {}
  t.mock.timers.enable({apis:['setTimeout','Date'], now:100000})
  function install(key, value) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {value, configurable:true})
    t.after(() => saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key])
  }
  class Stream {
    constructor(tracks) { this.tracks = tracks }
    getTracks() { return this.tracks }
    getVideoTracks() { return this.tracks.filter(track => track.kind === 'video') }
  }
  const makeTrack = () => ({kind:'video', readyState:'live', stop:t.mock.fn()})
  const cameraTrack = makeTrack()
  const camera = new Stream([cameraTrack])
  const media = {getUserMedia:async options => { requests.push(options); return camera }}
  install('navigator', {mediaDevices:media})
  install('MediaStream', Stream)
  const events = new EventTarget()
  install('addEventListener', events.addEventListener.bind(events))
  install('removeEventListener', events.removeEventListener.bind(events))
  class Peer {
    iceGatheringState = 'complete'
    connectionState = 'new'
    senders = []
    transceivers = []
    constructor(config) { this.config = config; peers.push(this) }
    addTransceiver(track, opts) { this.senders.push({track, ...opts}) }
    getTransceivers() { return this.transceivers }
    async createOffer() { return {type:'offer', sdp:sdp('sendonly')} }
    async createAnswer() { return {type:'answer', sdp:sdp(this.transceivers[0].direction)} }
    async setLocalDescription(description) { this.localDescription = description }
    async setRemoteDescription(description) {
      this.remoteDescription = description
      if (description.type === 'offer') {
        this.transceivers.push({direction:'sendrecv'})
        this.remoteTrack = makeTrack()
        this.ontrack({track:this.remoteTrack})
      }
    }
    change(value) {
      this.connectionState = value
      this.onconnectionstatechange?.()
    }
    close() { this.closed = true; this.signalingState = 'closed' }
  }
  install('RTCPeerConnection', Peer)
  const signals = {
    async readSignal(role) { return mailbox[role === 'host' ? 'guest' : 'host'] || null },
    async writeSignal(role, value) { mailbox[role] = value; written.push([role, value]); return true }
  }
  function start(role) {
    const video = {play:t.mock.fn(async () => {})}
    const log = []
    const session = startLive({link:role, role, video, onState:event => log.push(event)}, signals)
    t.after(session.stop)
    return {video, log, stop:session.stop, last:() => log.at(-1)}
  }
  async function wait(ms) { t.mock.timers.tick(ms); await flush() }
  return {start, requests, peers, signals, written, mailbox, cameraTrack, camera, media, events, Peer, wait}
}

test('only the host captures video and only the guest receives it', async t => {
  const {start, requests, peers, mailbox, cameraTrack, camera, wait} = setup(t)
  const guest = start('guest')
  await flush()
  assert.equal(guest.last().state, 'waiting')
  assert.equal(peers.length, 0)
  assert.equal(requests.length, 0)
  const host = start('host')
  assert.equal(requests.length, 1)
  assert.equal(requests[0].audio, false)
  await flush()
  assert.equal(mailbox.host.type, 'offer')
  assert.equal(peers[0].senders[0].direction, 'sendonly')
  assert.equal(host.video.srcObject, camera)
  await wait(1700)
  assert.equal(mailbox.guest.id, mailbox.host.id)
  assert.equal(mailbox.guest.type, 'answer')
  assert.equal(peers[1].transceivers[0].direction, 'recvonly')
  assert.deepEqual(peers[1].senders, [])
  assert.equal(requests.length, 1)
  assert.equal(guest.video.srcObject.getVideoTracks()[0], peers[1].remoteTrack)
  for (const player of [host, guest]) {
    assert.equal(player.video.muted, true)
    assert.equal(player.video.autoplay, true)
    assert.equal(player.video.playsInline, true)
  }
  await wait(1700)
  assert.equal(peers[0].remoteDescription.type, 'answer')
  for (const pc of peers) pc.change('connected')
  assert.equal(host.last().state, 'connected')
  assert.equal(guest.last().state, 'connected')
  host.stop()
  host.stop()
  assert.equal(cameraTrack.stop.mock.callCount(), 1)
  assert.equal(host.video.srcObject, null)
  await wait(5500)
  assert.equal(guest.last().state, 'ended')
  assert.equal(guest.video.srcObject, null)
  assert.equal(peers[1].remoteTrack.stop.mock.callCount(), 1)
  assert.ok(peers.every(p => p.closed))
})

test('pagehide or a late camera permission cannot leave a camera active', async t => {
  const {start, media, events, camera, cameraTrack, written, peers} = setup(t)
  let grant
  media.getUserMedia = () => new Promise(resolve => { grant = resolve })
  const host = start('host')
  events.dispatchEvent(new Event('pagehide'))
  grant(camera)
  await flush()
  assert.equal(cameraTrack.stop.mock.callCount(), 1)
  assert.equal(peers.length, 0)
  assert.equal(written.length, 0)
  assert.equal(host.last().state, 'ended')
})

test('a delayed offer cannot establish a connection after the guest has stopped', async t => {
  const {start, signals, written, peers} = setup(t)
  let resolve
  signals.readSignal = () => new Promise(done => { resolve = done })
  const guest = start('guest')
  guest.stop()
  resolve({type:'offer', id:'late-offer', sdp:sdp('sendonly')})
  await flush()
  assert.equal(peers.length, 0)
  assert.equal(written.length, 0)
  assert.equal(guest.last().state, 'ended')
})

test('rejects an unexpected audio stream before applying the offer', async t => {
  const {start, mailbox, peers, requests} = setup(t)
  mailbox.host = {type:'offer', id:'bad-offer', sdp:sdp('sendonly') + 'm=audio 9 UDP/TLS/RTP/SAVPF 96\r\n'}
  const guest = start('guest')
  await flush()
  assert.equal(guest.last().state, 'error')
  assert.equal(peers[0].remoteDescription, undefined)
  assert.equal(peers[0].closed, true)
  assert.equal(requests.length, 0)
})

test('camera refusal and camera loss surface useful errors and release devices', async t => {
  const {start, media, peers, cameraTrack} = setup(t)
  const host = start('host')
  await flush()
  cameraTrack.onended()
  assert.equal(host.last().state, 'error')
  assert.equal(cameraTrack.stop.mock.callCount(), 1)
  assert.equal(peers[0].closed, true)
  media.getUserMedia = async () => { throw new DOMException('Blocked', 'NotAllowedError') }
  const denied = start('host')
  await flush()
  assert.match(denied.last().detail, /Allow camera/)
  assert.equal(peers.length, 1)
})

test('the host renews waiting offers and disregards a previous guest’s stop', async t => {
  const {start, mailbox, written, wait} = setup(t)
  mailbox.guest = {type:'stop', id:'old-session'}
  const host = start('host')
  await flush()
  const first = mailbox.host.id
  await wait(56000)
  assert.equal(written.length, 2)
  assert.equal(mailbox.host.id, first)
  assert.equal(host.last().state, 'waiting')
  mailbox.guest = {type:'stop', id:first}
  await wait(2000)
  assert.equal(host.last().state, 'ended')
})

test('a dropped connection gets a new offer without reopening the camera', async t => {
  const {start, peers, mailbox, requests, wait} = setup(t)
  const host = start('host')
  await flush()
  const old = mailbox.host.id
  peers[0].change('connected')
  peers[0].change('disconnected')
  await wait(8000)
  assert.ok(peers[0].closed)
  assert.equal(peers.length, 2)
  assert.notEqual(mailbox.host.id, old)
  assert.equal(requests.length, 1)
  await wait(31000)
  assert.equal(host.last().state, 'error')
  assert.equal(peers[1].closed, true)
})

test('a closed challenge stops video immediately and clears pending timers', async t => {
  const {start, signals, written, wait, cameraTrack} = setup(t)
  signals.writeSignal = signals.readSignal = async () => { throw Object.assign(Error('Closed'), {status:404}) }
  const host = start('host')
  await flush()
  assert.equal(host.last().state, 'ended')
  assert.equal(cameraTrack.stop.mock.callCount(), 1)
  await wait(60000)
  assert.equal(written.length, 0)
})

test('slow ICE gathering cannot block startup indefinitely', async t => {
  const {start, Peer, written, wait} = setup(t)
  Peer.prototype.setLocalDescription = async function (description) {
    this.localDescription = description
    this.iceGatheringState = 'gathering'
  }
  start('host')
  await flush()
  assert.equal(written.length, 0)
  await wait(4000)
  assert.equal(written[0][1].type, 'offer')
})

test('when direct video stalls, both sides join the same relay without a second camera request',async t=>{
  const {start,signals,requests,wait,mailbox,peers}=setup(t)
  const clients=[]
  signals.startRelay=opts=>{
    const stop=t.mock.fn()
    clients.push({...opts,stop})
    return {stop}
  }
  const host=start('host')
  await flush()
  const guest=start('guest')
  await flush()
  await wait(1500)
  await wait(2500)
  assert.equal(clients.length,2)
  for(const c of clients){
    assert.equal(c.id,mailbox.host.id)
    assert.equal(c.stream!=null,c.role==='host')
    c.onFrame()
  }
  await wait(30000)
  assert.equal(host.last().state,'connected')
  assert.equal(guest.last().state,'connected')
  assert.equal(requests.length,1)
  assert.equal(peers.length,2)
  for(const peer of peers)peer.change('connected')
  assert.ok(clients.every(c=>c.stop.mock.callCount()===1))
  assert.equal(requests.length,1)
})

test('the first offer is available even when the first guest poll is slow',async t=>{
  const {start,signals,mailbox,wait,cameraTrack}=setup(t)
  const poll=Promise.withResolvers()
  signals.readSignal=()=>poll.promise
  const host=start('host')
  await flush()
  assert.equal(mailbox.host.type,'offer')
  await wait(91000)
  assert.equal(host.last().state,'ended')
  assert.match(host.last().detail,/Go live/)
  assert.equal(cameraTrack.stop.mock.callCount(),1)
  poll.resolve(null)
  await flush()
  assert.equal(mailbox.host.type,'stop')
})

test('a missing offer or a stale stop cannot leave the guest waiting forever',async t=>{
  const {start,mailbox,wait,written}=setup(t)
  const guest=start('guest')
  await flush()
  mailbox.host={type:'stop',id:'previous'}
  await wait(8500)
  assert.equal(guest.last().state,'waiting')
  assert.match(guest.last().detail,/Start your test now/)
  await wait(83000)
  assert.equal(guest.last().state,'ended')
  assert.match(guest.last().detail,/Join live/)
  assert.equal(written.length,0)
  mailbox.host={type:'offer',id:'new',sdp:sdp('sendonly')}
  await wait(30000)
  assert.equal(written.length,0)
  start('guest')
  await flush()
  assert.equal(mailbox.guest.id,'new')
})

test('a delayed stop from an older tab is repaired within seconds on the same camera',async t=>{
  const {start,mailbox,wait,requests,peers}=setup(t)
  const host=start('host')
  await flush()
  const first=mailbox.host.id
  mailbox.host={type:'stop',id:'earlier'}
  const guest=start('guest')
  await flush()
  await wait(7000)
  assert.equal(mailbox.host.id,first)
  await wait(1500)
  await wait(1500)
  assert.equal(mailbox.guest.id,first)
  assert.equal(peers[0].remoteDescription.type,'answer')
  for(const pc of peers)pc.change('connected')
  await wait(94000)
  assert.equal(host.last().state,'connected')
  assert.equal(guest.last().state,'connected')
  assert.equal(requests.length,1)
})

test('a guest returning with a new peer receives a fresh host offer',async t=>{
  const {start,mailbox,wait,requests,peers}=setup(t)
  start('host')
  await flush()
  const id=mailbox.host.id
  mailbox.guest={type:'answer',id,sdp:sdp('recvonly')}
  await wait(1300)
  peers[0].change('connected')
  mailbox.guest={...mailbox.guest,sdp:sdp('recvonly')+'a=ice-ufrag:returned\r\n'}
  await wait(5500)
  assert.notEqual(mailbox.host.id,id)
  assert.equal(peers[0].closed,true)
  assert.equal(requests.length,1)
})

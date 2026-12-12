import test from 'node:test'
import assert from 'node:assert/strict'
import {startRelay} from '../dist/relay.js'

const flush = () => new Promise(resolve => setImmediate(resolve))
const jpeg = Uint8Array.of(255,216,42,255,217)
const generate = () => crypto.subtle.generateKey({name:'AES-GCM',length:256}, false, ['encrypt','decrypt'])
async function setup(t) {
  t.mock.timers.enable({apis:['setTimeout']})
  const key = await generate(), sockets = [], canvases = [], sessions = []
  t.after(() => sessions.forEach(session => session.stop()))
  function install(name, value) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{value,configurable:true})
    t.after(() => old ? Object.defineProperty(globalThis,name,old) : delete globalThis[name])
  }
  class WS {
    readyState = 0
    bufferedAmount = 0
    frames = []
    constructor(url,protocols) { Object.assign(this,{url,protocols}); sockets.push(this) }
    send(bytes) { this.frames.push(bytes) }
    close() { this.readyState = 3; this.onclose?.() }
    open() { this.readyState = 1; this.onopen() }
  }
  const doc = new EventTarget()
  doc.createElement = tag => {
    assert.equal(tag,'canvas')
    const canvas = {
      style:{}, draw:t.mock.fn(), getContext(){ return {drawImage:this.draw} },
      toBlob(done, type, quality) {
        assert.equal(type,'image/jpeg')
        assert.equal(quality,.60)
        done(new Blob([jpeg],{type}))
      },
      remove(){ this.parentNode = null }
    }
    canvases.push(canvas)
    return canvas
  }
  const bitmap = {width:240,height:320,close:t.mock.fn()}
  const decode = t.mock.fn(async () => bitmap)
  install('createImageBitmap',decode)
  install('location',{origin:'https://game.example'})
  install('document',doc)
  install('WebSocket',WS)
  const stream = {getVideoTracks:() => [{readyState:'live'}]}
  async function start(role, token=key) {
    const ready = Promise.withResolvers()
    const video = {srcObject:role === 'host' ? stream : null, videoWidth:720, videoHeight:960, readyState:4,
      after(canvas){ canvas.parentNode = this }}
    const onFrame = t.mock.fn(ready.resolve)
    const onError = t.mock.fn(() => ready.resolve('error'))
    const relay = startRelay({link:'private',role,id:'session',video,stream,onFrame,onError},
      async (link,id) => {
        assert.equal(link,'private')
        assert.equal(id,'session')
        return {key:token,protocol:role+'.proof'}
      })
    sessions.push(relay)
    await flush()
    return {ws:sockets.at(-1),canvas:canvases.at(-1),video,onFrame,onError,ready:ready.promise,stop:relay.stop}
  }
  return {start,doc,decode,bitmap,key}
}

test('relays only encrypted JPEG bytes and renders in a separate guest canvas', async t => {
  const {start,decode,bitmap} = await setup(t)
  const host = await start('host')
  const guest = await start('guest')
  assert.equal(host.ws.url,'wss://game.example/api/live')
  assert.deepEqual(host.ws.protocols,['host.proof'])
  assert.deepEqual(guest.ws.protocols,['guest.proof'])
  assert.equal(guest.ws.binaryType,'arraybuffer')
  guest.ws.open()
  host.ws.open()
  await host.ready
  assert.equal(host.canvas.width,240)
  assert.equal(host.canvas.height,320)
  const [data] = host.ws.frames
  assert.ok(data instanceof ArrayBuffer)
  assert.equal(data.byteLength, jpeg.byteLength + 28)
  assert.equal(guest.canvas.parentNode, undefined)
  await guest.ws.onmessage({data})
  await guest.ready
  assert.equal(guest.video.srcObject,null)
  assert.equal(guest.canvas.parentNode,guest.video)
  assert.equal(guest.canvas.className,'live-relay')
  assert.equal(guest.canvas.draw.mock.callCount(),1)
  assert.equal(guest.ws.frames.length,0)
  const blob = decode.mock.calls[0].arguments[0]
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),jpeg)
  assert.equal(bitmap.close.mock.callCount(),1)
  guest.stop()
  guest.stop()
  assert.equal(guest.canvas.parentNode,null)
  assert.equal(guest.ws.readyState,3)
  assert.equal(guest.onError.mock.callCount(),0)
})

test('rejects an invalid key, oversized payloads and text before drawing', async t => {
  const {start,decode} = await setup(t)
  const host = await start('host')
  host.ws.open()
  await host.ready
  for (const data of [host.ws.frames[0], new ArrayBuffer(48*1024+1), 'text']) {
    const guest = await start('guest',await generate())
    guest.ws.open()
    await guest.ws.onmessage({data})
    assert.equal(guest.onError.mock.callCount(),1)
    assert.equal(guest.onFrame.mock.callCount(),0)
    assert.equal(guest.ws.readyState,3)
  }
  assert.equal(decode.mock.callCount(),0)
})

test('hidden tabs and slow sockets produce no frames, visibility resumes capture', async t => {
  const {start,doc} = await setup(t)
  const host = await start('host')
  host.ws.bufferedAmount = 55000
  host.ws.open()
  t.mock.timers.tick(150)
  assert.equal(host.canvas.draw.mock.callCount(),0)
  host.ws.bufferedAmount = 0
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(30000)
  assert.equal(host.ws.frames.length,0)
  assert.equal(host.onError.mock.callCount(),0)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await host.ready
  assert.equal(host.ws.frames.length,1)
  host.ws.close()
  assert.equal(host.onError.mock.callCount(),1)
})

test('stop during asynchronous image decode prevents drawing late frames', async t => {
  const {start,decode,bitmap} = await setup(t)
  const host = await start('host')
  host.ws.open()
  await host.ready
  const guest = await start('guest')
  guest.ws.open()
  const pending = Promise.withResolvers(), started = Promise.withResolvers()
  decode.mock.mockImplementation(async () => { started.resolve(); return pending.promise })
  const response = guest.ws.onmessage({data:host.ws.frames[0]})
  await started.promise
  guest.stop()
  pending.resolve(bitmap)
  await response
  assert.equal(guest.onFrame.mock.callCount(),0)
  assert.equal(guest.canvas.draw.mock.callCount(),0)
  assert.equal(bitmap.close.mock.callCount(),1)
})

test('no guest frames before deadline closes the socket and reports failure', async t => {
  const {start} = await setup(t)
  const guest = await start('guest')
  guest.ws.open()
  t.mock.timers.tick(25001)
  assert.equal(guest.ws.readyState,3)
  assert.equal(guest.onError.mock.callCount(),1)
})

import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as flush} from 'node:timers/promises'
import {openWire} from '../dist/duo-wire.js'
import {onRequest as upgrade} from '../functions/api/duo.js'
import {ticketHash} from '../functions/api/challenge.js'
import {LiveRoom} from '../worker.mjs'

function replace(t,key,value) {
  const original=Object.getOwnPropertyDescriptor(globalThis,key)
  Object.defineProperty(globalThis,key,{value,configurable:true})
  t.after(()=>original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key])
}

async function setup(t){
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  const peers=new Map()
  const room=new LiveRoom({getWebSockets:role=>peers.has(role)?[peers.get(role)]:[]})
  replace(t,'location',{origin:'https://party.example'})
  class Socket {
    readyState=0
    bufferedAmount=0
    frames=[]
    constructor(url,[protocol]){
      this.url=url
      const role=protocol.split('.')[0]
      const server=this.server={
        role,readyState:1,
        deserializeAttachment:()=>({role,duo:true,expires:Date.now()+30000}),
        send:data=>this.onmessage?.({data}),
        close:()=>this.close()
      }
      queueMicrotask(()=>{
        peers.set(role,server)
        this.readyState=1
        this.onopen()
        room.duoPresence()
      })
    }
    send(data){
      this.frames.push(data)
      room.webSocketMessage(this.server,data)
    }
    close(){
      if(this.readyState===3)return
      this.readyState=this.server.readyState=3
      peers.delete(this.server.role)
      room.webSocketClose(this.server)
      this.onclose?.()
    }
  }
  const sockets=[]
  replace(t,'WebSocket',class extends Socket{
    constructor(...args){super(...args);sockets.push(this)}
  })
  async function join(role){
    const log={presence:[],messages:[],closed:[],open:0}
    const wire=openWire({link:role,onOpen:()=>log.open++,onPeer:b=>log.presence.push(b),
      onMessage:m=>log.messages.push(m),onClose:text=>log.closed.push(text)},async(link,id)=>{
      assert.equal(link,role)
      assert.equal(id,'duo-channel-v1')
      return {protocol:role+'.ticket',key}
    })
    t.after(wire.close)
    await flush()
    return {log,wire,socket:sockets.at(-1)}
  }
  return {join,room,peers}
}

async function until(fn){
  for(let i=0;i<1000;i++){await flush();if(fn())return}
  assert.fail('Timed out waiting for wire event')
}

test('both roles send encrypted ordered game and media messages without echo',async t=>{
  const {join}=await setup(t)
  const host=await join('host')
  assert.deepEqual(host.log.presence,[false])
  assert.equal(host.wire.send({type:'hello'}),false)
  const guest=await join('guest')
  assert.equal(guest.log.open,1)
  assert.deepEqual(host.log.presence,[false,true])
  assert.deepEqual(guest.log.presence,[true])
  for(const p of [host,guest]){
    assert.equal(p.socket.url,'wss://party.example/api/duo')
    assert.equal(p.socket.binaryType,'arraybuffer')
    assert.equal(typeof p.wire.rtt,'number')
  }
  const frame={type:'video',image:'x'.repeat(78*1024)}
  const questions=[{type:'ask',question:'Who fell first?'},frame,{type:'go',time:9000}]
  for(const value of questions)assert.equal(host.wire.send(value),true)
  guest.wire.send({type:'reply',answer:'Me!'})
  await until(()=>guest.log.messages.length===3&&host.log.messages.length===1)
  assert.deepEqual(host.log.messages,[{type:'reply',answer:'Me!'}])
  assert.deepEqual(guest.log.messages,questions)
  assert.equal(host.socket.frames[0],'ping')
  for(const data of host.socket.frames.slice(1)){
    assert.ok(data instanceof ArrayBuffer)
    assert.ok(!Buffer.from(data).includes('Who fell first?'))
  }
})

test('a returning player gets a clean connection and the first player keeps their socket',async t=>{
  const {join}=await setup(t)
  const guest=await join('guest'), first=await join('host')
  first.wire.send({private:'discard me'})
  first.wire.close()
  await flush()
  assert.deepEqual(first.log.closed,[])
  assert.deepEqual(guest.log.presence,[false,true,false])
  assert.equal(guest.socket.readyState,1)
  const next=await join('host')
  assert.deepEqual(guest.log.presence,[false,true,false,true])
  next.wire.send({type:'resume'})
  await until(()=>guest.log.messages.length)
  assert.deepEqual(guest.log.messages,[{type:'resume'}])
})

test('congestion drops disposable media before control messages and rejects oversize frames',async t=>{
  const {join}=await setup(t)
  const host=await join('host'),guest=await join('guest')
  host.socket.bufferedAmount=104000
  assert.equal(host.wire.send({frame:'slow'},true),false)
  assert.equal(host.wire.send({frame:'x'.repeat(96*1024)}),false)
  assert.equal(host.wire.send({type:'timing'}),true)
  await until(()=>guest.log.messages.length)
  assert.deepEqual(guest.log.messages,[{type:'timing'}])
})

test('role-bound authenticated encryption rejects a reflected frame',async t=>{
  const {join}=await setup(t)
  const host=await join('host'),guest=await join('guest')
  host.wire.send({action:'show'})
  await until(()=>guest.log.messages.length)
  await host.socket.onmessage({data:host.socket.frames.at(-1)})
  assert.deepEqual(host.log.messages,[])
  assert.equal(host.log.closed.length,1)
  assert.equal(host.socket.readyState,3)
})

test('room validates duplex paths, duplicate seats, binary size, expiry and independent sender quotas',()=>{
  const peers=new Map()
  const room=new LiveRoom({getWebSockets:r=>peers.has(r)?[peers.get(r)]:[]})
  const client=(role,expires=Date.now()+30000)=>({
    readyState:1,received:0,send(){this.received++},close(){this.readyState=3},
    deserializeAttachment:()=>({role,duo:true,expires})
  })
  const host=client('host'),guest=client('guest')
  peers.set('host',host)
  peers.set('guest',guest)
  const request=role=>new Request('https://internal/duo/'+role,{
    headers:{Upgrade:'websocket','X-Expires':String(Date.now()+5000)}})
  assert.equal(room.fetch(request('other')).status,403)
  assert.equal(room.fetch(request('host')).status,409)
  assert.equal(room.fetch(request('guest')).status,409)
  for(const message of ['paired','hello',new ArrayBuffer(28),new ArrayBuffer(98305)]){
    const invalid=client('host')
    room.webSocketMessage(invalid,message)
    assert.equal(invalid.readyState,3)
  }
  const stale=client('guest',1)
  room.webSocketMessage(stale,'ping')
  assert.equal(stale.readyState,3)
  const bytes=new ArrayBuffer(150)
  for(let i=0;i<150;i++){
    room.webSocketMessage(host,bytes)
    room.webSocketMessage(guest,bytes)
  }
  assert.equal(host.received,150)
  assert.equal(guest.received,150)
  room.webSocketMessage(host,bytes)
  assert.equal(host.readyState,3)
  assert.equal(guest.readyState,1)
})

test('duplex upgrade uses only its own room namespace and validates origin before ticket redemption',async t=>{
  const ticket='t'.repeat(43)
  const protocol='host.'+ticket
  const expectedHash=await ticketHash(ticket)
  let used=false,roomName,forwarded
  const DB={prepare:()=>({bind:(hash,role)=>({first:async()=>{
    if(used||hash!==expectedHash||role!=='host')return null
    used=true
    return {host:'pair',session:'stream',expires:Date.now()+30000,role}
  }})})}
  const LIVE={idFromName:name=>roomName=name,get:()=>({fetch:async request=>{
    forwarded=request
    return {status:101,webSocket:{}}
  }})}
  // Node's Response omits the Cloudflare WebSocket extension.
  const Native=Response
  replace(t,'Response',class extends Native {
    constructor(body,init){
      if(init.status!==101){super(body,init);return}
      super(body,{headers:init.headers})
      Object.defineProperty(this,'status',{value:101})
      this.webSocket=init.webSocket
    }
  })
  const connect=(extra={})=>upgrade({env:{DB,LIVE},request:new Request('https://party.example/api/duo',{
    headers:{Upgrade:'websocket',Origin:'https://party.example','Sec-WebSocket-Protocol':protocol,Cookie:'unused',...extra}
  })})
  assert.equal((await connect({Origin:'https://other.example'})).status,403)
  assert.equal((await connect({Upgrade:''})).status,426)
  assert.equal((await connect({'Sec-WebSocket-Protocol':'guest.'+ticket})).status,403)
  assert.equal(used,false)
  const result=await connect()
  assert.equal(result.status,101)
  assert.equal(result.headers.get('Sec-WebSocket-Protocol'),protocol)
  assert.equal(roomName,'duo:pair.stream')
  assert.equal(forwarded.url,'https://internal/duo/host')
  assert.deepEqual([...forwarded.headers.keys()],['upgrade','x-expires'])
  assert.equal((await connect()).status,403)
})

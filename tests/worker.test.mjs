import {test} from 'node:test'
import assert from 'node:assert/strict'
import worker,{LiveRoom} from '../worker.mjs'

function client(role,expires=Date.now()+20000){
  return {messages:[],readyState:1,deserializeAttachment:()=>({role,expires}),
    send(data){this.messages.push(data)},close(){this.readyState=3}}
}
test('the video relay has no public worker endpoint and requires an internal validated handshake',()=>{
  const room=new LiveRoom({})
  assert.equal(worker.fetch().status,404)
  assert.equal(room.fetch(new Request('https://internal/host')).status,403)
  assert.equal(room.fetch(new Request('https://internal/guest',{headers:{Upgrade:'websocket','X-Expires':'0'}})).status,403)
})
test('host packets only reach an active viewer, with no storage and no reverse video',()=>{
  const host=client('host'),guest=client('guest'),expired=client('guest',1)
  const room=new LiveRoom({getWebSockets:role=>role==='host'?[host]:[guest,expired]})
  const frame=new ArrayBuffer(7200)
  room.webSocketMessage(host,frame)
  room.webSocketMessage(host,frame)
  assert.deepEqual(guest.messages,[frame])
  assert.equal(expired.readyState,3)
  assert.deepEqual(expired.messages,[])
  room.webSocketMessage(guest,frame)
  assert.equal(guest.readyState,3)
  assert.deepEqual(host.messages,[])
  room.webSocketClose(guest)
  assert.equal(host.readyState,3)
})
test('reject stale, non-binary or oversized payloads before forwarding them',()=>{
  const room=new LiveRoom({})
  for(const payload of [new ArrayBuffer(49153),'video',new ArrayBuffer(5)]){
    const host=client('host')
    room.webSocketMessage(host,payload)
    assert.equal(host.readyState,3)
  }
  const old=client('host',100)
  room.webSocketMessage(old,new ArrayBuffer(500))
  assert.equal(old.readyState,3)
})

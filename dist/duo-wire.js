import {relayAccess} from './exchange.js'

const utf8=new TextEncoder()
const decoder=new TextDecoder('utf-8',{fatal:true})
const limit=96*1024
const retry='Connection interrupted. Rejoin the call to continue.'
const scope=role=>utf8.encode('duo-channel-v1:'+role)

// Only the room's presence and heartbeat messages are plaintext. Both media
// and game events travel in ordered, authenticated envelopes scoped by sender.
export function openWire({link,onOpen,onPeer,onMessage,onClose},access=relayAccess){
  let ws,key,localScope,remoteScope,heartbeat,pingAt,rtt=null
  let closed=false,paired=null,generation=0,queuedBytes=0
  let outgoing=Promise.resolve(),incoming=Promise.resolve()
  const deadline=setTimeout(()=>fail('The call could not connect. Check your network and try again.'),20000)

  function close(){
    if(closed)return
    closed=true
    clearInterval(heartbeat)
    clearTimeout(deadline)
    if(ws){
      ws.onopen=ws.onmessage=ws.onclose=ws.onerror=null
      ws.close()
    }
    key=null
  }
  function fail(message=retry){
    if(closed)return
    close()
    onClose?.(message)
  }
  function ping(){
    if(closed||ws.readyState!==1)return
    if(pingAt!=null){
      if(performance.now()-pingAt>=12000)fail()
      return
    }
    pingAt=performance.now()
    ws.send('ping')
  }
  function send(value,drop=false){
    if(closed||!paired||ws?.readyState!==1||!value||typeof value!=='object')return false
    const pending=queuedBytes+ws.bufferedAmount
    if(drop&&pending>limit)return false
    if(pending>limit*10){fail();return false}
    let bytes
    try {bytes=utf8.encode(JSON.stringify(value))} catch {return false}
    if(bytes.length+28>limit)return false
    const session=generation
    queuedBytes+=bytes.length
    // WebCrypto promises for audio, images and game events may otherwise
    // finish out of order. Never release queued data to a replacement peer.
    outgoing=outgoing.then(async()=>{
      if(closed||session!==generation)return
      const iv=crypto.getRandomValues(new Uint8Array(12))
      const sealed=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:localScope},key,bytes)
      if(closed||session!==generation||ws.readyState!==1)return
      const frame=new Uint8Array(12+sealed.byteLength)
      frame.set(iv)
      frame.set(new Uint8Array(sealed),12)
      ws.send(frame.buffer)
    }).catch(()=>fail()).finally(()=>{queuedBytes-=bytes.length})
    return true
  }
  async function receive(data){
    if(closed)return
    if(data==='alone'||data==='paired'){
      if(paired===(data==='paired'))return
      paired=data==='paired'
      generation++
      onPeer?.(paired)
      return
    }
    if(!paired||!(data instanceof ArrayBuffer)||data.byteLength<29||data.byteLength>limit)return fail()
    const iv=new Uint8Array(data,0,12)
    const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:remoteScope},
      key,new Uint8Array(data,12))
    if(closed)return
    const value=JSON.parse(decoder.decode(plain))
    if(!value||typeof value!=='object')return fail()
    onMessage?.(value)
  }
  async function connect(){
    const grant=await access(link,'duo-channel-v1')
    if(closed)return
    const role=grant.protocol.split('.')[0]
    key=grant.key
    localScope=scope(role)
    remoteScope=scope(role==='host'?'guest':'host')
    const url=new URL('/api/duo',location.origin)
    if(url.protocol==='https:')url.protocol='wss:'
    else if(['localhost','127.0.0.1','[::1]'].includes(url.hostname))url.protocol='ws:'
    else return fail('Use a secure browser connection to join the call.')
    ws=new WebSocket(url.href,[grant.protocol])
    ws.binaryType='arraybuffer'
    ws.onopen=()=>{
      if(closed)return
      clearTimeout(deadline)
      heartbeat=setInterval(ping,4000)
      ping()
      onOpen?.()
    }
    ws.onerror=ws.onclose=()=>fail()
    ws.onmessage=({data})=>{
      if(data==='pong'){
        if(pingAt!=null)rtt=Math.round(performance.now()-pingAt)
        pingAt=null
        return
      }
      incoming=incoming.then(()=>receive(data)).catch(()=>fail('Could not verify the live connection. Rejoin to try again.'))
      return incoming
    }
  }
  connect().catch(error=>fail(error.status===404?'This invitation has ended.':retry))
  return {send,close,get rtt(){return rtt}}
}

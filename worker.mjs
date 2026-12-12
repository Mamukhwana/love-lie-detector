// Pages redeems a single-use ticket before invoking this private binding.
// The legacy /api/live video feed and /api/duo rooms use separate DO names.
export default {fetch(){return new Response('Not found',{status:404})}}

const roles = new Set(['host','guest'])
const maxPacket = 48 * 1024
const maxDuoPacket = 96 * 1024

export class LiveRoom {
  constructor(ctx) {
    this.ctx = ctx
    this.lastPacket = 0
    this.traffic = new WeakMap()
  }

  fetch(request) {
    const path = new URL(request.url).pathname
    const duo = path.startsWith('/duo/')
    const role = path.slice(duo ? 5 : 1)
    const expires = Number(request.headers.get('X-Expires'))
    if (!roles.has(role) || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        !Number.isSafeInteger(expires) || expires <= Date.now()) {
      return new Response(null,{status:403})
    }
    for (const socket of this.ctx.getWebSockets(role)) {
      if (socket.readyState !== 1) continue
      // Do not let an abandoned mobile connection reserve a seat forever.
      const last = this.traffic.get(socket)?.last
      if (duo && last && Date.now()-last > 18000) socket.close(1000,'Reconnecting')
      else return new Response(null,{status:409})
    }
    const [client,server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server,[role])
    server.serializeAttachment({role,duo,expires:Math.min(expires,Date.now()+30*60*1000)})
    if (duo) {
      this.traffic.set(server,{last:Date.now()})
      this.duoPresence()
    }
    return new Response(null,{status:101,webSocket:client})
  }

  duoSocket(role,exclude) {
    return this.ctx.getWebSockets(role).find(socket=>{
      if (socket===exclude || socket.readyState!==1) return false
      const {duo,expires}=socket.deserializeAttachment()
      if (!duo) return false
      if (expires>Date.now()) return true
      socket.close(1000,'Session ended')
      return false
    })
  }

  duoPresence(exclude) {
    const host = this.duoSocket('host',exclude)
    const guest = this.duoSocket('guest',exclude)
    host?.send(guest?'paired':'alone')
    guest?.send(host?'paired':'alone')
  }

  duoMessage(socket,message,{role,expires}) {
    const now = Date.now()
    const ping = message==='ping'
    if (!roles.has(role) || expires<=now || (!ping && (
        !(message instanceof ArrayBuffer) || message.byteLength<29 || message.byteLength>maxDuoPacket))) {
      socket.close(1008,'Invalid or expired session')
      return
    }
    // Audio and live readings need more frequent packets than one-way JPEG.
    // Bound both bytes and packet count per sender without inspecting content.
    let usage = this.traffic.get(socket)
    if (!usage?.start || now-usage.start>=1000) {
      usage = {start:now,bytes:0,packets:0}
      this.traffic.set(socket,usage)
    }
    usage.last=now
    usage.bytes+=ping?4:message.byteLength
    if (++usage.packets>150 || usage.bytes>3*1024*1024) {
      socket.close(1008,'Session rate limit')
      return
    }
    if (ping) return socket.send('pong')
    const receiver = this.duoSocket(role==='host'?'guest':'host')
    receiver?.send(message)
  }

  webSocketMessage(socket, message) {
    const attachment = socket.deserializeAttachment()
    if (attachment.duo) return this.duoMessage(socket,message,attachment)
    const {role,expires} = attachment
    const now = Date.now()
    if (role !== 'host' || !(message instanceof ArrayBuffer) ||
        message.byteLength < 29 || message.byteLength > maxPacket || expires <= now) {
      socket.close(1008,'Invalid or expired session')
      return
    }
    // Drop bursts rather than queueing stale video on a slow connection.
    if (now - this.lastPacket < 80) return
    this.lastPacket = now
    for (const receiver of this.ctx.getWebSockets('guest')) {
      if (receiver.readyState !== 1) continue
      if (receiver.deserializeAttachment().expires <= now) receiver.close(1000,'Session ended')
      else receiver.send(message)
    }
  }

  webSocketClose(socket) {
    const {duo,role}=socket.deserializeAttachment()
    if (duo) return this.duoPresence(socket)
    const peer = role === 'host' ? 'guest' : 'host'
    for (const receiver of this.ctx.getWebSockets(peer)) {
      if (receiver.readyState === 1) receiver.close(1000,'Peer left')
    }
  }
  webSocketError(socket) {this.webSocketClose(socket)}
}

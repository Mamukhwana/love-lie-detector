// The public site lives on Pages. /api/live checks the ticket before using
// the private binding. Each session has its own ephemeral one-way channel.
export default {fetch(){return new Response('Not found',{status:404})}}

const roles = new Set(['host','guest'])
const maxPacket = 48 * 1024

export class LiveRoom {
  constructor(ctx) {
    this.ctx = ctx
    this.lastPacket = 0
  }

  fetch(request) {
    const role = new URL(request.url).pathname.slice(1)
    const expires = Number(request.headers.get('X-Expires'))
    if (!roles.has(role) || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
        !Number.isSafeInteger(expires) || expires <= Date.now()) {
      return new Response(null,{status:403})
    }
    if (this.ctx.getWebSockets(role).some(socket=>socket.readyState===1)) {
      return new Response(null,{status:409})
    }
    const [client,server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server,[role])
    server.serializeAttachment({role,expires:Math.min(expires,Date.now()+30*60*1000)})
    return new Response(null,{status:101,webSocket:client})
  }

  webSocketMessage(socket, message) {
    const {role,expires} = socket.deserializeAttachment()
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
    const peer = socket.deserializeAttachment().role === 'host' ? 'guest' : 'host'
    for (const receiver of this.ctx.getWebSockets(peer)) {
      if (receiver.readyState === 1) receiver.close(1000,'Peer left')
    }
  }
  webSocketError(socket) {this.webSocketClose(socket)}
}

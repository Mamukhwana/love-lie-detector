import {resolveTicket} from './live.js'

const reject = status => new Response(null,{status,headers:{'Cache-Control':'private, no-store'}})

// The room never receives cookies, cryptographic keys or invitation URLs.
export async function onRequest({request,env}) {
  if (request.method!=='GET' || request.headers.get('Upgrade')?.toLowerCase()!=='websocket') return reject(426)
  if (request.headers.get('Origin')!==new URL(request.url).origin.replace(/^ws/,'http')) return reject(403)
  if (!env?.DB || !env.LIVE) return reject(503)
  const protocol = request.headers.get('Sec-WebSocket-Protocol')
  try {
    const room = await resolveTicket(env.DB,protocol)
    if (!room) return reject(403)
    const id = env.LIVE.idFromName('duo:'+room.host+'.'+room.session)
    const result = await env.LIVE.get(id).fetch(new Request('https://internal/duo/'+room.role,{
      headers:{Upgrade:'websocket','X-Expires':String(room.expires)}
    }))
    if (result.status!==101 || !result.webSocket) return reject(result.status===409 ? 409 : 502)
    return new Response(null,{status:101,webSocket:result.webSocket,
      headers:{'Sec-WebSocket-Protocol':protocol}})
  } catch { return reject(503) }
}

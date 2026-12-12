import {ticketHash} from './challenge.js'

// A ticket can be redeemed only once, even if two upgrade requests race.
export async function resolveTicket(db, protocol) {
  const match = /^(host|guest)\.([a-zA-Z0-9_-]{43})$/.exec(protocol)
  if (!match) return null
  const hash = await ticketHash(match[2])
  const now = Date.now()
  return db.prepare(`DELETE FROM challenge_tickets
    WHERE ticket=? AND role=? AND expires>? AND EXISTS (
      SELECT 1 FROM challenges c WHERE c.host=challenge_tickets.host
        AND c.expires>? AND c.guest_result IS NULL)
    RETURNING host,role,session,
      (SELECT c.expires FROM challenges c WHERE c.host=challenge_tickets.host) AS expires`)
    .bind(hash,match[1],now,now).first()
}

const reject = status => new Response(null,{status,headers:{'Cache-Control':'private, no-store'}})

export async function onRequest({request,env}) {
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return reject(426)
  const origin = new URL(request.url).origin.replace(/^ws/,'http')
  if (request.headers.get('Origin') !== origin) return reject(403)
  const protocol = request.headers.get('Sec-WebSocket-Protocol')
  if (!env?.DB || !env.LIVE) return reject(503)
  try {
    const room = await resolveTicket(env.DB,protocol)
    if (!room) return reject(403)
    const stub = env.LIVE.get(env.LIVE.idFromName(room.host + room.session))
    // Send neither the credential nor the browser's other headers to the room.
    const result = await stub.fetch(new Request('https://internal/'+room.role,{
      headers:{Upgrade:'websocket','X-Expires':String(room.expires)}
    }))
    if (result.status !== 101 || !result.webSocket) return reject(502)
    const headers = new Headers(result.headers)
    headers.set('Sec-WebSocket-Protocol',protocol)
    return new Response(null,{status:101,webSocket:result.webSocket,headers})
  } catch { return reject(503) }
}

// Only opaque envelopes and hashes of role-specific authorisation proofs enter D1.
// The invitation and report fragment secrets are never sent to this endpoint.
const HOUR = 3600000
const TTL = 7 * 24 * HOUR
const REQUEST_LIMIT = 32768
const encoder = new TextEncoder()
const keyPattern = /^[a-zA-Z0-9_-]{43}$/
const boxPattern = /^[a-zA-Z0-9_-]{40,32000}$/
const ready = new WeakSet()
const lastSweep = new WeakMap()

function reply(status, data) {
  return Response.json(data, {status, headers: {
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow'
  }})
}
const invalid = () => reply(400, {error:'Invalid challenge request.'})
const missing = () => reply(404, {error:'This link is invalid, expired or has been closed.'})
const unavailable = () => reply(503, {error:'The invitation service is temporarily unavailable. Please try again.'})

async function digest(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function setup(db, now) {
  if (!ready.has(db)) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS challenges (
        host TEXT UNIQUE NOT NULL, guest TEXT UNIQUE NOT NULL,
        questions TEXT NOT NULL, host_result TEXT, guest_result TEXT,
        expires INTEGER NOT NULL)`),
      db.prepare('CREATE INDEX IF NOT EXISTS challenges_expiry ON challenges(expires)'),
      db.prepare('CREATE TABLE IF NOT EXISTS challenge_limits (bucket TEXT PRIMARY KEY, uses INTEGER, expires INTEGER)'),
      db.prepare('CREATE INDEX IF NOT EXISTS limits_expiry ON challenge_limits(expires)')
    ])
    ready.add(db)
  }

  // Expiry is enforced in every query even when there is no traffic to run cleanup.
  if (now - (lastSweep.get(db) || 0) >= 600000) {
    await db.batch(['challenges','challenge_limits'].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE rowid IN
        (SELECT rowid FROM ${table} WHERE expires <= ? ORDER BY expires LIMIT 128)`).bind(now)))
    lastSweep.set(db, now)
  }
}

async function create(db, request, data, now) {
  const hour = Math.floor(now / HOUR)
  // An independent hourly quota table avoids putting network addresses on reports.
  const source = request.headers.get('CF-Connecting-IP') || 'local'
  const bucket = await digest('challenge-create:' + hour + ':' + source)
  const quota = await db.prepare(`INSERT INTO challenge_limits (bucket,uses,expires) VALUES (?,1,?)
    ON CONFLICT(bucket) DO UPDATE SET uses=uses+1 WHERE uses<24`).bind(bucket,(hour+1)*HOUR).run()
  if (!quota.meta.changes) return reply(429, {error:'Invitation limit reached. Try again next hour.'})
  const expires = now + TTL
  const written = await db.prepare(`INSERT OR IGNORE INTO challenges (host,guest,questions,expires)
    VALUES (?,?,?,?)`).bind(data.host,data.guest,data.box,expires).run()
  if (!written.meta.changes) return reply(409, {error:'Please create another invitation.'})
  return reply(201, {expires})
}

function valid(data) {
  if (!data || data.constructor !== Object || !Object.hasOwn(shapes,data.op)) return false
  const fields = shapes[data.op]
  if (!fields || fields.length !== Object.keys(data).length || !fields.every(k => typeof data[k] === 'string')) return false
  if (fields.includes('box') && !boxPattern.test(data.box)) return false
  if (data.op === 'create') return data.box.length <= 8192 && data.host !== data.guest &&
    keyPattern.test(data.host) && keyPattern.test(data.guest)
  return (data.role === 'host' || data.role === 'guest') && keyPattern.test(data.proof)
}
const shapes = {
  create:['op','host','guest','box'],
  open:['op','role','proof'],
  save:['op','role','proof','box'],
  delete:['op','role','proof']
}

async function handle(db, request, data) {
  const now = Date.now()
  await setup(db, now)
  if (data.op === 'create') return create(db, request, data, now)
  const auth = await digest(data.proof)
  const host = data.role === 'host'
  const role = host ? 'host' : 'guest'
  if (data.op === 'delete') {
    if (!host) return missing()
    const deletion = await db.prepare('DELETE FROM challenges WHERE host=? AND expires>?').bind(auth,now).run()
    return deletion.meta.changes ? reply(200, {ok:true}) : missing()
  }
  if (data.op === 'save') {
    const result = host ? 'host_result' : 'guest_result'
    // A single conditional write prevents two devices from replacing a submission.
    const write = await db.prepare(`UPDATE challenges SET ${result}=?
      WHERE ${role}=? AND expires>? AND ${result} IS NULL`).bind(data.box,auth,now).run()
    if (write.meta.changes) return reply(200, {ok:true})
    const exists = await db.prepare(`SELECT 1 FROM challenges WHERE ${role}=? AND expires>?`).bind(auth,now).first()
    return exists ? reply(409, {error:'This report has already been submitted.'}) : missing()
  }
  const projection = host ? ',host_result,guest_result' : ''
  const row = await db.prepare(`SELECT questions,expires,guest_result IS NOT NULL AS complete${projection}
    FROM challenges WHERE ${role}=? AND expires>?`).bind(auth,now).first()
  if (!row) return missing()
  return reply(200, {
    box:row.questions, expires:row.expires, guestDone:Boolean(row.complete),
    ...(host ? {hostReport:row.host_result, guestReport:row.guest_result} : {})
  })
}

export async function onRequest({request, env}) {
  if (request.method !== 'POST') return reply(405, {error:'Use POST.'})
  if (request.headers.get('Origin') !== new URL(request.url).origin) return reply(403, {error:'Same-origin requests only.'})
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '') || !request.body) return invalid()
  let data
  try {
    const reader = request.body.getReader()
    const decoder = new TextDecoder()
    let length = 0, text = ''
    for (;;) {
      const {done,value} = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > REQUEST_LIMIT) {
        await reader.cancel()
        return reply(413, {error:'Please shorten the answers and try again.'})
      }
      text += decoder.decode(value, {stream:true})
    }
    data = JSON.parse(text + decoder.decode())
    if (!valid(data)) return invalid()
  } catch { return invalid() }
  if (!env?.DB) return unavailable()
  try { return await handle(env.DB,request,data) }
  catch { return unavailable() }
}

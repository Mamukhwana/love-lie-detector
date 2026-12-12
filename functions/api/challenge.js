// Only opaque envelopes and hashes of role-specific authorisation proofs enter D1.
// The invitation and report fragment secrets are never sent to this endpoint.
const HOUR = 3600000
const TTL = 7 * 24 * HOUR
const SIGNAL_TTL = 120000
const TICKET_TTL = 90000
const REQUEST_LIMIT = 32768
const encoder = new TextEncoder()
const keyPattern = /^[a-zA-Z0-9_-]{43}$/
const boxPattern = /^[a-zA-Z0-9_-]{40,32000}$/
let schemaReady = false
let nextSweep = 0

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

function base64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}
async function digest(value) {
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))))
}
export const ticketHash = ticket => digest('live-ticket:' + ticket)

async function setup(db, now) {
  // Cache by isolate. The runtime can supply a new D1 binding object per request.
  if (!schemaReady) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS challenges (
        host TEXT UNIQUE NOT NULL, guest TEXT UNIQUE NOT NULL,
        questions TEXT NOT NULL, host_result TEXT, guest_result TEXT,
        expires INTEGER NOT NULL)`),
      db.prepare('CREATE INDEX IF NOT EXISTS challenges_expiry ON challenges(expires)'),
      // The final live-game report inherits the invitation's lifetime. Both
      // manual closure and the expiry sweep remove it in the same transaction.
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_duo (
        host TEXT PRIMARY KEY NOT NULL REFERENCES challenges(host) ON DELETE CASCADE,
        box TEXT NOT NULL)`),
      db.prepare('CREATE TABLE IF NOT EXISTS challenge_limits (bucket TEXT PRIMARY KEY, uses INTEGER, expires INTEGER)'),
      db.prepare('CREATE INDEX IF NOT EXISTS limits_expiry ON challenge_limits(expires)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_signals (
        host TEXT NOT NULL REFERENCES challenges(host) ON DELETE CASCADE,
        role TEXT NOT NULL, box TEXT NOT NULL, expires INTEGER NOT NULL,
        PRIMARY KEY (host,role))`),
      db.prepare('CREATE INDEX IF NOT EXISTS signals_expiry ON challenge_signals(expires)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS challenge_tickets (
        host TEXT NOT NULL REFERENCES challenges(host) ON DELETE CASCADE,
        role TEXT NOT NULL, session TEXT NOT NULL, ticket TEXT UNIQUE NOT NULL,
        expires INTEGER NOT NULL, PRIMARY KEY (host,role))`),
      db.prepare('CREATE INDEX IF NOT EXISTS tickets_expiry ON challenge_tickets(expires)')
    ])
    schemaReady = true
  }

  // Expiry is enforced in every query even when there is no traffic to run cleanup.
  if (now >= nextSweep) {
    await db.batch(['challenges','challenge_limits','challenge_signals','challenge_tickets'].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE rowid IN
        (SELECT rowid FROM ${table} WHERE expires <= ? ORDER BY expires LIMIT 128)`).bind(now)))
    nextSweep = now + SIGNAL_TTL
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
  if (data.op === 'writeSignal' && data.box.length > 24000) return false
  if (data.op === 'relayTicket' && !keyPattern.test(data.session)) return false
  if (data.op === 'create') return data.box.length <= 8192 && data.host !== data.guest &&
    keyPattern.test(data.host) && keyPattern.test(data.guest)
  return (data.role === 'host' || data.role === 'guest') && keyPattern.test(data.proof)
}
const shapes = {
  create:['op','host','guest','box'],
  open:['op','role','proof'],
  save:['op','role','proof','box'],
  saveDuo:['op','role','proof','box'],
  writeSignal:['op','role','proof','box'],
  readSignal:['op','role','proof'],
  relayTicket:['op','role','proof','session'],
  delete:['op','role','proof']
}

async function signal(db, data, auth, role, now) {
  // Look up the pair through the caller's own proof. A guest cannot choose
  // a host's row or overwrite the offer, even if it knows the session ID.
  if (data.op === 'writeSignal') {
    const written = await db.prepare(`INSERT INTO challenge_signals (host,role,box,expires)
      SELECT host,?,?,MIN(expires,?) FROM challenges
      WHERE ${role}=? AND expires>? AND guest_result IS NULL
        AND NOT EXISTS(SELECT 1 FROM challenge_duo d WHERE d.host=challenges.host)
      ON CONFLICT(host,role) DO UPDATE SET box=excluded.box,expires=excluded.expires`)
      .bind(role,data.box,now+SIGNAL_TTL,auth,now).run()
    return written.meta.changes ? reply(200,{ok:true}) : missing()
  }
  const peer = role === 'host' ? 'guest' : 'host'
  const row = await db.prepare(`SELECT s.box FROM challenges c
    LEFT JOIN challenge_signals s ON s.host=c.host AND s.role=? AND s.expires>?
    WHERE c.${role}=? AND c.expires>? AND c.guest_result IS NULL
      AND NOT EXISTS(SELECT 1 FROM challenge_duo d WHERE d.host=c.host)`)
    .bind(peer,now,auth,now).first()
  return row ? reply(200,{box:row.box}) : missing()
}

async function issueTicket(db, auth, role, session, now) {
  const ticket = base64(crypto.getRandomValues(new Uint8Array(32)))
  // One pending upgrade per role. Reconnecting replaces the previous ticket.
  const written = await db.prepare(`INSERT INTO challenge_tickets (host,role,session,ticket,expires)
    SELECT host,?,?,?,MIN(expires,?) FROM challenges
    WHERE ${role}=? AND expires>? AND guest_result IS NULL
      AND NOT EXISTS(SELECT 1 FROM challenge_duo d WHERE d.host=challenges.host)
    ON CONFLICT(host,role) DO UPDATE SET
      session=excluded.session,ticket=excluded.ticket,expires=excluded.expires`)
    .bind(role,session,await ticketHash(ticket),now+TICKET_TTL,auth,now).run()
  return written.meta.changes ? reply(200,{ticket}) : missing()
}

async function handle(db, request, data) {
  const now = Date.now()
  await setup(db, now)
  if (data.op === 'create') return create(db, request, data, now)
  const auth = await digest(data.proof)
  const host = data.role === 'host'
  const role = host ? 'host' : 'guest'
  if (data.op === 'relayTicket') return issueTicket(db,auth,role,data.session,now)
  if (data.op === 'readSignal' || data.op === 'writeSignal') return signal(db,data,auth,role,now)
  if (data.op === 'delete') {
    if (!host) return missing()
    const deletion = await db.prepare('DELETE FROM challenges WHERE host=? AND expires>?').bind(auth,now).run()
    return deletion.meta.changes ? reply(200, {ok:true}) : missing()
  }
  if (data.op === 'saveDuo') {
    if (!host) return missing()
    // Only one mode can commit. Recheck eligibility inside the write so an
    // independent submission and a live result cannot race into the same game.
    const [write] = await db.batch([
      db.prepare(`INSERT OR IGNORE INTO challenge_duo(host,box)
        SELECT host,? FROM challenges WHERE host=? AND expires>?
        AND host_result IS NULL AND guest_result IS NULL`).bind(data.box,auth,now),
      ...['challenge_signals','challenge_tickets'].map(table =>
        db.prepare(`DELETE FROM ${table} WHERE host=(
          SELECT host FROM challenge_duo WHERE host=?)`).bind(auth))
    ])
    if (write.meta.changes) return reply(200,{ok:true})
    const exists = await db.prepare('SELECT 1 FROM challenges WHERE host=? AND expires>?').bind(auth,now).first()
    return exists ? reply(409,{error:'This invitation already has a report.'}) : missing()
  }
  if (data.op === 'save') {
    const result = host ? 'host_result' : 'guest_result'
    // A single conditional write prevents two devices from replacing a submission.
    const update = db.prepare(`UPDATE challenges SET ${result}=?
      WHERE ${role}=? AND expires>? AND ${result} IS NULL
        AND NOT EXISTS(SELECT 1 FROM challenge_duo d WHERE d.host=challenges.host)`).bind(data.box,auth,now)
    // D1 batches commit atomically. Closing an invitation also cascades on delete.
    const write = host ? await update.run() : (await db.batch([
      update, ...['challenge_signals','challenge_tickets'].map(table =>
        db.prepare(`DELETE FROM ${table} WHERE host=(
          SELECT host FROM challenges WHERE guest=? AND guest_result IS NOT NULL)`).bind(auth))
    ]))[0]
    if (write.meta.changes) return reply(200, {ok:true})
    const exists = await db.prepare(`SELECT 1 FROM challenges WHERE ${role}=? AND expires>?`).bind(auth,now).first()
    return exists ? reply(409, {error:'This report has already been submitted.'}) : missing()
  }
  const projection = host ? ',c.host_result,c.guest_result,d.box AS duo_box' : ''
  const row = await db.prepare(`SELECT c.questions,c.expires,c.guest_result IS NOT NULL AS complete,
      c.host_result IS NOT NULL AS independent,d.host IS NOT NULL AS duo_done${projection}
    FROM challenges c LEFT JOIN challenge_duo d ON d.host=c.host
    WHERE c.${role}=? AND c.expires>?`).bind(auth,now).first()
  if (!row) return missing()
  return reply(200, {
    box:row.questions, expires:row.expires, guestDone:Boolean(row.complete),
    ...(!host && row.independent && !row.complete ? {hostDone:true} : {}),
    ...(row.duo_done ? {duoDone:true} : {}),
    ...(host && row.duo_done ? {duoReport:row.duo_box} : {}),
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
  catch (error) {
    // A replaced or reset database can reuse a warm isolate.
    if (schemaReady && /no such table: challenge(s|_limits|_signals|_tickets|_duo)\b/i.test(error.message)) {
      schemaReady = false
      nextSweep = 0
      try { return await handle(env.DB,request,data) } catch {}
    }
    return unavailable()
  }
}

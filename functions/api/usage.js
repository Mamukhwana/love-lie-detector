import {questions} from '../../dist/questions.js'

// Usage is opt-in. Only day-level counters are retained. Question wording, when
// allowed, is kept separately from browser hashes, game modes and provinces.
const DAY = 86400000
const SAST = 2*3600000
const COOKIE = '__Host-usage'
const MODES = ['solo','together','host','guest']
const COLUMNS = {visit:'visits',start:'starts',finish:'finishes',invitation:'invitations',live:'live'}
const PROVINCES = {
  EC:'Eastern Cape',FS:'Free State',GP:'Gauteng',KZN:'KwaZulu-Natal',LP:'Limpopo',
  MP:'Mpumalanga',NC:'Northern Cape',NW:'North West',WC:'Western Cape'
}
const LOCATIONS = [...Object.values(PROVINCES),'Outside SA','Unknown']
// The public endpoint cannot take a caller's word that arbitrary text is a preset.
const PRESETS = new Set(questions)
const encoder = new TextEncoder()
const hex = bytes => Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('')
const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(text))))
const dayOf = epoch => Math.floor((epoch+SAST)/DAY)
const dateOf = day => new Date(day*DAY).toISOString().slice(0,10)
let initialized = false
let prunedDay = -1

async function setup(db,day) {
  if (!initialized) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS usage_admins (
        digest TEXT PRIMARY KEY, expires INTEGER NOT NULL)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS usage_daily (
        day INTEGER NOT NULL, visitor TEXT NOT NULL, province TEXT NOT NULL, mode TEXT NOT NULL,
        events INTEGER NOT NULL, visits INTEGER DEFAULT 0, starts INTEGER DEFAULT 0,
        finishes INTEGER DEFAULT 0, invitations INTEGER DEFAULT 0, live INTEGER DEFAULT 0,
        custom INTEGER DEFAULT 0, preset INTEGER DEFAULT 0, sharedCustom INTEGER DEFAULT 0,
        PRIMARY KEY(day,visitor,province,mode))`),
      db.prepare(`CREATE TABLE IF NOT EXISTS usage_questions (
        day INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, uses INTEGER NOT NULL,
        PRIMARY KEY(day,kind,text))`)
    ])
    initialized = true
  }
  // Pages has no timer. Drop old buckets on the first usage request of each day.
  if (day !== prunedDay) {
    await db.batch(['usage_daily','usage_questions'].map(table =>
      db.prepare(`DELETE FROM ${table} WHERE day<?`).bind(day-29)))
    prunedDay = day
  }
}

function reply(status,body,cookie) {
  const headers = {'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'}
  if (cookie !== undefined) headers['Set-Cookie'] =
    COOKIE+'='+cookie+'; Path=/; Max-Age='+(cookie?2592000:0)+'; Secure; HttpOnly; SameSite=Strict'
  return Response.json(body,{status,headers})
}
const invalid = () => reply(400,{error:'Invalid usage request.'})
const denied = () => reply(403,{error:'Device approval required.'})
const unavailable = () => reply(503,{error:'Usage service unavailable.'})

function province(cf) {
  const country = cf?.country?.toUpperCase()
  if (!country || country==='XX' || country==='T1') return 'Unknown'
  if (country!=='ZA') return 'Outside SA'
  const code = (cf.regionCode||'').toUpperCase().replace(/^ZA-/,'')
  const canonical = ({GT:'GP',NL:'KZN',ZN:'KZN'})[code] || code
  if (Object.hasOwn(PROVINCES,canonical)) return PROVINCES[canonical]
  const normalize = str => str.toLowerCase().replace(/province|[^a-z]/g,'')
  return Object.values(PROVINCES).find(name=>normalize(name)===normalize(cf.region||'')) || 'Unknown'
}

function valid(data) {
  if (!data || Object.getPrototypeOf(data)!==Object.prototype) return false
  const only = (...keys) => Object.keys(data).every(k=>k==='op'||keys.includes(k))
  if (data.op==='device' || data.op==='logout') return only()
  if (data.op==='report') return only('days') && [1,7,30].includes(data.days)
  if (data.op!=='event' || data.consent!==true || !MODES.includes(data.mode) ||
      typeof data.visitor!=='string' || !/^[a-f0-9]{32}$/.test(data.visitor)) return false
  const common = ['consent','visitor','mode','event']
  if (data.event!=='question') {
    return typeof data.event==='string' && Object.hasOwn(COLUMNS,data.event) && only(...common)
  }
  return only(...common,'kind','question','shared') && ['custom','preset'].includes(data.kind) &&
    (data.question===undefined || (typeof data.question==='string' && data.question.length<=110)) &&
    (data.shared===undefined || typeof data.shared==='boolean')
}

function wording(data) {
  if (!data.question) return null
  const text = data.question.trim().replace(/\s+/g,' ')
  if (data.kind==='preset') return PRESETS.has(text) ? text : null
  if (!text || data.shared!==true || data.mode==='guest') return null
  // Never save links, invitation fragments, account handles or obvious contact details.
  if (/(?:[a-z]+:|www\.|@|#(?:invite|report)=|\b\w+\.[a-z]{2,}\b|(?:\d[\s.()-]*){7}|[\x00-\x1f<>])/i.test(text)) return null
  return text
}

async function record(db,data,cf,day) {
  const visitor = await digest('usage-browser:'+data.visitor)
  const text = wording(data)
  const column = data.event==='question' ? data.kind : COLUMNS[data.event]
  const shared = Number(data.kind==='custom' && !!text)
  // Each write checks the same indexed allowance in a D1 transaction. Do not
  // retain IP addresses or create a separate identifying rate-limit record.
  const allowance = ' WHERE COALESCE((SELECT SUM(events) FROM usage_daily WHERE day=? AND visitor=?),0)<300'
  const stats = db.prepare(`INSERT INTO usage_daily (day,visitor,province,mode,events,${column},sharedCustom)
    SELECT ?,?,?,?,1,1,?${allowance}
    ON CONFLICT(day,visitor,province,mode) DO UPDATE SET
    events=events+1,${column}=${column}+1,sharedCustom=sharedCustom+excluded.sharedCustom`)
    .bind(day,visitor,province(cf),data.mode,shared,day,visitor)
  let result
  if (text) {
    const question = db.prepare(`INSERT INTO usage_questions (day,kind,text,uses)
      SELECT ?,?,?,1${allowance}
      ON CONFLICT(day,kind,text) DO UPDATE SET uses=uses+1`)
      .bind(day,data.kind,text,day,visitor)
    result = (await db.batch([question,stats]))[1]
  } else result = await stats.run()
  return result.meta.changes ? reply(200,{ok:true}) : reply(429,{error:'Daily usage limit reached.'})
}

async function report(db,days,today) {
  const first = today-days+1
  const query = sql => db.prepare(sql).bind(first,today)
  const columns = [...Object.values(COLUMNS),'custom','preset','sharedCustom']
  const totals = columns.map(c=>'COALESCE(SUM('+c+'),0) AS '+c).join(',')
  const [summary,areas,ranking,series,breakdown] = await db.batch([
    query(`SELECT COUNT(DISTINCT visitor) AS visitors,${totals} FROM usage_daily WHERE day BETWEEN ? AND ?`),
    query(`SELECT province AS name,COUNT(DISTINCT visitor) AS visitors,SUM(custom+preset) AS questions
      FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY province`),
    query(`SELECT text,kind,SUM(uses) AS count FROM usage_questions WHERE day BETWEEN ? AND ?
      GROUP BY kind,text ORDER BY count DESC,text,kind LIMIT 100`),
    query(`SELECT day,COUNT(DISTINCT visitor) AS visitors,SUM(finishes) AS finishes
      FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY day`),
    query(`SELECT mode,SUM(starts) AS starts,SUM(finishes) AS finishes
      FROM usage_daily WHERE day BETWEEN ? AND ? GROUP BY mode`)
  ])
  const byDay = new Map(series.results.map(row=>[row.day,row]))
  return reply(200,{
    days,...summary.results[0],
    provinces:LOCATIONS.map(name=>areas.results.find(row=>row.name===name)||{name,visitors:0,questions:0}),
    questions:ranking.results,
    daily:Array.from({length:days},(_,i)=>{
      const day=first+i, row=byDay.get(day)
      return {date:dateOf(day),visitors:row?.visitors||0,finishes:row?.finishes||0}
    }),
    modes:MODES.map(mode=>breakdown.results.find(row=>row.mode===mode)||{mode,starts:0,finishes:0})
  })
}

async function handle(db,request,data) {
  const now = Date.now(), day = dayOf(now)
  await setup(db,day)
  if (data.op==='event') return record(db,data,request.cf,day)
  const token = /(?:^|;\s*)__Host-usage=([a-f0-9]{64})(?=;|$)/.exec(request.headers.get('Cookie')||'')?.[1]
  if (data.op==='logout') {
    if (token) await db.prepare('DELETE FROM usage_admins WHERE digest=?').bind(await digest(token)).run()
    return reply(200,{ok:true},'')
  }
  if (!token && data.op!=='device') return denied()
  const fresh = token ? undefined : hex(crypto.getRandomValues(new Uint8Array(32)))
  const id = await digest(token||fresh)
  const approved = await db.prepare('SELECT 1 FROM usage_admins WHERE digest=? AND expires>?').bind(id,now).first()
  if (data.op==='device') return reply(200,approved ? {approved:true} : {approved:false,digest:id},fresh)
  return approved ? report(db,data.days,day) : denied()
}

export async function onRequest({request,env}) {
  if (request.method!=='POST') return reply(405,{error:'Use POST.'})
  if (request.headers.get('Origin')!==new URL(request.url).origin) return reply(403,{error:'Same origin required.'})
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')||'') || !request.body) return invalid()
  let data
  try {
    const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true})
    let length=0, body=''
    for (;;) {
      const {done,value}=await reader.read()
      if (done) break
      length+=value.byteLength
      if (length>2048) {
        await reader.cancel()
        return reply(413,{error:'Request too large.'})
      }
      body+=decoder.decode(value,{stream:true})
    }
    data=JSON.parse(body+decoder.decode())
    if (!valid(data)) return invalid()
  } catch { return invalid() }
  if (!env?.DB) return unavailable()
  try { return await handle(env.DB,request,data) }
  catch (error) {
    if (initialized && /no such table: usage_(admins|daily|questions)\b/i.test(error.message)) {
      initialized=false
      prunedDay=-1
      try { return await handle(env.DB,request,data) } catch {}
    }
    return unavailable()
  }
}

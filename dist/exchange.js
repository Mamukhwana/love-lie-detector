// Two independent capabilities, one per URL fragment. Only the report holder can
// derive the guest link. Neither fragment secret is included in an HTTP request.
const utf8 = new TextEncoder()
const decode = new TextDecoder()
const invalidLink = 'This invitation or report link is invalid.'
const corrupt = 'This challenge could not be read. Ask for the original link.'
function fail(message,status=400) {
  throw Object.assign(new Error(message), {status})
}

function base64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '')
}
function unpack(text) {
  const raw = atob(text.replaceAll('-','+').replaceAll('_','/'))
  return Uint8Array.from(raw, c=>c.charCodeAt(0))
}
async function hash(value) {
  return base64(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(value))))
}
// All seeds are uniformly random 256-bit secrets or domain-separated derivatives.
const derive = (secret, use) => hash('love-lie-detector:v1:' + use + ':' + secret)
const proof = (secret, role) => derive(secret, role + '-proof')
const guestOf = host => derive(host, 'invite')
const linkFor = (type, secret) => location.origin + '/#' + type + '=' + secret

export function parseLink(link) {
  let url
  try { url = new URL(link,location.origin + '/') } catch { fail(invalidLink) }
  const match = /^#(invite|report)=([a-zA-Z0-9_-]{43})$/.exec(url.hash)
  if (url.origin !== location.origin || !match) fail(invalidLink)
  return {role:match[1] === 'report' ? 'host' : 'guest', secret:match[2]}
}

async function keyFor(secret, kind) {
  const key = unpack(await derive(secret,kind + '-aes'))
  return crypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt','decrypt'])
}

async function seal(value, secret, kind) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await keyFor(secret,kind)
  const bytes = await crypto.subtle.encrypt({name:'AES-GCM',iv},key,utf8.encode(JSON.stringify(value)))
  const envelope = new Uint8Array(12 + bytes.byteLength)
  envelope.set(iv)
  envelope.set(new Uint8Array(bytes),12)
  return base64(envelope)
}
async function read(box,secret,kind) {
  try {
    const envelope = unpack(box)
    const key = await keyFor(secret,kind)
    const data = await crypto.subtle.decrypt({name:'AES-GCM',iv:envelope.slice(0,12)},key,envelope.slice(12))
    return JSON.parse(decode.decode(data))
  } catch { fail(corrupt,422) }
}

async function send(body) {
  const controller = new AbortController()
  const polling = body.op === 'readSignal' || body.op === 'writeSignal'
  const timeout = setTimeout(()=>controller.abort(), polling ? 6000 : 18000)
  let response, result
  try {
    response = await fetch('/api/challenge', {
      method:'POST', mode:'same-origin', credentials:'omit', referrerPolicy:'origin',
      headers:{'Content-Type':'application/json'}, cache:'no-store', redirect:'error',
      body:JSON.stringify(body), signal:controller.signal
    })
    result = await response.json()
  } catch {
    fail('Could not reach the invitation service. Check your connection and try again.',503)
  } finally {
    clearTimeout(timeout)
  }
  if (!response.ok) fail(result?.error || 'Cannot complete the request. Please try again.',response.status)
  return result
}

function clean(text, max, required=false) {
  if (typeof text !== 'string' || text.length > max || (required && !text.trim())) {
    fail('Check your names, questions and answers for empty or overly long text.')
  }
  return text.trim()
}
function config({host='',guest='',questions}={}) {
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 8) fail('Choose 1 to 8 questions.')
  return {host:clean(host,32), guest:clean(guest,32), questions:questions.map(q=>clean(q,110,true))}
}
function roundSummary(row, answerLimit) {
  const {verdict,observation,peaks,pitch=null,answer=''} = row || {}
  if (!['Truth!','Bluff!'].includes(verdict) || !Array.isArray(peaks) || peaks.length !== 3 ||
    ![...peaks].every(n=>Number.isInteger(n)&&n>=0&&n<=100) ||
    (pitch !== null && (!Number.isInteger(pitch) || pitch < 65 || pitch > 500))) fail('Invalid round summary.')
  // Only explicitly allowed summary fields are shared. No frames, audio or samples.
  return {verdict,observation:clean(observation,240,true),peaks:[...peaks],pitch,answer:clean(answer,answerLimit)}
}
function summary(value, count) {
  if (!Number.isSafeInteger(value?.completedAt) || value.completedAt <= 0 || value.completedAt > 8640000000000000 ||
      !Array.isArray(value.rounds) || value.rounds.length !== count) fail('Finish every question before sharing your report.')
  const rounds = Array.from(value.rounds,row=>roundSummary(row,180))
  return {rounds,completedAt:value.completedAt}
}
function duoSummary(value, questions) {
  const rows = value?.rounds
  if (!Array.isArray(rows) || rows.length <= questions.length || rows.length > questions.length+8)
    fail('Both players must ask between one and eight questions.')
  const rounds = Array.from(rows,(row,i)=>{
    const asker = i < questions.length ? 'host' : 'guest'
    const question = clean(row?.question,110,true)
    if (row.asker !== asker || (asker === 'host' && question !== questions[i]))
      fail('The live rounds do not match this invitation.')
    return {asker,question,...roundSummary(row,24)}
  })
  return {rounds}
}

export async function createChallenge(options) {
  const setup = config(options)
  const host = base64(crypto.getRandomValues(new Uint8Array(32)))
  const guest = await guestOf(host)
  const result = await send({
    op:'create', host:await hash(await proof(host,'host')), guest:await hash(await proof(guest,'guest')),
    box:await seal(setup,guest,'questions')
  })
  return {hostLink:linkFor('report',host), guestLink:linkFor('invite',guest), expires:result.expires}
}

export async function openChallenge(link) {
  const {role,secret} = parseLink(link)
  const owner = role === 'host'
  const data = await send({op:'open', role, proof:await proof(secret,role)})
  const guest = owner ? await guestOf(secret) : secret
  const setup = config(await read(data.box,guest,'questions'))
  const count = setup.questions.length
  const result = {
    ...setup, role, expires:data.expires, guestDone:data.guestDone, guestReport:null, hostReport:null,
    guestLink:owner ? linkFor('invite',guest) : null
  }
  if (owner && data.hostReport) result.hostReport = summary(await read(data.hostReport,secret,'host-result'),count)
  if (owner && data.guestReport) result.guestReport = summary(await read(data.guestReport,guest,'guest-result'),count)
  if (!owner && data.hostDone) result.hostDone=true
  if (data.duoDone) {
    result.duoDone = true
    if (owner) {
      const report = duoSummary(await read(data.duoReport,secret,'duo-result'),setup.questions)
      result.duoReport = {host:setup.host,guest:setup.guest,...report}
    }
  }
  return result
}

export async function saveDuoReport(link,report) {
  const {role,secret} = parseLink(link)
  if (role !== 'host') fail('Only the host can save a live report.',403)
  const current = await openChallenge(link)
  if (current.duoDone || current.guestDone || current.hostReport) fail('This invitation already has a report.',409)
  const payload = duoSummary(report,current.questions)
  const box = await seal(payload,secret,'duo-result')
  if (box.length > 32000) fail('The live report is too large.',413)
  await send({op:'saveDuo',role,proof:await proof(secret,role),box})
  return true
}

export async function saveReport(link,report) {
  const {role,secret} = parseLink(link)
  const current = await openChallenge(link)
  if (current.duoDone || (role === 'guest' ? current.guestDone : current.hostReport))
    fail('This report has already been submitted.',409)
  const payload = summary(report,current.questions.length)
  await send({op:'save',role,proof:await proof(secret,role),box:await seal(payload,secret,role+'-result')})
  return true
}

export async function deleteChallenge(hostLink) {
  const {role,secret} = parseLink(hostLink)
  if (role !== 'host') fail('Only the host can close a challenge.',403)
  await send({op:'delete',role,proof:await proof(secret,role)})
  return true
}

const validSession = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,128}$/.test(id)
function checkSignal(signal,role) {
  const message = 'Invalid video connection details.'
  if (!signal || Object.getPrototypeOf(signal) !== Object.prototype) fail(message)
  const {type,id,sdp} = signal
  if (!validSession(id)) fail(message)
  if (type === 'stop' && Object.keys(signal).length === 2) return {type,id}
  if (type !== (role === 'host' ? 'offer' : 'answer') || Object.keys(signal).length !== 3 ||
      typeof sdp !== 'string' || !sdp.trim() || utf8.encode(sdp).length > 14*1024) fail(message)
  // Preserve SDP line endings. No tracks, candidates or session IDs in cleartext.
  return {type,id,sdp}
}

export async function writeSignal(link,signal) {
  const {role,secret} = parseLink(link)
  const payload = checkSignal(signal,role)
  const shared = role === 'host' ? await guestOf(secret) : secret
  const box = await seal(payload,shared,role+'-signal')
  if (box.length > 24000) fail('Video connection details are too large.',413)
  await send({op:'writeSignal',role,proof:await proof(secret,role),box})
  return true
}

export async function readSignal(link) {
  const {role,secret} = parseLink(link)
  const {box} = await send({op:'readSignal',role,proof:await proof(secret,role)})
  if (!box) return null
  const shared = role === 'host' ? await guestOf(secret) : secret
  const peer = role === 'host' ? 'guest' : 'host'
  return checkSignal(await read(box,shared,peer+'-signal'),peer)
}

export async function relayAccess(link,id) {
  if (!validSession(id)) fail('Invalid video session.')
  const {role,secret} = parseLink(link)
  const shared = role === 'host' ? await guestOf(secret) : secret
  // Both participants derive the frame key locally. Only a separate opaque
  // session identifier and the role proof go to the ticket endpoint.
  const session = await derive(shared,'relay-session-'+id)
  const key = await keyFor(shared,'relay-video-'+id)
  const {ticket} = await send({op:'relayTicket',role,proof:await proof(secret,role),session})
  if (typeof ticket !== 'string' || !/^[a-zA-Z0-9_-]{43}$/.test(ticket)) fail('Could not join live video.',503)
  return {key,protocol:role+'.'+ticket}
}

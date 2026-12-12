import {questions} from './questions.js'

const preference = 'lld.analytics.v1'
const lifetime = 30 * 24 * 60 * 60 * 1000
const events = new Set(['visit','start','finish','question','invitation','live'])
const modes = new Set(['solo','together','host','guest'])
// Mirror the server's filter before sending any deliberately shared wording.
const sensitive = /(?:[a-z]+:|www\.|@|#(?:invite|report)=|\b\w+\.[a-z]{2,}\b|(?:\d[\s.()-]*){7}|[\x00-\x1f<>])/i
let choice, panel, settings, wording, decline, requests
let frame, sentConsent = false, ready = false, queue = []

function readChoice() {
  try {
    const value = JSON.parse(localStorage.getItem(preference))
    if (value?.allow === false) return {allow:false}
    if (value?.allow === true && typeof value.wording === 'boolean' &&
        typeof value.visitor === 'string' && /^[a-f0-9]{32}$/.test(value.visitor) &&
        Number.isSafeInteger(value.issued)) return value
  } catch { /* Private browsing may disable storage. */ }
  return null
}

function save(value) {
  try { localStorage.setItem(preference, JSON.stringify(value)) }
  catch {
    // A full storage quota must not preserve a previously granted opt-in.
    try { localStorage.removeItem(preference) } catch {}
  }
  return value
}

function newChoice(share) {
  const random = crypto.getRandomValues(new Uint8Array(16))
  const visitor = Array.from(random, byte => byte.toString(16).padStart(2,'0')).join('')
  return save({allow:true, wording:share, visitor, issued:Date.now()})
}

function post(message) {
  try { frame?.contentWindow?.postMessage(message, location.origin) } catch {}
}

function connectFrame() {
  if (frame || !choice?.allow) return
  const node = document.createElement('iframe')
  node.hidden = true
  node.title = 'Optional game analytics'
  node.referrerPolicy = 'no-referrer'
  node.src = '/metrics-frame'
  frame = node
  node.onload = () => {
    if (frame !== node || !choice?.allow) return
    ready = false
    sentConsent = true
    post({type:'metrics-consent'})
  }
  document.body.append(node)
}

function frameMessage(event) {
  if (!choice?.allow || !frame || !sentConsent || event.origin !== location.origin ||
      event.source !== frame.contentWindow || event.data?.type !== 'metrics-ready') return
  ready = true
  for (const item of queue) post(item)
  queue = []
}

function disconnect() {
  requests?.abort()
  requests = null
  queue = []
  ready = sentConsent = false
  if (frame) {
    post({type:'metrics-revoke'})
    frame.onload = null
    frame.remove()
    frame = null
  }
  try {
    for(const cookie of document.cookie.split(';')){
      const key=cookie.trim().split('=')[0]
      if(/^lld_+ga(?:_[A-Za-z0-9]+)?$/.test(key))document.cookie=key+'=; Max-Age=0; Path=/; Secure; SameSite=Strict'
    }
  } catch {}
}

// Both payloads are built from a short allowlist. Never forward the caller's
// object, a result, an invitation URL or a browser identifier to the frame.
export function track(event, info={}) {
  if (!choice?.allow || !events.has(event)) return
  const mode = info?.mode ?? 'solo'
  if (!modes.has(mode)) return
  try {
    const age = Date.now() - choice.issued
    if (age < 0 || age >= lifetime) choice = newChoice(choice.wording)
    const payload = {op:'event', consent:true, visitor:choice.visitor, event, mode}
    const message = {type:'metrics-event', event, mode}
    if (event === 'question') {
      const {kind, question, author} = info
      if (kind !== 'custom' && kind !== 'preset') return
      if (kind === 'preset' && !questions.includes(question)) return
      payload.kind = message.kind = kind
      if (kind === 'preset') payload.question = question
      else if (choice.wording && mode !== 'guest' && author !== false &&
               typeof question === 'string' && question.trim() && question.length <= 110 && !sensitive.test(question)) {
        payload.question = question
        payload.shared = true
      }
    }
    requests ??= new AbortController()
    fetch('/api/usage', {
      method:'POST', mode:'same-origin', credentials:'omit', cache:'no-store',
      referrerPolicy:'origin', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify(payload), signal:requests.signal
    }).catch(() => {})
    connectFrame()
    if (ready) post(message)
    else if (queue.length < 40) queue.push(message)
  } catch { /* Optional metrics must never interrupt the game. */ }
}

function toggle(open) {
  panel.hidden = !open
  settings.setAttribute('aria-expanded', String(open))
  wording.checked = choice?.allow === true && choice.wording === true
  decline.textContent = choice?.allow ? 'Turn off analytics' : 'No thanks'
}

function apply(value, visit=false) {
  const previous = choice
  choice = value
  if (!choice?.allow) disconnect()
  else if (previous?.wording && !choice.wording) {
    requests?.abort()
    requests = null
  }
  toggle(!choice)
  if (choice?.allow && (visit || !previous?.allow)) {
    const mode = location.hash.startsWith('#invite=') ? 'guest'
      : location.hash.startsWith('#report=') ? 'host' : 'solo'
    track('visit', {mode})
  }
}

export function initMetrics() {
  if (panel || !['/','/index','/index.html'].includes(location.pathname)) return
  const footer = document.querySelector('main footer')
  if (!footer) return
  panel = document.createElement('section')
  panel.id = 'metrics-prompt'
  panel.setAttribute('aria-labelledby','metrics-title')
  panel.innerHTML = `
    <div class="metrics-copy">
      <h2 id="metrics-title">Help improve the game</h2>
      <p>Allow a random 30-day browser ID to count visits, games and question types by approximate province. Google Analytics may use cookies to count game activity. Analytics excludes your answers, camera and audio.</p>
      <label><input type="checkbox" autocomplete="off" aria-describedby="metrics-wording"><span>Share my custom question wording</span></label>
      <p id="metrics-wording">Optional. The admin can read your exact wording and may be able to infer your province. Leave out personal details.</p>
    </div>
    <div class="metrics-actions">
      <button type="button" class="metrics-decline">No thanks</button>
      <button type="button" class="metrics-allow">Allow analytics</button>
    </div>`
  wording = panel.querySelector('input')
  decline = panel.querySelector('.metrics-decline')
  decline.onclick = () => apply(save({allow:false}))
  panel.querySelector('.metrics-allow').onclick = () => {
    const share = wording.checked
    apply(choice?.allow ? save({...choice, wording:share}) : newChoice(share))
  }
  settings = document.createElement('button')
  settings.id = 'metrics-settings'
  settings.type = 'button'
  settings.setAttribute('aria-controls',panel.id)
  settings.textContent = 'Analytics settings'
  settings.onclick = () => {
    toggle(panel.hidden)
    if (!panel.hidden) panel.scrollIntoView({block:'nearest'})
  }
  footer.before(panel)
  footer.append(settings)
  window.addEventListener('message',frameMessage)
  window.addEventListener('storage', event => {
    if (event.key === preference || event.key === null) apply(readChoice())
  })
  window.addEventListener('pageshow', event => {
    if (event.persisted) apply(readChoice(), true)
  })
  apply(readChoice(), true)
}

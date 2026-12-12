import test from 'node:test'
import assert from 'node:assert/strict'
import {questions} from '../dist/questions.js'

const origin = 'https://game.example'
let counter = 0
async function browser(t, pathname='/') {
  function set(name, value) {
    const previous = Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis, name, {configurable:true,value})
    t.after(() => previous ? Object.defineProperty(globalThis,name,previous) : delete globalThis[name])
  }
  const requests = [], frames = [], messages = [], listeners = {}, prefs = new Map()
  const dom = {
    setAttribute(name, value) { this[name] = value },
    scrollIntoView() {}, remove() { this.removed = true }
  }
  const checkbox = {}, yes = {}, no = {}
  const footer = {
    before(node) { this.panel = node },
    append(node) { this.settings = node }
  }
  const createElement = tag => {
    if (tag === 'iframe') return {...dom,contentWindow:{
      postMessage(data, target) { messages.push({data,target}) }
    }}
    return {...dom, querySelector:selector =>
      ({'input':checkbox,'.metrics-allow':yes,'.metrics-decline':no})[selector]}
  }
  set('document', {querySelector:() => footer,createElement,body:{append:frame=>frames.push(frame)}})
  set('location',{origin,pathname,hash:'#invite=private-link-fragment'})
  set('localStorage',{getItem:k=>prefs.get(k)??null, setItem:(k,v)=>prefs.set(k,v)})
  set('window', {addEventListener(name,fn) { listeners[name]=fn }})
  set('fetch', async (url,options) => {
    requests.push({url,...options, body:JSON.parse(options.body)})
    return {ok:true}
  })
  async function load() {
    const metrics = await import('../dist/metrics.js?test=' + ++counter)
    metrics.initMetrics()
    return metrics
  }
  const metrics = await load()
  return {requests,frames,messages,listeners,prefs,checkbox,footer,load,...metrics,
    allow:()=>yes.onclick(), decline:()=>no.onclick(),
    ready:(source=frames.at(-1).contentWindow,from=origin) =>
      listeners.message({source,origin:from,data:{type:'metrics-ready'}})}
}

test('no implicit consent, tracking, viewer ID or Google frame on first visit or refusal', async t => {
  const b=await browser(t)
  assert.equal(b.footer.panel.hidden,false)
  assert.equal(b.checkbox.checked,false)
  b.track('finish')
  b.checkbox.checked=true
  b.decline()
  await b.load()
  assert.equal(b.footer.panel.hidden,true)
  assert.equal(b.checkbox.checked,false)
  assert.deepEqual(JSON.parse([...b.prefs.values()][0]),{allow:false})
  assert.equal(b.frames.length,0)
  assert.equal(b.requests.length,0)
})

test('only explicitly selected, author-written custom text is shared with the admin', async t => {
  const b=await browser(t)
  b.allow()
  const question='Private question?'
  const extra = {answer:'private',host:'host',guest:'guest',audio:'audio'}
  b.track('question',{...extra,kind:'custom',question})
  b.track('question',{kind:'preset',question:questions[0]})
  b.track('question',{kind:'preset',question})
  assert.equal(b.requests.length,3)
  assert.equal(b.requests[1].body.question,undefined)
  assert.equal(b.requests[2].body.question,questions[0])
  b.footer.settings.onclick()
  b.checkbox.checked=true
  b.track('question',{kind:'custom',question})
  assert.equal(b.requests.at(-1).body.question,undefined)
  b.allow()
  for (const mode of ['host','solo','together']) {
    b.track('question',{...extra,kind:'custom',mode,question})
    const result=b.requests.at(-1).body
    assert.deepEqual(result,{op:'event',consent:true,visitor:b.requests[0].body.visitor,
      event:'question',kind:'custom',mode,question,shared:true})
  }
  for (const update of [{mode:'guest'},{mode:'together',author:false},{question:'x'.repeat(111)},
                        {question:'My #invite=secret'}, {question:'https://example.com'}, {question:'123 456 789'}]) {
    b.track('question',{kind:'custom',question,...update})
    assert.equal(b.requests.at(-1).body.question,undefined)
    assert.equal(b.requests.at(-1).body.shared,undefined)
  }
  b.track('start',{mode:'host',kind:'custom',question,...extra})
  assert.deepEqual(Object.keys(b.requests.at(-1).body).sort(),['consent','event','mode','op','visitor'])
})

test('Google frame receives event categories only after a same-origin handshake', async t => {
  const b=await browser(t)
  b.checkbox.checked = true
  b.allow()
  b.track('question',{mode:'host',kind:'custom',question:'Secret wording?'})
  const frame = b.frames[0]
  assert.equal(frame.src,'/metrics-frame')
  assert.equal(frame.referrerPolicy,'no-referrer')
  assert.equal(frame.hidden,true)
  b.ready()
  assert.equal(b.messages.length,0)
  frame.onload()
  b.ready({},origin)
  b.ready(frame.contentWindow,'https://others.example')
  assert.deepEqual(b.messages,[{target:origin,data:{type:'metrics-consent'}}])
  b.ready()
  b.track('invitation',{mode:'host',question:'Ignored'})
  b.track('not-an-event')
  b.track('live',{mode:'private-link-fragment'})
  assert.deepEqual(b.messages.slice(1).map(m=>m.data),[
    {type:'metrics-event',event:'visit',mode:'guest'},
    {type:'metrics-event',event:'question',mode:'host',kind:'custom'},
    {type:'metrics-event',event:'invitation',mode:'host'}
  ])
  assert.ok(b.messages.every(m=>m.target===origin))
  for (const request of b.requests) {
    assert.equal(request.url,'/api/usage')
    assert.equal(request.method,'POST')
    assert.equal(request.credentials,'omit')
    assert.equal(request.cache,'no-store')
    assert.equal(request.referrerPolicy,'origin')
    assert.equal(request.redirect,'error')
    assert.equal(request.body.consent,true)
    assert.match(request.body.visitor,/^[a-f0-9]{32}$/)
    assert.ok(!JSON.stringify(request).includes('private-link-fragment'))
  }
})

test('settings revocation stops the frame, aborts requests and forgets the browser ID', async t => {
  const b=await browser(t)
  b.allow()
  b.frames[0].onload()
  b.ready()
  b.footer.settings.onclick()
  b.decline()
  assert.deepEqual(b.messages.at(-1).data,{type:'metrics-revoke'})
  assert.equal(b.frames[0].removed,true)
  assert.equal(b.requests[0].signal.aborted,true)
  b.track('finish')
  assert.equal(b.requests.length,1)
  const oldVisitor=b.requests[0].body.visitor
  assert.ok(!JSON.stringify([...b.prefs.values()]).includes(oldVisitor))
  b.allow()
  assert.notEqual(b.requests[1].body.visitor,oldVisitor)
  assert.equal(b.frames.length,2)
  b.prefs.clear()
  b.listeners.storage({key:null})
  assert.equal(b.frames[1].removed,true)
  assert.equal(b.footer.panel.hidden,false)
})

test('one visit per page load, visitor reuse then rotation after 30 days', async t => {
  const b=await browser(t)
  b.allow()
  b.initMetrics()
  assert.equal(b.requests.length,1)
  await b.load()
  assert.equal(b.requests.length,2)
  assert.equal(b.requests[0].body.visitor,b.requests[1].body.visitor)
  const [key,value]=[...b.prefs][0]
  const old=JSON.parse(value)
  old.issued-=30*24*60*60*1000
  b.prefs.set(key,JSON.stringify(old))
  await b.load()
  assert.equal(b.requests.length,3)
  assert.notEqual(b.requests[2].body.visitor,old.visitor)
  assert.ok(b.requests.every(r=>r.body.event==='visit'))
})

test('analytics does not start on an admin page even after a prior consent',async t=>{
  const b=await browser(t,'/admin')
  assert.equal(b.footer.panel,undefined)
  b.prefs.set('lld.analytics.v1',JSON.stringify({allow:true,wording:true,visitor:'a'.repeat(32),issued:Date.now()}))
  await b.load()
  b.track('visit')
  assert.equal(b.requests.length,0)
  assert.equal(b.frames.length,0)
})

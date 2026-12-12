import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {onRequest} from '../functions/api/challenge.js'
import {onRequest as upgrade,resolveTicket} from '../functions/api/live.js'
import {createChallenge,openChallenge,saveReport,deleteChallenge,parseLink,readSignal,writeSignal,relayAccess} from '../dist/exchange.js'

const origin = 'https://love-lie-detector.pages.dev'
const api = origin + '/api/challenge'
const setup = {host:'Player One',guest:'Player Two',questions:['Which is your favourite memory?','Would you do it again?']}
const result = {
  rounds:[
    {verdict:'Truth!',observation:'Brow lift rose 2 points.',peaks:[12,98,44],pitch:null,answer:'The beach'},
    {verdict:'Bluff!',observation:'Smile rose 55 points.',peaks:[89,88,67],pitch:174,answer:''}
  ],completedAt:Date.now()
}

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  const history = []
  const DB = {
    prepare(text) {
      // D1 prepares SQL lazily when batch(), run() or first() executes.
      let args = []
      return {
        bind(...values){ args=values; return this },
        async run(){ return {meta:db.prepare(text).run(...args)} },
        async first(){ return db.prepare(text).get(...args) || null }
      }
    },
    async batch(queries) {
      const responses=[]
      for (const q of queries) responses.push(await q.run())
      return responses
    }
  }
  async function post(body,site=origin) {
    const headers = {'Content-Type':'application/json','Origin':site, 'CF-Connecting-IP':'192.0.2.32'}
    const request = new Request(api,{headers,method:'POST',body:JSON.stringify(body)})
    return onRequest({request,env:{DB}})
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{configurable:true,value:{origin}})
  t.mock.method(globalThis,'fetch', async (url,opts) => {
    assert.equal(url,'/api/challenge')
    assert.equal(opts.method,'POST')
    assert.equal(opts.referrerPolicy,'origin')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.mode,'same-origin')
    const request = JSON.parse(opts.body)
    const response = await post(request)
    assert.match(response.headers.get('cache-control'),/no-store/)
    history.push({request,body:await response.clone().json()})
    return response
  })
  t.after(()=>{
    db.close()
    if (previous) Object.defineProperty(globalThis,'location',previous)
    else delete globalThis.location
  })
  return {db,history,post,DB}
}

test('separate links deliver configured questions, optional answers and both encrypted summaries to the host',async t=>{
  const {history,db} = fixture(t)
  const {hostLink,guestLink,expires} = await createChallenge(setup)
  assert.equal(new URL(hostLink).origin,origin)
  assert.match(new URL(hostLink).hash,/^#report=[\w-]{43}$/)
  assert.match(new URL(guestLink).hash,/^#invite=[\w-]{43}$/)
  assert.ok(Math.abs(expires - Date.now() - 7*86400000) < 2000)
  const guest = await openChallenge(new URL(guestLink).hash)
  assert.deepEqual(guest,{...setup,role:'guest',expires,guestDone:false,guestReport:null,hostReport:null,guestLink:null})
  assert.equal((await openChallenge(hostLink)).guestLink,guestLink)
  const withExtras = structuredClone(result)
  withExtras.rounds[0].frames=['never store these']
  withExtras.rawAudio='never store this'
  const host = structuredClone(result)
  host.rounds[0].answer='The mountains'
  assert.equal(await saveReport(hostLink,host),true)
  assert.equal(await saveReport(guestLink,withExtras),true)
  const after = await openChallenge(guestLink)
  assert.deepEqual(after,{...guest,guestDone:true})
  const stored = db.prepare('SELECT * FROM challenges').get()
  const guestResponse = history.at(-1).body
  assert.equal('hostReport' in guestResponse,false)
  assert.equal('guestReport' in guestResponse,false)
  assert.ok(!JSON.stringify(guestResponse).includes(stored.guest_result))
  assert.deepEqual(await openChallenge(hostLink),{
    ...setup,role:'host',expires,guestDone:true,guestReport:result,hostReport:host,guestLink
  })
  const dbAndWire = JSON.stringify([stored,history])
  for (const privateValue of [parseLink(hostLink).secret,parseLink(guestLink).secret,setup.host,setup.guest,
    ...setup.questions,result.rounds[0].answer,host.rounds[0].answer,'never store','Truth!']) {
    assert.ok(!dbAndWire.includes(privateValue))
  }
  for (const {request} of history) {
    if (request.proof) assert.ok(!JSON.stringify(stored).includes(request.proof))
  }
})

test('guest link cannot become a host, replace results or close the invitation', async t=>{
  const {post,history} = fixture(t)
  const {hostLink,guestLink}=await createChallenge(setup)
  await assert.rejects(openChallenge(guestLink.replace('#invite=', '#report=')),{status:404})
  await assert.rejects(deleteChallenge(guestLink),{status:403})
  await openChallenge(guestLink)
  const {request}=history.at(-1)
  assert.equal((await post({...request,op:'delete',role:'host'})).status,404)
  assert.equal((await post({...request,role:'host'})).status,404)
  const writes = await Promise.allSettled([saveReport(guestLink,result),saveReport(guestLink,result)])
  assert.equal(writes.filter(r=>r.status==='fulfilled').length,1)
  assert.equal(writes.find(r=>r.status==='rejected').reason.status,409)
  const original = history.find(h=>h.request.op==='save').request
  assert.equal((await post(original)).status,409)
  await assert.rejects(saveReport(guestLink,result),{status:409})
  assert.equal(await deleteChallenge(hostLink),true)
  await assert.rejects(openChallenge(guestLink),{status:404})
  await assert.rejects(openChallenge(hostLink),{status:404})
})

test('both links expire after seven days, with opportunistic cleanup',async t=>{
  const {db}=fixture(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {hostLink,guestLink,expires}=await createChallenge(setup)
  now=expires-1
  await openChallenge(guestLink)
  now=expires
  await assert.rejects(openChallenge(hostLink),{status:404})
  await assert.rejects(saveReport(guestLink,result),{status:404})
  now+=600001
  await assert.rejects(openChallenge(guestLink),{status:404})
  assert.equal(db.prepare('SELECT COUNT(*) AS total FROM challenges').get().total,0)
})

test('rejects malformed links, mismatched reports, wrong origin, oversized or unexpected payloads', async t=>{
  const {post,history,DB}=fixture(t)
  await assert.rejects(createChallenge({questions:[]}),{status:400})
  await assert.rejects(createChallenge({questions:[' '.repeat(6)]}),{status:400})
  await assert.rejects(createChallenge({questions:Array(9).fill('Question?')}),{status:400})
  await assert.rejects(createChallenge({questions:['x'.repeat(111)]}),{status:400})
  assert.equal(history.length,0)
  const {guestLink}=await createChallenge({questions:['One?']})
  await assert.rejects(openChallenge('https://example.org/'+new URL(guestLink).hash),{status:400})
  await assert.rejects(openChallenge('#invite=short'),{status:400})
  await assert.rejects(saveReport(guestLink,result),{status:400})
  assert.equal((await post(history[0].request,'https://example.org')).status,403)
  assert.equal((await post({...history[0].request,raw:'text'})).status,400)
  assert.equal((await post({...history[0].request,box:'x'.repeat(33000)})).status,413)
  assert.equal((await onRequest({request:new Request(api),env:{DB}})).status,405)
})

test('authenticated encryption detects altered questions and reports', async t=>{
  const {db}=fixture(t)
  const {hostLink,guestLink}=await createChallenge(setup)
  await saveReport(guestLink,result)
  db.exec('UPDATE challenges SET guest_result=questions')
  await assert.rejects(openChallenge(hostLink),{status:422})
  db.exec("UPDATE challenges SET questions='bad'")
  await assert.rejects(openChallenge(guestLink),{status:422})
  assert.equal(await deleteChallenge(hostLink),true)
})

test('creation limit applies to one hourly bucket and leaves no raw IP in D1',async t=>{
  const {db}=fixture(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  for(let i=0;i<24;i++)await createChallenge(setup)
  await assert.rejects(createChallenge(setup),{status:429})
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM challenge_limits').all()).includes('192.0.2.32'))
  now+=3600000
  await createChallenge(setup)
})

const offer = {type:'offer',id:'fe103c30fa304aa8b366ea7da99d7205',sdp:'v=0\r\no=- private-offer IN IP4 192.0.2.88\r\n'}
const answer = {...offer,type:'answer',sdp:'v=0\r\no=- private-answer IN IP4 192.0.2.89\r\n'}

test('signaling reads only the encrypted latest peer state for the active pair',async t=>{
  const {db,history,post}=fixture(t)
  const {hostLink,guestLink}=await createChallenge(setup)
  const other=await createChallenge(setup)
  assert.equal(await writeSignal(hostLink,offer),true)
  const write=history.at(-1).request
  assert.equal((await post({...write,role:'guest'})).status,404)
  assert.equal((await post({...write,box:'x'.repeat(24001)})).status,400)
  assert.equal(await readSignal(hostLink),null)
  assert.equal(await readSignal(other.guestLink),null)
  assert.deepEqual(await readSignal(guestLink),offer)
  await writeSignal(guestLink,answer)
  assert.deepEqual(await readSignal(hostLink),answer)
  const stop={id:offer.id,type:'stop'}
  await writeSignal(guestLink,stop)
  assert.deepEqual(await readSignal(hostLink),stop)
  assert.deepEqual(await readSignal(guestLink),offer)
  const stored=db.prepare('SELECT * FROM challenge_signals').all()
  assert.equal(stored.length,2)
  const text=JSON.stringify([history,stored])
  for(const value of [offer.id,'private-offer','private-answer','192.0.2.88',parseLink(hostLink).secret,parseLink(guestLink).secret]) {
    assert.ok(!text.includes(value))
  }
  db.exec("UPDATE challenge_signals SET box=(SELECT box FROM challenge_signals WHERE role='host') WHERE role='guest'")
  await assert.rejects(readSignal(hostLink),{status:422})
  await deleteChallenge(hostLink)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM challenge_signals').get().n,0)
  await assert.rejects(writeSignal(guestLink,answer),{status:404})
  await assert.rejects(readSignal(hostLink),{status:404})
})

test('signaling enforces roles, size, per-write expiry, guest submission and invitation expiry',async t=>{
  const {db}=fixture(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {hostLink,guestLink}=await createChallenge(setup)
  await assert.rejects(writeSignal(guestLink,offer),{status:400})
  await assert.rejects(writeSignal(hostLink,answer),{status:400})
  await assert.rejects(writeSignal(hostLink,{...offer,sdp:'a'.repeat(14337)}),{status:400})
  await assert.rejects(writeSignal(hostLink,{...offer,id:''}),{status:400})
  await assert.rejects(writeSignal(guestLink,{...answer,extra:'no'}),{status:400})
  await writeSignal(hostLink,offer)
  now+=60000
  await writeSignal(guestLink,answer)
  now+=60000
  assert.equal(await readSignal(guestLink),null)
  assert.deepEqual(await readSignal(hostLink),answer)
  await saveReport(hostLink,result)
  await writeSignal(hostLink,offer)
  await saveReport(guestLink,result)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM challenge_signals').get().n,0)
  await assert.rejects(writeSignal(hostLink,offer),{status:404})
  await assert.rejects(readSignal(guestLink),{status:404})
  const another=await createChallenge(setup)
  now=another.expires-1
  await writeSignal(another.hostLink,offer)
  now++
  await assert.rejects(readSignal(another.guestLink),{status:404})
  await assert.rejects(writeSignal(another.guestLink,answer),{status:404})
})

test('relay keys match within a pair and session, each ticket is opaque, role-bound and single-use', async t=>{
  const {db,DB,history,post}=fixture(t)
  const {hostLink,guestLink,expires}=await createChallenge(setup)
  const host=await relayAccess(hostLink,offer.id)
  const guest=await relayAccess(guestLink,offer.id)
  assert.match(host.protocol,/^host\.[\w-]{43}$/)
  assert.match(guest.protocol,/^guest\.[\w-]{43}$/)
  const guestRequest=history.at(-1).request
  assert.equal((await post({...guestRequest,role:'host'})).status,404)
  assert.equal((await post({...guestRequest,session:'short'})).status,400)
  assert.equal(host.key.extractable,false)
  const params={name:'AES-GCM',iv:crypto.getRandomValues(new Uint8Array(12))}
  const bytes=new Uint8Array([1,2,3])
  const sealed=await crypto.subtle.encrypt(params,host.key,bytes)
  assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt(params,guest.key,sealed)),bytes)
  const pending=db.prepare('SELECT * FROM challenge_tickets').all()
  assert.equal(pending.length,2)
  const stored=JSON.stringify(pending)
  for(const value of [host.protocol.split('.')[1],guest.protocol.split('.')[1],guestRequest.proof,
    offer.id,parseLink(hostLink).secret,parseLink(guestLink).secret]) assert.ok(!stored.includes(value))
  assert.ok(!JSON.stringify(history).includes(offer.id))
  assert.equal(await resolveTicket(DB,guest.protocol.replace('guest.','host.')),null)
  const claims=await Promise.all([resolveTicket(DB,host.protocol),resolveTicket(DB,host.protocol)])
  assert.equal(claims.filter(Boolean).length,1)
  const one=claims.find(Boolean)
  const two=await resolveTicket(DB,guest.protocol)
  assert.equal(one.role,'host')
  assert.equal(two.role,'guest')
  assert.equal(one.host,two.host)
  assert.equal(one.session,two.session)
  assert.equal(one.expires,expires)
  const later=await relayAccess(hostLink,'another-session')
  assert.notEqual((await resolveTicket(DB,later.protocol)).session,one.session)
  await assert.rejects(crypto.subtle.decrypt(params,later.key,sealed))
  const other=await relayAccess((await createChallenge(setup)).guestLink,offer.id)
  await assert.rejects(crypto.subtle.decrypt(params,other.key,sealed))
})

test('relay tickets are invalidated on replacement, timeout, submission, closure and challenge expiry', async t=>{
  const {db,DB}=fixture(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {hostLink,guestLink}=await createChallenge(setup)
  await assert.rejects(relayAccess(hostLink,''),{status:400})
  const first=await relayAccess(hostLink,offer.id)
  const next=await relayAccess(hostLink,offer.id)
  assert.notEqual(first.protocol,next.protocol)
  assert.equal(await resolveTicket(DB,first.protocol),null)
  now+=90000
  assert.equal(await resolveTicket(DB,next.protocol),null)
  const guest=await relayAccess(guestLink,offer.id)
  await saveReport(guestLink,result)
  assert.equal(await resolveTicket(DB,guest.protocol),null)
  await assert.rejects(relayAccess(hostLink,offer.id),{status:404})
  const again=await createChallenge(setup)
  const pending=await relayAccess(again.hostLink,offer.id)
  await deleteChallenge(again.hostLink)
  assert.equal(await resolveTicket(DB,pending.protocol),null)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM challenge_tickets').get().n,0)
  const another=await createChallenge(setup)
  now=another.expires-1
  const final=await relayAccess(another.hostLink,offer.id)
  now++
  assert.equal(await resolveTicket(DB,final.protocol),null)
  await assert.rejects(relayAccess(another.guestLink,offer.id),{status:404})
})

test('same-origin WebSocket upgrades echo a single approved protocol only to the browser',async t=>{
  const {DB,db}=fixture(t)
  const {hostLink,expires}=await createChallenge(setup)
  const {protocol}=await relayAccess(hostLink,offer.id)
  const ticket=db.prepare('SELECT * FROM challenge_tickets').get()
  let roomName,forwarded
  const webSocket={}
  const LIVE={
    idFromName(name){roomName=name;return name},
    get(){return {async fetch(request){
      forwarded=request
      return {webSocket,status:101,headers:new Headers()}
    }}}
  }
  // Node's built-in Response excludes the Cloudflare WebSocket upgrade extension.
  const Native=globalThis.Response
  globalThis.Response=class extends Native {
    constructor(body,init) {
      if(init.status!==101){super(body,init);return}
      super(body,{headers:init.headers})
      Object.defineProperty(this,'status',{value:101})
      this.webSocket=init.webSocket
    }
  }
  t.after(()=>{globalThis.Response=Native})
  const connect=(extra={})=>upgrade({env:{DB,LIVE},request:new Request(origin+'/api/live',{headers:{
    Origin:origin, Upgrade:'websocket','Sec-WebSocket-Protocol':protocol,Cookie:'unrelated',...extra
  }})})
  assert.equal((await connect({Upgrade:'other'})).status,426)
  assert.equal((await connect({Origin:'https://example.org'})).status,403)
  assert.equal((await connect({'Sec-WebSocket-Protocol':protocol+',other'})).status,403)
  assert.equal(forwarded,undefined)
  const accepted=await connect()
  assert.equal(accepted.status,101)
  assert.equal(accepted.webSocket,webSocket)
  assert.equal(accepted.headers.get('Sec-WebSocket-Protocol'),protocol)
  assert.equal(roomName,ticket.host+ticket.session)
  assert.equal(forwarded.url,'https://internal/host')
  assert.deepEqual(Object.fromEntries(forwarded.headers),{upgrade:'websocket','x-expires':String(expires)})
  assert.equal((await connect()).status,403)
})

import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {onRequest} from '../functions/api/challenge.js'
import {createChallenge,openChallenge,saveReport,deleteChallenge,parseLink,readSignal,writeSignal} from '../dist/exchange.js'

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

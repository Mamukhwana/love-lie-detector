import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {onRequest} from '../functions/api/challenge.js'
import {resolveTicket} from '../functions/api/live.js'
import {
  createChallenge,openChallenge,deleteChallenge,saveDuoReport,saveReport,
  parseLink,relayAccess,readSignal,writeSignal
} from '../dist/exchange.js'

const setup={host:'Holly',guest:'Glenn',questions:['Who fell first?','Who sent the first text?']}
const row={verdict:'Truth!',peaks:[91,82,73],pitch:176,observation:'Smile rose by 30 points.',answer:'Yes'}
const rounds=[
  ...setup.questions.map(question=>({...row,question,asker:'host'})),
  {...row,question:'Do you remember our song?',asker:'guest',pitch:null,answer:'Of course'}
]
const independent={rounds:[row,row],completedAt:Date.now()}

async function fixture(t) {
  const db=new DatabaseSync(':memory:')
  const DB={
    prepare(sql){
      let args=[]
      return {
        bind(...values){args=values;return this},
        async run(){return {meta:db.prepare(sql).run(...args)}},
        async first(){return db.prepare(sql).get(...args)||null}
      }
    },
    batch(queries){return Promise.all(queries.map(q=>q.run()))}
  }
  const origin='https://example.test'
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'location',{value:{origin},configurable:true})
  t.after(()=>{
    db.close()
    if(previous)Object.defineProperty(globalThis,'location',previous)
    else delete globalThis.location
  })
  const wire=[]
  const post=body=>onRequest({env:{DB},request:new Request(origin+'/api/challenge',{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)
  })})
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'/api/challenge')
    const request=JSON.parse(options.body)
    const response=await post(request)
    wire.push({request,reply:await response.clone().json()})
    return response
  })
  return {db,DB,wire,post,...await createChallenge(setup)}
}

test('the private link reopens both turns while the invitation only discloses completion',async t=>{
  const {db,hostLink,guestLink,wire}=await fixture(t)
  const before=await openChallenge(guestLink)
  assert.equal('duoDone' in before,false)
  await saveDuoReport(hostLink,{rounds:rounds.map(r=>({...r,video:'private recording'})),audio:'private recording'})
  const host=await openChallenge(hostLink)
  assert.equal(host.duoDone,true)
  assert.deepEqual(host.duoReport,{host:setup.host,guest:setup.guest,rounds})
  assert.deepEqual(await openChallenge(guestLink),{...before,duoDone:true})
  const stored=db.prepare('SELECT box FROM challenge_duo').get()
  assert.ok(stored.box.length>40)
  assert.equal(wire.at(-1).reply.duoReport,undefined)
  assert.ok(!JSON.stringify(wire.at(-1)).includes(stored.box))
  const text=JSON.stringify([stored,wire])
  for(const secret of [parseLink(hostLink).secret,parseLink(guestLink).secret,setup.host,
    setup.guest,'private recording',row.observation,row.verdict,...rounds.map(r=>r.question),'Of course'])
    assert.equal(text.includes(secret),false)
  db.exec("UPDATE challenge_duo SET box=(SELECT questions FROM challenges)")
  await assert.rejects(openChallenge(hostLink),{status:422})
  assert.equal((await openChallenge(guestLink)).duoDone,true)
  await deleteChallenge(hostLink)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM challenge_duo').get().n,0)
  await assert.rejects(openChallenge(hostLink),{status:404})
})

test('the guest cannot store or replace a report, including with a forged role',async t=>{
  const {wire,post,hostLink,guestLink}=await fixture(t)
  await assert.rejects(saveDuoReport(guestLink,{rounds}),{status:403})
  await openChallenge(guestLink)
  const guest={...wire.at(-1).request,op:'saveDuo',box:'x'.repeat(160)}
  assert.equal((await post(guest)).status,404)
  assert.equal((await post({...guest,role:'host'})).status,404)
  const competing=await Promise.allSettled([saveDuoReport(hostLink,{rounds}),saveDuoReport(hostLink,{rounds})])
  assert.equal(competing.filter(item=>item.status==='fulfilled').length,1)
  assert.equal(competing.find(item=>item.status==='rejected').reason.status,409)
  const request=wire.find(w=>w.request.op==='saveDuo').request
  assert.equal((await post(request)).status,409)
  assert.equal((await post({...request,op:'save'})).status,409)
  assert.equal((await post({...guest,op:'save'})).status,409)
  for(const link of [hostLink,guestLink])await assert.rejects(saveReport(link,independent),{status:409})
})

test('a live report cannot overwrite either independently saved turn',async t=>{
  const {hostLink,guestLink,wire,post}=await fixture(t)
  await saveReport(hostLink,independent)
  await assert.rejects(saveDuoReport(hostLink,{rounds}),{status:409})
  assert.equal((await post({...wire.at(-1).request,op:'saveDuo',box:'x'.repeat(120)})).status,409)
  await saveReport(guestLink,independent)
  const host=await openChallenge(hostLink)
  assert.deepEqual(host.guestReport,independent)
  assert.deepEqual(host.hostReport,independent)
  assert.equal('duoDone' in host,false)
  const second=await createChallenge(setup)
  await saveReport(second.guestLink,independent)
  await assert.rejects(saveDuoReport(second.hostLink,{rounds}),{status:409})
})

test('live report checks the original prompts, role order, count, answers and readings',async t=>{
  const {hostLink,wire}=await fixture(t)
  for(const invalid of [
    rounds.slice(0,2),[...rounds,...Array(8).fill(rounds[2])],
    [rounds[1],rounds[0],rounds[2]],[rounds[0],rounds[2],rounds[1]],
    ...[{question:''},{question:'?'.repeat(111)},{answer:'x'.repeat(25)},{pitch:1000},
      {verdict:'Success'},{peaks:[94,-1,10]},{peaks:Array(3)}].map(change=>[...rounds,{...rounds[2],...change}])
  ])await assert.rejects(saveDuoReport(hostLink,{rounds:invalid}),{status:400})
  assert.ok(wire.every(item=>item.request.op!=='saveDuo'))
  const full=await createChallenge({...setup,questions:Array(8).fill('What?')})
  const all=Array.from({length:16},(_,i)=>({...row,question:'What?',asker:i<8?'host':'guest'}))
  await saveDuoReport(full.hostLink,{rounds:all})
  assert.deepEqual((await openChallenge(full.hostLink)).duoReport.rounds,all)
})

test('a completed game invalidates pending tickets, blocks re-entry and expires with its invitation',async t=>{
  const {hostLink,guestLink,expires,db,DB}=await fixture(t)
  const ticket=await relayAccess(guestLink,'duo-channel-v1')
  await writeSignal(hostLink,{type:'stop',id:'example-session'})
  await saveDuoReport(hostLink,{rounds})
  assert.equal(await resolveTicket(DB,ticket.protocol),null)
  await assert.rejects(readSignal(guestLink),{status:404})
  for(const link of [hostLink,guestLink])await assert.rejects(relayAccess(link,'duo-channel-v1'),{status:404})
  let now=expires-1
  t.mock.method(Date,'now',()=>now)
  assert.equal((await openChallenge(hostLink)).duoDone,true)
  now=expires
  await assert.rejects(openChallenge(hostLink),{status:404})
  now+=130000
  await assert.rejects(openChallenge(guestLink),{status:404})
  assert.equal(db.prepare('SELECT COUNT(*) n FROM challenge_duo').get().n,0)
})

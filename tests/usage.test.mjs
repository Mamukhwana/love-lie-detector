import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {onRequest} from '../functions/api/usage.js'

const site='https://love-lie-detector.pages.dev'
const endpoint=site+'/api/usage'
const visitor='abcdef1234567890'.repeat(2)
const sample={op:'event',consent:true,visitor,mode:'solo',event:'visit'}
const prompt={...sample,event:'question',kind:'custom',question:'Where did we first meet?'}
const preset={...prompt,kind:'preset',question:'Did you fall for me first?'}
const day=86400000

function fixture(t) {
  const sql=new DatabaseSync(':memory:')
  const DB={
    prepare(text) {
      let args=[]
      return {
        bind(...values){args=values;return this},
        first(){return sql.prepare(text).get(...args)||null},
        run(){
          const q=sql.prepare(text)
          return q.columns().length ? {results:q.all(...args)} : {meta:q.run(...args)}
        }
      }
    },
    batch(queries) {
      sql.exec('BEGIN')
      try {
        const result=queries.map(q=>q.run())
        sql.exec('COMMIT')
        return result
      } catch(err) {
        sql.exec('ROLLBACK')
        throw err
      }
    }
  }
  t.after(()=>sql.close())
  async function post(data,opts={}) {
    const headers={'Content-Type':'application/json',Origin:site,'CF-Connecting-IP':'192.0.2.33',...opts.headers}
    if(opts.cookie) headers.Cookie=opts.cookie
    const request=new Request(endpoint,{method:'POST',headers,body:JSON.stringify(data)})
    request.cf=opts.cf||{country:'ZA',regionCode:'GP',latitude:'-26.225',longitude:'28.009'}
    const response=await onRequest({request,env:{DB}})
    assert.match(response.headers.get('cache-control'),/no-store/)
    return {status:response.status,data:await response.json(),setCookie:response.headers.get('set-cookie')}
  }
  async function enroll() {
    const pair=await post({op:'device'})
    assert.equal(pair.status,200)
    const cookie=pair.setCookie.split(';')[0]
    const {digest}=pair.data
    sql.prepare('INSERT OR REPLACE INTO usage_admins (digest,expires) VALUES (?,?)').run(digest,Date.now()+30*day)
    return {cookie,digest}
  }
  const report=async(cookie,days=7)=>{
    const r=await post({op:'report',days},{cookie})
    assert.equal(r.status,200)
    return r.data
  }
  return {sql,post,enroll,report}
}

test('device approval requires an out-of-band digest insert and can be revoked or expire', async t=>{
  const {sql,post,enroll,report}=fixture(t)
  const pair=await post({op:'device'})
  assert.equal(pair.status,200)
  assert.match(pair.setCookie,/^__Host-usage=[0-9a-f]{64}; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Strict$/)
  const cookie=pair.setCookie.split(';')[0]
  const digest=createHash('sha256').update(cookie.split('=')[1]).digest('hex')
  assert.deepEqual(pair.data,{approved:false,digest})
  assert.deepEqual((await post({op:'device'},{cookie})).data,pair.data)
  const view={op:'report',days:7}
  assert.equal((await post(view)).status,403)
  assert.equal((await post(view,{cookie})).status,403)
  assert.equal((await post({op:'approve',digest},{cookie})).status,400)
  assert.equal((await post({op:'device',digest},{cookie})).status,400)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM usage_admins').get().n,0)
  sql.prepare('INSERT OR REPLACE INTO usage_admins (digest, expires) VALUES (?,(unixepoch()+2592000)*1000)').run(digest)
  assert.deepEqual((await post({op:'device'},{cookie})).data,{approved:true})
  assert.equal((await post(view,{cookie:'__Host-usage='+digest})).status,403)
  assert.equal((await report(cookie)).visitors,0)
  assert.equal((await post({...view,days:90},{cookie})).status,400)
  const out=await post({op:'logout'},{cookie})
  assert.match(out.setCookie,/Max-Age=0/)
  assert.equal((await post(view,{cookie})).status,403)
  const other=await enroll()
  sql.prepare('UPDATE usage_admins SET expires=?').run(Date.now())
  assert.equal((await post(view,other)).status,403)
})

test('strict origin, opt-in and field limits discard unwanted data before persistence',async t=>{
  const {post,sql,enroll}=fixture(t)
  const admin=await enroll()
  for(const extra of [{consent:false},{consent:undefined},{consent:'true'},{mode:'stranger'},
    {event:'other'},{visitor:visitor.toUpperCase()},{visitor:'bad'},{visitor:'f'.repeat(33)},
    {answer:'Yes'},{name:'Player'},{url:site},{kind:'custom'},{question:'secret'},{camera:true},{event:'question'}]) {
    assert.equal((await post({...sample,...extra})).status,400)
  }
  assert.equal((await post({...prompt,question:'a'.repeat(111)})).status,400)
  assert.equal((await post({...prompt,question:'a'.repeat(3000)})).status,413)
  assert.equal((await post(prompt,{headers:{Origin:'https://other.example'}})).status,403)
  assert.equal((await post({op:'report',days:7},{...admin,headers:{Origin:'null'}})).status,403)
  assert.equal((await post(prompt,{headers:{'Content-Type':'text/plain'}})).status,400)
  assert.equal((await onRequest({request:new Request(endpoint),env:{}})).status,405)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM usage_daily').get().n,0)
})

test('daily aggregates respect Johannesburg midnight, consent and period-wide uniqueness',async t=>{
  const {post,sql,enroll,report}=fixture(t)
  let now=Date.parse('2026-12-07T21:59:59Z')
  t.mock.method(Date,'now',()=>now)
  const {cookie}=await enroll()
  for(const data of [sample,{...sample,event:'start'},prompt,preset])assert.equal((await post(data)).status,200)
  now+=1000
  const cape={cf:{country:'ZA',region:'Western Cape'}}
  for(const data of [sample,{...sample,event:'finish'},{...sample,event:'live',mode:'host'},
    {...sample,event:'invitation',mode:'host'},{...prompt,question:'Best place for a date?',shared:true},
    {...prompt,question:'Best place for a date?',shared:true},{...prompt,question:site+'/#invite=private',shared:true},
    {...prompt,mode:'guest',shared:true},{...prompt,kind:'preset',question:'Unknown private text'},{...prompt,shared:false}]) {
    assert.equal((await post(data,cape)).status,200)
  }
  await post({...sample,visitor:'7'.repeat(32),mode:'guest',event:'start'},{cf:{country:'GB'}})
  const r=await report(cookie)
  assert.deepEqual([r.visitors,r.visits,r.starts,r.finishes,r.invitations,r.live,r.custom,r.preset,r.sharedCustom],
    [2,2,2,1,1,1,6,2,2])
  assert.equal(r.daily.length,7)
  assert.deepEqual(r.daily.slice(-2),[
    {date:'2026-12-07',visitors:1,finishes:0},{date:'2026-12-08',visitors:2,finishes:1}
  ])
  assert.equal((await report(cookie,1)).visits,1)
  assert.equal(r.provinces.length,11)
  assert.deepEqual(r.provinces.find(p=>p.name==='Western Cape'),{name:'Western Cape',visitors:1,questions:6})
  assert.equal(r.provinces.find(p=>p.name==='Outside SA').visitors,1)
  assert.equal(r.modes.find(m=>m.mode==='guest').starts,1)
  assert.deepEqual(r.questions,[{kind:'custom',text:'Best place for a date?',count:2},{kind:'preset',text:preset.question,count:1}])
  const stored=JSON.stringify([r,sql.prepare('SELECT * FROM usage_daily').all(),sql.prepare('SELECT * FROM usage_questions').all()])
  for(const value of [visitor,'192.0.2.33','-26.225','28.009',site,'#invite','Unknown private text',prompt.question]){
    assert.ok(!stored.includes(value))
  }
  assert.equal('visitor' in sql.prepare('SELECT * FROM usage_questions').get(),false)
})

test('all nine South African provinces and unknown locations are counted without precise coordinates',async t=>{
  const {post,enroll,report}=fixture(t)
  const {cookie}=await enroll()
  for(const regionCode of ['EC','FS','GT','NL','ZA-LP','MP','NC','NW','WC']) {
    await post(prompt,{cf:{country:'ZA',regionCode}})
  }
  await post(prompt,{cf:{country:'ZA',region:'Unrecognized city'}})
  const r=await report(cookie)
  assert.ok(r.provinces.filter(row=>row.name!=='Outside SA').every(row=>row.visitors===1 && row.questions===1))
  assert.equal(r.visitors,1)
})

test('one daily allowance across modes and provinces, then purge both buckets at 30 days',async t=>{
  const {post,sql,enroll,report}=fixture(t)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const {cookie}=await enroll()
  await post(preset)
  sql.exec('UPDATE usage_daily SET events=299')
  await post({...sample,mode:'together'},{cf:{country:'ZA',regionCode:'KZN'}})
  assert.equal((await post({...preset,mode:'guest'})).status,429)
  assert.equal((await report(cookie,30)).questions[0].count,1)
  now+=29*day
  assert.equal((await report(cookie,30)).preset,1)
  assert.equal((await report(cookie,7)).visitors,0)
  now+=day
  assert.equal((await post(sample)).status,200)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM usage_questions').get().n,0)
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM usage_daily').get().n,1)
})

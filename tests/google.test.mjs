import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {onRequestGet} from '../functions/api/config.js'

test('the analytics frame requests no tag before consent and accepts only category data from its own parent',async()=>{
  const origin='https://example.test',sent=[],scripts=[],requests=[]
  let listen
  const parent={postMessage:(msg,to)=>sent.push([msg.type,to])}
  const window={parent,addEventListener(type,cb){if(type==='message')listen=cb}}
  const document={createElement:()=>({}),head:{append(tag){scripts.push(tag)}}}
  const fetch=async url=>{requests.push(url);return Response.json({measurementId:'G-TESTAB1234'})}
  runInNewContext(readFileSync(new URL('../dist/google.js',import.meta.url),'utf8'),{window,document,fetch,location:{origin}})
  const msg=(data,source=parent,from=origin)=>listen({data,origin:from,source})
  const event={type:'metrics-event',event:'question',kind:'custom',mode:'guest',
    name:'Secret person',answer:'Private answer',question:'Personal wording',url:'/#invite=secret'}
  msg(event)
  msg({type:'metrics-consent'},parent,'https://other.test')
  msg({type:'metrics-consent'},{})
  assert.deepEqual(requests,[])
  msg({type:'metrics-consent'})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(sent,[['metrics-ready',origin]])
  assert.equal(scripts.length,1)
  assert.equal(scripts[0].src,'https://www.googletagmanager.com/gtag/js?id=G-TESTAB1234')
  msg(event)
  const last=window.dataLayer.at(-1)
  assert.equal(last[1],'question_set')
  assert.equal(last[2].question_type,'custom')
  assert.equal(last[2].page_location,origin+'/')
  assert.equal(last[2].page_referrer,'')
  assert.doesNotMatch(JSON.stringify(window.dataLayer),/Secret person|Private answer|Personal wording|#invite=/)
  const size=window.dataLayer.length
  msg({...event,event:'other'})
  msg({...event,kind:'sensitive'})
  msg({type:'metrics-revoke'})
  msg(event)
  assert.equal(window.dataLayer.length,size)
  assert.equal(window['ga-disable-G-TESTAB1234'],true)
})

test('only a public GA4 web measurement ID can be returned by the config route',async()=>{
  for(const [id,value] of [['G-ABC123XYZ1','G-ABC123XYZ1'],['<other>',''],['G-test#url','']]){
    const res=onRequestGet({env:{GA_MEASUREMENT_ID:id}})
    assert.equal((await res.json()).measurementId,value)
    assert.equal(res.headers.get('Cache-Control'),'no-store')
  }
})

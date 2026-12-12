import test from 'node:test'
import assert from 'node:assert/strict'
import {advance,buttonName,firstTurn,validSnapshot,interrupted} from '../dist/duo-state.js'
const a=['A first?','A second?'],b=['B one?','B two?','B three?']
const result={answer:'Yes',verdict:'Truth!',pitch:174,peaks:[77,21,35],observation:'Smile rose.'}
test('A controls the first deck, B controls their own, each question appears once',()=>{
  let s=firstTurn(a,b.length)
  function act(role,type,extra={}){
    const prev=s
    const command={rev:s.rev,type,...extra}
    assert.equal(advance(s,role==='host'?'guest':'host',command,a),prev)
    s=advance(s,role,command,a)
    assert.notEqual(s,prev)
    assert.equal(advance(s,role,command,a),s)
    assert.ok(validSnapshot(s,a,b))
  }
  for(const [asker,answerer,deck] of [['host','guest',a],['guest','host',b]]){
    if(asker==='guest'){
      assert.equal(s.phase,'switch')
      assert.equal(JSON.stringify(s).includes(b[0]),false)
      act('guest','reveal',{question:b[0]})
    }
    for(const [i,q] of deck.entries()){
      assert.equal(s.question,q)
      assert.equal(buttonName(s),'Start answer')
      act(asker,'start')
      assert.equal(advance(s,asker,{rev:s.rev,type:'next'},a),s)
      act(answerer,'result',{result})
      assert.equal(buttonName(s),i+1===deck.length?(asker==='host'?'Switch roles':'See results'):'Next question')
      act(asker,'next',{question:deck[i+1]})
    }
  }
  assert.equal(s.phase,'done')
  assert.deepEqual(s.rounds.map(r=>r.question),[...a,...b])
})
test('reconnect retries just the interrupted prompt, rejecting late results',()=>{
  let s=firstTurn(a,1)
  for(const type of ['start','result','next','start'])s=advance(s,type==='result'?'guest':'host',{type,rev:s.rev,result},a)
  const resume=interrupted(s)
  assert.equal(resume.phase,'ask')
  assert.equal(resume.question,a[1])
  assert.equal(resume.rounds.length,1)
  assert.equal(advance(resume,'guest',{type:'result',rev:s.rev,result},a),resume)
  assert.equal(interrupted(resume),resume)
})
test('discard malformed decks and readings',()=>{
  assert.equal(firstTurn(a,0),null)
  const s=advance(firstTurn(a,3),'host',{type:'start',rev:1},a)
  for(const item of [{answer:'<script>'},{verdict:'True'},{peaks:[1,2,999]},{pitch:10}]){
    assert.equal(advance(s,'guest',{rev:s.rev,type:'result',result:{...result,...item}},a),s)
  }
  for(const item of [{rev:-1},{phase:'done'},{question:b[0]},{index:5},{rounds:[{}]}])
    assert.equal(validSnapshot({...s,...item},a,b),false)
})

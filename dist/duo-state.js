// The host serialises transitions. A command must match the active role AND the
// current revision. Network retries and double taps cannot skip a question.
export const other=role=>role==='host'?'guest':'host'
export const choices=['Yes','No','Maybe','Pass']
export const validCount=n=>Number.isInteger(n)&&n>0&&n<=8
const text=(s,n)=>typeof s==='string'&&s.length<=n&&!!s.trim()
export const validPeaks=v=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isInteger(n)&&n>=0&&n<=100)
export const validHz=n=>n===null||(Number.isInteger(n)&&n>=65&&n<=500)
function cleanResult(result){
  if(!result||!['Truth!','Bluff!'].includes(result.verdict)||!text(result.observation,240)||
    !validPeaks(result.peaks)||!validHz(result.pitch)||!['',...choices].includes(result.answer))return null
  const {peaks,pitch,verdict,answer,observation}=result
  return {peaks,pitch,verdict,answer,observation}
}
export function firstTurn(prompts,guestCount){
  if(!Array.isArray(prompts)||!validCount(prompts.length)||!validCount(guestCount)||!prompts.every(q=>text(q,110)))return null
  return {rev:1,phase:'ask',asker:'host',index:0,hostCount:prompts.length,guestCount,question:prompts[0],rounds:[]}
}
export const total=s=>s.asker==='host'?s.hostCount:s.guestCount
export const last=s=>s.index===total(s)-1
export function buttonName(s){
  if(s.phase==='ask')return 'Start answer'
  if(s.phase!=='verdict')return ''
  if(!last(s))return 'Next question'
  return s.asker==='host'?'Switch roles':'See results'
}
export function advance(s,who,command,prompts){
  if(!s||!command||command.rev!==s.rev||!['host','guest'].includes(who))return s
  const next=updates=>({...s,...updates,rev:s.rev+1})
  if(command.type==='result'){
    if(who===s.asker||s.phase!=='timed')return s
    const result=cleanResult(command.result)
    if(!result)return s
    const row={asker:s.asker,question:s.question,...result}
    return next({phase:'verdict',rounds:[...s.rounds,row]})
  }
  if(who!==s.asker)return s
  if(s.phase==='switch'&&command.type==='reveal'&&text(command.question,110))
    return next({phase:'ask',question:command.question})
  if(s.phase==='ask'&&command.type==='start')return next({phase:'timed'})
  if(s.phase!=='verdict'||command.type!=='next')return s
  if(last(s))return who==='host'
    ? next({phase:'switch',asker:'guest',index:0,question:''})
    : next({phase:'done'})
  const index=s.index+1
  const question=who==='host'?prompts[index]:command.question
  return text(question,110)?next({phase:'ask',index,question}):s
}

// Interrupted answers are retried from the same prompt. Only completed
// questions count. The two phones never merge partial recordings or samples.
export const interrupted=s=>s?.phase==='timed'?{...s,rev:s.rev+1,phase:'ask'}:s

export function validSnapshot(s,hostQuestions,myQuestions){
  if(!s||!Number.isSafeInteger(s.rev)||s.rev<1||!['ask','switch','timed','verdict','done'].includes(s.phase)||
    !['host','guest'].includes(s.asker)||!validCount(s.hostCount)||!validCount(s.guestCount)||
    s.hostCount!==hostQuestions.length||s.guestCount!==myQuestions.length||
    !Number.isInteger(s.index)||s.index<0||s.index>=total(s)||!Array.isArray(s.rounds))return false
  const guest=s.asker==='guest'
  const prompts=[...hostQuestions,...myQuestions]
  const cursor=(guest?s.hostCount:0)+s.index
  if(s.phase==='switch'&&(!guest||s.index!==0||s.question!==''))return false
  if(s.phase!=='switch'&&s.question!==prompts[cursor])return false
  if(s.phase==='done'&&(!guest||!last(s)))return false
  if(s.rounds.length!==cursor+Number(['verdict','done'].includes(s.phase)))return false
  return s.rounds.every((r,i)=>cleanResult(r)&&r.question===prompts[i]&&r.asker===(i<s.hostCount?'host':'guest'))
}

import {createCall} from './duo-call.js'
import {firstTurn,advance,other,interrupted,buttonName,choices,total,last,validSnapshot,validPeaks,validHz} from './duo-state.js'
import {advanceTimer,summarise} from './round.js'
import {renderDuoReport} from './duo-report.js'
import {saveDuoReport,openChallenge,relayAccess} from './exchange.js'
import {openWire} from './duo-wire.js'
import {track} from './metrics.js'
import {icon} from './icons.js'

// Temporary diagnostic rooms use separate random IDs, never the game socket.
// Two encrypted test messages exercise both directions without media access.
let checking
export async function checkConnection(link,button){
  if(checking||button.disabled)return
  const sockets=[]
  const id='check-'+crypto.randomUUID()
  const access=url=>relayAccess(url,id)
  const finish=label=>{
    if(checking!==cancel)return
    checking=null;clearTimeout(timer)
    for(const w of sockets)w.close()
    button.disabled=false;button.textContent=label
  }
  const cancel=()=>finish('Check connection')
  checking=cancel
  const failed=()=>finish('Connection failed · Retry')
  const timer=setTimeout(failed,16000)
  button.disabled=true;button.textContent='Checking connection…'
  try{
    const data=await openChallenge(link)
    if(checking!==cancel)return
    if(!button.isConnected)return cancel()
    const links=data.guestLink?[link,data.guestLink]:[link]
    for(const [i,url] of links.entries()){
      const w=openWire({link:url,onPeer(present){
        if(links.length===1&&!present)finish('Live service available ✓')
        if(present&&!i)w.send({test:id})
      },onMessage(value){
        if(value.test!==id)return failed()
        if(i)w.send({test:id})
        else finish('Two-way connection ready ✓')
      },onClose:failed},access)
      sockets.push(w)
    }
  }catch{failed()}
}

const points=[['smile','Smile'],['eye','Eyes open'],['brow','Brow lift']]
function room(){
  const dialog=document.createElement('dialog')
  dialog.id='duo'
  dialog.setAttribute('aria-label','Live two-player game')
  dialog.innerHTML=`
    <div class="dc-shell">
      <div class="dc-top">
        <div class="dc-brand">${icon('bubble')}<span>Love Lie Detector</span></div>
        <div class="dc-call-controls">
          <button id="duoSound" hidden>Enable sound</button>
          <button class="dc-mic" id="duoMic" aria-label="Mute microphone" aria-pressed="false">${icon('mic')}</button>
          <button id="duoLeave">Leave ${icon('close')}</button>
        </div>
      </div>
      <div class="dc-layout">
        <div class="dc-view">
          <video id="duoRemote" autoplay muted playsinline></video>
          <canvas id="duoRelay" hidden></canvas>
          <div class="dc-await" id="duoAwait">${icon('video')}<p id="duoAwaitText"></p></div>
          <div id="duoPeer" class="dc-name"></div>
          <div class="dc-self"><video id="duoLocal" autoplay muted playsinline aria-label="Your camera"></video><span>You</span></div>
          <div class="dc-feedback" >
            <div id="duoCount" hidden></div>
            <div id="duoVerdict" role="status" hidden></div>
          </div>
          <div class="dc-progress"><i id="duoBar"></i></div>
        </div>
        <section class="dc-play">
          <div class="dc-line"><span id="duoRound">Live game</span><span id="duoTime"></span></div>
          <div class="dc-flow">
            <div id="duoTurn"></div>
            <h2 id="duoQuestion" aria-live="polite"></h2>
          </div>
          <div class="dc-levels" id="duoLevels">
            ${points.map(([key,name])=>`<div>${icon(key)}<span>${name}</span><b>—</b><i></i></div>`).join('')}
          </div>
          <div id="duoPitch"></div>
          <div class="dc-response">
            <div id="duoStatus" role="status"></div>
            <div id="duoAnswers" hidden>${choices.map(c=>`<button aria-pressed="false">${c}</button>`).join('')}</div>
            <button id="duoAction" class="pill primary" hidden></button>
            <button id="duoRetry" class="pill primary" hidden>Rejoin game</button>
          </div>
          <p class="dc-small">Just for fun. Expressions can’t prove a lie.</p>
        </section>
      </div>
    </div>`
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
const write=(e,value)=>{if(e.textContent!==value)e.textContent=value}
const initials=role=>role==='host'?'A':'B'
const noSignal=()=>({face:false,values:null,hz:null,elapsed:0,answer:''})

export function openDuo({data,link,myQuestions,onLeave,onHome,onAgain}){
  if(document.getElementById('duo'))return
  checking?.()
  const role=data.role,host=role==='host',peer=other(role)
  const myName=data[role],theirName=data[peer]
  const dialog=room()
  const get=id=>dialog.querySelector('#duo'+id)
  const action=get('Action'),buttons=get('Answers'),status=get('Status'),retry=get('Retry')
  const readings=[...get('Levels').children]
  let game=null,live=false,ended=false,released=false,entered=false
  let connection='',signal=noSignal(),samples=[],sentAt=0,previousTick=null,beginAt=0
  let handover, watchdog, autoFinish, requestTimeout, finishing=false, pending=false
  let firstLoss=0,attempted=false,lastSeen=0
  dialog.dataset.role=role
  get('Remote').setAttribute('aria-label',theirName+' on live video')
  write(get('Peer'),theirName)
  const replying=()=>live&&game&&game.asker!==role&&['ask','timed'].includes(game.phase)
  const call=createCall({
    link,role,peerName:theirName,count:myQuestions.length,
    local:get('Local'),remote:get('Remote'),canvas:get('Relay'),
    onStatus(message,canRetry){
      if(ended)return
      connection=message
      retry.hidden=!canRetry
      render()
    },
    onSoundBlocked(){if(!ended)get('Sound').hidden=false},
    onPaired:paired,onMessage:receive,onReading:reading,needsFace:replying
  })

  function paired(connected,count){
    if(ended)return
    live=connected
    if(!live){
      if(game?.phase==='done')return finish()
      clearTimeout(handover);clearTimeout(watchdog);clearTimeout(requestTimeout)
      if(host)game=interrupted(game)
      signal=noSignal();pending=false
      connection='Connection interrupted. Rejoining…'
      render()
      return
    }
    if(!entered){track('live',{mode:role});entered=true}
    if(host){
      game??=firstTurn(data.questions,count)
      broadcast()
    }else{
      // The host restores the current question only after both feeds resume.
      game=null
    }
    render()
  }

  function release(){
    if(released)return
    released=true
    call.stop()
    clearInterval(clock)
    for(const timer of [handover,watchdog,autoFinish,requestTimeout])clearTimeout(timer)
    document.removeEventListener('visibilitychange',hidden)
    window.removeEventListener('pagehide',pagehide)
  }
  function exit(after){
    ended=true
    release()
    window.removeEventListener('hashchange',changed)
    dialog.close();dialog.remove()
    after?.()
  }
  function changed(){exit()}
  function pagehide(){call.pause()}
  function hidden(){if(document.hidden)call.pause()}
  window.addEventListener('hashchange',changed)
  window.addEventListener('pagehide',pagehide)
  document.addEventListener('visibilitychange',hidden)
  dialog.oncancel=e=>{e.preventDefault();exit(ended?onHome:onLeave)}
  get('Leave').onclick=()=>exit(onLeave)
  retry.onclick=()=>{retry.hidden=true;call.start()}
  get('Mic').onclick=event=>{
    const btn=event.currentTarget,mute=btn.getAttribute('aria-pressed')!=='true'
    btn.setAttribute('aria-pressed',String(mute))
    btn.setAttribute('aria-label',mute?'Unmute microphone':'Mute microphone')
    btn.innerHTML=icon(mute?'mute':'mic')
    call.mute(mute)
  }
  get('Sound').onclick=async()=>{if(await call.sound()&&!ended)get('Sound').hidden=true}

  function apply(next,delay=0){
    game=next
    clearTimeout(handover);clearTimeout(watchdog);clearTimeout(requestTimeout)
    pending=false;attempted=false;previousTick=null;firstLoss=0;sentAt=0
    samples=[]
    const wasVisible=signal.face
    signal=noSignal()
    if(game.phase==='timed'){
      signal.face=wasVisible
      lastSeen=performance.now()
      beginAt=lastSeen+3000-delay
      if(replying())track('start',{mode:role})
      if(host)watchdog=setTimeout(()=>restart(),40000)
    }
    if(game.phase==='switch'&&!host){
      handover=setTimeout(()=>command('reveal',{question:myQuestions[0]}),1700)
    }
    if(game.phase==='done'){
      if(host){
        // Allow the last state to drain before disconnecting the encrypted wire.
        autoFinish=setTimeout(finish,2500)
      }else{
        call.send({type:'seen',rev:game.rev})
        autoFinish=setTimeout(finish,250)
      }
    }
    render()
  }
  function broadcast(){
    if(!game||!live)return
    call.send({type:'state',game,delay:call.delay})
    apply(game)
  }
  function restart(){
    if(!host||!live||game?.phase!=='timed')return
    game=interrupted(game)
    broadcast()
  }
  function accept(who,cmd){
    if(!live||!host||!game||cmd?.rev!==game.rev)return
    if(cmd.type==='start'&&!signal.face)return
    if(cmd.type==='result'&&performance.now()-beginAt<9000)return
    const next=advance(game,who,cmd,data.questions)
    if(next===game)return
    game=next
    broadcast()
  }
  function command(type,extra={}){
    if(ended||!game||!live)return
    const cmd={type,rev:game.rev,...extra}
    if(host)return accept(role,cmd)
    call.send({type:'command',cmd})
    if(type!=='result'){
      pending=true
      clearTimeout(requestTimeout)
      requestTimeout=setTimeout(()=>{pending=false;render()},2500)
    }
  }
  function receive(message){
    if(ended||!live)return
    if(!host&&message.type==='state'&&validSnapshot(message.game,data.questions,myQuestions)){
      if(game&&game.rev>=message.game.rev)return
      return apply(message.game,Math.min(800,Math.max(0,Number(message.delay)||0)+call.delay))
    }
    if(!game)return
    if(host&&message.type==='command')return accept(peer,message.cmd)
    if(message.rev!==game.rev)return
    if(host&&message.type==='seen'&&game.phase==='done')return finish()
    if(game.asker!==role||!['ask','timed'].includes(game.phase))return
    if(message.type==='reading'){
      const v=message.reading
      if(!v||typeof v.face!=='boolean'||(v.values!==null&&!validPeaks(v.values))||
        !validHz(v.hz)||!Number.isFinite(v.elapsed)||v.elapsed<signal.elapsed||v.elapsed>10000||
        !['',...choices].includes(v.answer))return
      signal=v;lastSeen=performance.now()
      render()
    }
  }

  function sendReading(now,force=false){
    if(!live||!game||(!force&&now-sentAt<160))return
    sentAt=now
    call.send({type:'reading',rev:game.rev,reading:signal},!force)
  }
  function reading(result,hz,now){
    if(ended||!replying()||attempted)return
    const active=game.phase==='timed'&&now>=beginAt
    const changed=signal.face!==!!result
    signal.face=!!result
    if(result){
      firstLoss=0
      lastSeen=performance.now()
      if(active){
        signal.values=result.values.map(Math.round)
        signal.hz=hz
        signal.elapsed=advanceTimer(signal.elapsed,previousTick,now)
        previousTick=now
        samples.push({t:signal.elapsed,values:result.values,hz})
      }
    }else{
      previousTick=null
      firstLoss||=now
    }
    sendReading(now,changed)
    if(signal.elapsed>=10000){
      const verdict=summarise(samples)
      if(!verdict)return
      attempted=true
      track('finish',{mode:role})
      command('result',{result:{...verdict,answer:signal.answer}})
    }
  }
  buttons.onclick=e=>{
    const btn=e.target.closest('button')
    if(!btn||!replying()||game.phase!=='timed'||performance.now()<beginAt||attempted)return
    signal.answer=btn.textContent
    sendReading(performance.now(),true)
    render()
  }
  action.onclick=()=>{
    if(!live||!game||game.asker!==role||action.disabled||action.hidden)return
    if(game.phase==='ask')command('start')
    else if(game.phase==='verdict')command('next',host||last(game)?{}:{question:myQuestions[game.index+1]})
    render()
  }

  function displayValues(values,hz){
    readings.forEach((item,i)=>{
      const value=values?.[i]
      write(item.querySelector('b'),value==null?'—':value+'%')
      item.querySelector('i').style.setProperty('--v',(value||0)+'%')
    })
    write(get('Pitch'),hz?'Voice pitch · '+hz+' Hz':'')
  }
  function render(){
    if(ended)return
    const now=performance.now(),started=live&&game
    const phase=!started?'lobby':game.phase==='timed'?(now<beginAt?'countdown':'answer'):game.phase
    const mine=started&&game.asker===role
    dialog.dataset.phase=phase
    dialog.dataset.asker=game?.asker||'host'
    get('Await').hidden=!!started
    get('Peer').hidden=!started
    get('Mic').disabled=!live
    buttons.hidden=phase!=='answer'||mine
    action.hidden=!mine||!buttonName(game)
    action.disabled=pending||!live||!mine||(phase==='ask'&&!signal.face)
    get('Count').hidden=phase!=='countdown'
    get('Verdict').hidden=phase!=='verdict'
    get('Levels').hidden=!['answer','verdict'].includes(phase)
    get('Pitch').hidden=get('Levels').hidden
    get('Bar').style.width=phase==='answer'?signal.elapsed/100+'%':phase==='verdict'?'100%':'0'
    if(!action.hidden)write(action,buttonName(game))
    if(!started){
      write(get('Round'),'Live game')
      write(get('Time'),'')
      write(get('Turn'),'Player '+initials(role)+' · '+myName)
      write(get('Question'),entered?'Your place is saved':host?'You ask first':data.host+' asks first')
      write(get('AwaitText'),connection)
      write(status,entered?'Reconnect to continue this question. Completed answers are kept.':'Keep this page open. Both videos must be live before the first question.')
      return
    }
    const who=data[game.asker],answerer=data[other(game.asker)]
    const isVerdict=phase==='verdict',row=isVerdict?game.rounds.at(-1):null
    write(get('Round'),'Round '+(game.asker==='host'?'1':'2')+' · '+(game.index+1)+' of '+total(game))
    write(get('Turn'),mine?'You ask · '+theirName+' answers':who+' asks · You answer')
    write(get('Time'),phase==='answer'?Math.ceil((10000-signal.elapsed)/1000)+'s':phase==='ask'?'10s':'')
    write(get('Question'),phase==='switch'?'Time to switch roles':game.question)
    let hint=''
    if(phase==='ask'){
      hint=mine?(signal.face?'Read the question aloud, then start the timer.':'Ask '+answerer+' to centre their face in the camera.')
        :signal.face?'Ready. '+who+' starts the timer.':'Centre your face in the camera to get ready.'
    }else if(phase==='countdown'){
      write(get('Count'),String(Math.ceil((beginAt-now)/1000)))
      hint=mine?answerer+' is up next.':'Get ready to answer aloud.'
    }else if(phase==='answer'){
      displayValues(signal.values,signal.hz)
      const chosen=signal.answer
      hint=signal.face?(mine?(chosen?answerer+' answered “'+chosen+'”':answerer+' is answering…'):
        (chosen?'Your answer · '+chosen:'Answer aloud. You can also tap a choice.')):
        (mine?'Paused · '+answerer+' needs to return to view.':'Paused · Bring your face back into view.')
      for(const b of buttons.children)b.setAttribute('aria-pressed',String(chosen===b.textContent))
    }else if(isVerdict){
      write(get('Verdict'),row.verdict)
      get('Verdict').dataset.result=row.verdict==='Truth!'?'truth':'bluff'
      displayValues(row.peaks,row.pitch)
      const answer=row.answer?((mine?answerer:'You')+' answered “'+row.answer+'”. '):''
      hint=answer+(mine?(last(game)?game.asker==='host'?'Now it’s '+theirName+'’s turn to ask.':'Both rounds are complete.':'Your next question is ready.'):
        who+' controls the next step.')
    }else if(phase==='switch')hint=mine?'You’re asking now.':'Get ready to answer '+who+'’s questions.'
    else hint='Preparing your shared results…'
    write(status,hint)
  }

  async function finish(){
    if(ended||finishing||game?.phase!=='done')return
    ended=finishing=true
    release()
    const report={host:data.host,guest:data.guest,rounds:game.rounds}
    const save=()=>saveDuoReport(link,{rounds:report.rounds})
    dialog.classList.add('dc-results')
    const section=document.createElement('section')
    dialog.replaceChildren(section)
    const options={onClose:()=>exit(onHome),onAgain:()=>exit(onAgain)}
    renderDuoReport(section,report,options)
    dialog.scrollTop=0
    if(host){
      try{await save()}catch{
        if(dialog.open)renderDuoReport(section,report,{...options,onRetrySave:save})
      }
    }
  }
  const clock=setInterval(()=>{
    if(!live||ended||!game)return
    const now=performance.now()
    if(game.phase==='timed'||game.phase==='ask'){
      if(game.asker===role&&now-lastSeen>2300)signal.face=false
      if(host&&game.phase==='timed'&&now-beginAt>15000&&
        ((firstLoss&&now-firstLoss>15000)||now-lastSeen>15000))restart()
      render()
    }
  },120)
  call.start()
}

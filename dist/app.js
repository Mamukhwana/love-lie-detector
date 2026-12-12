import {initMetrics,track} from './metrics.js'
import {questions} from './questions.js'
import {createPair} from './challenge.js'
import {tracker} from './loader.js'
import {startupSummary} from './startup.js'
import {icon} from './icons.js'
import {face,sparks,timeline} from './visuals.js'
import {preview} from './portrait.js'
import {measure,summarise,advanceTimer} from './round.js'
import {VoiceMeter} from './audio.js'

const $=id=>document.getElementById(id)
const portrait=$('portrait'),video=$('video'),modal=$('modal'),content=$('content')
let q=0,custom='',recent=[],showPoints=true,mode='preview',reading=null
let stream=null,mirror=true,version=0,raf,toastHandle,previousFrame=-1
let elapsed=0,countdown=0,previousTick=null,lostAt=null,samples=[],trace=[],pitchPending=false
const meter=new VoiceMeter(()=>{syncMic();notify('Microphone disconnected. Face tracking is still on.')})
let pair
const currentQuestion=()=>pair?.current?.question||custom||questions[q]
const running=()=>mode==='demo'||mode==='round'||mode==='between'
const camActive=()=>mode==='ready'||mode==='round'||mode==='between'
const seconds=n=>String(n).padStart(2,'0')
function notify(text){
  clearTimeout(toastHandle);$('toast').textContent=text;$('toast').hidden=false
  toastHandle=setTimeout(()=>$('toast').hidden=true,4100)
}
function hint(text=''){
  $('hint').hidden=!text
  if($('hint').textContent!==text)$('hint').textContent=text
}
function state(text,tone=''){
  if($('status').textContent!==text)$('status').textContent=text
  $('state').dataset.tone=tone
}
function setQuestion(){
  $('question').textContent=currentQuestion()
  $('question').classList.toggle('long',currentQuestion().length>64)
  $('questionNumber').textContent=pair?.current?.label||(custom?'Custom question':'Question '+seconds(q+1))
  if($('questionCopy'))$('questionCopy').textContent=currentQuestion()
}
function shuffle(){
  q=(q+1+Math.floor(Math.random()*(questions.length-1)))%questions.length
  custom=''
  setQuestion()
}
function action(id,label,key,primary=false){
  const btn=document.createElement('button')
  btn.id=id;btn.className=primary?'pill primary':'pill glass'
  if(key)btn.innerHTML=icon(key)
  btn.append(label)
  return btn
}
function controls(){
  const items=[]
  if(mode==='preview'){
    const failed=['error','idle'].includes(tracker.state)
    const button=failed?action('retry','Retry tracker','scan',true)
      :action('start',tracker.state==='ready'?'Start camera':'Loading tracker…','video',true)
    button.disabled=tracker.state==='loading'
    if(pair?.active&&!pair.inCamera)items.push(action('resume','Continue test','people',true))
    else{
      items.push(button)
      if(!pair?.active)items.push(action('demo','Try demo','play'))
    }
  }else if(mode==='starting'){
    items.push(action('cancel','Cancel','close'))
  }else if(mode==='ready'){
    items.push(action('begin','Start test','pulse',true),action('stop','Stop camera','stop'))
    items[0].disabled=!reading||pitchPending||tracker.state!=='ready'
  }else items.push(action('cancel',mode==='demo'?'End demo':'Cancel test','close'))
  $('controls').replaceChildren(...items)
  $('engine').hidden=mode!=='preview'
  $('meter').hidden=!running()||mode==='between'
  $('stage').classList.toggle('between',mode==='between')
  $('question').classList.toggle('arriving',mode==='between')
  $('edit').disabled=$('shuffle').disabled=running()||mode==='starting'
  $('edit').hidden=$('shuffle').hidden=!!pair?.active
  $('manage').hidden=!pair?.active
  $('manage').disabled=$('pair').disabled=mode!=='preview'
  $('history').disabled=mode!=='preview'||!!pair?.active
  $('help').disabled=running()||mode==='starting'
  $('mic').disabled=running()||mode==='starting'
  $('flip').hidden=mode!=='ready'||!!pair?.hostStream
}
function paint(){
  face(camActive()?video:portrait,reading,camActive()&&mirror,showPoints)
}
function graphs(){
  sparks(trace)
  timeline(mode==='preview'?demoData:samples,elapsed,mode==='preview',meter.active)
  $('timer').textContent='00:'+seconds(Math.floor(elapsed/1000))
  $('meter').firstElementChild.style.width=elapsed/100+'%'
}
function syncMic(){
  const on=meter.active
  $('mic').innerHTML=icon(on?'mic':'mute')+'<span>'+(pitchPending?'Cancel':on?'Mic on':'Mic off')+'</span>'
  $('mic').setAttribute('aria-pressed',String(on))
  $('mic').title=pitchPending?'Cancel microphone request':on?'Turn microphone off':'Enable microphone for optional voice pitch and level'
  $('mic').setAttribute('aria-label',$('mic').title)
  $('pitch').hidden=!on
  if(!on)$('pitch').textContent=''
  if($('begin'))$('begin').disabled=!reading||pitchPending||tracker.state!=='ready'
}
function stopMic(){pitchPending=false;meter.stop();syncMic()}
$('mic').onclick=async()=>{
  if(meter.active||pitchPending){stopMic();return}
  if(mode!=='ready'){notify('Start the camera first, then tap Mic off to add voice pitch and volume.');return}
  pitchPending=true;syncMic()
  try{await meter.start()}
  catch(e){if(e.name==='AbortError')return
    notify('Microphone unavailable. Check your browser permissions or play with the camera alone.')}
  pitchPending=false;syncMic()
}
function consume(result,now){
  const audio=meter.read()
  if(meter.active)$('pitch').textContent=(audio.hz?audio.hz+' Hz':'— Hz')+' · '+Math.round(audio.db)+' dBFS'
  reading=result
  paint()
  if($('begin'))$('begin').disabled=!reading||pitchPending||tracker.state!=='ready'
  if(!reading){
    if(trace.length){trace=[];sparks(trace)}
    state('Finding face','wait')
    if(!lostAt)lostAt=now
    hint(mode!=='ready'?'Paused · Bring your face back into view':'Centre your face in good lighting')
    previousTick=null
    if((mode==='round'||mode==='between')&&now-lostAt>15000){
      ready();notify('Test cancelled because the face left the frame.')
    }
    return
  }
  lostAt=null
  const {values,tilt,mouth}=reading
  trace.push({values})
  if(trace.length>64)trace.shift()
  if(mode==='ready'){
    state('Tracking','live')
    hint(pair?.waitingForHost?'You can start now. Live video can join during the test.':'')
    sparks(trace);return
  }
  if(mode==='between'){
    countdown=advanceTimer(countdown,previousTick,now)
    previousTick=now
    if(countdown<3000){
      state('Next in '+Math.ceil((3000-countdown)/1000)+'s','wait')
      hint($('questionCopy')?'Get ready…':currentQuestion())
      sparks(trace);return
    }
    startRound()
    if(mode!=='round')return
  }
  elapsed=advanceTimer(elapsed,previousTick,now)
  previousTick=now
  const prev=samples.at(-1)
  const motion=prev?Math.min(1,(Math.abs(values[0]-prev.values[0])+Math.abs(values[1]-prev.values[1])+Math.abs(values[2]-prev.values[2])+Math.abs(mouth-prev.mouth)+Math.abs(tilt-prev.tilt)*2)/28):0
  samples.push({t:elapsed,values,tilt,mouth,...audio,motion})
  state('Testing · '+Math.ceil((10000-elapsed)/1000)+'s','live')
  hint(elapsed<1000?'Relax your face':'Answer the question')
  graphs()
  if(elapsed>=10000)finish(false)
}
function ready(){
  mode='ready';elapsed=0;previousTick=lostAt=null;samples=[];trace=[]
  state('Finding face','wait');hint('Centre your face in good lighting')
  controls();graphs()
}
function closeCamera(){
  ++version;cancelAnimationFrame(raf);stopMic()
  if(stream)for(const track of stream.getTracks()){track.onended=null;track.stop()}
  video.pause();video.srcObject=null;video.hidden=true;stream=null
  portrait.hidden=false
}
function reset(){
  closeCamera();mode='preview';elapsed=0;previousTick=lostAt=null
  reading={points:preview,values:[78,88,40],tilt:0,mouth:2}
  samples=[];trace=demoData.slice(-64)
  state('Demo mode');hint();controls();paint();graphs()
}
function prepareTracker(){
  hint()
  tracker.retry().catch(()=>{})
}
let engineInfo,initialStartup
function updateEngine(info){
  engineInfo=info
  if(info.state==='ready'&&initialStartup===undefined)initialStartup=startupSummary()
  const label=info.state==='ready'?info.engine+' · Ready':info.detail
  $('engine').textContent=label
  $('engine').dataset.state=info.state
  $('engine').title='How face tracking loads'
  if($('loadedEngine')){
    $('loadedEngine').textContent=label
    $('startupInfo').hidden=info.state!=='ready'||!initialStartup
    $('startupText').textContent=initialStartup||''
  }
  if(mode==='preview')controls()
}
$('engine').onclick=()=>{
  openDialog('Face tracker',`
    <p class="notice"><strong id="loadedEngine"></strong><span id="startupInfo" hidden><br><span id="startupText"></span></span></p>
    <p><strong>MediaPipe Tasks Vision 0.10.21</strong> loads a WebAssembly runtime and the Face Landmarker v1 model from this site. If WebGL is unavailable or the tracker fails, <strong>LiteRT.js 2.6.0</strong> runs the model on the CPU.</p>
    <p>We test the tracker on the sample portrait and then a blank frame. Your camera stays off until you start it. A live face must be visible to begin a test.</p>
    <p>478 facial landmarks and 52 expression scores let us measure a smile, eye openness, brow lift and head tilt. Web Audio runs only if you turn on the mic.</p>
    <p>Tracking runs on this device. If you choose Go live, your guest can see your camera during your test too. Audio stays on your device.</p>
    <div class="actions"><button id="reload" class="pill glass">Reload page</button><button class="pill primary" id="back">Back</button></div>`)
  updateEngine(engineInfo)
  $('reload').onclick=()=>location.reload()
  $('back').onclick=()=>modal.close()
}
function cameraError(e,step){
  if(step==='play')return 'Camera opened, but video did not play. Close other camera apps and tap Start camera again.'
  if(step==='display')return 'Camera opened, but the preview failed. Reload this page to restart the display.'
  if(['NotAllowedError','SecurityError'].includes(e.name))return 'Camera access is off. Allow the camera in your browser’s site settings, then try again.'
  if(['NotFoundError','OverconstrainedError'].includes(e.name))return 'No camera found. Connect a camera or try the demo.'
  if(e.name==='NotReadableError')return 'Camera busy. Close other apps using it and try again.'
  if(e.name==='AbortError')return 'Camera start was interrupted. Tap Start camera to retry.'
  return 'Camera did not open ('+(e.name||'unknown error')+'). Try opening this link directly in your browser.'
}
async function startCamera(userFacing=true){
  if(tracker.state!=='ready'){prepareTracker();return}
  if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia){
    hint('Open this page directly in Safari or Chrome over HTTPS to use the camera.');return
  }
  closeCamera()
  const session=version
  let step='request'
  mode='starting';hint('Allow camera access in your browser');state('Starting camera','wait')
  controls()
  try{
    // The host can play and broadcast at the same time. Clone the track
    // so stopping the broadcast never interrupts an in-progress question.
    const camera=pair?.hostStream?.clone()||await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:userFacing?'user':'environment'},width:{ideal:960},height:{ideal:720}},audio:false})
    if(session!==version||document.hidden){
      camera.getTracks().forEach(t=>t.stop())
      if(session===version)reset()
      return
    }
    stream=camera
    const track=camera.getVideoTracks()[0]
    track.onended=()=>{if(session===version){reset();hint('Camera disconnected. Start again when ready.')}}
    mirror=(track.getSettings?.().facingMode||(userFacing?'user':'environment'))==='user'
    video.classList.toggle('mirrored',mirror)
    video.srcObject=stream;video.hidden=false;portrait.hidden=true
    reading=null;step='play';hint('Starting video…')
    video.muted=true;video.playsInline=true
    await video.play()
    if(session!==version)return
    step='display'
    let model=await tracker.prepare()
    if(session!==version)return
    ready()
    previousFrame=-1
    let last=0,frameAt=performance.now()
    async function tick(now){
      if(version!==session)return
      if(now-frameAt>12000){
        reset();hint('The camera stopped sending frames. Close other camera apps, then start again.');return
      }
      if(now-last>=48&&video.readyState>=2&&video.videoWidth&&video.videoHeight&&video.currentTime!==previousFrame){
        last=now;frameAt=now;previousFrame=video.currentTime
        let result
        try{
          result=await model.detectForVideo(video,performance.now())
        }catch(e){
          if(session!==version)return
          reading=null;previousTick=null
          if($('begin'))$('begin').disabled=true
          if(model.usesGL){
            state('Restarting tracker','wait');hint('Switching to on-device CPU tracking…')
            try{
              model=await tracker.fallback()
              frameAt=performance.now()
              if(session===version)raf=requestAnimationFrame(tick)
              return
            }catch{
              if(session===version)reset()
              return
            }
          }
          model.close();reset();hint('The CPU tracker lost the video frame. Tap Retry tracker.');return
        }
        if(session!==version)return
        try{consume(measure(result,video.videoWidth,video.videoHeight,mirror),now)}
        catch(error){
          console.warn('Could not display camera readings',error.name)
          reset();hint('Could not display the readings. Reload this page and restart the camera.');return
        }
      }
      if(version===session)raf=requestAnimationFrame(tick)
    }
    raf=requestAnimationFrame(tick)
  }catch(e){
    if(version!==session)return
    reset();hint(cameraError(e,step))
  }
}
function startRound(){
  if(tracker.state!=='ready'||!reading||!['ready','between'].includes(mode)||pitchPending)return
  if(mode==='ready'&&pair.active&&window.matchMedia('(max-width: 760px)').matches)setExpanded(true)
  track('start',{mode:pair.mode})
  if(!pair.active)track('question',{mode:'solo',kind:custom?'custom':'preset',question:currentQuestion()})
  mode='round';samples=[];elapsed=0;previousTick=lostAt=null;controls();graphs()
  hint('Relax your face');state('Testing · 10s','live')
}

// The sample is an illustration. Only camera mode uses measured changes.
const demoData=Array.from({length:301},(_,i)=>{
  const x=i/30,wave=Math.sin,peak=(n,w)=>Math.exp(-(((x-n)/w)**2))
  const pulse=peak(1.35,.45)+peak(2.6,.32)+peak(3.5,.58)+peak(5.6,.76)+peak(7.5,.35)+peak(8.6,.55)+peak(9.5,.29)
  const wobble=wave(6*x)+.4*wave(19*x)+.27*wave(31*x)
  const values=[
    22+4*wobble+42*peak(3.3,.56)+64*peak(5.7,.52)+57*peak(8.85,.52)+42*peak(10,.35),
    81+6*wave(7*x)+4*wobble-56*peak(2,.12)-56*peak(8.35,.14)-31*peak(9.4,.16),
    21+5*wobble+40*peak(2.5,.6)+43*peak(8.6,.27)+29*peak(9.55,.2)+12*peak(10,.18)
  ]
  return {t:x*1000,values,tilt:0,mouth:2,hz:null,level:0,motion:Math.min(1,(.06+pulse*.88)*(.33+.68*Math.abs(wave(3.8*i)*wave(1.7*i)+.26*wave(5.8*x))))}
})
function demo(){
  mode='demo';controls();state('Demo · 10s');hint('Simulated expressions')
  samples=[];trace=[];elapsed=0;graphs()
  const start=performance.now()
  let current=-1
  function play(now){
    if(mode!=='demo')return
    elapsed=Math.min(10000,now-start)
    const idx=Math.floor(elapsed*30/1000)
    if(current!==idx){
      current=idx;samples=demoData.slice(0,idx+1);trace=samples.slice(-64)
      reading={points:preview,...samples.at(-1)}
      state('Demo · '+Math.ceil((10000-elapsed)/1000)+'s');paint();graphs()
    }
    if(elapsed>=10000)finish(true)
    else raf=requestAnimationFrame(play)
  }
  raf=requestAnimationFrame(play)
}
function finish(isDemo){
  const summary=summarise(samples)
  if(!summary){reset();notify('No complete round. Try again.');return}
  if(!isDemo)track('finish',{mode:pair.mode})
  if(!isDemo&&pair.active){
    if(pair.finish(summary)){
      // Keep one camera, microphone and detection loop through the entire turn.
      // Reset only per-question data. Countdown frames never enter scoring.
      mode='between';elapsed=countdown=0;previousTick=lostAt=null
      samples=[];trace=[]
      setQuestion();controls();graphs()
      state('Next in 3s','wait')
      hint($('questionCopy')?'Get ready…':currentQuestion())
    }
    return
  }
  const result={...summary,isDemo,question:currentQuestion(),when:new Date()}
  recent.unshift(result);recent.length=Math.min(20,recent.length)
  reset();setExpanded(false);showResult(result)
}
$('controls').onclick=e=>{
  const id=e.target.closest('button')?.id
  if(id==='retry')prepareTracker()
  if(id==='start')startCamera()
  if(id==='demo'&&!pair.active)demo()
  if(id==='resume')pair.open()
  if(id==='begin')startRound()
  if(id==='stop'){pair.stopSharing();reset()}
  if(id==='cancel')camActive()?ready():reset()
}
const flip=action('flip','','flip')
flip.className='round glass';flip.title='Switch camera';flip.setAttribute('aria-label',flip.title)
flip.onclick=()=>startCamera(!mirror)
$('mesh').before(flip)
$('mesh').onclick=()=>{
  showPoints=!showPoints
  $('mesh').setAttribute('aria-pressed',String(showPoints))
  $('mesh').title=(showPoints?'Hide':'Show')+' tracking points'
  paint()
}
function setExpanded(on){
  $('stage').classList.toggle('expanded',on)
  const title=on?'Exit expanded view':'Expand camera view'
  $('expand').innerHTML=icon(on?'shrink':'expand')
  $('expand').title=title;$('expand').setAttribute('aria-label',title)
  $('questionCopy')?.remove()
  if(on){
    const p=document.createElement('p')
    p.id='questionCopy';p.textContent=currentQuestion()
    $('hint').before(p)
  }
  paint()
}
$('expand').onclick=()=>setExpanded(!$('stage').classList.contains('expanded'))
document.addEventListener('keydown',e=>{if(!modal.open&&e.key==='Escape')setExpanded(false)})
$('shuffle').onclick=shuffle
function openDialog(title,html){
  modal.classList.remove('two','wide')
  $('dialogTitle').textContent=title
  content.innerHTML=html
  if(!modal.open)modal.showModal()
}
$('close').onclick=()=>{if(!pair?.busy)modal.close()}
modal.addEventListener('click',e=>{
  if(e.target!==modal||pair?.busy)return
  const r=modal.getBoundingClientRect()
  if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)modal.close()
})
modal.addEventListener('close',()=>{if(!modal.open)content.replaceChildren()})
$('edit').onclick=()=>{
  openDialog('Your question','<form><label for="custom">Ask a question in your own words</label><textarea id="custom" rows="3" maxlength="110" required></textarea><div class="actions"><button class="pill primary" type="submit">Use question</button></div></form>')
  const field=$('custom')
  field.value=currentQuestion();field.select()
  field.oninput=()=>field.setCustomValidity('')
  content.querySelector('form').onsubmit=e=>{
    e.preventDefault()
    const text=field.value.trim().replace(/\s+/g,' ')
    if(!text){field.setCustomValidity('Enter a question.');field.reportValidity();return}
    custom=text;setQuestion();modal.close()
  }
}
$('help').onclick=()=>{
  openDialog('How it works',`
    <p><strong>Pick a question.</strong> Shuffle the deck or write your own. Only point the camera at someone who agrees to play.</p>
    <p><strong>Two players.</strong> Set up to eight questions. Take turns here or send an invitation. Share the invitation, then choose Go live and keep this page open. The guest can choose Join live and start while video connects. As host, choose Take my test to play while sharing your camera. Save your private report link to see shared results.</p>
    <p><strong>Start the camera.</strong> Keep one face in view. Tap an eye or mouth close-up to enlarge it. Turn on the mic before the test if you want pitch and volume readings.</p>
    <p><strong>Start a 10-second test.</strong> Relax for the first second, then answer. The timeline shows facial movement or, with the mic on, sound level. The percentages show expression intensity. Questions advance automatically after a three-second countdown. Add typed answers during review.</p>
    <p><strong>The game rule</strong> gives “Bluff!” if your smile or brow lift shifts by at least 25 points for 0.3 seconds. Otherwise you get “Truth!”. The demo uses simulated readings.</p>
    <p class="notice">This game can’t detect lies or feelings. Expression analysis runs locally. Only hosts who select Go live transmit video. The game does not record it. Reloading clears solo history. Invitation links and shared reports expire after seven days.</p>
    <div class="actions"><button class="pill primary" id="understood">Got it</button></div>`)
  $('understood').onclick=()=>modal.close()
}
$('history').onclick=()=>{
  if(!recent.length){
    openDialog('History','<p>No solo rounds yet. Finish a test or try the demo to see results here.</p><div class="actions"><button class="pill glass" id="reports">Two players &amp; reports</button></div>')
    $('reports').onclick=()=>{if(mode!=='preview')reset();pair.open()};return
  }
  openDialog('History','<p>Up to 20 rounds from this tab. Reloading clears them.</p>')
  for(const entry of recent){
    const row=document.createElement('article')
    row.innerHTML='<small></small><p></p><b></b><p></p>'
    row.children[0].textContent=(entry.isDemo?'Demo':'Camera')+' · '+entry.when.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})
    row.children[1].textContent=entry.question
    row.children[2].textContent='Game verdict · '+entry.verdict
    row.children[3].textContent=entry.observation
    content.append(row)
  }
  const clear=action('clear','Clear history')
  clear.style.marginTop='18px'
  clear.onclick=()=>{recent=[];modal.close();notify('History cleared.')}
  content.append(clear)
  const reports=action('reports','Two players & reports','people')
  reports.onclick=()=>{if(mode!=='preview')reset();pair.open()};content.append(reports)
}
function showResult(entry){
  const [s,e,b]=entry.peaks
  openDialog(entry.isDemo?'Demo · Game verdict':'Game verdict',`
    <div class="result">${entry.verdict}</div>
    <div id="resultQuestion"></div>
    <div class="values"><span>Peak smile<b>${s}%</b></span><span>Eyes open<b>${e}%</b></span><span>Peak brow lift<b>${b}%</b></span></div>
    <p>${entry.observation}${entry.pitch?' Median pitch was '+entry.pitch+' Hz.':''}</p>
    <p class="notice">${entry.isDemo?'This demo uses simulated readings. ':''}Just for fun. A 25-point change in smile or brow lift for 0.3 seconds counts as a bluff. Expressions can’t prove a lie.</p>
    <div class="actions"><button class="pill glass" id="next">Next question</button><button class="pill primary" id="again">${entry.isDemo?'Start camera':'Play again'}</button></div>`)
  $('resultQuestion').textContent=entry.question
  $('next').onclick=()=>{shuffle();modal.close()}
  $('again').onclick=()=>{modal.close();startCamera()}
}
for(const btn of document.querySelectorAll('.crop')){
  btn.onclick=()=>{
    const eyes=btn.dataset.zoom==='eyes'
    openDialog(eyes?'Eye close-up':'Mouth close-up','<canvas id="zoom" width="720" height="400"></canvas><p></p>')
    $('zoom').dataset.part=btn.dataset.zoom
    content.querySelector('p').textContent=(camActive()?'Live camera. ':'Demo portrait. ')+(eyes?'The line follows the pupils as the head tilts.':'The outline follows the shape of the lips.')
    paint()
  }
}
function suspend(){
  if(mode==='preview')return
  if(modal.open)modal.close()
  reset();setExpanded(false)
  hint('Session stopped while the page was hidden.')
}
window.addEventListener('pagehide',suspend)
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(mode!=='starting'||stream))suspend()})
const observer=new ResizeObserver(()=>{paint();graphs()})
observer.observe($('stage'));observer.observe($('wave'))
document.fonts.ready.then(paint)
portrait.addEventListener('load',paint)
pair=createPair({openDialog,currentQuestion,questions,startSharedCamera:()=>{
  if(tracker.state==='ready')startCamera()
},resetGame:()=>{
  reset();setExpanded(false);setQuestion()
}})
$('pair').onclick=$('manage').onclick=()=>pair.open()
reset()
tracker.subscribe(updateEngine)
prepareTracker()
pair.onLink()
initMetrics()

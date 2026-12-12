import {track} from './metrics.js'
import {publish,watch} from './presence.js'
import {createChallenge,openChallenge,saveReport,deleteChallenge,parseLink} from './exchange.js'
import {renderReport} from './report.js'

const $=id=>document.getElementById(id)
const modal=$('modal'), content=$('content')
function el(tag,text,cls){
  const node=document.createElement(tag)
  if(cls)node.className=cls
  if(text!=null)node.textContent=text
  return node
}
function button(text,click,cls='text-btn'){
  const b=el('button',text,cls)
  b.type='button';b.onclick=click
  return b
}
const primary=(text,click)=>button(text,click,'pill primary')
const secondary=(text,click)=>button(text,click,'pill glass')
function row(...children){
  const area=el('div',null,'actions')
  area.append(...children);content.append(area)
  return area
}
function note(text,cls){
  const p=el('p',text,cls)
  content.append(p);return p
}
function input(label,placeholder,length,parent=content,value=''){
  const wrap=el('label',label,'field')
  const field=el('input')
  field.type='text';field.placeholder=placeholder;field.maxLength=length
  field.autocomplete='off';field.value=value;field.dir='auto'
  wrap.append(field);parent.append(wrap)
  return field
}
function list(questions){
  const ol=el('ol',null,'prompts')
  for(const question of questions)ol.append(el('li',question))
  content.append(ol)
}
const expiry=time=>new Date(time).toLocaleString(undefined,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})
const historyKey='love.detector.reports.v1'
function saved(){
  try{return JSON.parse(sessionStorage.getItem(historyKey)||'[]').filter(item=>
    item.expires>Date.now()&&parseLink(item.link).role==='host')}
  catch{return []}
}
function remember(link,expires){
  const records=saved().filter(item=>item.link!==link)
  if(expires)records.unshift({link,expires})
  try{sessionStorage.setItem(historyKey,JSON.stringify(records.slice(0,12)))}catch{}
}
function errorText(e){
  return e.status?e.message:'This action could not finish. Open the link in your browser and try again.'
}

export function createPair({openDialog,resetGame,currentQuestion,questions,startSharedCamera}){
  let turn=null,localResult=null,timer,revision=0,busy=false
  let publisher,viewer
  function endBroadcast(){publisher?.close();publisher=null}
  function endViewing(){viewer?.close();viewer=null}
  function clearRefresh(){clearTimeout(timer);revision++}
  function screen(title,large=false){
    endBroadcast();clearRefresh()
    openDialog(title,'')
    modal.classList.add('two')
    modal.classList.toggle('wide',large)
    modal.scrollTop=0
  }
  function changeLink(link=''){
    history.replaceState(null,'',link||location.pathname)
  }
  function showError(e){
    $('pairError')?.remove()
    const msg=note(errorText(e),'error')
    msg.id='pairError';msg.setAttribute('role','alert');msg.scrollIntoView({block:'nearest'})
  }
  // Keep a failed submission available in memory so the player can retry.
  async function submit(btn,label,operation){
    if(busy)return
    clearRefresh()
    const id=revision,old=btn.textContent
    const controls=[...modal.querySelectorAll('button,input,textarea')].filter(b=>!b.disabled)
    for(const b of controls)b.disabled=true
    busy=true;btn.textContent=label
    try{await operation(()=>id===revision)}
    catch(e){if(id===revision)showError(e)}
    finally{
      busy=false;btn.textContent=old
      for(const b of controls)b.disabled=false
    }
  }
  modal.addEventListener('cancel',e=>{if(busy)e.preventDefault()})
  modal.addEventListener('close',()=>{if(!modal.open){clearRefresh();if(!turn?.sharing)endBroadcast()}})
  function newPair(){
    screen('Two players')
    note('Ask the same questions on two phones or take turns on this device. Each question runs for 10 seconds. The next one appears automatically after a short countdown.')
    const names=el('div',null,'aliases')
    content.append(names)
    const host=input('Your name','Player 1',32,names)
    const guest=input('Their name','Player 2',32,names)
    const head=el('div',null,'setup-heading')
    const count=el('span')
    const box=el('div',null,'custom-list')
    let next=0
    const add=button('+ Add question',()=>addQuestion('',true))
    head.append(count,add)
    content.append(head,box)
    function update(){
      const n=box.children.length
      count.textContent='Questions · '+n+'/8'
      add.disabled=n>=8
      if(box.nextElementSibling?.classList.contains('text-btn'))box.nextElementSibling.disabled=n>=8
      ;[...box.children].forEach((line,i)=>{
        line.firstChild.textContent=i+1
        line.children[1].setAttribute('aria-label','Question '+(i+1))
        line.lastChild.setAttribute('aria-label','Remove question '+(i+1))
        line.lastChild.disabled=n===1
      })
    }
    function addQuestion(value,focus=false){
      if(box.children.length>=8)return
      const line=el('div',null,'custom-row')
      const field=el('textarea')
      field.placeholder='Type a question…';field.maxLength=110;field.rows=2
      field.dir='auto';field.value=value
      field.oninput=()=>field.setCustomValidity('')
      const remove=button('×',()=>{line.remove();update()},'remove')
      line.append(el('span'),field,remove);box.append(line);update()
      if(focus)field.focus()
    }
    addQuestion(currentQuestion())
    const suggest=button('Suggest a question',()=>{
      const fields=[...box.querySelectorAll('textarea')]
      const empty=fields.find(field=>!field.value.trim())
      if(!empty&&fields.length===8)return
      let text
      do{text=questions[next++%questions.length]}while(fields.some(f=>f.value===text))
      if(empty){empty.value=text;empty.setCustomValidity('');empty.focus()}
      else addQuestion(text,true)
    })
    box.after(suggest)
    const options=()=>{
      const prompts=[]
      for(const field of box.querySelectorAll('textarea')){
        const text=field.value.trim().replace(/\s+/g,' ')
        if(!text){field.setCustomValidity('Enter a question or remove this row.');field.reportValidity();return}
        prompts.push(text)
      }
      return {host:host.value.trim()||'Player 1',guest:guest.value.trim()||'Player 2',questions:prompts}
    }
    note('Invitation links expire in 7 days. The other player reviews their results before sharing. Only the host can choose to share live video.','notice')
    function configured(config,mode){
      for(const question of config.questions){
        track('question',{mode,question,kind:questions.includes(question)?'preset':'custom'})
      }
    }
    const create=primary('Create invitation',()=>{
      const config=options()
      if(!config)return
      submit(create,'Creating…',async valid=>{
        const links=await createChallenge(config)
        track('invitation',{mode:'host'})
        configured(config,'host')
        remember(links.hostLink,links.expires)
        if(!valid())return
        changeLink(links.hostLink)
        dashboard({...config,role:'host',...links,guestDone:false},links.hostLink)
      })
    })
    row(secondary('Play on one device',()=>{
      const config=options()
      if(config){configured(config,'together');changeLink();start(config,'host',null)}
    }),create)
    const previous=saved()
    if(localResult||previous.length){
      const history=el('details',null,'saved-links')
      history.append(el('summary','Your reports in this tab'))
      if(localResult)history.append(button('Last game on this device',()=>localReview(localResult)))
      previous.forEach(({link,expires},i)=>history.append(button('Report '+(previous.length-i)+' · Expires '+expiry(expires),()=>load(link))))
      content.append(history)
    }
  }
  function linkControls(url,invite){
    const field=input(invite?'Invitation link':'Private report link','',200,content,url)
    field.readOnly=true;field.dir='ltr';field.className='invite-link'
    field.onclick=()=>field.select()
    const copy=secondary(invite?'Copy invitation':'Copy private link',async()=>{
      try{
        await navigator.clipboard.writeText(url)
        copy.textContent='Copied ✓'
        setTimeout(()=>copy.textContent=invite?'Copy invitation':'Copy private link',2200)
      }catch{
        field.focus();field.select()
        copy.textContent='Select Copy on your device'
      }
    })
    const line=row(copy)
    line.classList.add('links')
    if(invite&&navigator.share)line.append(primary('Share invitation',async()=>{
      try{await navigator.share({title:'Love Lie Detector',text:'Take my 10-second expression challenge.',url})}
      catch(e){if(e.name!=='AbortError')copy.textContent='Copy invitation instead'}
    }))
  }
  function dashboard(data,link){
    const hasReport=!!(data.hostReport||data.guestReport)
    screen(hasReport?'Challenge report':'Your invitation',hasReport)
    const check=button('Refresh',()=>load(link))
    const line=el('div',null,'wait-line')
    const reportStatus=el('span',data.guestDone?data.guest+' shared a report':'No report from '+data.guest+' yet')
    line.append(reportStatus,check)
    content.append(line)
    const take=primary('Take my test',()=>start(data,'host',link))
    if(!data.guestDone){
      linkControls(data.guestLink,true)
      const guidance=note('Send the invitation first, then tap Go live. Keep this page open while sharing.')
      publisher=publish(content,link,(active,state)=>{
        check.disabled=active
        take.disabled=state==='starting'
        reportStatus.textContent=state==='connected'?'Live with '+data.guest:'No report from '+data.guest+' yet'
        guidance.textContent=active
          ? 'You can both start independently. Your camera stays live during your test. Tap Stop live for a private turn.'
          : 'Send the invitation first, then tap Go live. Keep this page open while sharing.'
      })
    }
    if(!data.hostReport)row(take)
    if(hasReport)renderReport(content,data)
    else list(data.questions)
    note('Keep the report link private. Anyone with it can read results or close the invitation. Save it before leaving this tab. Both links expire '+expiry(data.expires)+'.','notice')
    linkControls(link,false)
    row(button('New challenge',newPair),button('Close invitation',()=>{
      screen('Close this invitation?')
      note('Both links will stop working. The questions and all submitted results will be deleted.')
      const remove=primary('Delete challenge',()=>submit(remove,'Deleting…',async valid=>{
        await deleteChallenge(link);remember(link,null)
        if(valid()){changeLink();screen('Challenge closed');note('The invitation and report links are now inactive.');row(primary('Done',()=>modal.close()))}
      }))
      row(secondary('Keep it',()=>dashboard(data,link)),remove)
    },'text-btn danger'))
    if(!data.guestDone){
      const id=revision
      const poll=async()=>{
        if(!modal.open||id!==revision)return
        if(!document.hidden){
          try{
            const fresh=await openChallenge(link)
            if(id!==revision||!modal.open)return
            if(fresh.guestDone||!!fresh.hostReport!==!!data.hostReport){dashboard(fresh,link);return}
          }catch(e){
            if(id!==revision)return
            if(e.status===404){remember(link,null);unavailable(e,link);return}
          }
        }
        if(id===revision)timer=setTimeout(poll,15000)
      }
      timer=setTimeout(poll,15000)
    }
  }
  function unavailable(e,link){
    screen('Challenge unavailable')
    showError(e)
    row(secondary('Go to game',()=>{changeLink();modal.close()}),primary('Try again',()=>load(link)))
  }
  async function load(link){
    screen('Opening challenge')
    note('Loading the questions…')
    const id=revision
    try{
      const data=await openChallenge(link)
      if(id!==revision||!modal.open)return
      changeLink(link)
      if(data.role==='host'){
        remember(link,data.expires);dashboard(data,link)
      }else if(data.guestDone){
        screen('Report already shared')
        note('This invitation has been used. Ask for a new invitation to play again.')
        row(primary('Done',()=>{changeLink();modal.close()}))
      }else{
        screen('You’re invited')
        note(data.host+' invited '+data.guest+' to take a Love Lie Detector test. Each question runs for 10 seconds. The next one appears automatically.')
        list(data.questions)
        note('Only play if you want to. You’ll review your answers and expression readings before deciding whether to share them with the host. Camera and sound stay on your device.','notice')
        note('Just for fun. Expressions can’t show if someone is lying. This link expires '+expiry(data.expires)+'.')
        note('Join live to see '+data.host+' while you answer. You can start your test while video connects. Only the host shares video. Join with someone you trust, as a direct connection can reveal your network address. Encrypted video can also travel through a relay.')
        row(secondary('Take the test',()=>start(data,'guest',link)),primary('Join live',()=>start(data,'guest',link,true)))
        row(button('Decline',()=>{changeLink();modal.close()}))
      }
    }catch(e){
      if(id!==revision||!modal.open)return
      if(e.status===404)remember(link,null)
      unavailable(e,link)
    }
  }

  function start(data,role,link,live=false){
    endViewing();clearRefresh()
    const sharing=!!(role==='host'&&link&&publisher?.stream)
    if(sharing)publisher.moveToStage()
    else endBroadcast()
    turn={data,role,link,rounds:[],step:'camera',sharing}
    enterCamera()
    if(sharing)startSharedCamera()
    if(live)viewer=watch(link,data.host)
  }
  function enterCamera(){
    turn.step='camera';modal.close();resetGame()
    if($('stage').getBoundingClientRect().top<0)window.scrollTo(0,0)
  }
  function discard(){
    endViewing()
    const {link,role}=turn
    turn=null;resetGame()
    if(role==='host'&&link)load(link)
    else{changeLink();modal.close()}
  }
  function confirmLeave(){
    screen('Leave this test?')
    note('This clears your unfinished answers on this device. Nothing will be submitted.')
    row(secondary('Leave test',discard),primary('Keep playing',resume))
  }
  function review(){
    const {role,data,report,link}=turn
    const guest=role==='guest'
    screen('Review your report',true)
    const own={...data,hostReport:null,guestReport:null,[role+'Report']:report}
    const decision=link?(guest?'Share my report':'Save my report'):(guest?'Compare results':'Pass to player 2')
    note(link
      ? 'Only '+(guest?'the host and others with the private report link':'people with your private report link')+' can see this summary after you choose “'+decision+'”. It includes your typed answers, time, readings and any measured pitch. No video or audio is sent.'
      : 'Both players will see these results on this device. Nothing will be uploaded.','notice')
    renderReport(content,own,{printable:false,editable:true})
    const send=primary(decision,()=>{
      if(!link){
        data[role+'Report']=report
        if(!guest){turn.step='pass';handover();return}
        localResult=data;turn=null;resetGame();localReview(data);return
      }
      submit(send,guest?'Sharing…':'Saving…',async valid=>{
        await saveReport(link,report)
        if(!valid())return
        turn=null;resetGame()
        if(!guest){load(link);return}
        screen('Report shared',true)
        note('The host can now open your report. You can save a copy here before closing this window.')
        renderReport(content,own)
        row(primary('Done',()=>{changeLink();modal.close()}))
      })
    })
    row(secondary('Discard',confirmLeave),send)
    row(button('Retake test',()=>start(data,role,link)))
  }
  function handover(){
    screen('Pass the device')
    note('It’s '+turn.data.guest+'’s turn. The camera is off. Start when you’re ready to answer the same questions.')
    note('Your answers and results will be shown to both players on this device after you agree to compare.','notice')
    row(secondary('End game',confirmLeave),primary('Start second turn',()=>start(turn.data,'guest',null)))
  }
  function localReview(data){
    screen('Your results',true)
    renderReport(content,data)
    row(secondary('Done',()=>modal.close()),primary('Play again',newPair))
  }
  function resume(){
    if(turn.step==='review')return review()
    if(turn.step==='pass')return handover()
    screen('Test in progress')
    note(turn.data[turn.role]+' · Question '+(turn.rounds.length+1)+' of '+turn.data.questions.length)
    list(turn.data.questions)
    row(secondary('Leave test',confirmLeave),primary('Resume test',enterCamera))
  }
  function open(){
    if(busy)return
    if(turn){resume();return}
    if(/^#(invite|report)=/.test(location.hash))load(location.href)
    else newPair()
  }
  function onLink(){
    if(!/^#(invite|report)=/.test(location.hash))return
    if(turn){
      changeLink(turn.link||'')
      resume();return
    }
    resetGame();open()
  }
  window.addEventListener('hashchange',onLink)
  return {
    open,onLink,
    get busy(){return busy},
    get waitingForHost(){return !!viewer?.waiting},
    get hostStream(){return turn?.sharing?publisher?.stream:null},
    stopSharing(){if(turn?.sharing)endBroadcast()},
    get active(){return !!turn},
    get inCamera(){return turn?.step==='camera'},
    get mode(){return turn?(turn.link?turn.role:'together'):'solo'},
    get current(){
      if(!turn)return null
      const {data,role,rounds}=turn
      const i=Math.min(rounds.length,data.questions.length-1)
      return {question:data.questions[i],label:data[role]+' · '+(i+1)+' of '+data.questions.length}
    },
    finish(summary){
      turn.rounds.push({...summary,answer:''})
      if(turn.rounds.length<turn.data.questions.length)return true
      endViewing()
      turn.report={rounds:turn.rounds,completedAt:Date.now()}
      turn.step='review'
      resetGame();review()
      return false
    }
  }
}

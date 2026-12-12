import {track} from './metrics.js'
import {openDuo,checkConnection} from './duo.js'
import {renderDuoReport} from './duo-report.js'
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
function list(questions,parent=content){
  const ol=el('ol',null,'prompts')
  for(const question of questions)ol.append(el('li',question))
  parent.append(ol)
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

export function createPair({openDialog,resetGame,currentQuestion,questions}){
  let turn=null,localResult=null,timer,revision=0,busy=false
  function clearRefresh(){clearTimeout(timer);revision++}
  function screen(title,large=false){
    clearRefresh()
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
  modal.addEventListener('close',()=>{if(!modal.open)clearRefresh()})
  function questionEditor(first){
    const head=el('div',null,'setup-heading')
    const count=el('span')
    const box=el('div',null,'custom-list')
    let next=0
    const add=button('+ Add question',()=>addQuestion('',true))
    head.append(count,add)
    content.append(head,box)
    function update(){
      const n=box.children.length
      count.textContent='Your questions · '+n+'/8'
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
    addQuestion(first)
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
    return ()=>{
      const prompts=[]
      for(const field of box.querySelectorAll('textarea')){
        const text=field.value.trim().replace(/\s+/g,' ')
        if(!text){field.setCustomValidity('Enter a question or remove this row.');field.reportValidity();return}
        prompts.push(text)
      }
      return prompts
    }
  }
  function configured(prompts,mode){
    for(const question of prompts){
      track('question',{mode,question,author:true,kind:questions.includes(question)?'preset':'custom'})
    }
  }
  function newPair(){
    screen('Two players')
    note('You ask first. Your partner has 10 seconds to answer each question on camera. Then you swap roles and they ask you.')
    const names=el('div',null,'aliases')
    content.append(names)
    const host=input('Your name','Player A',32,names)
    const guest=input('Their name','Player B',32,names)
    const readQuestions=questionEditor(currentQuestion())
    function options(){
      const prompts=readQuestions()
      if(!prompts)return
      return {host:host.value.trim()||'Player A',guest:guest.value.trim()||'Player B',questions:prompts}
    }
    note('Invite someone for a live call or play separately. On one device, you take turns with this same list.','notice')
    const create=primary('Create invitation',()=>{
      const config=options()
      if(!config)return
      submit(create,'Creating…',async valid=>{
        const links=await createChallenge(config)
        track('invitation',{mode:'host'})
        configured(config.questions,'host')
        remember(links.hostLink,links.expires)
        if(!valid())return
        changeLink(links.hostLink)
        dashboard({...config,role:'host',...links,guestDone:false},links.hostLink)
      })
    })
    row(secondary('Play on one device',()=>{
      const config=options()
      if(config){configured(config.questions,'together');changeLink();start(config,'host',null)}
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
      try{await navigator.share({title:'Love Lie Detector',text:'Join my Love Lie Detector game. I ask first, then you take over.',url})}
      catch(e){if(e.name!=='AbortError')copy.textContent='Copy invitation instead'}
    }))
  }
  function liveControls(data,link,prepare){
    const host=data.role==='host'
    const join=primary('Join game',()=>{
      const myQuestions=prepare()
      if(!myQuestions)return
      if(!host)configured(myQuestions,'guest')
      // Open directly from this gesture for mobile camera, mic and audio playback.
      clearRefresh()
      resetGame()
      modal.close()
      openDuo({data,link,myQuestions,onLeave:()=>load(link),onHome:()=>changeLink(),
        onAgain:()=>{changeLink();newPair()}})
    })
    const check=button('Check connection',()=>checkConnection(link,check))
    check.classList.add('duo-check')
    const title=el('div',null,'duo-connect')
    title.append(el('strong','Live video call'),check)
    content.append(title)
    note('Joining shares your camera and mic both ways. Both see the answerer’s expression readings, pitch, optional answers and results. No audio or video is recorded.','notice')
    note('The host can reopen the encrypted report until '+expiry(data.expires)+'. Direct calls can reveal your network address. Play with someone you trust.','duo-privacy')
    row(join)
  }
  function later(data,link){
    const play=secondary('Play later',()=>start(data,data.role,link))
    row(play).classList.add('duo-later')
    note('Play separately without a call and review results before sharing. Choose the same mode on both phones.','duo-privacy')
  }
  function dashboard(data,link){
    const hasReport=!!(data.hostReport||data.guestReport||data.duoReport)
    screen(hasReport?'Challenge report':'Your invitation',hasReport)
    if(data.duoReport){
      const summary=el('div',null,'duo-saved')
      content.append(summary)
      renderDuoReport(summary,data.duoReport)
    }else{
      if(!data.guestDone){
        note('Send this link to '+data.guest+'. Keep the private report link for yourself.')
        linkControls(data.guestLink,true)
        if(!hasReport){
          note('Both tap Join game. You ask first, then '+data.guest+' takes over.')
          liveControls(data,link,()=>data.questions)
        }
      }
      if(!data.hostReport)later(data,link)
      if(hasReport)renderReport(content,data)
      else{
        const deck=el('details',null,'saved-links')
        deck.append(el('summary','Your questions · '+data.questions.length))
        content.append(deck)
        list(data.questions,deck)
      }
      if(!data.guestDone){
        const line=el('div',null,'wait-line')
        line.append(el('span','Reports update automatically'),button('Refresh',()=>load(link)))
        content.append(line)
      }
    }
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
    if(!data.guestDone&&!data.duoDone){
      const id=revision
      const poll=async()=>{
        if(!modal.open||id!==revision)return
        if(!document.hidden){
          try{
            const fresh=await openChallenge(link)
            if(id!==revision||!modal.open)return
            if(fresh.duoDone||fresh.guestDone||!!fresh.hostReport!==!!data.hostReport){dashboard(fresh,link);return}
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
      }else if(data.duoDone||data.guestDone){
        screen('Game complete')
        note('This invitation has been used. Ask for a new invitation to play again.')
        row(primary('Done',()=>{changeLink();modal.close()}))
      }else{
        screen('You’re invited')
        if(!data.hostDone){
          note(data.host+' asks first. You have 10 seconds per answer. Choose what to ask when you swap roles.')
          const starter=questions.find(q=>!data.questions.includes(q))||questions[0]
          const readQuestions=questionEditor(starter)
          liveControls(data,link,readQuestions)
        }else note(data.host+' chose to play separately. You can take your turn now.')
        later(data,link)
        note('Just for fun. Expressions can’t prove someone is lying. This invitation expires '+expiry(data.expires)+'.','duo-privacy')
        row(button('Decline',()=>{changeLink();modal.close()}))
      }
    }catch(e){
      if(id!==revision||!modal.open)return
      if(e.status===404)remember(link,null)
      unavailable(e,link)
    }
  }

  function start(data,role,link){
    clearRefresh()
    turn={data,role,link,rounds:[],step:'camera'}
    enterCamera()
  }
  function enterCamera(){
    turn.step='camera';modal.close();resetGame()
    if($('stage').getBoundingClientRect().top<0)window.scrollTo(0,0)
  }
  function discard(){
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
    if($('duo')?.open)return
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
      turn.report={rounds:turn.rounds,completedAt:Date.now()}
      turn.step='review'
      resetGame();review()
      return false
    }
  }
}

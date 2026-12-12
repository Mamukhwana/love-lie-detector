// Only live games show a shared report. Independent invitations keep their own
// private authorisation and report view.
const node = (tag, cls, text) => {
  const item = document.createElement(tag)
  item.className = cls
  if (text != null) item.textContent = text
  return item
}
function button(label, fn, cls='') {
  const control = node('button','dr-btn '+cls,label)
  control.type = 'button'
  control.onclick = () => fn()
  return control
}
const answering = round => round.asker === 'host' ? 'guest' : 'host'
const verdict = round => round.verdict === 'Truth!'
const percentage = ({truth, total}) => total ? Math.round(100*truth/total) : 0
const numbered = n => String(n).padStart(2,'0')

function totals(rounds,role) {
  const answers = rounds.filter(r => answering(r) === role)
  const truth = answers.filter(verdict).length
  return {total:answers.length,truth,bluff:answers.length-truth}
}

function player(name, scores, letter) {
  const column = node('section','dr-player')
  const line = node('h3','dr-who')
  line.append(node('span','dr-letter',letter),node('bdi','',name))
  const figure = node('strong','dr-score',percentage(scores)+'%')
  const track = node('div','dr-track')
  const bar = node('span','')
  bar.style.width = percentage(scores)+'%'
  track.append(bar)
  track.setAttribute('aria-hidden','true')
  const counts = node('div','dr-counts')
  counts.append(node('span','dr-truth',scores.truth+' Truth'),node('span','dr-bluff',scores.bluff+' Bluff'))
  column.append(line,figure,node('span','dr-meta','Truth score'),track,counts)
  return column
}

function question(round,i,names) {
  const card = node('article','dr-entry')
  const header = node('div','dr-summary')
  const middle = node('div','dr-middle')
  const from = node('div','dr-from')
  from.append(node('bdi','',names[round.asker]),' asked ',node('bdi','',names[answering(round)]))
  const title = node('h4','',round.question)
  title.dir = 'auto'
  middle.append(from,title)
  if(round.answer){
    const answer = node('p','dr-answer')
    answer.append(node('bdi','',names[answering(round)]),' answered “',node('bdi','',round.answer),'”')
    middle.append(answer)
  }
  header.append(node('span','dr-index',numbered(i+1)),middle,
    node('span','dr-verdict '+(verdict(round)?'dr-truth':'dr-bluff'),round.verdict))
  const readings = node('div','dr-readings')
  const metrics = node('div','dr-metrics')
  for(const [j,label] of ['Smile','Eye openness','Brow lift'].entries()){
    metrics.append(node('span','',label+' '+round.peaks[j]+'%'))
  }
  if(Number.isFinite(round.pitch)) metrics.append(node('span','','Pitch '+round.pitch+' Hz'))
  readings.append(metrics,node('p','',round.observation))
  const toggle = button('Show readings',()=>{
    const open = card.classList.toggle('dr-open')
    toggle.textContent = open?'Hide readings':'Show readings'
    toggle.setAttribute('aria-expanded',String(open))
  },'dr-toggle')
  toggle.setAttribute('aria-expanded','false')
  card.append(header,toggle,readings)
  return card
}

// Pass counts only. The exported PNG never receives names, link fragments,
// questions, individual results, readings or answers.
async function makeCard(scores) {
  await document.fonts?.ready
  const canvas = document.createElement('canvas')
  canvas.width=1080
  canvas.height=1350
  const c = canvas.getContext('2d')
  const mint='#70edda', pink='#ff78aa', white='#fff9fe', grey='#cfc6d6'
  function label(text,x,y,size,colour=white,weight=650,align='left'){
    c.fillStyle=colour
    c.font=weight+' '+size+'px DM, system-ui, sans-serif'
    c.textAlign=align
    c.fillText(text,x,y)
  }
  function rect(x,y,w,h,r,fill){
    c.fillStyle=fill
    c.beginPath()
    c.roundRect(x,y,w,h,r)
    c.fill()
  }
  const bg = c.createLinearGradient(0,0,960,1350)
  bg.addColorStop(0,'#4c1735')
  bg.addColorStop(.55,'#190f21')
  bg.addColorStop(1,'#103236')
  c.fillStyle=bg
  c.fillRect(0,0,1080,1350)
  c.lineWidth=8
  c.lineCap=c.lineJoin='round'
  c.strokeStyle=pink
  c.stroke(new Path2D('M76 99h33l10-22 14 46 12-38 9 14h26'))
  label('Love Lie Detector',204,114,46,white,750)
  label('Truth or',70,308,134,white,800)
  label('bluff?',70,442,134,pink,800)
  label('TWO PLAYERS',1000,422,26,grey,650,'right')
  for(const [i,s] of scores.entries()){
    const x = i ? 555 : 70
    const mid = x+227
    rect(x,530,455,515,42,'#ffffff15')
    label('PLAYER '+(i?'B':'A'),mid,618,34,grey,700,'center')
    label(percentage(s)+'%',mid,780,128,white,770,'center')
    label('Truth score',mid,846,38,grey,550,'center')
    rect(x+35,901,385,13,7,pink)
    if(s.truth)rect(x+35,901,385*s.truth/s.total,13,7,mint)
    label(s.truth+' Truth',x+35,987,39,mint)
    label(s.bluff+' Bluff',x+420,987,39,pink,650,'right')
  }
  label('Think you can keep a straight face?',70,1150,48,white,700)
  label('love-lie-detector.pages.dev',70,1222,37,mint)
  label('Just for fun. Expressions can’t prove someone is lying.',70,1290,31,grey,500)
  return new Promise((resolve,reject)=>canvas.toBlob(
    blob=>blob ? resolve(blob) : reject(Error('Image unavailable')), 'image/png'))
}

function exportButtons(root, scores) {
  const actions = node('div','dr-actions')
  const note = node('p','dr-meta','The scorecard shares totals only. The PDF includes questions, answers and readings.')
  const status = node('p','dr-status')
  status.setAttribute('role','status')
  let image, file
  const download = button('Save scorecard',()=>{
    const link = node('a','')
    link.download = 'love-lie-detector-scores.png'
    link.href = URL.createObjectURL(image)
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(()=>URL.revokeObjectURL(link.href),60000)
  })
  download.disabled = true
  const share = button('Share scorecard',async()=>{
    try{await navigator.share({files:[file],title:'Love Lie Detector'})}
    catch(e){if(e.name!=='AbortError')status.textContent='Couldn’t share here. Save the scorecard to send it yourself.'}
  })
  share.hidden=true
  actions.append(share,download,button('Print or save PDF',()=>{preparePrint(root);window.print()}))
  root.append(actions,note,status)
  // Prepare before the tap so Web Share retains the original user activation.
  makeCard(scores).then(blob=>{
    image=blob
    download.disabled=false
    if(navigator.share&&navigator.canShare&&window.File){
      file=new File([image],'love-lie-detector-scores.png',{type:'image/png'})
      try{share.hidden=!navigator.canShare({files:[file]})}catch{}
    }
  }).catch(()=>{
    download.hidden=true
    status.textContent='Scorecard image unavailable. You can still print or save a PDF.'
  })
}

export function renderDuoReport(container,{host,guest,rounds},{onAgain,onClose,onRetrySave}={}) {
  const names={host:host||'Player A',guest:guest||'Player B'}
  const scores=[totals(rounds,'host'),totals(rounds,'guest')]
  const root=node('section','duo-report')
  root.setAttribute('aria-label','Shared game results')
  const top=node('div','dr-top')
  const heading=node('div','')
  heading.append(node('p','dr-kicker','Love Lie Detector'),node('h2','','Your results'))
  const controls=node('div','dr-controls')
  if(onClose)controls.append(button('Home',onClose))
  if(onAgain)controls.append(button('Play again',onAgain,'dr-again'))
  top.append(heading,controls)
  const card=node('div','dr-board')
  const columns=node('div','dr-columns')
  columns.append(player(names.host,scores[0],'A'),player(names.guest,scores[1],'B'))
  const badge=node('div','dr-badge')
  const different=scores[0].bluff-scores[1].bluff
  if(different){
    badge.append('Most bluffs · ',node('bdi','',different>0?names.host:names.guest))
  }else{
    badge.textContent=scores[0].bluff?'You tied on bluffs':'Two straight faces · no bluffs'
  }
  card.append(columns,badge)
  root.append(top,card,node('p','dr-disclaimer','Your Truth score is the share of your answers the game called Truth. Just for fun. Expressions can’t prove someone is lying.'))
  if(onRetrySave){
    const retry=node('div','dr-retry')
    const note=node('p','','This report hasn’t been saved yet.')
    const save=button('Retry save',async()=>{
      save.disabled=true
      note.textContent='Saving…'
      try{
        if(await onRetrySave()===false)throw Error('Unavailable')
        note.textContent='Report saved.'
        save.remove()
      }catch{
        save.disabled=false
        note.textContent='Still unable to save. Keep this page open or save a PDF.'
      }
    })
    retry.setAttribute('role','status')
    retry.append(note,save)
    root.append(retry)
  }
  exportButtons(root, scores)
  const biggest=rounds.reduce((best,r)=>!best||r.peaks[0]>best.peaks[0]?r:best,null)
  if(biggest?.peaks[0]){
    const highlight=node('div','dr-highlight')
    const label=node('p','dr-kicker')
    label.append('Biggest smile · ',node('bdi','',names[answering(biggest)]),' · '+biggest.peaks[0]+'%')
    highlight.append(label,node('bdi','','“'+biggest.question+'”'))
    root.append(highlight)
  }
  const headingRow=node('h3','dr-heading','Question breakdown')
  headingRow.append(node('span','dr-meta',rounds.length+' answers'))
  root.append(headingRow)
  rounds.forEach((round,i)=>root.append(question(round,i,names)))
  container.replaceChildren(root)
  return root
}

// Browsers may print the document URL. Strip the capability fragment while
// printing and move a copy into normal flow to paginate long game reports.
let paper, savedURL
function preparePrint(root){
  if(!root||paper)return
  paper=root.cloneNode(true)
  paper.classList.add('dr-paper')
  document.body.append(paper)
  document.documentElement.classList.add('duo-printing')
  if(location.hash){
    savedURL=location.href
    history.replaceState(history.state,'',location.pathname)
  }
}
if(typeof window!=='undefined'){
  window.addEventListener('beforeprint',()=>{
    const active = document.querySelector('.duo-report:not(.dr-paper)')
    if(active?.getClientRects().length)preparePrint(active)
  })
  window.addEventListener('afterprint',()=>{
    if(!paper)return
    paper.remove()
    document.documentElement.classList.remove('duo-printing')
    if(savedURL&&!location.hash)history.replaceState(history.state,'',savedURL)
    paper=savedURL=null
  })
}

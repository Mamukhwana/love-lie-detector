const signals = ['Smile', 'Eye openness', 'Brow lift']
const stamp = new Intl.DateTimeFormat(undefined, {
  year:'numeric', month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'
})

function element(tag, className, text) {
  const node = document.createElement(tag)
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function playerName(player) {
  return element('bdi', 'pair-name ' + player.role, player.name)
}

function response(player, index, editable) {
  const {answer, verdict, peaks, observation, pitch} = player.report.rounds[index]
  const panel = element('div', 'pair-response')
  const header = element('div', 'pair-line')
  header.append(playerName(player), element('span', 'pair-label', verdict))
  const words = element('div', answer ? 'pair-answer' : 'pair-skipped', answer || 'No typed answer')
  words.dir = 'auto'
  if(editable){
    const field=element('input','answer-input')
    field.type='text';field.maxLength=180;field.value=answer
    field.placeholder='Your answer (optional)'
    field.setAttribute('aria-label','Answer to question '+(index+1))
    const save=()=>{player.report.rounds[index].answer=field.value.trim()}
    field.oninput=save
    const quick=element('div','quick')
    for(const value of ['Yes','No','Maybe']){
      const chip=element('button','chip',value)
      chip.type='button'
      chip.onclick=()=>{field.value=value;save()}
      quick.append(chip)
    }
    words.className='answer-entry'
    words.replaceChildren(field,quick)
  }
  const details = element('div', 'pair-readings')
  details.append(element('div', 'pair-caption', 'Peak expressions'))
  signals.forEach((name, i) => {
    const row = element('div', 'pair-measure')
    const bar = element('span', 'pair-bar')
    bar.setAttribute('aria-hidden', 'true')
    bar.style.setProperty('--value', peaks[i] + '%')
    row.append(element('span', '', name), bar, element('b', '', peaks[i] + '%'))
    details.append(row)
  })
  const voice = Number.isFinite(pitch) ? 'Median pitch ' + pitch + ' Hz' : 'Pitch unavailable'
  details.append(element('div', 'pair-voice', voice), element('div', 'pair-note', observation))
  panel.append(header, words, details)
  return panel
}

function questionCard(question, index, players, editable) {
  const card = element('section', 'pair-card')
  const title = element('h3', 'pair-question')
  title.append(element('span', 'pair-index', 'Q' + (index + 1)), element('bdi', '', question))
  const columns = element('div', 'pair-columns')
  for (const player of players) columns.append(response(player, index, editable))
  const toggle = element('button', 'pair-toggle', 'Show readings')
  toggle.type = 'button'
  toggle.setAttribute('aria-label', 'Show readings for question ' + (index + 1))
  toggle.setAttribute('aria-expanded', 'false')
  toggle.addEventListener('click', () => {
    const expanded = card.classList.toggle('pair-expanded')
    toggle.setAttribute('aria-expanded', String(expanded))
    toggle.textContent = expanded ? 'Hide readings' : 'Show readings'
    toggle.setAttribute('aria-label', toggle.textContent + ' for question ' + (index + 1))
  })
  card.append(title, columns, toggle)
  return card
}

export function renderReport(container, {host, guest, questions, hostReport, guestReport}, {printable=true,editable=false}={}) {
  const players = [
    {role:'pair-host', name:host || 'Host', report:hostReport},
    {role:'pair-guest', name:guest || 'Guest', report:guestReport}
  ].filter(player => player.report)
  const root = element('section', 'pair-report')
  root.setAttribute('aria-label', 'Love Lie Detector report')
  container.append(root)
  if (!players.length) {
    root.append(element('div', 'pair-note', 'No results shared yet.'))
    return root
  }
  const intro = element('div', 'pair-line')
  intro.append(element('div', 'pair-count', questions.length + (questions.length === 1 ? ' question' : ' questions')))
  if (printable) {
    const print = element('button', 'pair-print', 'Print or save PDF')
    print.type = 'button'
    print.addEventListener('click', () => {
      preparePrint(root)
      window.print()
    })
    intro.append(print)
  }
  const dates = element('div', 'pair-columns pair-dates')
  for (const player of players) {
    const date = new Date(player.report.completedAt)
    const time = element('time', '', stamp.format(date))
    time.dateTime = date.toISOString()
    const entry = element('div', '')
    entry.append(playerName(player), time)
    dates.append(entry)
  }
  root.append(intro, dates, element('div', 'pair-note',
    'Just for fun. Expressions and voice pitch can’t tell you whether someone is lying.'))
  questions.forEach((question, index) => root.append(questionCard(question, index, players, editable)))
  return root
}

// Print in normal page flow so the modal's scroll area cannot clip longer reports.
// Remove the secret fragment from the URL that browsers may put in a page footer.
let printCopy, originalURL
function preparePrint(report) {
  if (!report || printCopy) return
  printCopy = report.cloneNode(true)
  printCopy.classList.add('pair-paper')
  for(const entry of printCopy.querySelectorAll('.answer-entry')){
    entry.textContent=entry.querySelector('input').value||'No typed answer'
  }
  printCopy.prepend(element('h1', '', 'Love Lie Detector · Game report'))
  document.body.append(printCopy)
  document.documentElement.classList.add('pair-printing')
  if (/^#(invite|report)=/.test(location.hash)) {
    originalURL = location.href
    history.replaceState(history.state, '', location.pathname)
  }
}
window.addEventListener('beforeprint', () => preparePrint(document.querySelector('#modal[open] .pair-report')))
window.addEventListener('afterprint', () => {
  document.documentElement.classList.remove('pair-printing')
  printCopy?.remove()
  printCopy = null
  if (originalURL && !location.hash) history.replaceState(history.state, '', originalURL)
  originalURL = null
})

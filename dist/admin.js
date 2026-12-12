const $ = id => document.getElementById(id)
const integer = new Intl.NumberFormat('en-ZA')
const percent = new Intl.NumberFormat('en-ZA',{style:'percent',maximumFractionDigits:1})
const shortDate = new Intl.DateTimeFormat('en-ZA',{day:'numeric',month:'short',timeZone:'UTC'})
const fullDate = new Intl.DateTimeFormat('en-ZA',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'})
const clock = new Intl.DateTimeFormat('en-ZA',{hour:'2-digit',minute:'2-digit',timeZone:'Africa/Johannesburg'})
const modeNames = {solo:'Solo',host:'Host',guest:'Guest',together:'One device'}
const pageSize = 8
let days = 7, kind = 'all', page = 0, questions = [], request

function el(tag, text, className) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function count(value, label) {
  return integer.format(value) + ' ' + label + (value === 1 ? '' : 's')
}

function choose(group, key, value) {
  for (const button of $(group).querySelectorAll('button')) {
    button.setAttribute('aria-pressed',String(button.dataset[key] === String(value)))
  }
}

function drawTrend(series) {
  const chart = $('chart')
  chart.replaceChildren()
  $('day-readout').textContent = ''
  const peak = Math.max(0,...series.flatMap(d => [d.visitors,d.finishes]))
  if (!peak) {
    chart.append(el('p','No visitors or completed rounds for this period.','placeholder'))
    return
  }
  const ticks = Math.min(4, peak)
  const max = ticks * Math.ceil(peak / ticks)
  const axis = el('div',undefined,'axis')
  const plot = el('div',undefined,'plot')
  for (let tick=ticks; tick>=0; tick--) {
    axis.append(el('span',integer.format(tick * max / ticks)))
    const line = el('div',undefined,'gridline')
    line.style.bottom = (tick * 100 / ticks) + '%'
    plot.append(line)
  }
  const caption = el('div',undefined,'dates')
  const marks = series.length > 1 ? [0,Math.floor(series.length/2),series.length-1] : [0]
  for (const index of marks) caption.append(el('span',shortDate.format(new Date(series[index].date))))
  chart.append(axis,plot,caption)
  const bars = []
  let previous
  function select(bar) {
    if (previous === bar) return
    if (previous) {
      previous.tabIndex = -1
      previous.setAttribute('aria-pressed','false')
    }
    bar.setAttribute('aria-pressed','true')
    bar.tabIndex = 0
    $('day-readout').textContent = bar.getAttribute('aria-label')
    previous = bar
  }
  series.forEach((day, index) => {
    const bar = el('button',undefined,'bars')
    bar.setAttribute('aria-label',[shortDate.format(new Date(day.date)),count(day.visitors,'visitor'),
      integer.format(day.finishes)+' completed'].join(' · '))
    bar.tabIndex = -1
    bar.setAttribute('aria-pressed','false')
    for (const metric of ['visitors','finishes']) {
      const stem = el('span',undefined,metric)
      if (day[metric]) stem.style.height = 'max(2px,' + (day[metric] * 100 / max) + '%)'
      bar.append(stem)
    }
    bar.onclick = bar.onfocus = () => select(bar)
    bar.onpointerenter = () => { if (!plot.contains(document.activeElement)) select(bar) }
    bar.onkeydown = event => {
      const target = {ArrowRight:index+1,ArrowLeft:index-1,Home:0,End:series.length-1}[event.key]
      if (target === undefined) return
      event.preventDefault()
      bars[Math.min(Math.max(0,target),series.length-1)].focus()
    }
    bars.push(bar)
    plot.append(bar)
  })
  select(bars.at(-1))
}

function drawMix({custom,preset,sharedCustom}) {
  const total = custom + preset
  const split = el('div',undefined,'split')
  for (const [value,colour] of [[custom,'pink'],[preset,'lilac']]) {
    const chunk = el('div',undefined,colour)
    chunk.style.width = (total ? value * 100 / total : 0) + '%'
    split.append(chunk)
  }
  $('totals').replaceChildren(split)
  for (const [label,value,colour] of [['Custom',custom,'pink'],['Preset',preset,'lilac']]) {
    const item = el('div',undefined,'mix-row')
    item.append(el('span',label,colour),el('b',integer.format(value)),
      el('span',total ? percent.format(value/total) : '—','fine'))
    $('totals').append(item)
  }
  const known = custom && Number.isSafeInteger(sharedCustom)
  $('share').textContent = known ? 'Wording shared for ' + percent.format(sharedCustom / custom) : 'Custom wording'
  $('share-info').textContent = known
    ? 'Players chose to share the text of ' + integer.format(sharedCustom) + ' of ' + integer.format(custom) + ' custom questions.'
    : custom ? 'Only wording shared by choice appears below.' : 'No custom questions in this period.'
}

function summaryTable(container, headings, rows) {
  const table = document.createElement('table')
  const header = table.createTHead().insertRow()
  for (const label of headings) {
    const th = el('th',label)
    th.scope = 'col'
    header.append(th)
  }
  const body = table.createTBody()
  for (const [label,a,b] of rows) {
    const name = el('th',label)
    name.scope = 'row'
    body.insertRow().append(name,el('td',integer.format(a)),el('td',integer.format(b)))
  }
  $(container).replaceChildren(table)
}

function drawQuestions() {
  const search = $('search').value.trim().toLocaleLowerCase()
  const found = questions.filter(q => (kind === 'all' || q.kind === kind) && q.text.toLocaleLowerCase().includes(search))
  const from = page * pageSize
  const to = Math.min(found.length,from+pageSize)
  $('ranking').replaceChildren()
  $('paging').hidden = found.length === 0
  if (!found.length) {
    $('ranking').append(el('p',questions.length ? 'No questions match these filters.' : 'No shared or preset wording for this period.','placeholder'))
    return
  }
  const list = document.createElement('ol')
  list.start = from+1
  for (const q of found.slice(from,to)) {
    const row = el('li')
    const text = el('bdi',q.text)
    const custom = q.kind === 'custom'
    const tag = el('span',custom?'Custom':'Preset',custom?'tag pink':'tag lilac')
    const line = el('div',undefined,'question')
    line.append(text,tag,el('b',count(q.count,'use')))
    row.append(line)
    list.append(row)
  }
  $('ranking').append(list)
  $('results').textContent = (from + 1) + '–' + to + ' of ' + found.length
  $('prev').disabled = page === 0
  $('next').disabled = to === found.length
}

function render(data) {
  const {daily,custom,preset,starts,finishes} = data
  const first = new Date(daily[0].date), last = new Date(daily.at(-1).date)
  const range = data.days === 1 ? fullDate.format(last) :
    fullDate.formatRange?.(first,last) || fullDate.format(first)+' – '+fullDate.format(last)
  $('period').textContent = range + ' · Johannesburg time'
  for (const id of ['visitors','starts','finishes','invitations']) $(id).textContent = integer.format(data[id])
  $('visits').textContent = count(data.visits,'visit')
  $('questions').textContent = count(custom+preset,'question')+' asked'
  $('completion').textContent = starts ? percent.format(finishes/starts)+' of starts' : 'No starts in this period'
  $('live').textContent = count(data.live,'live session')
  $('empty').hidden = Boolean(data.visitors || data.visits || starts || finishes || data.invitations || data.live || custom || preset)
  drawTrend(daily)
  drawMix(data)
  questions = data.questions
  page = 0
  drawQuestions()
  summaryTable('provinces',['Province','Visitors','Questions'],data.provinces.slice()
    .sort((a,b) => b.visitors-a.visitors || b.questions-a.questions)
    .map(p => [p.name,p.visitors,p.questions]))
  summaryTable('modes',['Mode','Starts','Completed'],data.modes.map(m => [modeNames[m.mode] || m.mode,m.starts,m.finishes]))
  $('status').textContent = 'Updated ' + clock.format(new Date()) + ' SAST'
}

function clearReport() {
  $('dashboard').hidden = $('logout').hidden = true
  $('search').value = ''
  questions = []
  kind = 'all'
  days = 7
  choose('kinds','kind',kind)
  for (const id of ['ranking','chart','day-readout','totals','share','share-info','provinces','modes','period','status',
    'results','visitors','visits','starts','questions','finishes','completion','invitations','live']) $(id).replaceChildren()
}

function gate(title,note,digest='') {
  clearReport()
  $('loading').hidden = true
  $('gate-title').textContent = title
  $('gate-note').textContent = note
  $('device').hidden = !digest
  $('digest').value = digest
  $('copy-result').textContent = ''
  $('gate').hidden = false
  $('gate-title').focus({preventScroll:true})
}

async function api(op) {
  request?.abort()
  const controller = request = new AbortController()
  const timeout = setTimeout(()=>controller.abort(),18000)
  const report = op === 'report'
  $('gate').hidden = true
  $('error').hidden = true
  $('progress').textContent = report ? 'Loading analytics…' : op === 'device' ? 'Checking access…' : 'Signing out…'
  $('loading').hidden = !$('dashboard').hidden
  $('dashboard').setAttribute('aria-busy','true')
  $('status').textContent = $('progress').textContent
  $('refresh').disabled = true
  let approved = false
  try {
    const response = await fetch('/api/usage',{
      method:'POST',mode:'same-origin',credentials:'same-origin',referrerPolicy:'origin',cache:'no-store',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(report?{op,days}:{op}),signal:controller.signal
    })
    if (controller !== request) return
    if (response.status === 403 && op !== 'device') {
      gate('Access required','Check this browser’s access to request a new device code.')
      return
    }
    if (!response.ok) throw Error()
    const data = await response.json()
    if (controller !== request) return
    if (report) {
      if (data.days !== days || data.daily.length !== days) throw Error()
      render(data)
      $('dashboard').hidden = $('logout').hidden = false
      $('loading').hidden = true
      choose('ranges','days',days)
    } else if (op === 'device') {
      if (data.approved === true) approved = true
      else if (/^[0-9a-f]{64}$/.test(data.digest)) {
        gate('Device approval needed','Only the site owner can approve this browser in Cloudflare D1. Copy the device code, then check access here after approval.',data.digest)
      } else throw Error()
    } else {
      gate('Signed out','Access has been removed from this browser.')
    }
  } catch {
    if (controller !== request) return
    if (report && !$('dashboard').hidden) {
      days = Number($('ranges').querySelector('[aria-pressed="true"]').dataset.days)
      $('error-text').textContent = 'Refresh failed. Showing the last successful report.'
      $('error').hidden = false
      $('status').textContent = ''
    } else if (op === 'logout') {
      gate('Sign-out not confirmed','The report is hidden. Check access and sign out again when the connection returns.')
    } else {
      gate('Couldn’t load analytics','Check your connection and make sure cookies are allowed for this site.')
    }
  } finally {
    clearTimeout(timeout)
    if (controller === request) {
      $('dashboard').setAttribute('aria-busy','false')
      $('refresh').disabled = false
      request = null
    }
  }
  if (approved) api('report')
}

$('copy').onclick = async () => {
  const digest = $('digest')
  try {
    await navigator.clipboard.writeText(digest.value)
    $('copy-result').textContent = 'Device code copied.'
  } catch {
    digest.focus()
    digest.select()
    $('copy-result').textContent = 'Use Copy on the selected device code.'
  }
}
$('check').onclick = () => api('device')
$('logout').onclick = () => {
  if (!window.confirm('Sign out and remove access for this browser? The site owner will need to approve it again in Cloudflare D1.')) return
  clearReport()
  api('logout')
}
$('refresh').onclick = $('retry').onclick = () => api('report')
for (const toggle of $('ranges').querySelectorAll('button')) {
  toggle.onclick = () => { days = Number(toggle.dataset.days); api('report') }
}
for (const toggle of $('kinds').querySelectorAll('button')) {
  toggle.onclick = () => {
    kind = toggle.dataset.kind
    choose('kinds','kind',kind)
    page = 0
    drawQuestions()
  }
}
$('search').oninput = () => { page = 0; drawQuestions() }
$('prev').onclick = () => { page--; drawQuestions() }
$('next').onclick = () => { page++; drawQuestions() }
window.addEventListener('pagehide',() => { request?.abort(); request = null; clearReport() })
window.addEventListener('pageshow',event => { if (event.persisted) api('device') })
api('device')

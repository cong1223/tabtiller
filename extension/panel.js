const $ = selector => document.querySelector(selector)
const link = $('#link')
// Only remember a return tab when this panel itself selected the task tab.
const previousTabs = new Map()
let revision = 0, online = false, filter = 'all', trackedIds = []
const filters = document.querySelectorAll('nav button')
const main = $('main')

function selectFilter(value) {
  filter = value
  for (const button of filters)
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter))
  main.scrollTop = 0
}
for (const button of filters) button.onclick = ()=>{
  selectFilter(button.dataset.filter)
  refresh()
}
const settings = $('#settings')
settings.onclick = ()=>{
  const preferences = $('#preferences')
  preferences.hidden = !preferences.hidden
  settings.setAttribute('aria-expanded', String(!preferences.hidden))
}

function feedback(message = '', success = false) {
  const output = $('output')
  output.classList.toggle('success',success)
  output.textContent = message
}

function actionButton(action, label) {
  const button = document.createElement('button')
  button.className = action
  if (action === 'giveBack') button.classList.add('primary')
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  const use = document.createElementNS(svg.namespaceURI,'use')
  use.setAttribute('href','#'+(action === 'endTask' ? 'cancel' : action)+'Icon')
  svg.setAttribute('aria-hidden','true')
  svg.append(use)
  button.append(svg,label)
  return button
}

async function send(msg) {
  let timer
  try {
    let reply = chrome.runtime.sendMessage(msg)
    if (msg.action === 'status' || msg.action === 'connect') {
      reply = Promise.race([reply, new Promise(resolve=>{
        timer = setTimeout(()=>resolve({error:'Connection check timed out.'}), 3000)
      })])
    }
    return await reply || {error:'No reply from TabTiller.'}
  } catch (e) {
    return {error:e.message || 'Could not reach TabTiller.'}
  } finally {
    clearTimeout(timer)
  }
}
link.onclick = async () => {
  link.disabled = true
  const result = await send({action:'connect', enabled:!online})
  link.disabled = false
  feedback(result.error)
  await refresh()
}
async function changeControl(action, tab, ids) {
  const id = tab.id
  const current = await chrome.tabs.get(id)
  if (current.groupId !== tab.groupId || current.windowId !== tab.windowId)
    throw Error('The task tab moved. Check the group.')
  if (action === 'giveBack' && current.active) {
    const previousId = previousTabs.get(id)
    const previous = previousId && await chrome.tabs.get(previousId).catch(()=>null)
    if (!previous || previous.windowId !== tab.windowId || ids.includes(previous.id)) {
      previousTabs.delete(id)
      throw Error('Switch to another tab in this window first.')
    }
    if ((await chrome.tabs.get(id)).active) await chrome.tabs.update(previous.id,{active:true})
  }
  const [front] = action === 'takeOver' ? await chrome.tabs.query({windowId:tab.windowId,active:true}) : []
  const result = await send({action,url:id})
  if (result.error) throw Error(result.error)
  if (action === 'takeOver') {
    // Don't undo a user's tab change while waiting for the debugger to detach.
    if (!front || !(await chrome.tabs.get(front.id).catch(()=>null))?.active) return
    const task = await chrome.tabs.get(id)
    if (task.groupId !== tab.groupId || task.windowId !== tab.windowId || task.active) return
    if (!ids.includes(front.id)) previousTabs.set(id,front.id)
    await chrome.tabs.update(id,{active:true})
  } else {
    previousTabs.delete(id)
  }
}

async function refresh() {
  const current = ++revision
  const status = await send({action:'status'})
  if (current !== revision) return
  const valid = !status.error && typeof status.online === 'boolean' &&
    Array.isArray(status.ids) && Array.isArray(status.running) &&
    (status.takenOver === undefined || Array.isArray(status.takenOver))
  online = valid && status.online
  link.textContent = online ? 'Pause' : 'Connect'
  link.classList.toggle('pause',online)
  $('#connection').classList.toggle('online',online)
  $('#connection').textContent = valid ? (online ? 'Connected' : 'Disconnected') : status.error || 'Status unavailable.'
  if (!valid) {
    main.replaceChildren()
    for (const button of filters) button.querySelector('span').textContent = '–'
    return
  }
  const {ids, running, takenOver = []} = status
  trackedIds = ids
  for (const id of previousTabs.keys()) if (!takenOver.includes(id)) previousTabs.delete(id)
  const counts = {all:ids.length,running:running.length,manual:takenOver.length,
    idle:ids.length-running.length-takenOver.length}
  for (const button of filters) button.querySelector('span').textContent = counts[button.dataset.filter]
  const rows = []
  const tabs = await Promise.all(ids.map(id=>chrome.tabs.get(id).catch(()=>null)))
  if (current !== revision) return
  for (const tab of tabs) {
    if (!tab) continue
    const id = tab.id
    const state = takenOver.includes(id) ? 'manual' : running.includes(id) ? 'running' : 'idle'
    if (filter !== 'all' && filter !== state) continue
    const row = document.createElement('article')
    row.className = state
    const text = document.createElement('section')
    const title = document.createElement('h2')
    title.textContent = title.title = tab.title || 'Task tab'
    const meta = document.createElement('section')
    meta.className = 'meta'
    const badge = document.createElement('span')
    badge.className = 'state'
    badge.textContent = {manual:'You’re in control',running:'Running',idle:'Idle'}[state]
    const number = document.createElement('code')
    number.textContent = id
    number.title = 'Tab ID'
    meta.append(badge,number)
    text.append(title,meta)
    const manual = state === 'manual'
    if (manual) {
      const hint = document.createElement('small')
      hint.textContent = !online ? 'Connect to give control back.' : !tab.active
        ? 'Ready to resume in the background.'
        : previousTabs.has(id) ? 'Giving control back returns you to your previous tab.'
        : 'Switch to another tab in this window first.'
      text.append(hint)
    }
    const controls = document.createElement('section')
    controls.className = 'actions'
    row.append(text,controls)
    const actions = manual ? {giveBack:'Give control back',endTask:'End task'}
      : state === 'running' ? {takeOver:'Take over',finish:'Finish',cancel:'Cancel'} : {start:'Start'}
    for (const [action,label] of Object.entries(actions)) {
      const b = actionButton(action,label)
      if (action === 'start') b.disabled = tab.active || !online
      if (action === 'giveBack') b.disabled = !online || (tab.active && !previousTabs.has(id))
      b.onclick = async ()=>{
        b.disabled = true
        try {
          if (manual || action === 'takeOver') {
            await changeControl(action,tab,ids)
            feedback()
            if (filter !== 'all') selectFilter({takeOver:'manual',giveBack:'running',endTask:'idle'}[action])
          } else {
            const result = await send({action,url:id})
            feedback(result.error)
          }
        } catch (e) {
          feedback(e.message)
        }
        await refresh()
      }
      controls.append(b)
    }
    rows.push(row)
  }
  if (!rows.length) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    empty.textContent = {all:'Open a URL to add a background tab.',running:'No running tasks.',
      idle:'No idle tabs.',manual:'No tabs under your control.'}[filter]
    rows.push(empty)
  }
  main.replaceChildren(...rows)
}
$('form').onsubmit = async e => {
  e.preventDefault()
  const response = await send({action:'open',url:$('form input').value})
  if (!response.error) {
    selectFilter('all')
    $('form').reset()
  }
  feedback(response.error || 'Opened in the purple TabTiller group.', !response.error)
  await refresh()
}
refresh()

const alerts = $('#alerts')
chrome.storage.local.get('alerts').then(async settings => {
  alerts.checked = Boolean(settings.alerts && await chrome.permissions.contains({permissions:['notifications']}))
})
alerts.onchange = async () => {
  if (alerts.checked) alerts.checked = await chrome.permissions.request({permissions:['notifications']})
  await chrome.storage.local.set({alerts:alerts.checked})
}

const overlay = $('#overlay')
chrome.storage.local.get('overlay').then(settings=>{overlay.checked = settings.overlay !== false})
overlay.onchange = ()=>chrome.storage.local.set({overlay:overlay.checked})
chrome.storage.onChanged.addListener(refresh)
chrome.tabs.onRemoved.addListener(refresh)
chrome.tabs.onActivated.addListener(refresh)
chrome.tabs.onUpdated.addListener((id,change)=>{
  if ('groupId' in change || (trackedIds.includes(id) && ('title' in change || change.status==='complete'))) refresh()
})

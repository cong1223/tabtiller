const $ = selector => document.querySelector(selector)
const link = $('#link')
let revision = 0, online = false, filter = 'all', trackedIds = []
const filters = document.querySelectorAll('nav button')
const main = $('main')
const input = $('form input')
const openButton = $('form button')
const output = $('#urlFeedback')
const hideTooltip = bindTooltips($('#tooltip'))
let locale, languageRevision = 0
const t = key=>locale?.text(key) || chrome.i18n.getMessage(key)
const localError = message=>locale?.error(message) ?? message

const picker = createPicker($('#language'),language=>{
  chrome.storage.local.set({language}).catch(error=>feedback(error.message))
})

async function updateLanguage() {
  const current = ++languageRevision
  const next = await loadLanguage()
  if (current !== languageRevision) return
  locale = next
  document.documentElement.lang = locale.code
  picker.render({auto:t('automatic'),...languages},locale.choice)
  for (const el of document.querySelectorAll('[data-text]')) el.textContent = t(el.dataset.text)
  for (const [attr,target] of [['title','data-hint'],['label','aria-label'],['placeholder','placeholder']]) {
    for (const el of document.querySelectorAll('[data-'+attr+']'))
      el.setAttribute(target,t(el.dataset[attr]))
  }
  if (!revision) {
    $('#connection').textContent = t('checking')
    link.textContent = t('connect')
  }
  feedback(output.dataset.message,output.dataset.kind)
  await refresh()
}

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
const preferences = $('#preferences')
settings.onclick = ()=>{
  picker.close()
  preferences.hidden = !preferences.hidden
  settings.setAttribute('aria-expanded', String(!preferences.hidden))
}
preferences.onkeydown = event=>{
  if (event.key !== 'Escape') return
  settings.click()
  settings.focus()
}

function feedback(message = '', kind = '') {
  if (kind === 'invalidUrl') input.setAttribute('aria-invalid','true')
  else input.removeAttribute('aria-invalid')
  output.classList.toggle('success',kind === 'opened')
  output.dataset.message = message
  output.dataset.kind = kind
  output.textContent = kind ? t(kind) : localError(message)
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
async function changeControl(action, tab) {
  const id = tab.id
  const current = await chrome.tabs.get(id)
  if (current.groupId !== tab.groupId || current.windowId !== tab.windowId)
    throw Error('The task tab moved. Check the group.')
  const [front] = action === 'takeOver' ? await chrome.tabs.query({windowId:tab.windowId,active:true}) : []
  const result = await send({action,url:id})
  if (result.error) throw Error(result.error)
  if (action === 'takeOver') {
    // Don't undo a user's tab change while waiting for the debugger to detach.
    if (!front || !(await chrome.tabs.get(front.id).catch(()=>null))?.active) return
    const task = await chrome.tabs.get(id)
    if (task.groupId !== tab.groupId || task.windowId !== tab.windowId || task.active) return
    await chrome.tabs.update(id,{active:true})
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
  link.textContent = t(online ? 'pause' : 'connect')
  link.classList.toggle('pause',online)
  $('#connection').classList.toggle('online',online)
  $('#connection').textContent = valid ? t(online ? 'online' : 'offline') : localError(status.error) || t('unavailable')
  if (!valid) {
    hideTooltip()
    main.replaceChildren()
    for (const button of filters) button.querySelector('span').textContent = '–'
    return
  }
  const {ids, running, takenOver = []} = status
  trackedIds = ids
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
    const manual = state === 'manual'
    const row = document.createElement('article')
    row.className = state
    const text = document.createElement('section')
    const title = document.createElement('h2')
    title.textContent = title.dataset.hint = tab.title || t('task')
    const meta = document.createElement('section')
    meta.className = 'meta'
    const badge = document.createElement('span')
    badge.className = 'state'
    badge.textContent = t(manual ? 'control' : state)
    const number = document.createElement('code')
    number.textContent = id
    number.dataset.hint = t('tabId')
    meta.append(badge,number)
    text.append(title,meta)
    if (manual) {
      const hint = document.createElement('small')
      hint.textContent = t(!online ? 'connectFirst' : tab.active ? 'returnTab' : 'ready')
      text.append(hint)
    }
    const controls = document.createElement('section')
    controls.className = 'actions'
    row.append(text,controls)
    const actions = manual ? ['giveBack','endTask']
      : state === 'running' ? ['takeOver','finish','cancel'] : ['start']
    for (const action of actions) {
      const b = actionButton(action,t(action))
      if (action === 'start') b.disabled = tab.active || !online
      if (action === 'giveBack') b.disabled = !online
      b.onclick = async ()=>{
        b.disabled = true
        try {
          if (manual || action === 'takeOver') {
            await changeControl(action,tab)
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
    empty.textContent = t({all:'emptyAll',running:'emptyRunning',idle:'emptyIdle',manual:'emptyManual'}[filter])
    rows.push(empty)
  }
  hideTooltip()
  main.replaceChildren(...rows)
}
input.oninput = ()=>feedback()
$('form').onsubmit = async e => {
  e.preventDefault()
  if (openButton.disabled) return
  const url = input.value.trim()
  let target
  try { target = new URL(url) } catch { /* Show the same localized error for malformed URLs. */ }
  if (!target || !['http:','https:'].includes(target.protocol) || target.username || target.password) {
    feedback('','invalidUrl')
    input.focus()
    return
  }
  openButton.disabled = true
  const response = await send({action:'open',url})
  openButton.disabled = false
  if (!response.error) {
    selectFilter('all')
    if (input.value.trim() === url) $('form').reset()
  }
  feedback(response.error,response.error ? '' : 'opened')
  await refresh()
}
updateLanguage()

bindSwitch($('#overlay'),true)
bindSwitch($('#alerts'),false,{permissions:['notifications']})
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area === 'local' && changes.language) updateLanguage()
  else if (area === 'session') {
    // Follow explicit page actions without losing other tabs still held.
    const held = changes.takenOver
    if (filter !== 'all' && held?.newValue?.some(id=>!held.oldValue?.includes(id)))
      selectFilter('manual')
    else if (filter === 'manual' && held?.newValue?.length===0 &&
             held.oldValue?.some(id=>changes.running?.newValue?.includes(id)))
      selectFilter('running')
    refresh()
  }
})
chrome.tabs.onRemoved.addListener(refresh)
chrome.tabs.onActivated.addListener(refresh)
chrome.tabs.onUpdated.addListener((id,change)=>{
  if ('groupId' in change || (trackedIds.includes(id) && ('title' in change || change.status==='complete'))) refresh()
})

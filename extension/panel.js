const $ = selector => document.querySelector(selector)
const link = $('#link')
let revision = 0, online = false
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
  $('output').textContent = result.error || ''
  await refresh()
}
async function refresh() {
  const current = ++revision
  const status = await send({action:'status'})
  if (current !== revision) return
  const valid = !status.error && typeof status.online === 'boolean' &&
    Array.isArray(status.ids) && Array.isArray(status.running)
  online = valid && status.online
  link.textContent = online ? 'Pause' : 'Connect'
  $('div').textContent = valid ? (online ? 'Connected' : 'Disconnected') : status.error || 'Status unavailable.'
  if (!valid) {
    $('main').replaceChildren()
    $('span').textContent = ''
    return
  }
  const {ids, running} = status
  const rows = []
  for (const id of ids) {
    const tab = await chrome.tabs.get(id).catch(()=>null)
    if (current !== revision) return
    if (!tab) continue
    const row = document.createElement('article')
    const text = document.createElement('section')
    text.textContent = tab.title || 'Task tab'
    const sub = document.createElement('small')
    const busy = running.includes(id)
    sub.textContent = (busy ? 'Running' : 'Idle') + ' · ' + id
    text.append(sub)
    row.append(text)
    for (const action of busy ? ['finish','cancel'] : ['start']) {
      const b = document.createElement('button')
      b.textContent = action[0].toUpperCase()+action.slice(1)
      b.disabled = !busy && (tab.active || !online)
      b.onclick = async ()=>{
        b.disabled = true
        const result = await send({action,url:id})
        $('output').textContent = result.error || ''
        await refresh()
      }
      row.append(b)
    }
    if (busy) {
      const take = document.createElement('button')
      take.textContent = 'Take over'
      take.onclick = async ()=>{
        take.disabled = true
        const result = await send({action:'cancel',url:id})
        if (result.error) {
          take.disabled = false
          $('output').textContent = result.error
          return
        }
        // Only a direct user gesture in the side panel may select a tab.
        const current = await chrome.tabs.get(id).catch(()=>null)
        if (current && current.groupId===tab.groupId && current.windowId===tab.windowId)
          await chrome.tabs.update(id,{active:true})
      }
      row.append(take)
    }
    rows.push(row)
  }
  $('main').replaceChildren(...rows)
  $('span').textContent = ids.length + (ids.length === 1 ? ' tab' : ' tabs')
}
$('form').onsubmit = async e => {
  e.preventDefault()
  const response = await send({action:'open',url:$('input').value})
  $('output').textContent = response.error || 'Opened in the purple TabTiller group.'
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
  if ('groupId' in change || change.status==='complete') refresh()
})

importScripts('tasks.js')
const pageActions = ['click','fill','frames','controls','check','upload']
const name = 'local.chrome_group.bridge'
let port, online = false, queue = Promise.resolve()

function connect() {
  if (port) return
  const channel = chrome.runtime.connectNative(name)
  port = channel
  channel.onDisconnect.addListener(() => {
    console.debug(chrome.runtime.lastError?.message)
    if (port === channel) {
      online = false
      port = undefined
      queue = queue.then(stopAll).catch(console.warn)
    }
  })
  channel.onMessage.addListener(msg => {
    if (msg.ready) { online = true; return }
    if (!['open', 'status', 'start', 'finish', 'cancel', ...pageActions].includes(msg.action)) return
    run(msg).then(result => {
      if (port === channel) channel.postMessage(result)
    })
  })
}

async function owned() {
  const {ids = [], groups = {}} = await chrome.storage.session.get(['ids', 'groups'])
  const tabs = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)))
  return tabs.filter(t => t && t.groupId !== -1 && groups[t.windowId] === t.groupId)
}

async function handle({action, url, enabled, selector, value, document, host}) {
  if (action === 'connect') {
    await chrome.storage.local.set({paused: !enabled})
    if (enabled) connect()
    else {
      await stopAll()
      port?.disconnect()
      port = undefined
      online = false
    }
  }
  const tabs = await owned()
  const {running = []} = await chrome.storage.session.get('running')
  const pending = new Set(running.filter(id => tabs.some(t => t.id === id)))
  if (['start','finish','cancel',...pageActions].includes(action)) {
    let task = tabs.find(t => t.id === Number(url))
    if (!task) throw Error('This tab is outside the current TabTiller group.')
    if (pageActions.includes(action)) {
      if (!pending.has(task.id)) throw Error('Start a task first.')
      return operate(task,action,selector,value ?? '',document,host)
    }
    if (action === 'start') {
      if ((await chrome.storage.local.get('paused')).paused) throw Error('Connection paused.')
      const groupId = task.groupId
      for (let n=0;n<30 && (!task.url || task.status==='loading');n++) {
        await new Promise(resolve=>setTimeout(resolve,100))
        task = await chrome.tabs.get(task.id)
        if (task.active || task.groupId !== groupId) throw Error('Tab moved or activated.')
      }
      if (task.status==='loading' || !task.url) throw Error('Page still loading. Try Start again.')
      await attachTask(task)
      pending.add(task.id)
    }
    else if (!pending.delete(task.id)) throw Error('This tab has no running task.')
    if (action !== 'start') await release(task.id)
    const count = tabs.filter(t => t.groupId === task.groupId && pending.has(t.id)).length
    try {
    await chrome.tabGroups.update(task.groupId, count
      ? {title:'▶ TabTiller · ' + count, color:'purple'}
      : {title:action==='finish'?'✅ TabTiller':'TabTiller', color:'purple'})
    await chrome.storage.session.set({running:[...pending]})
    } catch (e) {
      await release(task.id)
      throw e
    }
    const done = !count && action==='finish'
    const overlay = done && (await chrome.storage.local.get('overlay')).overlay !== false && await toast(task.windowId)
    let notified = false
    if (done && (await chrome.storage.local.get('alerts')).alerts && chrome.notifications) {
      try {
        await chrome.notifications.create('done-' + task.groupId, {
          type:'basic', iconUrl:chrome.runtime.getURL('icon.png'),
          title:'TabTiller finished', message:'Your task is ready in the TabTiller group.', silent:true
        })
        notified = true
      } catch { /* Completion still counts when system notifications are unavailable. */ }
    }
    return {tabId:task.id, groupId:task.groupId, remaining:count, notified, overlay}
  }
  if (action !== 'open') return {online, ids: tabs.map(t => t.id), running:[...pending], version:chrome.runtime.getManifest().version}
  const target = new URL(url)
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password)
    throw Error('Enter an HTTP or HTTPS URL without credentials.')
  const win = await chrome.windows.getLastFocused({windowTypes:['normal']})
  if (win.incognito) throw Error('Use a regular Chrome window.')
  const {groups = {}} = await chrome.storage.session.get('groups')
  const groupId = groups[win.id]
  const existing = tabs.some(t => t.windowId === win.id && t.groupId === groupId)
  const tab = await chrome.tabs.create({active:false, windowId:win.id, url:target.href})
  try {
    const id = await chrome.tabs.group({tabIds:[tab.id], ...(existing ? {groupId} : {})})
    if (!existing || !tabs.some(t => t.groupId === id && pending.has(t.id))) {
      await chrome.tabGroups.update(id, {title:'TabTiller', color:'purple'})
      groups[win.id] = id
    }
    await chrome.storage.session.set({groups, ids:[...tabs.map(t => t.id), tab.id]})
    return {tabId:tab.id, groupId:id}
  } catch {
    throw Error('Tab opened but grouping failed. Check the tab bar before retrying.')
  }
}

function run(msg) {
  queue = queue.then(() => handle(msg)).catch(e => ({error:e.message}))
  return queue
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL('panel.html')) return
  if (pageActions.includes(msg.action)) return
  run(msg).then(reply)
  return true
})
async function start() {
  if (!(await chrome.storage.local.get('paused')).paused) connect()
}
chrome.runtime.onStartup.addListener(start)
chrome.runtime.onInstalled.addListener(start)

async function reconcile() {
  const {running = [], groups = {}} = await chrome.storage.session.get(['running','groups'])
  if (!running.length) return
  const tabs = await owned()
  const remaining = tabs.filter(t => running.includes(t.id))
  for (const id of attached) if (!remaining.some(t=>t.id===id)) await release(id)
  if (remaining.length === running.length) return
  await chrome.storage.session.set({running:remaining.map(t => t.id)})
  for (const id of Object.values(groups)) {
    const group = await chrome.tabGroups.get(id).catch(()=>null)
    if (!group?.title.startsWith('▶ TabTiller · ')) continue
    const count = remaining.filter(t => t.groupId === id).length
    await chrome.tabGroups.update(id, count
      ? {title:'▶ TabTiller · ' + count, color:'purple'}
      : {title:'TabTiller', color:'purple'})
  }
}
function onMembershipChange() {
  queue = queue.then(reconcile).catch(e=>console.debug(e.message))
}
chrome.tabs.onRemoved.addListener(onMembershipChange)
chrome.tabs.onUpdated.addListener((id, change) => {
  if ('groupId' in change) onMembershipChange()
})

async function stopAll() {
  for (const id of [...attached]) {
    await release(id)
    await handle({action:'cancel',url:id}).catch(()=>{})
  }
  await reconcile()
}
chrome.debugger.onDetach.addListener(({tabId}) => {
  if (attached.delete(tabId)) run({action:'cancel',url:tabId})
})
chrome.tabs.onActivated.addListener(({tabId})=>{
  if (!attached.has(tabId)) return
  // Invalidate in-flight checks immediately, before the queue drains.
  release(tabId)
  run({action:'cancel',url:tabId})
})
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
chrome.runtime.onInstalled.addListener(()=>{
  chrome.contextMenus.removeAll().then(()=>chrome.contextMenus.create({
    id:'background',title:'Open in TabTiller group',contexts:['link'],targetUrlPatterns:['http://*/*','https://*/*']
  }))
})
chrome.contextMenus.onClicked.addListener(info=>{
  if (info.menuItemId==='background') run({action:'open',url:info.linkUrl})
})

async function showActivity() {
  const {running=[]} = await chrome.storage.session.get('running')
  await chrome.action.setBadgeBackgroundColor({color:'#6041ad'})
  await chrome.action.setBadgeText({text:running.length ? String(running.length) : ''})
  await chrome.action.setTitle({title:running.length
    ? 'TabTiller working · '+running.length+' · Open panel to take over'
    : 'TabTiller'})
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area==='session' && changes.running) showActivity()
})

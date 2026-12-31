importScripts('tasks.js')
const pageActions = ['click','fill','frames','controls','check','upload']
const name = 'local.chrome_group.bridge'
let port, online = false, queue = Promise.resolve()

const retryDelays = [500, 1000, 2000, 4000]
let retryTimer, generation = 0, activeAction

function setOnline(value) {
  online = value
  // Wake open panels even when there are no running tabs to update.
  chrome.storage.session.set({online}).catch(console.warn)
}

function disconnect() {
  const channel = port
  port = undefined
  setOnline(false)
  channel?.disconnect()
  activeAction?.controller.abort()
  queue = queue.then(stopAll).catch(console.warn)
}

function retry(attempt) {
  if (attempt < 0 || attempt >= retryDelays.length) return
  retryTimer = setTimeout(()=>start(attempt + 1).catch(console.warn), retryDelays[attempt])
}

function connect(attempt = -1) {
  if (port) return
  let channel
  try {
    channel = chrome.runtime.connectNative(name)
  } catch (e) {
    retry(attempt)
    throw e
  }
  port = channel
  const lost = () => {
    if (port !== channel) return
    // Only retry a previously working bridge, never replay the task.
    const next = online ? 0 : attempt
    disconnect()
    retry(next)
  }
  const handshake = setTimeout(lost, 5000)
  channel.onDisconnect.addListener(() => {
    console.debug(chrome.runtime.lastError?.message)
    clearTimeout(handshake)
    lost()
  })
  channel.onMessage.addListener(msg => {
    if (port !== channel) return
    if (msg.ready) {
      clearTimeout(handshake)
      setOnline(true)
      return
    }
    if (!online || !['open', 'status', 'start', 'finish', 'cancel', ...pageActions].includes(msg.action)) return
    run(msg, channel).then(result => {
      if (port === channel) channel.postMessage(result)
    }).catch(lost)
  })
}

async function setConnection(enabled) {
  const current = ++generation
  clearTimeout(retryTimer)
  if (!enabled) disconnect()
  await chrome.storage.local.set({paused: !enabled})
  if (enabled && current === generation) connect()
  return {online}
}

async function owned() {
  const {ids = [], groups = {}} = await chrome.storage.session.get(['ids', 'groups'])
  const tabs = await Promise.all(ids.map(id => chrome.tabs.get(id).catch(() => null)))
  return tabs.filter(t => t && t.groupId !== -1 && groups[t.windowId] === t.groupId)
}

async function handle({action, url, selector, value, document, host}, channel) {
  const tabs = await owned()
  const {running = [], takenOver = []} = await chrome.storage.session.get(['running','takenOver'])
  const tracked = id => tabs.some(t => t.id === id)
  const pending = new Set(running.filter(tracked))
  const manual = new Set(takenOver.filter(tracked))
  if (channel && channel !== port) throw Error('Connection lost.')
  if (['start','finish','cancel','takeOver','giveBack','endTask',...pageActions].includes(action)) {
    let task = tabs.find(t => t.id === Number(url))
    if (!task) throw Error('This tab is outside the current TabTiller group.')
    if (manual.has(task.id)) {
      if (action === 'endTask') {
        manual.delete(task.id)
        await chrome.storage.session.set({takenOver:[...manual]})
        return {tabId:task.id}
      }
      if (action !== 'giveBack') throw Error('Task taken over. Wait for Give control back in the side panel.')
    } else if (action === 'giveBack' || action === 'endTask') {
      throw Error('This task is not under manual control.')
    }
    if (pageActions.includes(action)) {
      if (!pending.has(task.id)) throw Error('Start a task first.')
      // A hung renderer must not hold stopAll or the next connection's queue.
      const controller = new AbortController()
      activeAction = {tabId:task.id, controller}
      try {
        const stopped = new Promise((_, reject)=>{
          controller.signal.onabort = ()=>reject(Error('Task stopped. Check the page before retrying.'))
        })
        return await Promise.race([operate(task,action,selector,value ?? '',document,host,controller.signal), stopped])
      } finally {
        activeAction = undefined
      }
    }
    if (action === 'start' || action === 'giveBack') {
      if ((await chrome.storage.local.get('paused')).paused) throw Error('Connection paused.')
      const groupId = task.groupId
      for (let n=0;n<30 && (!task.url || task.status==='loading');n++) {
        await new Promise(resolve=>setTimeout(resolve,100))
        task = await chrome.tabs.get(task.id)
        if (task.active || task.groupId !== groupId) throw Error('Tab moved or activated.')
      }
      if (task.status==='loading' || !task.url) throw Error('Page still loading. Try Start again.')
      if (!online || (channel && port !== channel)) throw Error('Connection lost.')
      await attachTask(task)
      if (channel !== port) {
        await release(task.id)
        throw Error('Connection lost.')
      }
      manual.delete(task.id)
      pending.add(task.id)
    } else {
      if (!pending.delete(task.id)) throw Error('This tab has no running task.')
      await release(task.id)
      if (action === 'takeOver') manual.add(task.id)
    }
    const count = tabs.filter(t => t.groupId === task.groupId && pending.has(t.id)).length
    const state = {running:[...pending],takenOver:[...manual]}
    const updateTitle = ()=>chrome.tabGroups.update(task.groupId, count
      ? {title:'▶ TabTiller · ' + count, color:'purple'}
      : {title:action==='finish'?'✅ TabTiller':'TabTiller', color:'purple'})
    try {
      if (action === 'takeOver') {
        // Dragging a tab can temporarily prevent Chrome from updating a group.
        await chrome.storage.session.set(state)
        await updateTitle().catch(e=>console.debug(e.message))
      } else {
        await updateTitle()
        await chrome.storage.session.set(state)
      }
    } catch (e) {
      await release(task.id)
      throw e
    }
    const done = !count && action==='finish'
    const overlay = done && (await chrome.storage.local.get('overlay')).overlay !== false && await toast(task.windowId)
    let notified = false
    if (done && (await chrome.storage.local.get('alerts')).alerts && chrome.notifications) {
      try {
        await withTimeout(chrome.notifications.create('done-' + task.groupId, {
          type:'basic', iconUrl:chrome.runtime.getURL('icon.png'),
          title:'TabTiller finished', message:'Your task is ready in the TabTiller group.', silent:true
        }), 2000)
        notified = true
      } catch { /* Completion still counts when system notifications are unavailable. */ }
    }
    return {tabId:task.id, groupId:task.groupId, remaining:count, notified, overlay}
  }
  if (action !== 'open') return {online, ids: tabs.map(t => t.id), running:[...pending], takenOver:[...manual], version:chrome.runtime.getManifest().version}
  const target = new URL(url)
  if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password)
    throw Error('Enter an HTTP or HTTPS URL without credentials.')
  const win = await chrome.windows.getLastFocused({windowTypes:['normal']})
  if (win.incognito) throw Error('Use a regular Chrome window.')
  const {groups = {}} = await chrome.storage.session.get('groups')
  const groupId = groups[win.id]
  const existing = tabs.some(t => t.windowId === win.id && t.groupId === groupId)
  if (channel && port !== channel) throw Error('Connection lost.')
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

function run(msg, channel) {
  // Connection controls and status must stay usable during a slow page operation.
  if (msg.action === 'connect') return setConnection(msg.enabled).catch(e => ({error:e.message}))
  if (msg.action === 'status') return handle(msg).catch(e => ({error:e.message}))
  // Panel requests cannot survive a disconnect and resume on a new bridge.
  if (msg.action === 'giveBack' || msg.action === 'start') {
    if (!online) return Promise.resolve({error:'Connect before starting a task.'})
    channel = port
  }
  if (['cancel','takeOver'].includes(msg.action) && activeAction?.tabId === Number(msg.url))
    activeAction.controller.abort()
  queue = queue.then(() => handle(msg, channel)).catch(e => ({error:e.message}))
  return queue
}
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (sender.url !== chrome.runtime.getURL('panel.html')) return
  if (pageActions.includes(msg.action)) return
  run(msg).then(reply)
  return true
})
async function start(attempt = -1) {
  const current = generation
  const {paused} = await chrome.storage.local.get('paused')
  if (!paused && current === generation) connect(attempt)
}
chrome.runtime.onStartup.addListener(()=>start())
chrome.runtime.onInstalled.addListener(()=>start())

async function reconcile(changedId, groupId) {
  const {ids = [], running = [], takenOver = [], groups = {}} =
    await chrome.storage.session.get(['ids','running','takenOver','groups'])
  if (!ids.length && !running.length && !takenOver.length) return
  // Respect the departure event even if the tab was dragged back before the queue drained.
  const tabs = (await owned()).filter(t=>t.id !== changedId || t.groupId === groupId)
  const tracked = tabs.map(t=>t.id)
  const manual = takenOver.filter(id=>tracked.includes(id))
  const remaining = tabs.filter(t => running.includes(t.id))
  for (const id of attached) if (!remaining.some(t=>t.id===id)) await release(id)
  if (tracked.length === ids.length && manual.length === takenOver.length && remaining.length === running.length) return
  // Drop ownership together with the manual hold. Rejoining cannot grant access.
  await chrome.storage.session.set({ids:tracked,takenOver:manual,running:remaining.map(t=>t.id)})
  if (remaining.length === running.length) return
  for (const id of Object.values(groups)) {
    const group = await chrome.tabGroups.get(id).catch(()=>null)
    if (!group?.title.startsWith('▶ TabTiller · ')) continue
    const count = remaining.filter(t => t.groupId === id).length
    await chrome.tabGroups.update(id, count
      ? {title:'▶ TabTiller · ' + count, color:'purple'}
      : {title:'TabTiller', color:'purple'})
  }
}
function onMembershipChange(id, groupId) {
  queue = queue.then(()=>reconcile(id,groupId)).catch(e=>console.debug(e.message))
}
chrome.tabs.onRemoved.addListener(id=>onMembershipChange(id))
chrome.tabs.onUpdated.addListener((id, change) => {
  if ('groupId' in change) onMembershipChange(id, change.groupId)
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
  run({action:'takeOver',url:tabId})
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

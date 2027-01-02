importScripts('i18n.js','tasks.js','overlay.js')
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

function activity(groupId,tabs,{running,takenOver}) {
  const group = tabs.filter(t=>t.groupId === groupId)
  return {count:group.filter(t=>running.includes(t.id)).length,
    held:group.filter(t=>takenOver.includes(t.id)).length}
}

async function updateGroup(groupId,{count,held},done=false) {
  if (held) {
    const {text} = await loadLanguage()
    const title = '⏸ ' + text('pendingReturn') + ' ' + held + ' · TabTiller' + (count ? ' ▶ '+count : '')
    return chrome.tabGroups.update(groupId,{title,color:'orange'})
  }
  const title = count ? '▶ TabTiller · '+count : done ? '✅ TabTiller' : 'TabTiller'
  return chrome.tabGroups.update(groupId,{title,color:'purple'})
}

// Chrome also timestamps never-selected background tabs. Remember which
// ordinary tab was actually selected while this window had a live task.
const returnTabs = new Map()
async function rememberFront({windowId,groupId}) {
  const [front] = await chrome.tabs.query({windowId,active:true})
  const previous = returnTabs.get(windowId)
  const id = front?.groupId !== groupId ? front?.id : previous?.id
  returnTabs.set(windowId,{groupId,id})
}

// Resolve the destination only on an explicit handback. A remembered tab
// may have been closed, moved to another window or become a task.
async function backgroundForReturn(task,tabs,channel,sourceDocument) {
  const {id,windowId,groupId} = task
  if (sourceDocument) {
    const frame = await chrome.webNavigation.getFrame({tabId:id,frameId:0})
    if (frame?.documentId !== sourceDocument || !task.active) throw Error('Tab moved or activated.')
  }
  if (!task.active) return task
  if (task.status !== 'complete' || task.incognito || !/^https?:/.test(task.url))
    throw Error('Page still loading. Try Start again.')
  const sameWindow = await chrome.tabs.query({windowId})
  const current = sameWindow.find(t=>t.id === id)
  if (!online || channel !== port) throw Error('Connection lost.')
  if (!current?.active || current.groupId !== groupId || current.url !== task.url)
    throw Error('Tab moved or activated.')
  const candidates = sameWindow.filter(t=>
    t.id !== id && t.groupId !== groupId && !t.incognito && !tabs.some(task=>task.id === t.id))
  const previous = candidates.find(t=>t.id === returnTabs.get(windowId)?.id) ||
    candidates.sort((a,b)=>b.lastAccessed-a.lastAccessed)[0]
  if (previous) await chrome.tabs.update(previous.id,{active:true})
  else await chrome.tabs.create({windowId,active:true})
  const background = await chrome.tabs.get(id)
  if (background.active || background.groupId !== groupId || background.windowId !== windowId || background.url !== task.url)
    throw Error('Tab moved or activated.')
  return background
}

async function handle({action, url, selector, value, document, host, sourceDocument}, channel) {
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
      if (action !== 'giveBack' && action !== 'endTask')
        throw Error('Task taken over. Wait for Give control back in the side panel.')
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
    if (action === 'endTask') {
      manual.delete(task.id)
    } else if (action === 'start' || action === 'giveBack') {
      if ((await chrome.storage.local.get('paused')).paused) throw Error('Connection paused.')
      if (action === 'giveBack') task = await backgroundForReturn(task,tabs,channel,sourceDocument)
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
      if (action === 'takeOver' && sourceDocument) {
        const frame = await chrome.webNavigation.getFrame({tabId:task.id,frameId:0})
        if (frame?.documentId !== sourceDocument) throw Error('Tab moved or activated.')
      }
      await release(task.id)
      if (action === 'takeOver') manual.add(task.id)
    }
    const state = {running:[...pending],takenOver:[...manual]}
    const group = activity(task.groupId,tabs,state)
    if (!group.count && !group.held) returnTabs.delete(task.windowId)
    const done = !group.count && !group.held && action==='finish'
    try {
      if (action === 'takeOver' || action === 'endTask') {
        // Dragging a tab can temporarily prevent Chrome from updating a group.
        await chrome.storage.session.set(state)
        await updateGroup(task.groupId,group).catch(e=>console.debug(e.message))
      } else {
        if (action === 'start' || action === 'giveBack') await rememberFront(task)
        await updateGroup(task.groupId,group,done)
        if ((action === 'start' || action === 'giveBack') && (!online || channel !== port)) {
          // A lost bridge must not consume a manual hold during a handback.
          await release(task.id)
          await updateGroup(task.groupId,activity(task.groupId,tabs,{running,takenOver})).catch(console.debug)
          throw Error('Connection lost.')
        }
        await chrome.storage.session.set(state)
      }
    } catch (e) {
      await release(task.id)
      if (action === 'start' && !tabs.some(t=>t.groupId === task.groupId &&
        (running.includes(t.id) || takenOver.includes(t.id)))) returnTabs.delete(task.windowId)
      throw e
    }
    const locale = done && await loadLanguage()
    // A late running frame must not cover the completion notice or block the page.
    const overlay = done && (await chrome.storage.local.get('overlay')).overlay !== false &&
      await enqueueBar(task.id,()=>toast(task.windowId,locale.text))
    let notified = false
    if (done && (await chrome.storage.local.get('alerts')).alerts && chrome.notifications) {
      try {
        await withTimeout(chrome.notifications.create('done-' + task.groupId, {
          type:'basic', iconUrl:chrome.runtime.getURL('icon.png'),
          title:locale.text('finished'), message:locale.text('notification'), silent:true
        }), 2000)
        notified = true
      } catch { /* Completion still counts when system notifications are unavailable. */ }
    }
    return {tabId:task.id, groupId:task.groupId, remaining:group.count, notified, overlay}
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
    if (!existing || !tabs.some(t => t.groupId === id && (pending.has(t.id) || manual.has(t.id)))) {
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
  // Page controls always address the sender's own top-level document.
  if ((msg.action === 'returnHere' || msg.action === 'takeOverHere') &&
      sender.id === chrome.runtime.id && sender.tab?.active &&
      sender.frameId === 0 && sender.documentId && /^https?:/.test(sender.url)) {
    const action = msg.action === 'takeOverHere' ? 'takeOver' : 'giveBack'
    run({action,url:sender.tab.id,sourceDocument:sender.documentId})
      .then(result=>reply({ok:!result.error}))
    return true
  }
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
  const state = {ids:tracked,takenOver:manual,running:remaining.map(t=>t.id)}
  await chrome.storage.session.set(state)
  for (const [win,{groupId}] of returnTabs) {
    const {count,held} = activity(groupId,tabs,state)
    if (!count && !held) returnTabs.delete(win)
  }
  for (const id of Object.values(groups)) {
    const group = await chrome.tabGroups.get(id).catch(()=>null)
    if (!group?.title || !(group.title.startsWith('▶ TabTiller · ') || /^⏸ .* · TabTiller/.test(group.title))) continue
    await updateGroup(id,activity(id,tabs,state)).catch(e=>console.debug(e.message))
  }
}
function onMembershipChange(id, groupId) {
  queue = queue.then(()=>reconcile(id,groupId)).catch(e=>console.debug(e.message))
}
chrome.tabs.onRemoved.addListener(id=>onMembershipChange(id))
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if ('groupId' in change) onMembershipChange(id, change.groupId)
  if (change.status==='complete' && tab.active && tab.groupId !== -1) refreshTaskBar(id)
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
// Serialize toolbar changes per tab, separately from the command queue. An
// activation or a navigation must never interrupt an in-flight page action.
const toolbars = new Map()
function enqueueBar(id,render) {
  const previous = toolbars.get(id) || Promise.resolve()
  const current = previous.then(render).catch(console.debug).finally(()=>{
    if (toolbars.get(id) === current) toolbars.delete(id)
  })
  toolbars.set(id,current)
  return current
}
function refreshTaskBar(id,previouslyTracked=false) {
  return enqueueBar(id,async()=>{
    const {running=[],takenOver=[],groups={}} = await chrome.storage.session.get(['running','takenOver','groups'])
    const manual = takenOver.includes(id)
    const live = manual || (running.includes(id) && attached.has(id))
    if (!live && !previouslyTracked) return
    const tab = live && await chrome.tabs.get(id).catch(()=>null)
    if (!tab?.active || tab.groupId !== groups[tab.windowId] ||
        (await chrome.storage.local.get('overlay')).overlay === false) {
      await withTimeout(chrome.tabs.sendMessage(id,{action:'dismissTaskBar'},{frameId:0}),2000).catch(()=>{})
      return
    }
    const {text} = await loadLanguage()
    await toast(tab.windowId,text,id,manual)
  })
}
chrome.tabs.onActivated.addListener(({tabId,windowId})=>{
  const previous = returnTabs.get(windowId)
  chrome.tabs.get(tabId).then(tab=>{
    if (tab.windowId !== windowId || !tab.active) return
    if (previous && tab.groupId !== previous.groupId) previous.id=tabId
    if (tab.groupId !== -1) refreshTaskBar(tabId)
  }).catch(()=>{})
})
chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true})
async function installMenu() {
  const {text} = await loadLanguage()
  await chrome.contextMenus.removeAll()
  chrome.contextMenus.create({
    id:'background',title:text('menu'),contexts:['link'],targetUrlPatterns:['http://*/*','https://*/*']
  })
}
chrome.runtime.onInstalled.addListener(installMenu)
async function updateMenu() {
  const {text} = await loadLanguage()
  await chrome.contextMenus.update('background',{title:text('menu')}).catch(installMenu)
}
chrome.runtime.onStartup.addListener(updateMenu)
chrome.contextMenus.onClicked.addListener(info=>{
  if (info.menuItemId==='background') run({action:'open',url:info.linkUrl})
})

async function showActivity() {
  const {text} = await loadLanguage()
  const {running=[],takenOver=[]} = await chrome.storage.session.get(['running','takenOver'])
  const held = takenOver.length
  await chrome.action.setBadgeBackgroundColor({color:held ? '#b65c00' : '#6041ad'})
  await chrome.action.setBadgeText({text:held ? '!' : running.length ? String(running.length) : ''})
  await chrome.action.setTitle({title:held
    ? 'TabTiller · '+text('pendingReturn')+' '+held+'\n'+text('panelHint')
    : running.length
    ? text('working').replace('{count}',running.length)
    : 'TabTiller'})
}
async function translateGroups() {
  const {running=[],takenOver=[]} = await chrome.storage.session.get(['running','takenOver'])
  if (!takenOver.length) return
  const tabs = await owned()
  const groups = new Set(tabs.filter(t=>takenOver.includes(t.id)).map(t=>t.groupId))
  for (const id of groups) await updateGroup(id,activity(id,tabs,{running,takenOver}))
}
chrome.storage.onChanged.addListener((changes,area)=>{
  if (area==='local' && (changes.overlay || changes.language)) {
    chrome.storage.session.get(['running','takenOver']).then(({running=[],takenOver=[]})=>{
      for (const id of [...running,...takenOver]) refreshTaskBar(id)
    })
  }
  if (area==='local' && changes.language) {
    updateMenu()
    showActivity()
    queue = queue.then(translateGroups).catch(e=>console.debug(e.message))
  } else if (area==='session' && (changes.running || changes.takenOver)) {
    showActivity()
    const changed = new Set()
    for (const key of ['running','takenOver']) {
      const {oldValue=[],newValue=[]} = changes[key] || {}
      for (const id of oldValue) if (!newValue.includes(id)) changed.add(id)
      for (const id of newValue) if (!oldValue.includes(id)) changed.add(id)
    }
    for (const id of changed) refreshTaskBar(id,true)
  }
})

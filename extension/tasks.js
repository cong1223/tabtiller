const attached = new Set()

// Keep renderer-dependent setup and optional completion UI off the bridge deadline.
async function withTimeout(operation, ms) {
  let timer
  try {
    return await Promise.race([operation, new Promise((_, reject)=>{
      timer = setTimeout(()=>reject(Error('Browser operation timed out.')), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function release(tabId) {
  if (!attached.delete(tabId)) return
  await chrome.debugger.detach({tabId}).catch(()=>{})
}
async function attachTask(tab) {
  if (tab.active || !/^https?:/.test(tab.url) || tab.incognito)
    throw Error('Use a background HTTP(S) task tab.')
  if (attached.has(tab.id)) return
  await chrome.debugger.attach({tabId:tab.id},'1.3')
  attached.add(tab.id)
  try {
    await withTimeout(chrome.debugger.sendCommand({tabId:tab.id},'Page.enable'), 5000)
    await ensureTask(tab,{starting:true})
  } catch (e) {
    await release(tab.id)
    throw e
  }
}

// Startup and handback require a background target. Once running, selecting
// that same tab to watch does not change its eligibility for page commands.
async function ensureTask(tab,{starting=false}={}) {
  const current = await chrome.tabs.get(tab.id)
  if (!attached.has(tab.id) || (starting && current.active) || current.incognito ||
      current.status !== 'complete' || current.groupId !== tab.groupId ||
      current.windowId !== tab.windowId || current.url !== tab.url)
    throw Error('Task changed, loading or taken over. Check before continuing.')
}

async function attachMedia(tab,frame,selector,file,host,signal) {
  const origin = 'https://' + host
  if (frame.frameId !== 0 || new URL(tab.url).origin !== origin || !file)
    throw Error('Upload requires a matching top-level HTTPS document.')
  const command = (method,params={})=>chrome.debugger.sendCommand({tabId:tab.id},method,params)
  const {root} = await command('DOM.getDocument',{depth:0})
  const {nodeIds} = await command('DOM.querySelectorAll',{nodeId:root.nodeId,selector})
  if (nodeIds.length !== 1) throw Error('Select one file input.')
  const nodeId = nodeIds[0]
  const {node} = await command('DOM.describeNode',{nodeId})
  const attrs = new Map()
  for (let i=0;i<node.attributes?.length;i+=2) attrs.set(node.attributes[i],node.attributes[i+1])
  if (node.nodeName !== 'INPUT' || attrs.get('type')?.toLowerCase() !== 'file' || attrs.has('disabled'))
    throw Error('Select an enabled file input.')
  const latest = await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0})
  if (latest?.documentId !== frame.documentId || latest.url !== tab.url)
    throw Error('Page changed before upload.')
  await ensureTask(tab)
  signal.throwIfAborted()
  await command('DOM.setFileInputFiles',{nodeId,files:[file]})
  return {attached:true}
}

async function operate(tab,action,selector,value,documentId,host,signal) {
  await ensureTask(tab)
  const frames = (await chrome.webNavigation.getAllFrames({tabId:tab.id}) || [])
    .filter(f=>f.documentId && f.documentLifecycle==='active' && /^https?:/.test(f.url))
  const top = frames.find(f=>f.frameId===0)
  if (!top || top.url!==tab.url) throw Error('Page changed. Inspect frames again.')
  if (action==='frames') return {frames:frames.slice(0,100).map(f=>({
    document:f.documentId,top:f.frameId===0,origin:new URL(f.url).origin
  }))}
  const frame = documentId == null ? top : frames.find(f=>f.documentId===documentId)
  if (!frame) throw Error('Document no longer available.')
  if (action==='upload') {
    if (!documentId) throw Error('Specify a document.')
    signal.throwIfAborted()
    return attachMedia(tab,frame,selector,value,host,signal)
  }
  await ensureTask(tab)
  signal.throwIfAborted()
  const [reply] = await chrome.scripting.executeScript({
    target:{tabId:tab.id,documentIds:[frame.documentId]},args:[action,selector,value],
    func:(action,selector,value)=>{
      const visible = el=>el.getClientRects().length && getComputedStyle(el).visibility==='visible'
      const norm = s=>(s||'').replace(/\s+/g,' ').trim()
      const allowed = 'button,a[href],input[type=button],input[type=checkbox],input[type=radio],[role=button],[role=tab],[role=option],[role=switch],[role=radio],[role=checkbox]'
      if (action==='controls') {
        const nodes = document.querySelectorAll(selector || allowed+',input,textarea,select,[contenteditable=true]')
        const controls = []
        for (const el of nodes) {
          if (!el.matches(allowed+',input,textarea,select,[contenteditable=true]') || !visible(el) ||
              el.matches('input[type=password],input[type=hidden]')) continue
          const label = el.getAttribute('aria-label') || (el.matches(allowed) && !el.isContentEditable ? el.innerText : '')
          const path = []
          for(let n=el;n && n!==document.documentElement;n=n.parentElement) {
            path.unshift(n.localName+':nth-child('+(Array.prototype.indexOf.call(n.parentElement.children,n)+1)+')')
          }
          controls.push({selector:'html>'+path.join('>'),type:el.getAttribute('role')||el.type||el.localName,
            label:norm(label).slice(0,80),checked:el.getAttribute('aria-checked')??el.checked,
            selected:el.getAttribute('aria-selected'),disabled:el.matches(':disabled,[aria-disabled=true]')})
          if (controls.length===60) break
        }
        return {controls}
      }
      const matches = document.querySelectorAll(selector)
      if (matches.length !== 1) return {error:'Select exactly one element.'}
      const el = matches[0]
      if (!visible(el) || el.matches('input[type=password]')) return {error:'Element unavailable.'}
      if (action==='check') return {matches:norm(el.innerText).includes(norm(value)) && !!norm(value)}
      if (el.matches(':disabled,[aria-disabled=true]')) return {error:'Element disabled.'}
      if (action==='click') {
        if (!el.matches(allowed)) return {error:'Select a supported control.'}
        if (el.matches('input[type=file]') || el.closest('label')?.control?.type==='file')
          return {error:'Use upload instead of a file picker.'}
        const link=el.closest('a[href]')
        const target=link?.target || el.formTarget || el.form?.target || document.querySelector('base')?.target
        if ((target && target.toLowerCase()!=='_self') || (link && (!/^https?:/.test(link.protocol)||link.hasAttribute('download'))))
          return {error:'This action may open a new tab or dialog.'}
        el.click()
      } else if (el.isContentEditable && el.hasAttribute('contenteditable') && !el.children.length) {
        el.textContent=value
        el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:value}))
      } else {
        if (el.readOnly || !el.matches('textarea,select,input[type=text],input[type=search],input:not([type])'))
          return {error:'Select an editable text field or dropdown.'}
        if (el.matches('select') && !Array.from(el.options).some(o=>o.value===value))
          return {error:'Unknown option.'}
        const setter=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set
        setter.call(el,value)
        el.dispatchEvent(new Event('input',{bubbles:true}))
        el.dispatchEvent(new Event('change',{bubbles:true}))
      }
      return {ok:true}
    }
  })
  return reply?.result || {error:'Page changed. Check before retrying.'}
}

async function toast(windowId,text,taskId,manual) {
  const [front] = await chrome.tabs.query({active:true,windowId})
  if (!front || !/^https?:/.test(front.url) || front.incognito) return false
  if (taskId !== undefined && front.id !== taskId) return false
  const control = taskId === undefined ? null : {
    action:manual ? 'returnHere' : 'takeOverHere',
    label:text(manual ? 'giveBack' : 'takeOver'),
    hint:text(manual ? 'returnTab' : 'takeOverHint'),
    failed:text(manual ? 'returnFailed' : 'takeOverFailed')
  }
  try {
    await withTimeout(chrome.scripting.executeScript({
      target:{tabId:front.id},
      args:[text(control ? (manual ? 'control' : 'running') : 'finished'),text('dismiss'),control],
      func:(message,dismiss,control)=>{
        if (document.hidden) return
        globalThis.closeTabTillerToast?.()
        const host = document.createElement('div')
        host.setAttribute('role','status')
        host.style.cssText='all:initial;position:fixed;inset:14px auto auto 50%;width:max-content;max-width:calc(100vw - 24px);transform:translateX(-50%);z-index:2147483647;pointer-events:none'
        const root = host.attachShadow({mode:'closed'})
        root.innerHTML = `<style>
        div{display:flex;align-items:center;gap:10px;padding:7px 8px 7px 9px;border-radius:24px;background:#142522;color:#fff;box-shadow:0 2px 5px #081d1926,0 8px 24px #081d1933;font:600 13px/1.35 system-ui;overflow-wrap:anywhere}
        div:has(.action){pointer-events:auto}
        b{flex:none;display:grid;place-items:center;width:26px;height:26px;border-radius:50%;color:#86f3c5;background:#245045;font:700 14px monospace}
        button{flex:none;pointer-events:auto;cursor:pointer;font:20px/1 system-ui;border:0;background:none;color:#c2cfc9;border-radius:20px;padding:0;width:26px;height:26px}
        button:hover{background:#fff2;color:white}
        button:focus-visible{outline:2px solid white;outline-offset:2px}
        .action{flex:0 1 auto;min-width:0;height:auto;min-height:30px;width:auto;background:#89edc3;color:#0e352a;padding:5px 13px;font:600 13px/1.3 system-ui}
        .action:hover{color:#0e352a;background:#adf8d8}
        .action:disabled{opacity:.7;cursor:wait}
        @media(max-width:400px){div{gap:7px}b{display:none}.action{padding-inline:10px}}
        @media print{div{display:none}}
        </style><div><b aria-hidden="true">✓</b><span></span><button>×</button></div>`
        const label = root.querySelector('span')
        const dismissButton = root.querySelector('button')
        label.textContent=message
        const onMessage = msg=>{if (msg.action==='dismissTaskBar') close()}
        const close = ()=>{
          host.remove()
          if (control && chrome.runtime?.id) chrome.runtime.onMessage.removeListener(onMessage)
          if (globalThis.closeTabTillerToast === close) delete globalThis.closeTabTillerToast
        }
        globalThis.closeTabTillerToast = close
        dismissButton.setAttribute('aria-label',dismiss)
        dismissButton.onclick=close
        if (control) {
          root.querySelector('b').textContent=control.action==='takeOverHere' ? '▶' : '>_'
          const button = document.createElement('button')
          button.className='action'
          button.textContent=control.label
          button.title=control.hint
          button.onclick=async event=>{
            if (!event.isTrusted || !navigator.userActivation.isActive || document.hidden || button.disabled ||
                !host.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return
            event.stopPropagation()
            button.disabled=true
            try {
              const result = await chrome.runtime.sendMessage({action:control.action})
              if (result?.ok) return close()
            } catch { /* A failed request does not confirm a change of control. */ }
            label.textContent=control.failed
            button.disabled=false
          }
          dismissButton.before(button)
          chrome.runtime.onMessage.addListener(onMessage)
        } else {
          setTimeout(close,4000)
        }
        document.documentElement.append(host)
      }
    }), 2000)
    return true
  } catch { return false }
}

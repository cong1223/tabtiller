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
    await ensureBackground(tab)
  } catch (e) {
    await release(tab.id)
    throw e
  }
}

async function ensureBackground(tab) {
  const current = await chrome.tabs.get(tab.id)
  if (!attached.has(tab.id) || current.active || current.incognito ||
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
  await ensureBackground(tab)
  signal.throwIfAborted()
  await command('DOM.setFileInputFiles',{nodeId,files:[file]})
  return {attached:true}
}

async function operate(tab,action,selector,value,documentId,host,signal) {
  await ensureBackground(tab)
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
  await ensureBackground(tab)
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

async function toast(windowId) {
  const [front] = await chrome.tabs.query({active:true,windowId})
  if (!front || !/^https?:/.test(front.url) || front.incognito) return false
  try {
    await withTimeout(chrome.scripting.executeScript({
      target:{tabId:front.id},
      func:()=>{
        if (document.hidden) return
        globalThis.previousTabTillerToast?.remove()
        const host = document.createElement('div')
        globalThis.previousTabTillerToast = host
        host.style.cssText='all:initial;position:fixed;inset:18px auto auto 50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none'
        const root = host.attachShadow({mode:'closed'})
        root.innerHTML = `<style>
        div{display:flex;align-items:center;gap:12px;padding:10px 13px 10px 16px;border-radius:32px;background:#101113;color:white;box-shadow:0 6px 22px #0003;font:600 14px system-ui;white-space:nowrap}
        b{color:#7bf1bd;font-size:18px}button{pointer-events:auto;cursor:pointer;font:20px system-ui;background:none;border:none;color:#bbb;padding:0 4px}
        </style><div role="status"><b>✓</b>TabTiller finished<button aria-label="Dismiss">×</button></div>`
        root.querySelector('button').onclick=()=>host.remove()
        document.documentElement.append(host)
        setTimeout(()=>host.remove(),4000)
      }
    }), 2000)
    return true
  } catch { return false }
}

const attached = new Set()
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
    await chrome.debugger.sendCommand({tabId:tab.id},'Page.enable')
  } catch (e) {
    await release(tab.id)
    throw e
  }
}

async function operate(tab,action,selector,value) {
  if (!attached.has(tab.id) || tab.active) throw Error('Start a background task first.')
  if (tab.status==='loading') throw Error('Page still loading. Wait for it to finish.')
  const frame = await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0})
  if (!frame?.documentId || frame.url !== tab.url) throw Error('Page changed. Check the task again.')
  const current = await chrome.tabs.get(tab.id)
  if (current.active || current.groupId !== tab.groupId || !attached.has(tab.id))
    throw Error('The background task has stopped.')
  const [reply] = await chrome.scripting.executeScript({
    target:{tabId:tab.id,documentIds:[frame.documentId]},args:[action,selector,value],
    func:(action,selector,value)=>{
      const matches = document.querySelectorAll(selector)
      if (matches.length !== 1) return {error:'Select exactly one element.'}
      const el = matches[0]
      if (!el.getClientRects().length || el.matches(':disabled,[aria-disabled=true]'))
        return {error:'Element unavailable.'}
      if (action === 'click') {
        if (!el.matches('button,a[href],input[type=button],input[type=checkbox],[role=button]'))
          return {error:'Select a button, checkbox or link.'}
        el.click()
      } else {
        if (el.readOnly || !el.matches('textarea,select,input[type=text],input[type=search],input:not([type])'))
          return {error:'Select an editable text field or dropdown.'}
        if (el.matches('select') && !Array.from(el.options).some(o=>o.value===value))
          return {error:'Unknown option.'}
        el.value = value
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
    await chrome.scripting.executeScript({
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
    })
    return true
  } catch { return false }
}

// Only the selected task can have a control surface. A completion notice can
// appear on the current page in the same window, with no access to a task.
async function toast(windowId,text,taskId,manual) {
  const [front] = await chrome.tabs.query({active:true,windowId})
  if (!front || !/^https?:/.test(front.url) || front.incognito) return false
  if (taskId !== undefined && front.id !== taskId) return false
  const control = taskId === undefined ? null : {
    action:manual ? 'returnHere' : 'takeOverHere',
    label:text(manual ? 'giveBack' : 'takeOver'),
    detail:text(manual ? 'taskPaused' : 'clickToTakeOver'),
    hint:text(manual ? 'returnTab' : 'takeOverHint'),
    failed:text(manual ? 'returnFailed' : 'takeOverFailed')
  }
  try {
    const timeout=2000
    const [reply] = await withTimeout(chrome.scripting.executeScript({
      target:{tabId:front.id},
      args:[text(control ? (manual ? 'control' : 'taskRunning') : 'finished'),text('dismiss'),control,Date.now()+timeout],
      func:renderTaskOverlay
    }), timeout)
    return reply?.result === true
  } catch { return false }
}

// Chrome serializes this function into the top frame's isolated world.
function renderTaskOverlay(message,dismiss,control,expires) {
  // An executeScript request can reach the renderer after its worker timeout.
  if (document.hidden || Date.now()>=expires) return false
  globalThis.closeTabTillerToast?.()
  const watching = control?.action === 'takeOverHere'
  const host = document.createElement('div')
  host.setAttribute('role','status')
  host.style.cssText='all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;direction:ltr'
  const root = host.attachShadow({mode:'closed'})
  root.innerHTML = `<style>
    *{box-sizing:border-box}
    [hidden]{display:none!important}
    .bar,.tip{background:#0c0c0f;color:#fff;font:550 13px/1.35 system-ui,sans-serif;
      box-shadow:0 3px 7px #080c1414,0 10px 24px #080c142e;user-select:none}
    .bar{position:relative;display:flex;align-items:center;gap:10px;pointer-events:auto;
      width:max-content;max-width:calc(100% - 24px);min-height:40px;margin:12px auto 0;
      padding:6px 8px 6px 7px;border-radius:22px;overflow-wrap:anywhere}
    .brand{width:26px;height:26px;flex:none}
    .detail{font-weight:400;color:#bcbcc3}
    button{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:none;cursor:pointer;
      width:26px;height:26px;border:0;border-radius:16px;padding:0;color:#aaaab2;background:none;font:inherit}
    button:hover{color:white;background:#ffffff24}
    button:focus-visible{outline:2px solid #fff;outline-offset:2px}
    button svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
    .action{width:auto;height:auto;min-width:0;min-height:28px;flex-shrink:1;color:#fff;background:#0074df;padding:5px 13px}
    .action:hover{background:#1286f4}
    .action:disabled{opacity:.7;cursor:wait}
    .shield{position:absolute;inset:0;pointer-events:auto;cursor:pointer;user-select:none}
    .shield:before{content:"";position:absolute;inset:6px;pointer-events:none;border-radius:13px;
      box-shadow:0 0 0 22px #0c0c0f,inset 0 0 0 1px #349aff85,inset 0 0 22px 2px #258dff52}
    .watch{min-height:43px;gap:9px;margin:0 auto;padding:7px 9px 7px 10px;border-radius:0 0 18px 18px;
      box-shadow:0 1px 1px #349aff99,0 6px 19px #258dff4a}
    .watch:before,.watch:after{content:"";position:absolute;top:6px;width:16px;height:16px;pointer-events:none}
    .watch:before{right:100%;background:radial-gradient(circle at 0 100%,transparent 15.5px,#0c0c0f 16px)}
    .watch:after{left:100%;background:radial-gradient(circle at 100% 100%,transparent 15.5px,#0c0c0f 16px)}
    .watch .action{background:#233c58;color:#badeff;padding-inline:12px}
    .watch .action:hover{background:#30567d;color:white}
    .dots{display:flex;gap:3px;margin:3px 5px 0 -4px}
    .dots i{width:3px;height:3px;border-radius:50%;background:#85c5ff}
    .tip{position:absolute;top:0;left:0;pointer-events:none;padding:6px 11px;max-width:calc(100% - 20px);
      border-radius:16px;font-size:12px;box-shadow:0 2px 10px #0003,0 0 0 1px #ffffff38}
    @media(prefers-reduced-motion:no-preference){
      .bar{animation:appear .16s ease-out}
      .dots i{animation:working 1.4s ease-in-out infinite}
      .dots i:nth-child(2){animation-delay:.16s}
      .dots i:nth-child(3){animation-delay:.32s}
      @keyframes appear{from{opacity:.2}}
      @keyframes working{0%,65%,100%{opacity:.5}30%{opacity:1;transform:translateY(-2px)}}
    }
    @media(max-width:500px){.detail{display:none}}
    @media(max-width:365px){.bar{gap:6px}.action{padding-inline:9px}.dots,.action svg{display:none}}
    @media(max-width:300px){.brand{display:none}}
    @media(forced-colors:active){.shield:before{border:4px solid Highlight}.bar,.action,.tip{border:1px solid ButtonText}}
    @media print{.bar,.shield,.tip{display:none}}
  </style>
  <div class="bar">
    <svg aria-hidden="true" class="brand" viewBox="0 0 32 32">
      <circle cx="16" cy="16" r="15.5" fill="#124a40" stroke="#5b9385"/>
      <rect x="12" y="7" width="14" height="12" rx="2" fill="#71e6b4"/>
      <rect x="5" y="12" width="16" height="13" rx="2.5" fill="#fffdf5" stroke="#124a40" stroke-width="1.5"/>
      <path d="m9 16 2.5 2.5L9 21m4 0h4" fill="none" stroke="#124a40" stroke-width="1.7"/>
    </svg>
    <span class="label"></span>
    <button type="button" class="dismiss"><svg aria-hidden="true" viewBox="0 0 16 16"><path d="m4 4 8 8m0-8-8 8"/></svg></button>
  </div>`
  const bar = root.querySelector('.bar')
  const label = root.querySelector('.label')
  const dismissButton = root.querySelector('.dismiss')
  label.textContent=message
  let timer

  // A modal makes everything outside it inert. Keep the controls inside the
  // active dialog but in the browser's top layer, clear of the dialog's layout.
  const removal = new MutationObserver(()=>{
    if (!host.isConnected) mount()
  })
  const mount = event=>{
    if (event && (!event.isTrusted || event.target===host)) return
    const modal=document.activeElement?.closest('dialog:modal') || [...document.querySelectorAll('dialog:modal')].at(-1)
    const parent=modal || document.documentElement
    if (host.parentNode!==parent) {
      removal.disconnect()
      parent.append(host)
      // Removing a dialog or its wrapper directly does not emit toggle.
      if (control && modal) {
        for (let node=modal;node;node=node.parentElement) removal.observe(node,{childList:true})
      }
    }
    if (!control || !host.showPopover) return
    if (host.matches(':popover-open')) {
      if (!event?.target.matches(':popover-open')) return
      host.hidePopover()
    }
    host.popover='manual'
    host.showPopover()
  }
  const onMessage = msg=>{if (msg.action==='dismissTaskBar') close()}
  const close = ()=>{
    clearTimeout(timer)
    removal.disconnect()
    window.removeEventListener('pagehide',close)
    document.removeEventListener('toggle',mount,true)
    host.remove()
    if (control && chrome.runtime?.id) chrome.runtime.onMessage.removeListener(onMessage)
    if (globalThis.closeTabTillerToast === close) delete globalThis.closeTabTillerToast
  }
  globalThis.closeTabTillerToast = close
  dismissButton.setAttribute('aria-label',dismiss)
  dismissButton.title=dismiss
  dismissButton.onclick=()=>{
    if (watching) bar.hidden=true
    else close()
  }
  // Keep the press and release on the overlay. In particular, do not remove
  // it on pointerdown, which could deliver the rest of the gesture to a page.
  for (const type of ['pointerdown','pointerup','mousedown','mouseup','click']) {
    root.addEventListener(type,event=>event.stopPropagation())
  }
  if (control) {
    const action = document.createElement('button')
    action.type='button'
    action.className='action'
    action.title=control.hint
    dismissButton.before(action)
    const transfer = async event=>{
      if (!event.isTrusted || event.button!==0 || !navigator.userActivation.isActive ||
          document.hidden || action.disabled || !host.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) return
      event.preventDefault()
      if (!chrome.runtime?.id) return close()
      action.disabled=true
      try {
        const result = await chrome.runtime.sendMessage({action:control.action})
        if (result?.ok) return close()
      } catch { /* Leave the guard in place when control is uncertain. */ }
      bar.hidden=false
      label.textContent=control.failed
      action.disabled=false
    }
    action.onclick=transfer
    if (watching) {
      bar.classList.add('watch')
      label.insertAdjacentHTML('afterend','<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>')
      const shield = document.createElement('div')
      shield.className='shield'
      shield.setAttribute('aria-hidden','true')
      const tip = document.createElement('span')
      tip.className='tip'
      tip.textContent=control.detail
      tip.hidden=true
      shield.append(tip)
      bar.before(shield)
      shield.onclick=transfer
      shield.onmousedown=event=>event.preventDefault()
      const hideTip = ()=>{tip.hidden=true}
      shield.onpointerleave=hideTip
      shield.onpointermove=event=>{
        if (!event.isTrusted || event.pointerType!=='mouse' || action.disabled) return
        tip.hidden=false
        const {clientX:x,clientY:y}=event
        const dx=x+18+tip.offsetWidth>host.clientWidth-10 ? x-12-tip.offsetWidth : x+18
        const dy=y+18+tip.offsetHeight>host.clientHeight-10 ? y-12-tip.offsetHeight : y+18
        tip.style.transform='translate('+Math.max(10,dx)+'px,'+Math.max(10,dy)+'px)'
        clearTimeout(timer)
        timer=setTimeout(hideTip,1800)
      }
      // Wheel events hit the guard instead of inner scroll containers. Let
      // Chrome handle the document and zoom, forwarding only nested scrolling.
      shield.addEventListener('wheel',event=>{
        hideTip()
        if (!event.isTrusted || event.ctrlKey || !event.cancelable) return
        let el=document.elementsFromPoint(event.clientX,event.clientY).find(node=>node!==host)
        for (;el && el!==document.scrollingElement;el=el.parentElement) {
          if (el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth) continue
          const style=getComputedStyle(el)
          const x=/auto|scroll/.test(style.overflowX) ? event.deltaX : 0
          const y=/auto|scroll/.test(style.overflowY) ? event.deltaY : 0
          if (!x && !y) continue
          const left=el.scrollLeft, top=el.scrollTop
          const scale=event.deltaMode===1 ? 16 : event.deltaMode===2 ? el.clientHeight : 1
          el.scrollBy({left:x*scale,top:y*scale,behavior:'instant'})
          if (left!==el.scrollLeft || top!==el.scrollTop) {
            event.preventDefault()
            break
          }
        }
      },{passive:false})
    } else {
      const detail = document.createElement('span')
      detail.className='detail'
      detail.textContent=control.detail
      label.after(detail)
      action.innerHTML='<svg aria-hidden="true" viewBox="0 0 16 16"><path d="m2.5 8 3.5 3.5L13.5 4"/></svg>'
    }
    action.append(control.label)
    document.addEventListener('toggle',mount,true)
    chrome.runtime.onMessage.addListener(onMessage)
  } else {
    timer=setTimeout(close,4000)
  }
  window.addEventListener('pagehide',close)
  mount()
  return true
}

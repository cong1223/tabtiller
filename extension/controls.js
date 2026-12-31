// Keep DOM focus on the trigger. Browsing options does not commit a choice.
function createPicker(trigger, onChoose) {
  const list = document.getElementById(trigger.getAttribute('aria-controls'))
  const value = document.getElementById(trigger.getAttribute('aria-describedby'))
  let active, prefix = '', lastKey = 0

  function close() {
    active?.classList.remove('highlight')
    active = null
    list.hidden = true
    trigger.setAttribute('aria-expanded','false')
    trigger.removeAttribute('aria-activedescendant')
    prefix = ''
  }
  function highlight(item) {
    active?.classList.remove('highlight')
    active = item
    item.classList.add('highlight')
    trigger.setAttribute('aria-activedescendant',item.id)
    item.scrollIntoView({block:'nearest',container:'nearest'})
  }
  function fit() {
    if (list.hidden) return
    list.style.maxHeight = Math.max(0,innerHeight-list.getBoundingClientRect().top-8)+'px'
    highlight(active)
  }
  function open() {
    if (!list.children.length) return
    list.hidden = false
    trigger.setAttribute('aria-expanded','true')
    active = list.querySelector('[aria-selected=true]')
    fit()
  }
  function choose(item) {
    close()
    trigger.focus({preventScroll:true})
    if (item.dataset.value !== trigger.dataset.value) onChoose(item.dataset.value)
  }

  trigger.onclick = ()=>list.hidden ? open() : close()
  trigger.onkeydown = event=>{
    const {key} = event
    if (key === 'Tab') return close()
    if (key === 'Escape') {
      if (list.hidden) return
      event.preventDefault()
      event.stopPropagation()
      return close()
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const type = key.length === 1 && key !== ' '
    if (!type && !['Enter',' ','Home','End','ArrowUp','ArrowDown'].includes(key)) return
    event.preventDefault()
    if (!list.children.length) return
    if (key === 'Enter' || key === ' ') return list.hidden ? open() : choose(active)
    if (list.hidden) open()
    if (key === 'Home') highlight(list.firstElementChild)
    if (key === 'End') highlight(list.lastElementChild)
    if (key === 'ArrowDown') highlight(active.nextElementSibling || active)
    if (key === 'ArrowUp') highlight(active.previousElementSibling || active)
    if (type) {
      prefix = (event.timeStamp-lastKey < 650 ? prefix : '') + key.toLowerCase()
      lastKey = event.timeStamp
      const match = [...list.children].find(option=>option.textContent.toLowerCase().startsWith(prefix))
      if (match) highlight(match)
    }
  }
  list.onmousedown = e=>e.preventDefault()
  list.onclick = event=>{
    const option = event.target.closest('[role=option]')
    if (option) choose(option)
  }
  function dismiss(event) {
    if (!list.hidden && !trigger.parentElement.contains(event.target)) close()
  }
  document.addEventListener('pointerdown',dismiss)
  document.addEventListener('focusin',dismiss)
  window.addEventListener('resize',fit)
  window.addEventListener('blur',close)

  return {
    close,
    render(items, selected) {
      close()
      trigger.dataset.value = selected
      value.textContent = items[selected]
      list.replaceChildren()
      for (const [code,label] of Object.entries(items)) {
        const option = document.createElement('li')
        option.id = list.id + '-' + code
        option.dataset.value = code
        option.setAttribute('role','option')
        option.setAttribute('aria-selected',String(code === selected))
        if (code !== 'auto') option.lang = code
        option.textContent = label
        list.append(option)
      }
    }
  }
}

function bindSwitch(button, defaultValue, permission) {
  const key = button.id
  const set = checked=>button.setAttribute('aria-checked',String(checked))
  async function read() {
    const saved = await chrome.storage.local.get(key)
    const enabled = saved[key] ?? defaultValue
    set(Boolean(enabled && (!permission || await chrome.permissions.contains(permission))))
  }
  const report = error=>feedback(error.message)
  read().catch(report).finally(()=>{ button.disabled = false })
  chrome.storage.onChanged.addListener((changes,area)=>{
    if (area === 'local' && changes[key]) read().catch(report)
  })
  button.onclick = async ()=>{
    if (button.hasAttribute('aria-disabled')) return
    let enabled = button.getAttribute('aria-checked') !== 'true'
    // Keep the keyboard focus while the preference is being saved.
    button.setAttribute('aria-disabled','true')
    try {
      if (enabled && permission) enabled = await chrome.permissions.request(permission)
      await chrome.storage.local.set({[key]:enabled})
      set(enabled)
    } catch (error) {
      report(error)
    } finally {
      button.removeAttribute('aria-disabled')
    }
  }
}

// A single panel-local tooltip can also show titles clipped by the scroll area.
function bindTooltips(tip) {
  let timer
  function hide() {
    clearTimeout(timer)
    tip.hidden = true
  }
  function show(event) {
    hide()
    const target = event.target.closest('[data-hint]')
    if (!target || (target.matches('h2') && target.scrollWidth <= target.clientWidth)) return
    timer = setTimeout(()=>{
      if (!target.isConnected || !target.matches(':hover,:focus-visible')) return
      tip.textContent = target.dataset.hint
      tip.hidden = false
      const rect = target.getBoundingClientRect()
      tip.style.left = Math.max(8,Math.min(innerWidth-tip.offsetWidth-8,rect.right-tip.offsetWidth))+'px'
      const top = rect.bottom+tip.offsetHeight+12 < innerHeight ? rect.bottom+6 : rect.top-tip.offsetHeight-6
      tip.style.top = Math.max(6,top)+'px'
    },450)
  }
  document.addEventListener('pointerover',show)
  document.addEventListener('focusin',show)
  for (const event of ['pointerout','pointerdown','focusout','keydown','scroll'])
    document.addEventListener(event,hide,true)
  window.addEventListener('blur',hide)
  window.addEventListener('resize',hide)
  return hide
}

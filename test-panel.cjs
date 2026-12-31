const assert = require('node:assert/strict')

// Exercise the side panel without a live service worker or permission prompt.
module.exports = async function testPanel(page) {
  const script = await page.addInitScript(() => {
    window.mode = 'reject'
    window.openRequests = 0
    chrome.permissions.request = async ({permissions})=>{
      window.requested = permissions
      return false
    }
    chrome.runtime.sendMessage = async msg => {
      if (msg.action === 'open') {
        window.openRequests++
        throw Error('Open failed')
      }
      if (msg.action === 'connect' && msg.enabled) window.mode = 'online'
      if (window.mode === 'reject') throw Error('Worker unavailable')
      if (window.mode === 'invalid') return {online:true}
      if (window.mode === 'error') return {error:'Status unavailable'}
      if (window.mode === 'hang') return new Promise(()=>{})
      return {online:true, ids:[], running:[]}
    }
  })
  const link = page.locator('#link')
  try {
    await page.reload()
    for (const mode of ['reject','error','invalid','hang']) {
      if (mode !== 'reject') await page.evaluate(mode=>{window.mode=mode; refresh()},mode)
      await page.waitForFunction(()=>document.querySelector('#link').textContent==='Connect' &&
        /unavailable|timed out/i.test(document.querySelector('#connection').textContent),null,{timeout:5000})
      const message = await page.locator('footer div').innerText()
      assert.match(message,mode==='hang' ? /timed out/i : /unavailable/i)
      await link.click({timeout:2000})
      await page.waitForFunction(()=>document.querySelector('#link').textContent==='Pause',null,{timeout:3000})
    }
    // The panel validates locally. Invalid submissions must not reach the helper.
    const invalidUrl = require('./extension/_locales/en/messages.json').invalidUrl.message
    for (const input of ['', 'not a URL', 'file:///invalid', 'https://user@example.org/']) {
      await page.fill('form input',input)
      await page.press('form input','Enter')
      assert.equal(await page.locator('output').innerText(),invalidUrl)
      assert.equal(await page.locator('form input').getAttribute('aria-invalid'),'true')
    }
    assert.equal(await page.evaluate(()=>window.openRequests),0)
    await page.fill('form input','https://example.org/')
    assert.equal(await page.locator('form input').getAttribute('aria-invalid'),null)
    await page.click('form button')
    assert.equal(await page.locator('output').textContent(),'Open failed')
    await page.evaluate(async()=>{
      let release
      const send = chrome.runtime.sendMessage
      chrome.runtime.sendMessage = ()=>new Promise(resolve=>{release=resolve})
      const stale = refresh()
      chrome.runtime.sendMessage = send
      await refresh()
      release({online:false,ids:[],running:[]})
      await stale
    })
    assert.equal(await link.textContent(),'Pause')
    // The panel provides its own tooltip. Escape dismisses it without a click.
    assert.equal(await page.locator('[title]').count(),0)
    await page.hover('#settings')
    const tip = page.getByRole('tooltip')
    await tip.waitFor({timeout:2000})
    assert.equal(await tip.innerText(),'Settings')
    await page.keyboard.press('Escape')
    assert.equal(await tip.count(),0)
    // Verify keyboard activation and persistence, then simulate permission denial.
    const overlay=page.locator('#overlay')
    await page.click('#settings')
    assert.equal(await page.locator('select,input[type=checkbox]').count(),0)
    await overlay.press('Space')
    await page.waitForFunction(async()=>(await chrome.storage.local.get('overlay')).overlay===false,
      null,{timeout:3000})
    assert.ok(await overlay.evaluate(el=>el===document.activeElement))
    await page.keyboard.press('Escape')
    assert.ok(await page.locator('#settings').evaluate(el=>el===document.activeElement))
    await page.reload()
    await page.click('#settings')
    assert.equal(await overlay.getAttribute('aria-checked'),'false')
    await overlay.press('Space')
    await page.waitForFunction(async()=>(await chrome.storage.local.get('overlay')).overlay===true,
      null,{timeout:3000})
    assert.equal(await overlay.getAttribute('aria-checked'),'true')
    await page.keyboard.press('Space')
    await page.waitForFunction(()=>document.querySelector('#overlay').getAttribute('aria-checked')==='false',
      null,{timeout:2000})
    await overlay.click()
    await page.waitForFunction(()=>document.querySelector('#overlay').getAttribute('aria-checked')==='true',
      null,{timeout:2000})
    await page.click('#alerts')
    await page.waitForFunction(()=>window.requested && !document.querySelector('#alerts').hasAttribute('aria-disabled'),
      null,{timeout:3000})
    assert.deepEqual(await page.evaluate(()=>window.requested),['notifications'])
    assert.equal(await page.locator('#alerts').getAttribute('aria-checked'),'false')
    // A slow open must not duplicate a task or clear the next address.
    await page.evaluate(()=>{
      const send = chrome.runtime.sendMessage
      chrome.runtime.sendMessage = msg=>{
        if (msg.action !== 'open') return send(msg)
        window.openRequests++
        return new Promise(resolve=>{window.finishOpen=()=>resolve({})})
      }
    })
    await page.fill('form input','https://example.org/one')
    await page.press('form input','Enter')
    await page.press('form input','Enter')
    assert.equal(await page.evaluate(()=>window.openRequests),1)
    await page.fill('form input','https://example.org/two')
    await page.evaluate(()=>window.finishOpen())
    await page.waitForFunction(()=>!document.querySelector('form button').disabled,null,{timeout:2000})
    assert.equal(await page.inputValue('form input'),'https://example.org/two')
    console.log('PASS side panel recovery, stale status, inline validation and saved switches')
  } finally {
    await script.dispose()
    await page.reload()
  }
}

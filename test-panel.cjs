const assert = require('node:assert/strict')

// Exercise the real side panel with only its service worker replies replaced.
module.exports = async function testPanel(page) {
  const script = await page.addInitScript(() => {
    window.mode = 'reject'
    chrome.runtime.sendMessage = async msg => {
      if (msg.action === 'open') throw Error('Open failed')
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
      await page.waitForFunction(()=>document.querySelector('#link').textContent==='Connect',null,{timeout:5000})
      const message = await page.locator('footer div').innerText()
      assert.match(message,mode==='hang' ? /timed out/i : /unavailable/i)
      await link.click({timeout:2000})
      await page.waitForFunction(()=>document.querySelector('#link').textContent==='Pause',null,{timeout:3000})
    }
    await page.fill('form input','https://example.org/')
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
    console.log('PASS side panel recovery and stale status')
  } finally {
    await script.dispose()
    await page.reload()
  }
}

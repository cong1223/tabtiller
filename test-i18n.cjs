const assert = require('node:assert/strict')

async function chooseLanguage(page, value) {
  await page.getByRole('combobox').click({timeout:3000})
  await page.locator('#languageOptions [role=option][data-value="'+value+'"]').click({timeout:3000})
  await page.waitForFunction(code=>document.querySelector('#language').dataset.value===code,
    value,{timeout:3000})
  assert.equal(await page.getByRole('combobox').getAttribute('aria-expanded'),'false')
}

module.exports = async function testLanguages(page) {
  const size = page.viewportSize()
  const selector = page.getByRole('combobox')
  const list = page.getByRole('listbox')
  await page.click('#settings')
  assert.equal(await selector.count(),1,'Missing language selector in settings')
  const codes = ['en','zh-CN','zh-TW','ja','ko','de','fr','es','pt-BR']
  const regions = ['zh-HK','zh-Hans-SG','zh-Hant','es-MX','pt-PT','fr-CA','it-IT']
  assert.deepEqual(await page.evaluate(tags=>tags.map(resolveLanguage),regions),
    ['zh-TW','zh-CN','zh-TW','es','pt-BR','fr','en'])
  await page.setViewportSize({width:280,height:320})
  await selector.click()
  const options = await list.getByRole('option').evaluateAll(items=>items.map(item=>item.dataset.value))
  assert.deepEqual([...options].sort(),['auto',...codes].sort())
  assert.equal(await list.getByRole('option',{selected:true}).getAttribute('data-value'),'auto')
  await page.keyboard.press('End')
  // The last option must scroll into view without pushing the menu off screen.
  assert.ok(await list.getByRole('option').last().evaluate(el=>{
    const option=el.getBoundingClientRect()
    const menu=el.closest('[role=listbox]').getBoundingClientRect()
    return option.top>=menu.top && option.bottom<=menu.bottom && menu.bottom<=innerHeight &&
      menu.left>=0 && menu.right<=innerWidth
  }))
  await page.keyboard.press('Escape')
  assert.equal(await list.count(),0)
  assert.equal(await selector.getAttribute('data-value'),'auto')
  assert.ok(await selector.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('f')
  const active = await selector.getAttribute('aria-activedescendant')
  assert.equal(await list.getByRole('option',{name:'Français'}).getAttribute('id'),active)
  await page.keyboard.press('Escape')
  assert.equal(await selector.getAttribute('aria-activedescendant'),null)
  await page.keyboard.press('Enter')
  await page.keyboard.press('Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForFunction(code=>document.querySelector('#language').dataset.value===code,
    options[1],{timeout:3000})
  await selector.click()
  assert.equal(await list.getByRole('option',{selected:true}).getAttribute('data-value'),options[1])
  await page.keyboard.press('Tab')
  assert.equal(await list.count(),0)
  await selector.click()
  await page.click('header strong')
  assert.equal(await list.count(),0)
  assert.equal(await selector.getAttribute('data-value'),options[1])
  await page.setViewportSize(size)
  const change = async (value, expected=value)=>{
    await chooseLanguage(page,value)
    await page.waitForFunction(code=>document.documentElement.lang===code,expected,{timeout:3000})
  }
  const checkLayout = async code=>{
    const overflow = await page.evaluate(()=>[...document.querySelectorAll('main,nav,footer,button,.meta,.actions')]
      .filter(el=>el.scrollWidth>el.clientWidth+1 || el.scrollHeight>el.clientHeight+1)
      .map(el=>el.textContent.trim()))
    assert.deepEqual(overflow,[],code+' overflow')
    assert.equal(await page.locator('nav button').evaluateAll(items=>
      new Set(items.map(item=>item.offsetTop)).size),1,code+' filters wrap')
  }
  await page.fill('form input','https://example.org/untouched')
  for (const code of codes) {
    const messages = require('./extension/_locales/'+code.replace('-','_')+'/messages.json')
    const base = require('./extension/_locales/en/messages.json')
    assert.deepEqual(Object.keys(messages).sort(),Object.keys(base).sort())
    assert.ok(Object.values(messages).every(entry=>entry.message.trim()))
    assert.ok(messages.description.message.length<=132)
    assert.ok(messages.working.message.includes('{count}'))
    await change(code)
    await page.getByRole('button',{name:messages.takeOver.message,exact:true}).first().waitFor({timeout:3000})
    assert.equal(await page.locator('#connection').innerText(),messages.online.message)
    assert.equal(await page.locator('form input').getAttribute('placeholder'),messages.paste.message)
    assert.equal(await page.locator('#settings').getAttribute('aria-label'),messages.settings.message)
    assert.equal(await page.inputValue('form input'),'https://example.org/untouched')
    for (const width of [280,347]) {
      await page.setViewportSize({width,height:794})
      await checkLayout(code+' '+width)
    }
  }
  await change('zh-CN')
  await page.waitForFunction(async()=>(await chrome.action.getTitle({})).includes('接管'),null,{timeout:3000})
  await page.fill('form input','file:///invalid')
  await page.click('form button')
  await page.waitForFunction(()=>document.querySelector('output').textContent.includes('网址'),null,{timeout:3000})
  await change('fr')
  assert.equal(await page.locator('output').innerText(),require('./extension/_locales/fr/messages.json').invalidUrl.message)
  await change('zh-CN')
  await page.reload()
  await page.getByRole('button',{name:'设置'}).click({timeout:3000})
  assert.equal(await selector.getAttribute('data-value'),'zh-CN')
  await change('auto','en')
  assert.equal(await selector.getAttribute('data-value'),'auto')
  await page.click('#settings')
  await page.setViewportSize(size)
  console.log('PASS all locales, narrow layouts, localized errors, toolbar and saved language')
}

module.exports.chooseLanguage = chooseLanguage

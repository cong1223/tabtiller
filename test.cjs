const {chromium} = require('playwright')
const testLanguages = require('./test-i18n.cjs')
const assert = require('node:assert/strict')
const path = require('node:path')
const {execFileSync,execFile} = require('node:child_process')
const fs = require('node:fs')
const ext = path.resolve(__dirname, 'extension')
const home = fs.mkdtempSync('/tmp/wxg-')
const env = {...process.env, HOME:home, CFFIXED_USER_HOME:home}
const install = action => execFileSync('python3',[path.join(__dirname,'group.py'),action],{env,encoding:'utf8'}).trim()
const other = path.join(home, 'another project')
fs.mkdirSync(other)
const from = (cwd,codeHome,...args) => execFileSync('tabtiller',args,{
  cwd,env:{...env,PATH:path.join(home,'.local/bin')+':'+env.PATH,AGENT_HOME:path.join(home,codeHome)},encoding:'utf8'
}).trim()
const cli = (...args) => from(other,'.agent-b',...args)
;(async()=>{
 const id = install('install').split('\n')[1]
 const google=path.join(home,'Library/Application Support/Google')
 // Only the disposable profile's helper writes this PID.
 const launch=path.join(home,'Library/Application Support/ChromeGroup/launch')
 const pid=path.join(home,'bridge.pid')
 const launcher=fs.readFileSync(launch,'utf8').replace('exec ', ()=> 'echo $$ > "' + pid + '"\nexec ')
 fs.writeFileSync(launch,launcher)

 const ctx = await chromium.launchPersistentContext(path.join(google,'Chrome'),{
  executablePath:process.env.CHROME,channel:'chromium',headless:true,env,locale:'en-US',
  args:['--disable-extensions-except='+ext,'--load-extension='+ext]})
 try{
  const sw=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:8000})
  assert.equal(sw.url().split('/')[2],id)
  const page = ctx.pages()[0]
  await page.goto('chrome-extension://'+id+'/panel.html')
  await require('./test-panel.cjs')(page)
  const active = ()=>sw.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id)
  // Let Playwright fulfill intercepted requests before the synchronous CLI blocks Node.
  const waitLoaded = async ids=>{
    const deadline=Date.now()+10000
    while(Date.now()<deadline){
      if(await sw.evaluate(async ids=>{
        const tabs=await Promise.all(ids.map(id=>chrome.tabs.get(id)))
        return tabs.every(tab=>tab.status==='complete' && tab.url.startsWith('https://example.org/') && !tab.pendingUrl)
      },ids)) return
      await new Promise(resolve=>setTimeout(resolve,50))
    }
    throw Error('Timed out waiting for intercepted test tabs.')
  }
  const initial=await active()
  await ctx.route('https://example.org/**',route=>route.fulfill({contentType:'text/html',body:`<input id="field"><select><option>A</option><option>B</option></select><button onclick="document.title=document.querySelector('input').value+document.querySelector('select').value">Apply</button>`}))
  for(const suffix of ['one','two']){
   await page.fill('form input','https://example.org/'+suffix)
   await page.click('button[type=submit],form button')
   await page.waitForFunction(n=>document.querySelectorAll('main article').length===n,suffix==='one'?1:2,{timeout:4000})
   assert.equal(await active(),initial)
  }
  const groups=await sw.evaluate(()=>chrome.tabGroups.query({}))
  assert.equal(groups.length,1)
  assert.equal(groups[0].title,'TabTiller')
  assert.equal(groups[0].color,'purple')
  assert.equal(await sw.evaluate(()=>chrome.runtime.getManifest().name),'TabTiller')
  assert.equal(await sw.evaluate(async()=> (await chrome.tabs.query({groupId:(await chrome.tabGroups.query({}))[0].id})).length),2)
  await page.fill('form input','file:///tmp/test')
  await page.click('form button')
  await page.waitForFunction(()=>document.querySelector('output').textContent.includes('HTTP'),null,{timeout:3000})
  console.log('PASS panel, group reuse, focus, URL rejection',id)
  sw.on('console',m=>console.log(m.text()))
  if(await page.locator('#connection').innerText()!=='Connected') await page.click("#link")
  await page.waitForFunction(()=>document.querySelector('#connection').textContent==='Connected',null,{timeout:4000})
  if(await page.locator('#connection').innerText()==='Connected'){
    console.log(cli('status'),cli('open','https://example.org/three'))
    assert.equal(await active(),initial)
    assert.equal(JSON.parse(cli('status')).ids.length,3)
    assert.deepEqual(JSON.parse(from(home,'.agent-a','status')),JSON.parse(cli('status')))
    assert.equal(JSON.parse(from(home,'.agent-a','open','https://example.org/extra')).groupId,groups[0].id)
    assert.equal(await active(),initial)
    console.log('PASS different cwd and AGENT_HOME share group')
    await page.click('#link')
    await page.waitForFunction(()=>document.querySelector('#connection').textContent==='Disconnected')
    await new Promise(resolve=>setTimeout(resolve,900))
    assert.equal(await page.locator('#link').textContent(),'Connect')
    assert.throws(()=>cli('status'),/Disconnected/)
    await page.click('#link')
    await page.waitForFunction(()=>document.querySelector('#connection').textContent==='Connected',null,{timeout:4000})
    console.log('PASS native messaging, pause, reconnect')
    const old = JSON.parse(cli('status')).ids
    await waitLoaded(old)
    const mark = (action,id)=>JSON.parse(cli(action,String(id)))
    const title = ()=>sw.evaluate(async()=> (await chrome.tabGroups.query({}))[0].title)
    assert.equal(mark('start',old[0]).remaining,1)
    const waitLink = state=>page.waitForFunction(state=>document.querySelector('footer div').textContent===state,
      state,{timeout:5000})
    // The dead connection must not leave the queue parked on a hung renderer.
    await sw.evaluate(()=>{
      const execute=chrome.scripting.executeScript
      globalThis.started = new Promise(resolve=>{
        chrome.scripting.executeScript=()=>{
          chrome.scripting.executeScript=execute
          resolve()
          return new Promise(()=>{})
        }
      })
    })
    const blocked = new Promise(resolve=>execFile(path.join(home,'.local/bin/tabtiller'),
      ['controls',String(old[0])],{env},error=>resolve(error)))
    await sw.evaluate(()=>Promise.race([globalThis.started,new Promise((_,reject)=>
      setTimeout(()=>reject(Error('The test action did not start.')),4000))]))
    await waitLink('Connected')
    // Fail the first restart, then restore the launcher while recovery is pending.
    const firstPid=fs.readFileSync(pid,'utf8')
    fs.writeFileSync(launch,launcher.replace('exec ', 'exit 1\nexec '))
    assert.ok(Number.isSafeInteger(Number(firstPid)) && Number(firstPid)>1)
    process.kill(Number(firstPid),'SIGTERM')
    assert.ok(await blocked)
    await waitLink('Disconnected')
    const deadline=Date.now()+4000
    while (fs.readFileSync(pid,'utf8')===firstPid && Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,50))
    assert.notEqual(fs.readFileSync(pid,'utf8'),firstPid,'No restart after the helper exited')
    fs.writeFileSync(launch,launcher)
    await waitLink('Connected')
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    assert.throws(()=>cli('frames',String(old[0])),/Start a task/)
    assert.equal(await active(),initial)
    assert.equal(await title(),'TabTiller')
    console.log('PASS bridge crash, failed first restart, automatic recovery without resuming tasks')
    assert.equal(mark('start',old[0]).remaining,1)
    assert.equal(mark('start',old[1]).remaining,2)
    assert.equal(await title(),'▶ TabTiller · 2')
    await testLanguages(page)
    const originalSize=page.viewportSize()
    for (const width of [280,347]) {
      await page.setViewportSize({width,height:794})
      await page.getByRole('button',{name:'Running 2'}).click({timeout:3000})
      await page.waitForFunction(()=>document.querySelectorAll('main article').length===2,null,{timeout:3000})
      assert.equal(await page.getByRole('button',{name:'Take over'}).count(),2)
      assert.ok(await page.evaluate(()=>[document.documentElement,document.querySelector('main'),
        ...document.querySelectorAll('button')].every(el=>el.scrollWidth<=el.clientWidth+1)))
      await page.getByRole('button',{name:'Idle 2'}).click()
      await page.getByRole('button',{name:'Start',exact:true}).first().waitFor({timeout:3000})
      assert.equal(await page.getByRole('button',{name:'Start',exact:true}).count(),2)
      await page.getByRole('button',{name:'All 4'}).click()
    }
    await page.setViewportSize(originalSize)
    await page.getByRole('button',{name:'Settings'}).click()
    assert.equal(await page.getByRole('switch').count(),2)
    await page.getByRole('button',{name:'Settings'}).click()
    assert.equal(await page.getByRole('switch').count(),0)
    console.log('PASS narrow layout, task filters and completion settings')
    assert.equal(mark('finish',old[0]).remaining,1)
    assert.equal(await title(),'▶ TabTiller · 1')
    assert.equal(mark('finish',old[1]).notified,false)
    assert.equal(await title(),'✅ TabTiller')
    assert.equal(await active(),initial)
    console.log('PASS concurrent task labels, silent default, unchanged active tab')
    // A cosmetic group-title failure must not leave a detached tab unlocked.
    mark('start',old[0])
    await sw.evaluate(()=>{
      const update=chrome.tabGroups.update
      chrome.tabGroups.update=async ()=>{
        chrome.tabGroups.update=update
        throw Error('Tabs are being dragged.')
      }
    })
    const takeover=await page.evaluate(url=>chrome.runtime.sendMessage({action:'takeOver',url}),old[0])
    assert.deepEqual(JSON.parse(cli('status')).takenOver,[old[0]])
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    assert.throws(()=>mark('start',old[0]),/taken over/i)
    assert.equal(takeover.error,undefined)
    await page.evaluate(url=>chrome.runtime.sendMessage({action:'endTask',url}),old[0])
    console.log('PASS a failed group title update preserves manual control')
    mark('start',old[0])
    await sw.evaluate(id=>chrome.tabs.ungroup(id),old[0])
    await page.waitForFunction(async()=> (await chrome.tabGroups.query({}))[0].title==='TabTiller',null,{timeout:3000})
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    console.log('PASS manual removal clears active status')
    await sw.evaluate(ids=>chrome.tabs.ungroup(ids),old.slice(1))
    assert.deepEqual(JSON.parse(cli('status')).ids,[])
    const next = JSON.parse(cli('open','https://example.org/four'))
    assert.deepEqual(JSON.parse(cli('status')).ids,[next.tabId])
    assert.equal(await active(),initial)
    assert.equal(await sw.evaluate(async ids=>(await Promise.all(ids.map(id=>chrome.tabs.get(id)))).every(t=>t.groupId===-1),old),true)
    console.log('PASS manual ungroup and fresh group')
    await page.goto('https://example.org/front')
    await page.focus('input')
    await waitLoaded([next.tabId])
    const key = String(next.tabId)
    const bg = ctx.pages().find(p=>p.url().endsWith('/four'))
    await bg.setContent(fs.readFileSync(path.join(__dirname,'examples/index.html'),'utf8'))
    mark('start',key)
    assert.equal(JSON.parse(cli('fill',key,'#name','Ada')).ok,true)
    assert.equal(JSON.parse(cli('fill',key,'#topic','tabs')).ok,true)
    // A slow script used to tear down the entire connection after eight seconds.
    await sw.evaluate(()=>{
      const execute=chrome.scripting.executeScript
      chrome.scripting.executeScript=async options=>{
        chrome.scripting.executeScript=execute
        await new Promise(resolve=>setTimeout(resolve,8500))
        return execute(options)
      }
    })
    const beforeSlow=fs.readFileSync(pid,'utf8')
    assert.equal(JSON.parse(cli('click',key,'#preview')).ok,true)
    assert.equal(fs.readFileSync(pid,'utf8'),beforeSlow)
    console.log('PASS slow page action keeps original helper')
    assert.equal(await sw.evaluate(async id=>(await chrome.tabs.get(id)).title,next.tabId),'Ada / Tabs')
    assert.equal(mark('finish',key).overlay,true)
    assert.equal(await page.evaluate(()=>document.activeElement.id),'field')
    assert.equal(await active(),initial)
    assert.equal(await page.evaluate(()=>[...document.documentElement.children].some(el=>el.style.zIndex==='2147483647')),true)
    // The same queue also runs the debugger handshake and completion banner.
    await sw.evaluate(()=>{
      const command = chrome.debugger.sendCommand
      chrome.debugger.sendCommand = (...args)=>{
        if (args[1]!=='Page.enable') return command(...args)
        chrome.debugger.sendCommand = command
        return new Promise(()=>{})
      }
    })
    assert.throws(()=>mark('start',key),/timed out/i)
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    mark('start',key)
    await sw.evaluate(()=>{
      const execute = chrome.scripting.executeScript
      chrome.scripting.executeScript = ()=>{
        chrome.scripting.executeScript = execute
        return new Promise(()=>{})
      }
    })
    assert.equal(mark('finish',key).overlay,false)
    assert.equal(fs.readFileSync(pid,'utf8'),beforeSlow)
    console.log('PASS unresponsive debugger and completion banner release the task queue')
    mark('start',key)
    mark('cancel',key)
    await new Promise(resolve=>setTimeout(resolve,300))
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    console.log('PASS task actions, overlay and foreground input focus')
    await ctx.route('https://embedded.example/**',route=>route.fulfill({contentType:'text/html',body:'<button role="tab" onclick="this.innerText=\'Enabled\'">Ads</button>'}))
    await bg.setContent('<iframe src="https://embedded.example/panel"></iframe><div id="copy" contenteditable="true"></div><input type="file" hidden><a href="/about" target="_blank">More</a><input type=password value="hidden-test">')
    const folder=path.join(home,'TabTillerUploads','example.org')
    fs.mkdirSync(folder,{recursive:true})
    fs.writeFileSync(path.join(folder,'test.mp4'),'test fixture')
    const cmd=(action,...args)=>JSON.parse(cli(action,key,...args))
    await page.keyboard.insertText('before')
    const testLink=path.join(folder,'link.mp4')
    fs.symlinkSync(path.join(folder,'test.mp4'),testLink)
    await sw.evaluate(()=>{globalThis.seen=[];chrome.tabs.onActivated.addListener(t=>globalThis.seen.push(t.tabId))})
    mark('start',key)
    const frames=cmd('frames').frames
    const top=frames.find(f=>f.top).document
    const child=frames.find(f=>f.origin==='https://embedded.example').document
    assert.equal(cmd('controls','--document',child).controls[0].label,'Ads')
    assert.equal(cmd('controls').controls.some(c=>c.type==='password'),false)
    assert.equal(cmd('click','[role=tab]','--document',child).ok,true)
    assert.equal(cmd('check','button','Enabled','--document',child).matches,true)
    assert.equal(cmd('fill','#copy','测试文案').ok,true)
    assert.equal(cmd('check','#copy','测试文案').matches,true)
    const upload=(name,doc=top)=>cmd('upload','input[type=file]',name,'--host','example.org','--document',doc)
    assert.throws(()=>upload('link.mp4'),/Invalid staged/)
    assert.throws(()=>upload('../test.mp4'),/Invalid staged/)
    assert.throws(()=>upload('test.mp4',child),/top-level/)
    assert.equal(upload('test.mp4').attached,true)
    assert.equal(await bg.evaluate(()=>document.querySelector('input').files[0].name),'test.mp4')
    assert.throws(()=>cmd('click','a'),/new tab/)
    await bg.evaluate(()=>document.querySelector('iframe').remove())
    assert.throws(()=>cmd('controls','--document',child),/Document/)
    await page.keyboard.insertText('after')
    assert.equal(await page.inputValue('#field'),'beforeafter')
    assert.equal(await active(),initial)
    assert.deepEqual(await sw.evaluate(()=>globalThis.seen),[])
    console.log('PASS cross-origin controls, copy, media selection, no tab activation')
    assert.equal(await sw.evaluate(()=>chrome.action.getBadgeText({})),'1')
    const status = ()=>JSON.parse(cli('status'))
    const panel = 'chrome-extension://'+id+'/panel.html'
    const button = name=>page.getByRole('button',{name,exact:true})
    const giveBack = button('Give control back')
    const waitRunning = async running=>{
      await page.waitForFunction(async expected=>{
        const {running}=await chrome.runtime.sendMessage({action:'status'})
        return running.includes(expected.id)===expected.running
      },{id:next.tabId,running},{timeout:4000})
    }

    const waitGroup = async (titlePart,color)=>sw.evaluate(async expected=>{
      const deadline=Date.now()+3000
      let group
      do {
        group=await chrome.tabGroups.get(expected.id)
        if (group.color===expected.color && group.title.includes(expected.titlePart)) return
        await new Promise(resolve=>setTimeout(resolve,50))
      } while (Date.now()<deadline)
      throw Error('Unexpected group: '+JSON.stringify(group))
    },{id:next.groupId,titlePart,color})
    // Find a real user-facing button through the accessibility tree. The page
    // itself cannot reach the extension's controls inside the closed shadow root.
    const clickBar = async (tab,name,expectedStatus)=>{
      await tab.locator('html > div[role="status"]').waitFor({timeout:3000})
      const ax = await ctx.newCDPSession(tab)
      try {
        const deadline=Date.now()+3000
        let button
        do {
          const {nodes} = await ax.send('Accessibility.getFullAXTree')
          button = nodes.find(n=>n.role.value==='button' && n.name?.value===name)
          if (button) {
            if (expectedStatus) assert.ok(nodes.some(n=>n.name?.value===expectedStatus),expectedStatus)
            break
          }
          await new Promise(resolve=>setTimeout(resolve,50))
        } while (Date.now()<deadline)
        assert.ok(button,'Missing takeover action: '+name)
        const {model} = await ax.send('DOM.getBoxModel',{backendNodeId:button.backendDOMNodeId})
        const [x,y,,,right,bottom] = model.content
        await tab.mouse.click((x+right)/2,(y+bottom)/2)
      } finally {
        await ax.detach()
      }
    }

    const working='TabTiller is working'
    // Watching a running tab must not interrupt its work or claim manual control.
    await bg.bringToFront()
    const banner = bg.locator('html > div[role="status"]')
    await banner.waitFor({timeout:3000})
    assert.equal(await active(),next.tabId)
    assert.deepEqual(status().running,[next.tabId])
    assert.deepEqual(status().takenOver,[])
    assert.equal(await title(),'▶ TabTiller · 1')
    assert.equal(await sw.evaluate(()=>chrome.action.getBadgeText({})),'1')
    assert.ok(cmd('frames').frames.some(f=>f.document===top))
    assert.ok(cmd('fill','#copy','Watching').ok)
    assert.equal(await bg.locator('#copy').innerText(),'Watching')
    await bg.evaluate(()=>{
      const button=document.createElement('button')
      button.id='apply'
      button.textContent='Publish'
      button.style.cssText='position:fixed;top:180px;left:50px;width:120px;height:48px'
      button.onclick=()=>{
        document.querySelector('#copy').textContent='测试文案'
        button.dataset.count=String(Number(button.dataset.count||0)+1)
      }
      document.body.append(button)
      document.body.style.height='200vh'
      document.body.insertAdjacentHTML('beforeend','<div id="feed" style="position:fixed;top:260px;left:50px;width:180px;height:90px;overflow:auto"><div style="height:360px">Feed</div></div>')
    })
    assert.ok(cmd('click','#apply').ok)
    assert.ok(cmd('check','#copy','测试文案').matches)
    assert.equal(await active(),next.tabId)
    const count=()=>bg.locator('#apply').getAttribute('data-count')
    assert.equal(await count(),'1')
    await banner.evaluate(host=>host.click())
    await bg.mouse.move(90,280)
    await bg.mouse.wheel(0,70)
    await bg.waitForFunction(()=>document.querySelector('#feed').scrollTop>0,null,{timeout:2000})
    await bg.mouse.move(480,300)
    await bg.mouse.wheel(0,100)
    await bg.waitForFunction(()=>scrollY>0,null,{timeout:2000})
    assert.deepEqual(status().takenOver,[])
    await bg.mouse.click(90,200)
    assert.equal(await count(),'1','The first real click must only take over')
    await waitGroup('Awaiting return 1','orange')
    assert.throws(()=>cmd('click','#apply'),/taken over/i)
    await bg.locator('#apply').click({timeout:2500})
    assert.equal(await count(),'2','The next click should reach the page once')
    await clickBar(bg,'Give control back','TabTiller is paused')
    await waitGroup('▶ TabTiller · 1','purple')
    await banner.waitFor({state:'detached',timeout:3000})
    console.log('PASS scrolling and script clicks keep running, first pointer click only takes over')

    // A collapsed bar must not expose embedded controls to the first click.
    await bg.evaluate(()=>{
      const frame=document.createElement('iframe')
      frame.src='https://embedded.example/panel'
      frame.style.cssText='position:fixed;left:320px;top:140px'
      document.body.append(frame)
    })
    const embedded=bg.frameLocator('iframe').getByRole('tab')
    await embedded.waitFor({timeout:3000})
    await bg.bringToFront()
    await clickBar(bg,'Dismiss',working)
    assert.deepEqual(status().running,[next.tabId])
    const box=await embedded.boundingBox()
    await bg.mouse.click(box.x+box.width/2,box.y+box.height/2)
    assert.equal(await embedded.innerText(),'Ads')
    await waitGroup('Awaiting return 1','orange')
    await embedded.click({timeout:2500})
    assert.equal(await embedded.innerText(),'Enabled')
    await clickBar(bg,'Give control back','You’re in control')
    await waitGroup('▶ TabTiller · 1','purple')
    await banner.waitFor({state:'detached',timeout:3000})
    await bg.evaluate(()=>document.querySelector('iframe').remove())
    console.log('PASS a collapsed running bar still protects cross-origin frame controls')

    // Native modal dialogs render above even the maximum z-index.
    await bg.bringToFront()
    await banner.waitFor({timeout:3000})
    const modalBar=bg.locator('dialog > div[role="status"]')
    await bg.evaluate(()=>{
      const transient=document.createElement('dialog')
      document.body.append(transient)
      transient.showModal()
    })
    await modalBar.waitFor({timeout:2000})
    await bg.evaluate(()=>document.querySelector('dialog').remove())
    await banner.waitFor({timeout:2000})
    await bg.evaluate(()=>{
      const dialog=document.createElement('dialog')
      dialog.innerHTML='<button id="confirm">Confirm</button>'
      dialog.querySelector('button').onclick=()=>dialog.close()
      document.body.append(dialog)
      dialog.showModal()
    })
    const confirm=bg.locator('#confirm')
    const target=await confirm.boundingBox()
    await bg.mouse.click(target.x+target.width/2,target.y+target.height/2)
    assert.ok(await confirm.isVisible(),'A modal confirmation must not receive the takeover click')
    await waitGroup('Awaiting return 1','orange')
    await confirm.click({timeout:2500})
    await clickBar(bg,'Give control back','You’re in control')
    await waitGroup('▶ TabTiller · 1','purple')
    await banner.waitFor({state:'detached',timeout:3000})
    console.log('PASS takeover protects modal dialog controls')

    await bg.bringToFront()
    await clickBar(bg,'Take over',working)
    await waitGroup('Awaiting return 1','orange')
    assert.deepEqual(status().takenOver,[next.tabId])
    assert.throws(()=>cmd('fill','#copy','overwrite'),/taken over/i)
    console.log('PASS watching keeps work running until Take over is clicked')
    assert.match(await sw.evaluate(()=>chrome.action.getTitle({})),/Give control back/)
    // No extension panel is open. Only an explicit return resumes this tab.
    await clickBar(bg,'Give control back','You’re in control')
    await waitGroup('▶ TabTiller · 1','purple')
    await banner.waitFor({state:'detached',timeout:3000})
    assert.equal(await active(),initial)
    assert.deepEqual(status().running,[next.tabId])
    await bg.bringToFront()
    await clickBar(bg,'Take over')
    await waitGroup('Awaiting return 1','orange')
    await clickBar(bg,'Dismiss','You’re in control')
    await banner.waitFor({state:'detached',timeout:3000})
    assert.deepEqual(status().takenOver,[next.tabId])
    assert.equal(await active(),next.tabId)
    console.log('PASS in-page return restores the last non-task tab, dismiss leaves control with the user')
    await page.bringToFront()
    await page.goto(panel)
    await waitRunning(false)
    assert.deepEqual(status().takenOver,[next.tabId])
    assert.equal(await sw.evaluate(()=>chrome.action.getBadgeText({})),'!')
    for (const action of ['start','finish','cancel','frames'])
      assert.throws(()=>cli(action,key),/taken over/i)
    assert.throws(()=>cmd('fill','#copy','overwrite'),/taken over/i)
    await page.getByRole('button',{name:'Yours 1'}).click({timeout:3000})
    await page.click('#settings')
    await testLanguages.chooseLanguage(page,'zh-CN')
    await button('交还控制权').waitFor({timeout:3000})
    await waitGroup('待交还 1','orange')
    assert.deepEqual(status().takenOver,[next.tabId])
    assert.match(await page.locator('nav [aria-pressed=true]').innerText(),/已接管/)
    await page.click('#settings')
    await button('交还控制权').click({timeout:3000})
    await waitRunning(true)
    await waitGroup('▶ TabTiller · 1','purple')
    assert.equal(await active(),initial)
    assert.ok(cmd('check','#copy','测试文案').matches)
    await page.click('#settings')
    await testLanguages.chooseLanguage(page,'auto')
    await page.click('#settings')
    console.log('PASS direct takeover blocks CLI restart until explicit return, even across language changes')

    // A panel takeover remembers the previous foreground tab. A real side panel
    // stays visible when the selected tab changes, unlike our panel.html test tab.
    await button('Take over').click({timeout:3000})
    await page.waitForFunction(async id=>(await chrome.tabs.get(id)).active,next.tabId,{timeout:3000})
    await banner.waitFor({timeout:3000})
    assert.deepEqual(status().running,[])
    assert.deepEqual(status().takenOver,[next.tabId])
    // Playwright still has its own debugger. Check the extension's connection.
    await assert.rejects(sw.evaluate(tabId=>chrome.debugger.sendCommand({tabId},'Page.getLayoutMetrics'),next.tabId),/not attached/i)
    await bg.locator('#copy').fill('Manual edit')
    await giveBack.waitFor({timeout:3000})
    await giveBack.evaluate(b=>b.click())
    await waitRunning(true)
    await banner.waitFor({state:'detached',timeout:3000})
    assert.equal(await active(),initial)
    assert.deepEqual(status().takenOver,[])
    assert.equal(await title(),'▶ TabTiller · 1')
    assert.equal(await sw.evaluate(()=>chrome.action.getBadgeText({})),'1')
    assert.ok(cmd('check','#copy','Manual edit').matches)
    assert.equal(cmd('fill','#copy','After return').ok,true)
    console.log('PASS panel handback restores original tab, preserves edits and accepts new commands')

    // The page bar and a filtered side panel must agree after both transitions.
    await page.getByRole('button',{name:'Running 1'}).click()
    await bg.bringToFront()
    await clickBar(bg,'Take over',working)
    await giveBack.waitFor({timeout:3000})
    assert.match(await page.locator('nav [aria-pressed=true]').innerText(),/Yours/)
    await clickBar(bg,'Give control back','You’re in control')
    await waitRunning(true)
    await button('Take over').waitFor({timeout:3000})
    assert.match(await page.locator('nav [aria-pressed=true]').innerText(),/Running/)
    assert.equal(await active(),initial)
    console.log('PASS side panel follows explicit takeover and return from the page')

    // A pause/reconnect and panel reload cannot restart a manually held tab.
    await bg.bringToFront()
    await banner.waitFor({timeout:3000})
    await page.evaluate(()=>chrome.storage.local.set({overlay:false}))
    await banner.waitFor({state:'detached',timeout:3000})
    await bg.locator('#apply').click({timeout:2000})
    assert.equal(await count(),'3')
    assert.deepEqual(status().takenOver,[])
    await page.getByRole('button',{name:'Running 1'}).evaluate(b=>b.click())
    await button('Take over').evaluate(b=>b.click())
    await waitGroup('Awaiting return 1','orange')
    await giveBack.waitFor({timeout:3000})
    assert.match(await page.locator('nav [aria-pressed=true]').innerText(),/Yours/)
    await page.reload()
    await giveBack.waitFor({timeout:3000})
    assert.ok(await giveBack.isEnabled())
    assert.match(await page.locator('.manual small').innerText(),/this window.*new tab/)
    assert.equal(await banner.count(),0)
    await giveBack.evaluate(b=>b.click())
    await waitRunning(true)
    assert.equal(await active(),initial)
    await bg.bringToFront()
    await button('Take over').evaluate(b=>b.click())
    await waitGroup('Awaiting return 1','orange')
    await page.bringToFront()
    await page.evaluate(()=>chrome.storage.local.set({overlay:true}))
    await page.click('#link')
    await waitLink('Disconnected')
    assert.ok(await giveBack.isDisabled())
    await page.click('#link')
    await waitLink('Connected')
    assert.deepEqual(status().takenOver,[next.tabId])
    assert.throws(()=>mark('start',key),/taken over/i)
    // The bridge can disappear while Chrome is updating the title, after
    // debugger attachment but before handback is committed.
    await sw.evaluate(()=>{
      const update=chrome.tabGroups.update
      chrome.tabGroups.update=async (...args)=>{
        chrome.tabGroups.update=update
        const group=await update(...args)
        disconnect()
        return group
      }
    })
    await giveBack.click({timeout:3000})
    await waitLink('Disconnected')
    await page.click('#link')
    await waitLink('Connected')
    assert.deepEqual(status().takenOver,[next.tabId])
    await waitGroup('Awaiting return 1','orange')
    await button('End task').click({timeout:3000})
    await button('Start').waitFor({timeout:3000})
    await waitGroup('TabTiller','purple')
    assert.equal(await title(),'TabTiller')
    assert.deepEqual(status().takenOver,[])
    assert.deepEqual(status().running,[])
    await bg.bringToFront()
    assert.throws(()=>mark('start',key),/background/i)
    assert.equal(await banner.count(),0)
    await page.bringToFront()
    console.log('PASS user control survives reconnect, ending the task leaves it idle')

    const second=JSON.parse(cli('open','https://example.org/independent'))
    await waitLoaded([second.tabId])
    mark('start',key)
    mark('start',second.tabId)
    await bg.bringToFront()
    await clickBar(bg,'Take over',working)
    await page.bringToFront()
    await waitRunning(false)
    assert.deepEqual(status().running,[second.tabId])
    await waitGroup('Awaiting return 1','orange')
    assert.match(await title(),/▶ 1/)
    const finished=mark('finish',second.tabId)
    assert.equal(finished.overlay,false)
    assert.equal(finished.notified,false)
    assert.match(await title(),/Awaiting return 1/)
    const extra=JSON.parse(cli('open','https://example.org/extra-held'))
    await waitLoaded([extra.tabId])
    assert.match(await title(),/Awaiting return 1/)
    mark('start',extra.tabId)
    await sw.evaluate(id=>chrome.tabs.update(id,{active:true}),extra.tabId)
    await clickBar(ctx.pages().find(p=>p.url().endsWith('/extra-held')), 'Take over',working)
    await waitGroup('Awaiting return 2','orange')
    await page.bringToFront()
    await sw.evaluate(id=>chrome.tabs.remove(id),extra.tabId)
    await waitGroup('Awaiting return 1','orange')
    assert.deepEqual(status().takenOver,[next.tabId])
    mark('start',second.tabId)
    await sw.evaluate(id=>chrome.tabs.ungroup(id),next.tabId)
    await giveBack.waitFor({state:'detached',timeout:3000})
    await waitGroup('▶ TabTiller · 1','purple')
    assert.deepEqual(status().takenOver,[])
    assert.deepEqual(status().running,[second.tabId])
    assert.deepEqual(status().ids,[second.tabId])
    await sw.evaluate(({tabId,groupId})=>chrome.tabs.group({tabIds:[tabId],groupId}),next)
    assert.deepEqual(status().ids,[second.tabId])
    assert.deepEqual(status().takenOver,[])
    assert.throws(()=>mark('start',key),/outside the current TabTiller group/i)
    assert.equal(mark('cancel',second.tabId).remaining,0)
    console.log('PASS takeover is per tab and leaving the group drops the handback')

    // Leave only task tabs in this disposable window. Handing one back must
    // create exactly one ordinary tab without taking over its running sibling.
    const other=JSON.parse(cli('open','https://example.org/other'))
    await waitLoaded([other.tabId])
    mark('start',other.tabId)
    mark('start',second.tabId)
    const last=ctx.pages().find(p=>p.url().endsWith('/independent'))
    await last.bringToFront()
    await last.locator('html > div[role="status"]').waitFor({timeout:3000})
    await last.reload()
    await clickBar(last,'Take over',working)
    await waitGroup('Awaiting return 1','orange')
    await last.locator('html > div[role="status"]').waitFor({timeout:3000})
    await last.reload()
    await last.locator('html > div[role="status"]').waitFor({timeout:3000})
    assert.deepEqual(status().takenOver,[second.tabId])
    await sw.evaluate(ids=>chrome.tabs.remove(ids),[initial,...old,next.tabId])
    await clickBar(last,'Give control back')
    await waitGroup('▶ TabTiller · 2','purple')
    const now=await sw.evaluate(()=>chrome.tabs.query({}))
    assert.equal(now.length,3)
    assert.equal(now.find(t=>t.active).groupId,-1)
    assert.deepEqual(status().running.sort(),[second.tabId,other.tabId].sort())
    assert.deepEqual(status().takenOver,[])
    console.log('PASS one click creates a non-task tab only when necessary')
    await last.bringToFront()
    await last.locator('html > div[role="status"]').waitFor({timeout:3000})
    mark('cancel',second.tabId)
    await last.locator('html > div[role="status"]').waitFor({state:'detached',timeout:3000})
    assert.deepEqual(status().running,[other.tabId])
    assert.deepEqual(status().takenOver,[])
    console.log('PASS cancellation removes the live toolbar only for the affected tab')
    const finalTab=ctx.pages().find(p=>p.url().endsWith('/other'))
    await finalTab.evaluate(()=>{
      const done=document.createElement('button')
      done.id='after-finish'
      done.style.cssText='position:fixed;top:160px;left:100px'
      done.textContent='Continue'
      done.onclick=()=>done.textContent='Clicked'
      document.body.append(done)
    })
    // A slow renderer can apply an injection even after the worker timed out.
    // Deliver that stale frame after finish and check it cannot take over the UI.
    await sw.evaluate(id=>{
      const execute=chrome.scripting.executeScript
      globalThis.frameRequested=new Promise(resolve=>{
        chrome.scripting.executeScript=options=>{
          if (options.target.tabId!==id || options.func.name!=='renderTaskOverlay') return execute(options)
          chrome.scripting.executeScript=execute
          resolve()
          return new Promise(complete=>{
            globalThis.deliverFrame=async()=>complete(await execute(options))
          })
        }
      })
    },other.tabId)
    await finalTab.bringToFront()
    const finishNotice=finalTab.locator('html > div[role="status"]')
    await sw.evaluate(()=>Promise.race([globalThis.frameRequested,new Promise((_,reject)=>
      setTimeout(()=>reject(Error('No frame injection requested.')),3000))]))
    assert.equal(mark('finish',other.tabId).overlay,true)
    await sw.evaluate(()=>globalThis.deliverFrame())
    const afterFinish=finalTab.locator('#after-finish')
    await afterFinish.click({timeout:2000})
    assert.equal(await afterFinish.innerText(),'Clicked')
    await clickBar(finalTab,'Dismiss','TabTiller finished')
    await finishNotice.waitFor({state:'detached',timeout:1500})
    assert.deepEqual(status().running,[])
    console.log('PASS foreground finish replaces the frame with a dismissible, non-blocking confirmation')
  }else throw Error('Native host not connected')
 } finally {await ctx.close();install('uninstall');assert.ok(!fs.existsSync(path.join(home,'.local/bin/tabtiller')))}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(home,{recursive:true,force:true}))

const {chromium} = require('playwright')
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
  executablePath:process.env.CHROME,channel:'chromium',headless:true,env,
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
   await page.fill('input','https://example.org/'+suffix)
   await page.click('button[type=submit],form button')
   await page.waitForFunction(n=>document.querySelector('span').textContent.startsWith(n),suffix==='one'?'1':'2',{timeout:4000})
   assert.equal(await active(),initial)
  }
  const groups=await sw.evaluate(()=>chrome.tabGroups.query({}))
  assert.equal(groups.length,1)
  assert.equal(groups[0].title,'TabTiller')
  assert.equal(groups[0].color,'purple')
  assert.equal(await sw.evaluate(()=>chrome.runtime.getManifest().name),'TabTiller')
  assert.equal(await sw.evaluate(async()=> (await chrome.tabs.query({groupId:(await chrome.tabGroups.query({}))[0].id})).length),2)
  await page.fill('input','file:///tmp/test')
  await page.click('form button')
  await page.waitForFunction(()=>document.querySelector('output').textContent.includes('HTTP'),null,{timeout:3000})
  console.log('PASS panel, group reuse, focus, URL rejection',id)
  sw.on('console',m=>console.log(m.text()))
  if(await page.locator('div').innerText()!=='Connected') await page.click("#link")
  await page.waitForFunction(()=>document.querySelector('div').textContent==='Connected',null,{timeout:4000})
  if(await page.locator('div').innerText()==='Connected'){
    console.log(cli('status'),cli('open','https://example.org/three'))
    assert.equal(await active(),initial)
    assert.equal(JSON.parse(cli('status')).ids.length,3)
    assert.deepEqual(JSON.parse(from(home,'.agent-a','status')),JSON.parse(cli('status')))
    assert.equal(JSON.parse(from(home,'.agent-a','open','https://example.org/extra')).groupId,groups[0].id)
    assert.equal(await active(),initial)
    console.log('PASS different cwd and AGENT_HOME share group')
    await page.click('#link')
    await page.waitForFunction(()=>document.querySelector('div').textContent==='Disconnected')
    await new Promise(resolve=>setTimeout(resolve,900))
    assert.equal(await page.locator('#link').textContent(),'Connect')
    assert.throws(()=>cli('status'),/Disconnected/)
    await page.click('#link')
    await page.waitForFunction(()=>document.querySelector('div').textContent==='Connected',null,{timeout:4000})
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
    assert.equal(mark('finish',old[0]).remaining,1)
    assert.equal(await title(),'▶ TabTiller · 1')
    assert.equal(mark('finish',old[1]).notified,false)
    assert.equal(await title(),'✅ TabTiller')
    assert.equal(await active(),initial)
    console.log('PASS concurrent task labels, silent default, unchanged active tab')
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
    await bg.bringToFront()
    await new Promise(resolve=>setTimeout(resolve,200))
    assert.throws(()=>cmd('fill','#copy','overwrite'),/Start a task|taken over/)
    await page.bringToFront()
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    assert.equal(await sw.evaluate(()=>chrome.action.getBadgeText({})),'')
    await page.goto('chrome-extension://'+id+'/panel.html')
    mark('start',key)
    await page.getByRole('button',{name:'Take over'}).click({timeout:3000})
    await new Promise(resolve=>setTimeout(resolve,200))
    assert.equal(await active(),next.tabId)
    assert.deepEqual(JSON.parse(cli('status')).running,[])
    console.log('PASS user takeover, badge and side panel')
  }else throw Error('Native host not connected')
 } finally {await ctx.close();install('uninstall');assert.ok(!fs.existsSync(path.join(home,'.local/bin/tabtiller')))}
})().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>fs.rmSync(home,{recursive:true,force:true}))

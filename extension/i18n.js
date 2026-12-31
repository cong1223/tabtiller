// Chrome localizes the manifest. The panel and worker share the same packaged
// catalogs so that an explicit language can override Chrome without a restart.
const languages = {
  en:'English', 'zh-CN':'简体中文', 'zh-TW':'繁體中文', ja:'日本語', ko:'한국어',
  de:'Deutsch', fr:'Français', es:'Español', 'pt-BR':'Português (Brasil)'
}

function resolveLanguage(tag) {
  try {
    const locale = new Intl.Locale(tag.replaceAll('_','-')).maximize()
    if (locale.language === 'zh') return locale.script === 'Hant' ? 'zh-TW' : 'zh-CN'
    if (locale.language === 'pt') return 'pt-BR'
    if (Object.hasOwn(languages,locale.language)) return locale.language
  } catch { /* Unsupported language tag. */ }
  return 'en'
}

const catalogs = new Map()
function catalog(code) {
  if (!catalogs.has(code)) {
    const path = '_locales/'+code.replace('-','_')+'/messages.json'
    const load = fetch(chrome.runtime.getURL(path)).then(async response=>{
      if (!response.ok) throw Error('Missing TabTiller locale '+code)
      const entries = Object.entries(await response.json())
      return Object.fromEntries(entries.map(([key,entry])=>[key,entry.message]))
    }).catch(error=>{
      catalogs.delete(code)
      console.warn(error)
      return {}
    })
    catalogs.set(code,load)
  }
  return catalogs.get(code)
}

async function loadLanguage() {
  const {language} = await chrome.storage.local.get('language').catch(()=>({}))
  const choice = Object.hasOwn(languages,language) ? language : 'auto'
  const code = choice === 'auto' ? resolveLanguage(chrome.i18n.getUILanguage()) : choice
  const [english,local] = await Promise.all([catalog('en'),catalog(code)])
  const text = key=>local[key] || english[key] || chrome.i18n.getMessage(key)
  // Native messages stay in English for scripts. Keep unknown Chrome errors intact.
  const keys = new Map(Object.entries(english).map(([key,value])=>[value,key]))
  const error = message=>keys.has(message) ? text(keys.get(message)) : message
  return {choice,code,text,error}
}

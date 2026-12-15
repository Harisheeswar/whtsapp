const fs = require('node:fs')
const path = require('node:path')

const DEFAULT_CONFIG = {
  allowAnyEmbed: false,
  embedOrigins: ['http://127.0.0.1:38761', 'http://localhost:3000'],
  autoMarkSeen: true,
  defaultCountryCode: '',
  theme: 'light',
  apiToken: ''
}

const DEFAULT_TEMPLATES = [
  {
    id: 'welcome-default',
    name: 'Friendly Greeting',
    text: 'Hi {{name}}, hope you are doing well! Reaching out with a quick update.',
    createdAt: Date.now()
  }
]

function resolveDataDir(customDir) {
  if (customDir) return customDir
  if (process.env.DATA_DIR) return path.join(process.env.DATA_DIR, 'app-data')
  return path.join(process.env.LOCALAPPDATA || __dirname, 'PersonalWA', 'app-data')
}

function readJson(filePath, fallback) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

/**
 * Creates a lightweight JSON store for settings, bulk message templates, and campaign history.
 */
function createStore(customDir) {
  const dir = resolveDataDir(customDir)
  const files = {
    config: path.join(dir, 'config.json'),
    templates: path.join(dir, 'templates.json'),
    campaigns: path.join(dir, 'campaigns.json')
  }

  function getConfig() {
    const saved = readJson(files.config, {})
    return {
      ...DEFAULT_CONFIG,
      ...saved,
      embedOrigins: Array.isArray(saved.embedOrigins) ? saved.embedOrigins : [...DEFAULT_CONFIG.embedOrigins]
    }
  }

  function updateConfig(patch = {}) {
    const current = getConfig()
    const next = { ...current }
    if (typeof patch.allowAnyEmbed === 'boolean') next.allowAnyEmbed = patch.allowAnyEmbed
    if (Array.isArray(patch.embedOrigins)) {
      next.embedOrigins = patch.embedOrigins
        .map(v => String(v || '').trim())
        .filter(Boolean)
        .slice(0, 50)
    }
    if (typeof patch.autoMarkSeen === 'boolean') next.autoMarkSeen = patch.autoMarkSeen
    if (typeof patch.defaultCountryCode === 'string') {
      next.defaultCountryCode = patch.defaultCountryCode.replace(/\D+/g, '').slice(0, 5)
    }
    if (patch.theme === 'light' || patch.theme === 'dark') next.theme = patch.theme
    if (typeof patch.apiToken === 'string') next.apiToken = patch.apiToken.trim().slice(0, 128)
    writeJson(files.config, next)
    return next
  }

  function getTemplates() {
    const list = readJson(files.templates, null)
    if (!Array.isArray(list)) return [...DEFAULT_TEMPLATES]
    return list
  }

  function saveTemplate({ id, name, text }) {
    const cleanName = String(name || '').trim().slice(0, 80)
    const cleanText = String(text || '').trim().slice(0, 4096)
    if (!cleanName || !cleanText) throw Error('Template name and message text are required')
    const list = getTemplates()
    const existingIndex = id ? list.findIndex(t => t.id === id) : -1
    const entry = {
      id: existingIndex >= 0 ? id : 'tpl-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      name: cleanName,
      text: cleanText,
      createdAt: existingIndex >= 0 ? list[existingIndex].createdAt : Date.now(),
      updatedAt: Date.now()
    }
    if (existingIndex >= 0) list[existingIndex] = entry
    else list.unshift(entry)
    writeJson(files.templates, list.slice(0, 100))
    return entry
  }

  function deleteTemplate(id) {
    const list = getTemplates().filter(t => t.id !== id)
    writeJson(files.templates, list)
    return list
  }

  function getCampaignHistory() {
    const list = readJson(files.campaigns, [])
    return Array.isArray(list) ? list : []
  }

  function saveCampaignSummary(summary) {
    const list = getCampaignHistory().filter(c => c.id !== summary.id)
    list.unshift(summary)
    writeJson(files.campaigns, list.slice(0, 30))
    return list
  }

  return {
    dir,
    getConfig,
    updateConfig,
    getTemplates,
    saveTemplate,
    deleteTemplate,
    getCampaignHistory,
    saveCampaignSummary
  }
}

module.exports = { createStore, DEFAULT_CONFIG }

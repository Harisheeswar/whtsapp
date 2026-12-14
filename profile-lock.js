const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')

// Only for cold starts on Render's single-instance disk, after binding PORT.
// Never clear locks on a shared filesystem or during a browser restart.
function recoverRenderLock(session, procRoot = '/proc') {
  const lock = path.join(session, 'SingletonLock')
  let owner
  try {
    owner = fs.readlinkSync(lock)
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EINVAL') return false
    throw err
  }
  const match = /^(.+)-(\d+)$/.exec(owner)
  if (!match) return false
  // A live socket or a local Chromium using this profile takes precedence
  // over hostname/PID checks. Container PIDs can be reused across deployments.
  try {
    fs.statSync(path.join(session, 'SingletonSocket'))
    return false
  } catch (err) {
    if (err.code !== 'ENOENT') return false
  }
  for (const pid of fs.readdirSync(procRoot).filter(name => /^\d+$/.test(name))) {
    if (match[1] === os.hostname() && pid === match[2]) return false
    try {
      const args = fs.readFileSync(path.join(procRoot, pid, 'cmdline'), 'utf8').split('\0')
      if (args.includes('--user-data-dir=' + session) || args.includes(session)) return false
    } catch (err) {
      if (err.code !== 'ENOENT') return false
    }
  }
  if (fs.readlinkSync(lock) !== owner) return false
  fs.unlinkSync(lock)
  return true
}

module.exports = { recoverRenderLock }

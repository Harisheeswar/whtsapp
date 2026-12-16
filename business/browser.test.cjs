'use strict'
// Run from the repository after installing its root Puppeteer dependency.
const assert = require('node:assert/strict')
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const create = require('./server.cjs')
async function main() {
  const puppeteer = require('puppeteer')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-ui-'))
  const server = create(dir, {})
  let browser
  try {
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || undefined })
    const p = await browser.newPage(),
      errors = []
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto('http://127.0.0.1:' + server.address().port)
    await p.waitForSelector('form[data-action=demo]')
    await p.type('[name=password]', 'fictional-demo-password')
    await p.click('button.primary')
    await p.waitForSelector('main')
    for (const width of [1440, 390]) {
      await p.setViewport({ width, height: 840 })
      for (const title of [
        'Overview',
        'Inbox',
        'Customers',
        'Orders',
        'Schedule',
        'Automations',
        'Reports',
        'Team',
        'Settings',
      ]) {
        await p.click('[data-do=nav][data-value="' + title + '"]')
        await p.waitForFunction(
          (s) => document.querySelector('main h1').textContent.includes(s),
          {},
          title === 'Overview' ? 'Good day' : title,
        )
        assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), title)
      }
    }
    await p.click('[data-do=new]')
    await p.type('[name=name]', 'Demo Store')
    await p.type('dialog [name=body]', 'Order status please')
    await p.click('dialog button.primary')
    await p.waitForFunction(() =>
      document.querySelector('.thread')?.textContent.includes('Order status please'),
    )
    assert.deepEqual(errors, [])
  } finally {
    if (browser) await browser.close()
    server.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch((err) => {
  console.error(err)
  process.exitCode = 1
})

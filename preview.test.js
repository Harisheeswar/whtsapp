'use strict'
const assert = require('node:assert/strict')
const vm = require('node:vm')
const source = require('node:fs').readFileSync('public/app.js', 'utf8')
const make = (tag, text) => ({
  tag, text, children: [],
  append(...items) { this.children.push(...items) },
  insertBefore(item) { this.children.push(item) },
  replaceWith(item) { this.replacement = item },
})
async function test() {
  let media
  const context = { make, Blob, URL, atob, window: {}, enc: encodeURIComponent,
    $: () => ({}), api: async () => media }
  vm.runInNewContext(source.slice(source.indexOf('const previews ='), source.indexOf('function ticks(')), context)
  for (const [mime, body, tag] of [
    ['application/pdf', '%PDF-demo', 'object'], ['image/png', 'image', 'img'],
    ['audio/ogg', 'audio', 'audio'], ['video/mp4', 'video', 'video'],
    ['text/html', '<script>', undefined], ['image/svg+xml', '<svg>', undefined],
    ['application/pdf', '<html>', undefined],
  ]) {
    media = { mimetype: mime, data: Buffer.from(body).toString('base64') }
    const card = context.attachmentCard({ id: 'one', type: 'document' })
    await card.children[1].onclick()
    assert.equal(card.children[2]?.tag, tag)
    const url = card.children[1].replacement.href
    assert.match(url, /^blob:/)
    context.clearPreviews()
    await assert.rejects(fetch(url))
  }
  assert.equal(context.attachmentCard({ restricted: true }).children.length, 0)
  console.log('Attachment rendering logic passed')
}
test().catch(err => { console.error(err); process.exitCode = 1 })

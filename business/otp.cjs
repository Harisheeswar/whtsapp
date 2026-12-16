'use strict'
const crypto = require('node:crypto')
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
function secret() {
  const bytes = crypto.randomBytes(32)
  return Array.from(bytes, (b) => alphabet[b & 31]).join('')
}
function code(value, step) {
  const bits = Array.from(value, (ch) => alphabet.indexOf(ch).toString(2).padStart(5, '0')).join('')
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const mac = crypto.createHmac('sha1', key).update(counter).digest()
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1000000).padStart(6, '0')
}
function verify(record, input) {
  if (!/^\d{6}$/.test(String(input))) return false
  const now = Math.floor(Date.now() / 30000)
  for (const step of [now - 1, now, now + 1]) {
    if (
      step > (record.last || 0) &&
      crypto.timingSafeEqual(Buffer.from(code(record.key, step)), Buffer.from(String(input)))
    ) {
      record.last = step
      return true
    }
  }
  return false
}
module.exports = { secret, code, verify }

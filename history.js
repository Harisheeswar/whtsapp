// SQLite's empty filename creates a private temporary database, removed on close.
// Keep the phone's message keys for pagination without storing chat data in Atlas.
const { DatabaseSync } = require('node:sqlite')
const { serialize, deserialize } = require('node:v8')
class History {
  constructor() {
    const db = this.db = new DatabaseSync('')
    db.exec(`PRAGMA cache_size=-2048;
      CREATE TABLE messages(id TEXT PRIMARY KEY, chat TEXT, ts INTEGER, data BLOB);
      CREATE INDEX byChat ON messages(chat,ts,id);
      CREATE INDEX byTime ON messages(ts,id);`)
    this.upsert = db.prepare('INSERT OR REPLACE INTO messages VALUES(?,?,?,?)')
    this.insert = db.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?)')
    this.find = db.prepare('SELECT data FROM messages WHERE id=?')
    this.first = db.prepare('SELECT data FROM messages WHERE chat=? ORDER BY ts,id LIMIT 1')
    this.range = db.prepare('SELECT data FROM messages WHERE chat=? AND ts>=? AND ts<? ORDER BY ts DESC,id DESC LIMIT ? OFFSET ?')
    this.count = db.prepare('SELECT count(*) AS n FROM messages WHERE chat=?')
  }
  put(id, chat, row, historical) {
    const ts = Number(row.messageTimestamp || 0)
    return (historical ? this.insert : this.upsert).run(id, chat, ts,
      serialize({ ...row, messageTimestamp: ts })).changes
  }
  get(id) {
    const item = this.find.get(id)
    return item && deserialize(item.data)
  }
  page(chat, limit, offset, start = 0, end = Number.MAX_SAFE_INTEGER) {
    return this.range.all(chat, start, end, limit, offset).reverse().map(r => deserialize(r.data))
  }
  *scan(chat) {
    const sql = 'SELECT data FROM messages' + (chat ? ' WHERE chat=?' : '') + ' ORDER BY ts DESC,id DESC'
    for (const row of this.db.prepare(sql).iterate(...(chat ? [chat] : []))) yield deserialize(row.data)
  }
  oldest(chat) {
    const item = this.first.get(chat)
    return item && deserialize(item.data)
  }
  remove(id) { this.db.prepare('DELETE FROM messages WHERE id=?').run(id) }
  *ids(chat) {
    for (const row of this.db.prepare('SELECT id FROM messages WHERE chat=?').iterate(chat)) yield row.id
  }
  drop(chat) { this.db.prepare('DELETE FROM messages WHERE chat=?').run(chat) }
  close() { this.db.close() }
}
module.exports = History

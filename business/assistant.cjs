'use strict'
// Local newline-delimited JSON-RPC. Only aggregate data can leave Protocal.
const readline = require('node:readline')
const tool = {
  name: 'relay_summary',
  description:
    'Read aggregate ticket counts, pending payments in INR and scheduled job count. No personal details.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
}
async function handle(msg) {
  if (msg.id === undefined) return
  const reply = { jsonrpc: '2.0', id: msg.id }
  if (msg.method === 'initialize')
    reply.result = {
      protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(
        msg.params?.protocolVersion,
      )
        ? msg.params.protocolVersion
        : '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'relay-reports', version: '1.0.0' },
    }
  else if (msg.method === 'ping') reply.result = {}
  else if (msg.method === 'tools/list') reply.result = { tools: [tool] }
  else if (msg.method === 'tools/call' && msg.params?.name === tool.name) {
    try {
      const r = await fetch('http://127.0.0.1:4180/reports/summary', {
        headers: { Authorization: 'Bearer ' + process.env.RELAY_REPORT_KEY },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      })
      if (!r.ok) throw Error()
      reply.result = { content: [{ type: 'text', text: JSON.stringify(await r.json()) }] }
    } catch {
      reply.result = {
        isError: true,
        content: [{ type: 'text', text: 'Start Protocal and check RELAY_REPORT_KEY.' }],
      }
    }
  } else reply.error = { code: -32601, message: 'Unsupported operation' }
  return reply
}
if (require.main === module)
  readline.createInterface({ input: process.stdin }).on('line', async (line) => {
    try {
      const result = await handle(JSON.parse(line))
      if (result) console.log(JSON.stringify(result))
    } catch {
      console.log(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Invalid request' },
        }),
      )
    }
  })
module.exports = handle

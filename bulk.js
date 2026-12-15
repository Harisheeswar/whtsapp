const crypto = require('node:crypto')
const { interpolateTemplate, resolveChatTarget } = require('./core')

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// An explicit 0 is respected; a blank or non-numeric value uses the default.
function seconds(value, fallback) {
  const n = value === '' || value === null || value === undefined ? NaN : Number(value)
  return Number.isFinite(n) ? Math.max(0, n) : fallback
}

function randomBetween(minMs, maxMs) {
  const lo = Math.max(0, Number(minMs) || 0)
  const hi = Math.max(lo, Number(maxMs) || lo)
  return lo + Math.floor(Math.random() * (hi - lo + 1))
}

/**
 * Manages bulk WhatsApp messaging campaigns with pacing, pause/resume/cancel,
 * template variables, media attachments, and live blue-tick (ack) tracking.
 */
function createBulkManager(client, assistant, deps = {}) {
  const store = deps.store
  const emit = typeof deps.emit === 'function' ? deps.emit : () => {}
  const sleepFn = deps.sleep || sleep

  const campaigns = new Map()
  const messageIndex = new Map() // messageId -> { campaignId, itemIndex }

  function summarize(c) {
    const counts = { total: c.items.length, pending: 0, sent: 0, delivered: 0, read: 0, failed: 0 }
    for (const item of c.items) {
      if (item.status === 'failed') counts.failed++
      else if (item.status === 'pending' || item.status === 'sending') counts.pending++
      else {
        counts.sent++
        if (item.ack >= 2) counts.delivered++
        if (item.ack >= 3) counts.read++
      }
    }
    return {
      id: c.id,
      name: c.name,
      state: c.state,
      createdAt: c.createdAt,
      startedAt: c.startedAt,
      finishedAt: c.finishedAt,
      minDelayMs: c.minDelayMs,
      maxDelayMs: c.maxDelayMs,
      batchSize: c.batchSize,
      batchPauseMs: c.batchPauseMs,
      template: c.template,
      hasMedia: Boolean(c.media),
      counts,
      items: c.items
    }
  }

  function broadcast(campaign) {
    emit('bulk_update', summarize(campaign))
  }

  async function waitWhilePaused(campaign) {
    while (campaign.state === 'paused') {
      await sleepFn(250)
    }
  }

  async function runCampaign(campaign) {
    campaign.state = 'running'
    campaign.startedAt = Date.now()
    broadcast(campaign)

    const cfg = store ? store.getConfig() : {}
    let processedInBatch = 0

    for (let i = 0; i < campaign.items.length; i++) {
      await waitWhilePaused(campaign)
      if (campaign.state === 'cancelled') break

      const item = campaign.items[i]
      if (item.status !== 'pending') continue

      item.status = 'sending'
      broadcast(campaign)

      try {
        const targetId = await resolveChatTarget(client, item.target, cfg.defaultCountryCode)
        item.chatId = targetId
        const renderedText = interpolateTemplate(campaign.template, {
          name: item.name || item.target,
          phone: item.target,
          ...(item.vars || {}),
          ...(item.vars?.name ? {} : { name: item.name || item.target })
        })

        const sent = await assistant.sendMessage({
          chatId: targetId,
          text: renderedText,
          media: campaign.media || null,
          options: { linkPreview: true, sendSeen: false }
        })

        item.status = 'sent'
        item.messageId = sent.id
        item.ack = typeof sent.ack === 'number' ? sent.ack : 1
        item.sentAt = Date.now()
        item.error = null
        if (sent.id) {
          messageIndex.set(sent.id, { campaignId: campaign.id, itemIndex: i })
        }
      } catch (err) {
        item.status = 'failed'
        item.error = err?.message || 'Send failed'
        item.sentAt = Date.now()
      }

      processedInBatch++
      broadcast(campaign)

      const hasMore = i < campaign.items.length - 1
      if (hasMore && campaign.state === 'running') {
        const delayMs =
          campaign.batchSize > 0 && processedInBatch % campaign.batchSize === 0 && campaign.batchPauseMs > 0
            ? campaign.batchPauseMs
            : randomBetween(campaign.minDelayMs, campaign.maxDelayMs)
        if (delayMs > 0) {
          let remaining = delayMs
          while (remaining > 0 && campaign.state === 'running') {
            const step = Math.min(remaining, 300)
            await sleepFn(step)
            remaining -= step
          }
        }
      }
    }

    if (campaign.state !== 'cancelled') {
      campaign.state = 'completed'
    }
    campaign.finishedAt = Date.now()
    const summary = summarize(campaign)
    if (store) {
      store.saveCampaignSummary({
        id: summary.id,
        name: summary.name,
        state: summary.state,
        createdAt: summary.createdAt,
        startedAt: summary.startedAt,
        finishedAt: summary.finishedAt,
        counts: summary.counts
      })
    }
    broadcast(campaign)
  }

  function startCampaign(payload = {}) {
    const recipients = Array.isArray(payload.recipients) ? payload.recipients : []
    if (!recipients.length) throw Error('At least one recipient is required')
    if (recipients.length > 2000) throw Error('Maximum 2000 recipients per campaign')
    const template = String(payload.template || '')
    if (!template.trim() && !payload.media) throw Error('Message template or media attachment is required')

    // Prevent two active campaigns colliding on WhatsApp Web queue
    for (const c of campaigns.values()) {
      if (c.state === 'running' || c.state === 'paused') {
        throw Error('Another bulk campaign is already active. Pause/cancel or wait for it to finish.')
      }
    }

    const id = 'cmp-' + crypto.randomUUID().slice(0, 8)
    const items = recipients.map((r, idx) => {
      if (typeof r === 'string') {
        return { index: idx, target: r.trim(), name: r.trim(), vars: {}, status: 'pending', ack: null, messageId: null, chatId: null, error: null, sentAt: null, updatedAt: null }
      }
      const target = String(r.chatId || r.phone || r.target || '').trim()
      return {
        index: idx,
        target,
        name: String(r.name || target).trim(),
        vars: r.vars && typeof r.vars === 'object' ? r.vars : r,
        status: target ? 'pending' : 'failed',
        ack: null,
        messageId: null,
        chatId: null,
        error: target ? null : 'Empty recipient',
        sentAt: null,
        updatedAt: null
      }
    })

    const minDelayMs = seconds(payload.minDelaySec, 4) * 1000
    const maxDelayMs = Math.max(minDelayMs, seconds(payload.maxDelaySec, 8) * 1000)

    const campaign = {
      id,
      name: String(payload.name || 'Campaign ' + new Date().toLocaleTimeString()).trim().slice(0, 80),
      state: 'queued',
      createdAt: Date.now(),
      startedAt: null,
      finishedAt: null,
      minDelayMs,
      maxDelayMs,
      batchSize: Math.max(0, Number(payload.batchSize ?? 0)),
      batchPauseMs: seconds(payload.batchPauseSec, 30) * 1000,
      template,
      media: payload.media || null,
      items
    }

    campaigns.set(id, campaign)
    runCampaign(campaign).catch(err => {
      campaign.state = 'failed'
      campaign.error = err?.message || 'Unexpected error'
      broadcast(campaign)
    })

    return summarize(campaign)
  }

  function controlCampaign(id, action) {
    const campaign = campaigns.get(id)
    if (!campaign) throw Error('Campaign not found')
    if (action === 'pause' && campaign.state === 'running') campaign.state = 'paused'
    else if (action === 'resume' && campaign.state === 'paused') campaign.state = 'running'
    else if (action === 'cancel' && (campaign.state === 'running' || campaign.state === 'paused' || campaign.state === 'queued')) {
      campaign.state = 'cancelled'
      for (const item of campaign.items) {
        if (item.status === 'pending') {
          item.status = 'failed'
          item.error = 'Cancelled'
        }
      }
    }
    broadcast(campaign)
    return summarize(campaign)
  }

  function handleMessageAck(messageId, ack) {
    const ref = messageIndex.get(messageId)
    if (!ref) return false
    const campaign = campaigns.get(ref.campaignId)
    if (!campaign) return false
    const item = campaign.items[ref.itemIndex]
    if (!item) return false
    if (typeof ack === 'number' && (item.ack === null || ack > item.ack || ack < 0)) {
      item.ack = ack
      item.updatedAt = Date.now()
      broadcast(campaign)
      return true
    }
    return false
  }

  function getCampaign(id) {
    const c = campaigns.get(id)
    return c ? summarize(c) : null
  }

  function listCampaigns() {
    return Array.from(campaigns.values())
      .map(summarize)
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  return {
    startCampaign,
    controlCampaign,
    handleMessageAck,
    getCampaign,
    listCampaigns
  }
}

module.exports = { createBulkManager }

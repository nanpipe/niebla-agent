'use strict'

/**
 * Lee el webhook de WhatsApp Cloud API (con Coexistencia) y devuelve eventos simples.
 *
 *  - { kind: 'message', id, from, type, text, mediaId, mime, ts }  mensaje del cliente
 *  - { kind: 'echo', id, to, ts, texto }  mensaje enviado desde la app WhatsApp Business (equipo)
 *  - { kind: 'status', id, status, to } estado de un mensaje que mandamos
 *  - { kind: 'history', id, wa, mensajes[], progress } historial de la app (sincronización única)
 */
function parseWebhook (body) {
  const out = []
  if (!body || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return out
  for (const entry of body.entry) {
    for (const change of entry.changes || []) {
      const v = change.value || {}
      if (change.field === 'messages') {
        for (const m of v.messages || []) out.push(message(m, v.contacts))
        for (const s of v.statuses || []) {
          out.push({ kind: 'status', id: String(s.id || ''), status: String(s.status || ''), to: digits(s.recipient_id) })
        }
      } else if (change.field === 'history') {
        // Historial de la app (Coexistencia, hasta 180 días): un evento por conversación y bloque.
        for (const h of v.history || []) {
          if (h.errors) out.push({ kind: 'history_error', id: `herr:${(h.errors[0] || {}).code}`, code: (h.errors[0] || {}).code })
          const md = h.metadata || {}
          for (const t of h.threads || []) {
            const wa = digits(t.id)
            const mensajes = (t.messages || []).map(m => ({
              mid: String(m.id || ''),
              rol: digits(m.from) === wa ? 'cliente' : 'equipo',
              texto: m.type === 'text' ? (m.text && m.text.body) || '' : `[${m.type}]${m[m.type] && m[m.type].caption ? ' ' + m[m.type].caption : ''}`,
              ts: Number(m.timestamp) || 0
            }))
            out.push({ kind: 'history', id: `h:${wa}:${md.phase}:${md.chunk_order}:${mensajes.length}`, wa, mensajes, progress: md.progress })
          }
        }
      } else if (change.field === 'smb_message_echoes') {
        for (const e of v.message_echoes || []) {
          const texto = e.type === 'text' ? (e.text && e.text.body) || '' : `[${e.type || 'mensaje'}]${e[e.type] && e[e.type].caption ? ' ' + e[e.type].caption : ''}`
          out.push({ kind: 'echo', id: String(e.id || ''), to: digits(e.to), ts: Number(e.timestamp) || 0, texto })
        }
      }
    }
  }
  return out.filter(e => e.id)
}

function message (m, contacts = []) {
  // Con usuarios de WhatsApp (BSUID) a veces no llega `from`: se busca el número en contacts.
  let from = digits(m.from)
  if (!from) {
    const uid = m.from_user_id || m.user_id || ''
    const c = (contacts || []).find(c => uid && c.user_id === uid) || (contacts || []).find(c => c.wa_id) || {}
    from = digits(c.wa_id)
    if (!from) console.error('mensaje sin número; campos:', Object.keys(m).join(','), '| contacto:', Object.keys((contacts || [])[0] || {}).join(','))
  }
  const type = String(m.type || '')
  const media = ['image', 'document', 'audio', 'video', 'sticker'].includes(type) ? (m[type] || {}) : {}
  let text = ''
  if (type === 'text') text = m.text?.body || ''
  else if (type === 'button') text = m.button?.text || ''
  else if (type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || ''
  else if (type === 'reaction') text = m.reaction?.emoji || ''
  else if (media.caption) text = media.caption
  return {
    kind: 'message',
    id: String(m.id || ''),
    from,
    type,
    text: String(text).slice(0, 4000),
    mediaId: media.id ? String(media.id) : '',
    mime: media.mime_type ? String(media.mime_type) : '',
    ts: Number(m.timestamp) || 0
  }
}

function digits (v) {
  return String(v || '').replace(/\D+/g, '')
}

/** Para los registros: nunca el número completo. */
function maskPhone (p) {
  const d = digits(p)
  return d.length > 4 ? '…' + d.slice(-4) : '…'
}

module.exports = { parseWebhook, digits, maskPhone }

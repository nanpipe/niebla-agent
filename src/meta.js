'use strict'

/**
 * Lee el webhook de WhatsApp Cloud API (con Coexistencia) y devuelve eventos simples.
 *
 *  - { kind: 'message', id, from, perfil, type, text, mediaId, mime, ts }  mensaje del cliente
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
          out.push({ kind: 'status', id: String(s.id || ''), status: String(s.status || ''), error: String(s.errors?.[0]?.title || ''), to: waId(s.recipient_id || s.recipient_user_id) })
        }
      } else if (change.field === 'history') {
        // Historial de la app (Coexistencia, hasta 180 días): un evento por conversación y bloque.
        for (const h of v.history || []) {
          if (h.errors) out.push({ kind: 'history_error', id: `herr:${(h.errors[0] || {}).code}`, code: (h.errors[0] || {}).code })
          const md = h.metadata || {}
          for (const t of h.threads || []) {
            const wa = waId(t.id)
            const mensajes = (t.messages || []).map(m => ({
              mid: String(m.id || ''),
              rol: [digits(m.from), waId(m.from_user_id)].includes(wa) ? 'cliente' : 'equipo',
              texto: m.type === 'text' ? (m.text && m.text.body) || '' : `[${m.type}]${m[m.type] && m[m.type].caption ? ' ' + m[m.type].caption : ''}`,
              ts: Number(m.timestamp) || 0
            }))
            out.push({ kind: 'history', id: `h:${wa}:${md.phase}:${md.chunk_order}:${mensajes.length}`, wa, mensajes, progress: md.progress })
          }
        }
      } else if (change.field === 'smb_message_echoes') {
        for (const e of v.message_echoes || []) {
          const texto = e.type === 'text' ? (e.text && e.text.body) || '' : `[${e.type || 'mensaje'}]${e[e.type] && e[e.type].caption ? ' ' + e[e.type].caption : ''}`
          out.push({ kind: 'echo', id: String(e.id || ''), to: waId(e.to) || waId(e.to_user_id), ts: Number(e.timestamp) || 0, texto })
        }
      }
    }
  }
  return out.filter(e => e.id)
}

function message (m, contacts = []) {
  // Quien escribe con nombre de usuario (@) puede llegar sin número: el número sale de contacts
  // si Meta lo manda; si no, el chat se lleva con su BSUID (Meta acepta responderle con él).
  let from = digits(m.from)
  if (!from) {
    const uid = m.from_user_id || m.user_id || ''
    const c = (contacts || []).find(c => uid && c.user_id === uid) || (contacts || []).find(c => c.wa_id) || {}
    from = digits(c.wa_id) || waId(uid)
    if (!from) console.error('mensaje sin número ni BSUID; campos:', Object.keys(m).join(','))
  }
  const type = String(m.type || '')
  const media = ['image', 'document', 'audio', 'video', 'sticker'].includes(type) ? (m[type] || {}) : {}
  let text = ''
  if (type === 'text') text = m.text?.body || ''
  else if (type === 'button') text = m.button?.payload || m.button?.text || '' // el payload dice de qué producto es
  else if (type === 'interactive') text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || ''
  else if (type === 'reaction') text = m.reaction?.emoji || ''
  else if (media.caption) text = media.caption
  // Nombre de perfil: solo el del contacto que escribió (Meta puede mandar varios en un webhook).
  const who = (contacts || []).find(c => (c.wa_id && digits(c.wa_id) === from) || (c.user_id && [from, m.from_user_id].includes(c.user_id)))
  return {
    kind: 'message',
    id: String(m.id || ''),
    from,
    perfil: String(who?.profile?.name || '').slice(0, 190),
    type,
    text: String(text).slice(0, 4000),
    mediaId: media.id ? String(media.id) : '',
    mime: media.mime_type ? String(media.mime_type) : '',
    ts: Number(m.timestamp) || 0
  }
}

const BSUID = /^[A-Z]{2}\.(ENT\.)?[A-Za-z0-9]{1,128}$/

/** Número (solo dígitos) o BSUID de Meta (CO.123…) tal cual. */
function waId (v) {
  const s = String(v || '').trim()
  return BSUID.test(s) ? s : digits(s)
}

function digits (v) {
  return String(v || '').replace(/\D+/g, '')
}

/** Para los registros: nunca el número completo. */
function maskPhone (p) {
  const d = BSUID.test(String(p || '').trim()) ? String(p).trim() : digits(p)
  return d.length > 4 ? '…' + d.slice(-4) : '…'
}

module.exports = { waId, parseWebhook, digits, maskPhone }

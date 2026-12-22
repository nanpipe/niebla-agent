'use strict'

/**
 * WhatsApp Cloud API (Graph): enviar texto e imágenes, bajar archivos que manda el cliente.
 * Las fotos se suben a Meta (/media) en vez de pasar el enlace: así también sirven las de
 * staging, que está detrás de una clave de carpeta que Meta no tiene.
 */
const MEDIA_TTL = 25 * 24 * 3600 * 1000 // Meta guarda los medios 30 días
const MAX_DOWNLOAD = 5 * 1024 * 1024

function createWhatsapp ({ token, phoneId, version = 'v23.0', fetchImpl = fetch, onSent = () => {} }) {
  const graph = `https://graph.facebook.com/${version}`
  const auth = { authorization: `Bearer ${token}` }
  const mediaCache = new Map() // url → { id, at }

  async function api (path, init) {
    const res = await fetchImpl(`${graph}${path}`, { ...init, headers: { ...auth, ...(init.headers || {}) }, signal: AbortSignal.timeout(20000) })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`Graph ${res.status}: ${data?.error?.message || 'error'}`)
    return data
  }

  async function send (to, payload) {
    const data = await api(`/${phoneId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Usuarios con @ sin número: se les responde con su BSUID en `recipient` (no en `to`).
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...(/^\d+$/.test(to) ? { to } : { recipient: to }), ...payload })
    })
    const id = data?.messages?.[0]?.id
    if (id) onSent(id)
    return id
  }

  const sendText = (to, text) => send(to, { type: 'text', text: { body: String(text).slice(0, 4096), preview_url: true } })

  /** Id de Meta de una foto de la tienda. @param getFile async () => ({ buffer, mime }) para subirla si no está en caché */
  async function uploadImage (url, getFile) {
    let cached = mediaCache.get(url)
    if (!cached || Date.now() - cached.at > MEDIA_TTL) {
      const { buffer, mime } = await getFile(url)
      const form = new FormData()
      form.append('messaging_product', 'whatsapp')
      form.append('type', mime)
      form.append('file', new Blob([buffer], { type: mime }), 'foto')
      const data = await api(`/${phoneId}/media`, { method: 'POST', body: form })
      cached = { id: data.id, at: Date.now() }
      mediaCache.set(url, cached)
    }
    return cached.id
  }

  async function sendImage (to, url, caption, getFile) {
    const id = await uploadImage(url, getFile)
    return send(to, { type: 'image', image: { id, caption: caption ? String(caption).slice(0, 1000) : undefined } })
  }

  /** Plantilla aprobada por Meta: lo único que se puede mandar fuera de la ventana de 24 h. */
  const sendTemplate = (to, name, components, code = 'es') => send(to, { type: 'template', template: { name, language: { code }, components } })

  /** Baja un archivo que mandó el cliente (máx. 5 MB). */
  async function download (mediaId) {
    const meta = await api(`/${mediaId}`, { method: 'GET' })
    if (Number(meta.file_size) > MAX_DOWNLOAD) throw new Error('Archivo muy grande')
    const res = await fetchImpl(meta.url, { headers: auth, signal: AbortSignal.timeout(30000) })
    if (!res.ok) throw new Error(`Descarga ${res.status}`)
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length > MAX_DOWNLOAD) throw new Error('Archivo muy grande')
    return { buffer, mime: String(meta.mime_type || res.headers.get('content-type') || '') }
  }

  function markRead (messageId) {
    return api(`/${phoneId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: messageId })
    }).catch(() => {})
  }

  return { sendText, sendImage, uploadImage, sendTemplate, download, markRead }
}

module.exports = { createWhatsapp }

'use strict'

const crypto = require('node:crypto')

/**
 * Cliente de los endpoints del módulo `whatsapp` del plugin (/wp-json/niebla/v1/agente/*).
 * Firma igual que NBL_WA_Auth: HMAC-SHA256("ts\nnonce\nruta\ncuerpo", NBL_AGENT_SECRET).
 * Si hay STAGING_USER/STAGING_PASS, manda además la clave de carpeta de staging (Basic).
 */
function sign (ts, nonce, route, body, secret) {
  return crypto.createHmac('sha256', secret).update(`${ts}\n${nonce}\n${route}\n${body}`).digest('hex')
}

function createWp ({ baseUrl, secret, basicUser = '', basicPass = '', fetchImpl = fetch, timeoutMs = 20000 }) {
  const base = String(baseUrl || '').replace(/\/+$/, '')
  const basic = basicUser ? 'Basic ' + Buffer.from(`${basicUser}:${basicPass}`).toString('base64') : ''

  async function call (path, payload = {}) {
    const route = `/niebla/v1/agente/${path}`
    const body = JSON.stringify(payload)
    const ts = String(Math.floor(Date.now() / 1000))
    const nonce = crypto.randomBytes(16).toString('hex')
    const headers = {
      'content-type': 'application/json',
      'x-nbl-ts': ts,
      'x-nbl-nonce': nonce,
      'x-nbl-sig': sign(ts, nonce, route, body, secret)
    }
    if (basic) headers.authorization = basic
    const res = await fetchImpl(`${base}/wp-json${route}`, { method: 'POST', headers, body, signal: AbortSignal.timeout(timeoutMs) })
    let data
    try {
      data = await res.json()
    } catch {
      data = { ok: false, error: `Respuesta inválida de la tienda (${res.status}).` }
    }
    if (!res.ok && data && data.ok !== false) data = { ok: false, error: `Error ${res.status}` }
    return data
  }

  /** Descarga un archivo de la tienda (fotos de producto), con la clave de staging si hace falta. */
  async function download (url) {
    const u = new URL(url)
    if (u.origin !== new URL(base).origin) throw new Error('URL fuera de la tienda')
    const res = await fetchImpl(url, { headers: basic ? { authorization: basic } : {}, signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`Foto no disponible (${res.status})`)
    return { buffer: Buffer.from(await res.arrayBuffer()), mime: res.headers.get('content-type') || 'image/jpeg' }
  }

  return { call, download, base }
}

module.exports = { createWp, sign }

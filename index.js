'use strict'

const Anthropic = require('@anthropic-ai/sdk')
const { loadConfig, shouldHandle, applyRemote } = require('./src/config')
const { createApp } = require('./src/app')
const { createWp } = require('./src/wp')
const { createWhatsapp } = require('./src/whatsapp')
const { createAgent } = require('./src/agent')

const config = loadConfig()
const env = process.env

if (!config.appSecret) console.warn('META_APP_SECRET no está definido: el webhook rechaza todo.')

const sent = new Set() // ids de mensajes que mandó el agente (para no confundirlos con el equipo)
const remember = id => {
  sent.add(id)
  if (sent.size > 5000) sent.delete(sent.values().next().value)
}

const wp = createWp({ baseUrl: env.WP_BASE_URL, secret: env.NBL_AGENT_SECRET || '' })
const wa = createWhatsapp({ token: env.WA_TOKEN || '', phoneId: env.WA_PHONE_ID || '', version: env.GRAPH_VERSION || 'v23.0', onSent: remember })
const agent = createAgent({
  anthropic: new Anthropic(),
  wp,
  wa,
  config: {
    sellerModel: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5',
    helperModel: env.ANTHROPIC_HELPER_MODEL || 'claude-haiku-5-5',
    sellerEffort: env.ANTHROPIC_EFFORT || 'low',
    privateNumbers: () => config.team, // números del equipo: Bruma nunca los da
    waitMs: env.REPLY_WAIT_MS === undefined ? 20000 : Number(env.REPLY_WAIT_MS) // espera antes de responder (mensajes en varias líneas)
  }
})

// Mensaje de bienvenida que la app de WhatsApp Business manda sola (no se puede quitar por ahora).
const isAutoGreeting = t => /pronto un asesor estar[aá] contigo/i.test(String(t || ''))

const app = createApp(config, {
  ready: async () => {
    await firstSync
    if (!config.synced) await syncMode()
    return !!config.synced
  },
  onMessage: ev => agent.onMessage(ev),
  // Historial de la app (una sola vez): se archiva en la tienda para que Bruma aprenda de los chats del equipo.
  onHistory: async ev => {
    if (ev.kind === 'history_error') return console.error('historial no compartido, código', ev.code)
    console.log(`historial: ${ev.mensajes.length} mensajes de un chat (progreso ${ev.progress}%)`)
    for (let i = 0; i < ev.mensajes.length; i += 300) {
      await wp.call('chat/archivo', { wa: ev.wa, mensajes: ev.mensajes.slice(i, i + 300) })
    }
  },
  // Meta no entregó un mensaje: si era un aviso de "ya volvió", la lista de la tienda lo muestra.
  // Espera 10 s para que la tienda ya tenga guardado el id del envío.
  onFailed: async ev => {
    console.error('mensaje no entregado:', ev.error)
    await new Promise(resolve => setTimeout(resolve, 10000))
    await wp.call('avisame/envio', { mid: ev.id, error: ev.error })
  },
  // Alguien del equipo escribió desde la app (Coexistencia): el agente se calla en ese chat.
  onEcho: async ev => {
    if (sent.has(ev.id)) return // la pausa se guarda en cualquier modo, para que esté lista al pasar a live
    if (isAutoGreeting(ev.texto)) return // saludo automático de la app Business: no es el equipo, Bruma sigue
    await wp.call('chat/guardar', { wa: ev.to, mensajes: [{ rol: 'equipo', texto: ev.texto || '(respondió el equipo desde la app)' }] })
  }
})

// Interruptor de la tienda cada minuto (si la tienda no responde, sigue el último modo leído).
const syncMode = () => wp.call('modo', {}).then(r => {
  const before = config.mode
  if (r && r.ok) applyRemote(config, r)
  if (config.mode !== before) console.log(`modo ${before} → ${config.mode}`)
}).catch(e => console.error('modo:', e.message))
const firstSync = syncMode()
setInterval(syncMode, 60 * 1000).unref()

// Seguimientos (1 h, 6 h, 23 h) cada 10 min; la tienda decide a quién y respeta el horario 7 a. m.–7 p. m.
// Hostinger duerme el proceso tras 5 min sin tráfico (la tienda lo despierta con un toque periódico):
// por eso también se revisa 30 s después de arrancar, no solo cada 10 min.
const followTick = () => {
  if (config.mode === 'off' || !config.synced) return
  agent.followUps(wa => shouldHandle(config, wa)).catch(e => console.error('seguimientos:', e.message))
}
setTimeout(followTick, 30 * 1000).unref()

// Avisos de "ya volvió" que el equipo puso en cola en la tienda (Niebla → Avísame WhatsApp), cada minuto.
const waitTick = () => {
  if (config.mode === 'off' || !config.synced) return
  agent.sendWaitlist(wa => shouldHandle(config, wa)).catch(e => console.error('avísame:', e.message))
}
setTimeout(waitTick, 15 * 1000).unref()

// Lo que el equipo pide desde la tienda (instrucciones en Bruma → Chats, mensaje de gracias), cada minuto.
const outTick = () => {
  if (config.mode === 'off' || !config.synced) return
  agent.sendOutbox(wa => shouldHandle(config, wa)).catch(e => console.error('salida:', e.message))
}
setTimeout(outTick, 10 * 1000).unref()
setInterval(outTick, 60 * 1000).unref()
setInterval(waitTick, 60 * 1000).unref()
setInterval(followTick, 10 * 60 * 1000).unref()

app.listen(config.port, () => console.log(`Servidor corriendo en puerto ${config.port} (modo ${config.mode})`))

'use strict'

const { digits } = require('./meta')

/**
 * Configuración desde variables de entorno (se ponen en Hostinger, nunca en el repo).
 *
 *   META_APP_SECRET       firma de los webhooks de Meta (obligatoria para aceptar POST)
 *   WEBHOOK_VERIFY_TOKEN  verificación del GET al suscribir el webhook
 *   AGENT_MODE            off (por defecto) | test (solo TEAM_NUMBERS) | live — techo; el interruptor de la web puede bajarlo
 *   TEAM_NUMBERS          números del equipo, separados por coma (573001234567,…)
 */
function loadConfig (env = process.env) {
  const mode = ['off', 'test', 'live'].includes(env.AGENT_MODE) ? env.AGENT_MODE : 'off'
  return {
    port: Number(env.PORT) || 3000,
    appSecret: env.META_APP_SECRET || '',
    verifyToken: env.WEBHOOK_VERIFY_TOKEN || '',
    mode,
    team: new Set(String(env.TEAM_NUMBERS || '').split(',').map(digits).filter(Boolean)),
    envMode: mode // techo: el interruptor de la web nunca abre más que esto
  }
}

const RANK = { off: 0, test: 1, live: 2 }

/**
 * Aplica el interruptor de la tienda (menú Niebla → Chats WhatsApp): manda el más restrictivo
 * entre la web y AGENT_MODE, y suma los números del equipo de los dos lados.
 */
function applyRemote (config, remote = {}) {
  const web = RANK[remote.modo] === undefined ? config.envMode : remote.modo
  config.mode = RANK[web] < RANK[config.envMode] ? web : config.envMode
  if (!config.envTeam) config.envTeam = new Set(config.team)
  config.team = new Set([...config.envTeam, ...(remote.equipo || []).map(digits).filter(Boolean)])
  config.ignore = new Set((remote.ignorar || []).map(digits).filter(Boolean))
  config.askTo = digits(remote.consultas || '') // a quién le pregunta Bruma sus dudas
  return config
}

/** ¿El agente debe atender a este número? */
function shouldHandle (config, from) {
  if (!from) return false
  if (config.ignore && config.ignore.has(digits(from))) return false // Coordinadora, pruebas… (lista en la tienda)
  if (config.mode === 'live') return true
  if (config.mode === 'test') return config.team.has(digits(from))
  return false
}

module.exports = { loadConfig, shouldHandle, applyRemote }

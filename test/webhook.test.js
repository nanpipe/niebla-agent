'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { createApp } = require('../src/app')
const { loadConfig, shouldHandle } = require('../src/config')
const { verifyMetaSignature, safeEqual } = require('../src/signature')
const { parseWebhook, maskPhone } = require('../src/meta')

const SECRET = 'secreto-de-prueba'
const TEAM = '573001112233'

const sign = (raw, secret = SECRET) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex')

const textPayload = (from, id = 'wamid.1', body = 'Hola') => ({
  object: 'whatsapp_business_account',
  entry: [{ changes: [{ field: 'messages', value: { messages: [{ id, from, timestamp: '1764000000', type: 'text', text: { body } }] } }] }]
})

async function withServer (config, deps, fn) {
  const app = createApp(config, { log: { log () {}, error () {} }, ...deps })
  const server = app.listen(0)
  await new Promise(resolve => server.once('listening', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await fn(base)
  } finally {
    server.close()
  }
}

const post = (base, raw, headers = {}) => fetch(base + '/webhook', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: raw })
const tick = () => new Promise(resolve => setImmediate(resolve))

test('firma: válida, alterada, ausente y sin secreto', () => {
  const raw = Buffer.from('{"a":1}')
  assert.equal(verifyMetaSignature(raw, sign(raw), SECRET), true)
  assert.equal(verifyMetaSignature(Buffer.from('{"a":2}'), sign(raw), SECRET), false)
  assert.equal(verifyMetaSignature(raw, sign(raw, 'otro'), SECRET), false)
  assert.equal(verifyMetaSignature(raw, undefined, SECRET), false)
  assert.equal(verifyMetaSignature(raw, 'sha256=zz', SECRET), false)
  assert.equal(verifyMetaSignature(raw, sign(raw, ''), ''), false)
})

test('safeEqual exige textos iguales y no vacíos', () => {
  assert.equal(safeEqual('abc', 'abc'), true)
  assert.equal(safeEqual('abc', 'abd'), false)
  assert.equal(safeEqual('', ''), false)
  assert.equal(safeEqual('abc', undefined), false)
})

test('POST sin firma o con firma mala: 401 y no procesa nada', async () => {
  let calls = 0
  const config = loadConfig({ META_APP_SECRET: SECRET, AGENT_MODE: 'live' })
  await withServer(config, { onMessage: () => { calls++ } }, async base => {
    const raw = JSON.stringify(textPayload(TEAM))
    assert.equal((await post(base, raw)).status, 401)
    assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw, 'otro') })).status, 401)
    // El formato viejo (SendWo) ya no sirve para nada sin firma.
    assert.equal((await post(base, JSON.stringify({ chat_id: TEAM, user_message: 'x' }))).status, 401)
    await tick()
    assert.equal(calls, 0)
  })
})

test('sin META_APP_SECRET se rechaza todo, aunque venga firmado', async () => {
  const config = loadConfig({ AGENT_MODE: 'live' })
  await withServer(config, {}, async base => {
    const raw = JSON.stringify(textPayload(TEAM))
    assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw) })).status, 401)
  })
})

test('modo test: solo números del equipo; ids repetidos una vez', async () => {
  const got = []
  const config = loadConfig({ META_APP_SECRET: SECRET, AGENT_MODE: 'test', TEAM_NUMBERS: `+57 300 111 2233, 573009998877` })
  await withServer(config, { onMessage: ev => { got.push(ev) } }, async base => {
    for (const [from, id] of [[TEAM, 'wamid.A'], ['573005556666', 'wamid.B'], [TEAM, 'wamid.A']]) {
      const raw = JSON.stringify(textPayload(from, id))
      assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw) })).status, 200)
    }
    await tick()
    assert.deepEqual(got.map(e => e.id), ['wamid.A'])
    assert.equal(got[0].text, 'Hola')
  })
})

test('modo off (por defecto): no atiende a nadie', async () => {
  let calls = 0
  const config = loadConfig({ META_APP_SECRET: SECRET, TEAM_NUMBERS: TEAM })
  assert.equal(config.mode, 'off')
  await withServer(config, { onMessage: () => { calls++ } }, async base => {
    const raw = JSON.stringify(textPayload(TEAM))
    assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw) })).status, 200)
    await tick()
    assert.equal(calls, 0)
  })
})

test('JSON inválido firmado: 400', async () => {
  const config = loadConfig({ META_APP_SECRET: SECRET, AGENT_MODE: 'live' })
  await withServer(config, {}, async base => {
    const raw = '{no es json'
    assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw) })).status, 400)
  })
})

test('GET de verificación', async () => {
  const config = loadConfig({ WEBHOOK_VERIFY_TOKEN: 'tok' })
  await withServer(config, {}, async base => {
    const ok = await fetch(base + '/webhook?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123')
    assert.equal(ok.status, 200)
    assert.equal(await ok.text(), '123')
    assert.equal((await fetch(base + '/webhook?hub.mode=subscribe&hub.verify_token=mal&hub.challenge=1')).status, 403)
  })
  // Sin token configurado, nunca verifica (antes: undefined === undefined pasaba).
  await withServer(loadConfig({}), {}, async base => {
    assert.equal((await fetch(base + '/webhook?hub.mode=subscribe&hub.challenge=1')).status, 403)
  })
})

test('parseWebhook: ecos de la app (Coexistencia), imagen con pie y estados', () => {
  const evs = parseWebhook({
    object: 'whatsapp_business_account',
    entry: [{
      changes: [
        { field: 'smb_message_echoes', value: { message_echoes: [{ id: 'wamid.E', to: '573001112233', timestamp: '1' }] } },
        { field: 'messages', value: { messages: [{ id: 'wamid.I', from: '573001112233', type: 'image', image: { id: 'm1', mime_type: 'image/jpeg', caption: 'comprobante' } }], statuses: [{ id: 'wamid.S', status: 'read', recipient_id: '57300' }] } }
      ]
    }]
  })
  assert.deepEqual(evs.map(e => e.kind), ['echo', 'message', 'status'])
  assert.equal(evs[1].mediaId, 'm1')
  assert.equal(evs[1].text, 'comprobante')
  assert.deepEqual(parseWebhook({ object: 'page' }), [])
})

test('shouldHandle y maskPhone', () => {
  assert.equal(shouldHandle(loadConfig({ AGENT_MODE: 'live' }), '1'), true)
  assert.equal(shouldHandle(loadConfig({ AGENT_MODE: 'raro' }), TEAM), false)
  assert.equal(maskPhone('573001112233'), '…2233')
})

test('historial de Coexistencia: un evento por chat con roles', () => {
  const { parseWebhook } = require('../src/meta')
  const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'history', value: { metadata: { display_phone_number: '573043448579' }, history: [{ metadata: { phase: 0, chunk_order: 1, progress: 55 }, threads: [{ id: '573001112233', messages: [
    { from: '573043448579', id: 'w1', timestamp: '1739230955', type: 'text', text: { body: 'Hola, ¿en qué te ayudo?' } },
    { from: '573001112233', id: 'w2', timestamp: '1739230970', type: 'text', text: { body: 'Precio versátil' } },
    { from: '573001112233', id: 'w3', timestamp: '1739230980', type: 'media_placeholder' }
  ] }] }] } }] }] }
  const ev = parseWebhook(body)
  assert.equal(ev.length, 1)
  assert.equal(ev[0].kind, 'history')
  assert.equal(ev[0].wa, '573001112233')
  assert.deepEqual(ev[0].mensajes.map(m => m.rol), ['equipo', 'cliente', 'cliente'])
  assert.equal(ev[0].mensajes[2].texto, '[media_placeholder]')
  const err = parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'history', value: { history: [{ errors: [{ code: 2593109 }] }] } }] }] })
  assert.equal(err[0].kind, 'history_error')
})

test('interruptor web: manda el más restrictivo y suma equipos', () => {
  const { loadConfig, applyRemote, shouldHandle } = require('../src/config')
  const c = loadConfig({ AGENT_MODE: 'live', TEAM_NUMBERS: '573001112233' })
  applyRemote(c, { modo: 'test', equipo: ['573188109368'] })
  assert.equal(c.mode, 'test')
  assert.equal(shouldHandle(c, '573188109368'), true)
  assert.equal(shouldHandle(c, '573001112233'), true)
  assert.equal(shouldHandle(c, '573009999999'), false)
  applyRemote(c, { modo: 'live', equipo: [] })
  assert.equal(c.mode, 'live')
  const off = loadConfig({ AGENT_MODE: 'off' })
  applyRemote(off, { modo: 'live' })
  assert.equal(off.mode, 'off')
  const t = loadConfig({ AGENT_MODE: 'test' })
  applyRemote(t, { modo: 'raro' })
  assert.equal(t.mode, 'test')
})

test('números ignorados: Bruma no los atiende en ningún modo', () => {
  const { loadConfig, applyRemote, shouldHandle } = require('../src/config')
  const c = loadConfig({ AGENT_MODE: 'live' })
  applyRemote(c, { modo: 'live', equipo: [], ignorar: ['573001234567'] })
  assert.equal(shouldHandle(c, '573001234567'), false)
  assert.equal(shouldHandle(c, '573009999999'), true)
})

test('mensaje sin from (usuario con BSUID): el número sale de contacts', () => {
  const evs = parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    contacts: [{ wa_id: '573001112233', user_id: 'CO.123' }],
    messages: [{ id: 'm1', from_user_id: 'CO.123', type: 'text', text: { body: 'hola' } }]
  } }] }] })
  assert.equal(evs[0].from, '573001112233')
})

test('usuario con @ sin número: el chat usa su BSUID y se le responde con recipient', async () => {
  const evs = parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
    contacts: [{ user_id: 'CO.13491208655302741918', profile: { name: 'Gus' } }],
    messages: [{ id: 'm2', from_user_id: 'CO.13491208655302741918', type: 'text', text: { body: 'hola' } }]
  } }] }] })
  assert.equal(evs[0].from, 'CO.13491208655302741918')
  assert.equal(maskPhone(evs[0].from), '…1918')
  const bodies = []
  const { createWhatsapp } = require('../src/whatsapp')
  const wa = createWhatsapp({ token: 't', phoneId: '1', fetchImpl: async (url, opt) => { bodies.push(JSON.parse(opt.body)); return { ok: true, json: async () => ({ messages: [{ id: 'x' }] }) } } })
  await wa.sendText('CO.13491208655302741918', 'hola')
  await wa.sendText('573001112233', 'hola')
  assert.equal(bodies[0].recipient, 'CO.13491208655302741918')
  assert.equal(bodies[0].to, undefined)
  assert.equal(bodies[1].to, '573001112233')
})

test('nombre de perfil: el del contacto que escribió, por número o por usuario', () => {
  const ev = value => parseWebhook({ object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value }] }] })[0]
  const contacts = [{ wa_id: '573009998877', profile: { name: 'Otra' } }, { wa_id: '573001112233', profile: { name: 'Ana' } }, { user_id: 'CO.13491208655302741918', profile: { name: 'Gus' } }]
  const m = { id: 'w1', type: 'text', text: { body: 'hola' } }
  assert.equal(ev({ contacts, messages: [{ ...m, from: '573001112233' }] }).perfil, 'Ana')
  assert.equal(ev({ contacts, messages: [{ ...m, from_user_id: 'CO.13491208655302741918' }] }).perfil, 'Gus')
  assert.equal(ev({ messages: [{ ...m, from: '573001112233' }] }).perfil, '')
})

test('mensaje que despierta el proceso: espera la lista de la tienda antes de contestar', async () => {
  const { applyRemote } = require('../src/config')
  const send = async (from, sync) => {
    const config = loadConfig({ META_APP_SECRET: SECRET, AGENT_MODE: 'live' })
    let calls = 0
    const ready = async () => {
      await new Promise(resolve => setTimeout(resolve, 20))
      if (sync) applyRemote(config, { modo: 'live', ignorar: ['573009998877'] })
      return !!config.synced
    }
    await withServer(config, { ready, onMessage: () => { calls++ } }, async base => {
      const raw = JSON.stringify(textPayload(from))
      assert.equal((await post(base, raw, { 'x-hub-signature-256': sign(raw) })).status, 200)
      await new Promise(resolve => setTimeout(resolve, 60))
    })
    return calls
  }
  assert.equal(await send('573009998877', true), 0, 'está en la lista: no contesta')
  assert.equal(await send(TEAM, true), 1, 'cliente normal: sí')
  assert.equal(await send(TEAM, false), 0, 'la tienda no respondió: se calla')
})

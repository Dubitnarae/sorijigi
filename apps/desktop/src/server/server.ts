// 앱 내부 서버: 화면 파일을 내주고, 믹서 상태를 WebSocket 으로 보낸다. 지금은 이 PC 에서만 접속된다.
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIPv4 } from 'node:net'
import { once } from 'node:events'
import { extname, join, normalize } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  headampUsers,
  type Alert,
  type Api,
  type ClientMessage,
  type MeterFrame,
  type MixerStatus,
  type ServerMessage,
  type Shared,
  type Values,
  type Who,
} from '../../../../packages/shared/mixer.ts'
import { Assistant, type Secret } from '../ai/assistant.ts'
import type { Db } from '../db/db.ts'
import { ChangeEngine } from '../engine/engine.ts'
import { X32Client } from '../mixer/client.ts'
import { discover } from '../mixer/discover.ts'
import { Analysis } from '../state/analysis.ts'
import { config } from '../state/config.ts'

const FLUSH_MS = 50 // 바뀐 값을 모아서 보내는 간격
const METER_MS = 66 // 화면 미터는 초당 15번이면 충분하다
const ALERT_MS = 250
const REFIND_MS = 10_000
const HOT_DB = -3 // 메인이 이보다 크면 소리를 키우는 제안을 막는다
const SILENT_MS = 30_000
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
}

const rounded = (m: MeterFrame): MeterFrame => {
  const r = (list: number[]) => list.map((v) => Math.round(v))
  return { ch: r(m.ch), bus: r(m.bus), mtx: r(m.mtx), main: r(m.main) }
}

type Options = {
  db: Db
  uiDir: string
  port: number
  /** 개발 서버처럼 주소가 다른 화면을 허용할 때 */
  devOrigin?: string
  mixerPort?: number
  find?: typeof discover
  secret: Secret
  /** 시험용 가짜 AI 서버 */
  aiURL?: string
}

export async function startServer({
  db,
  uiDir,
  port,
  devOrigin,
  mixerPort,
  find = discover,
  secret,
  aiURL,
}: Options) {
  let client: X32Client | undefined
  let newStatus: MixerStatus | undefined
  let newValues: Values = {}
  let offlineSince = performance.now()
  const settings = config(db)
  let analysis = new Analysis()
  let newMeters = false
  let alerts: Alert[] = []
  const channelsOf = (address: string) => {
    const head = address.match(/^\/headamp\/(\d{3})/)
    return head
      ? headampUsers(Object.fromEntries(client?.values ?? []), Number(head[1]))
      : [Number(address.match(/^\/ch\/(\d\d)/)?.[1])]
  }
  const engine = new ChangeEngine({
    db,
    client: () => client,
    limits: settings.limits,
    isProtected: (address) => settings.isProtected(address, client?.values),
    isClipping: (address) => channelsOf(address).some((c) => analysis.clipping(`ch/${c}`)),
    isHot: () => [1, 2].some((n) => (analysis.summary(`main/${n}`)?.peak ?? -128) >= HOT_DB),
    isSilent(address) {
      const users = channelsOf(address)
      return (
        users.length > 0 && users.every((c) => analysis.summary(`ch/${c}`, SILENT_MS)?.noSignal)
      )
    },
    onLog: (entry) => broadcast({ t: 'log', entry }),
  })
  const assistant = new Assistant({
    db,
    engine,
    client: () => client,
    analysis: () => analysis,
    alerts: () => alerts,
    strips: settings.strips,
    limits: settings.limits,
    secret,
    baseURL: aiURL,
    onChat: () => broadcast({ t: 'chat', chat: assistant.chat() }),
  })

  const http = createServer(async (req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url!, 'http://x').pathname))
      const file = join(uiDir, path.endsWith('\\') || path.endsWith('/') ? 'index.html' : path)
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'",
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  http.listen(port, '127.0.0.1')
  await once(http, 'listening')
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`

  // 다른 웹사이트가 이 PC 의 서버에 몰래 붙지 못하게 출처를 확인한다
  const wss = new WebSocketServer({
    server: http,
    maxPayload: 1 << 20,
    verifyClient: ({ origin }: { origin: string }) => origin === url || origin === devOrigin,
  })
  const send = (ws: WebSocket, msg: ServerMessage) => ws.send(JSON.stringify(msg))
  const broadcast = (msg: ServerMessage) => {
    for (const ws of wss.clients) if (ws.readyState === ws.OPEN) send(ws, msg)
  }
  const fullState = (): ServerMessage => ({
    t: 'state',
    status: client?.status ?? null,
    values: Object.fromEntries(client?.values ?? []),
  })

  function connect(host: string) {
    client?.close()
    assistant.expireAll()
    newStatus = undefined
    newValues = {}
    offlineSince = performance.now()
    client = new X32Client(host, mixerPort)
    let first = true
    client.on('status', (s) => {
      if (s.phase === 'offline') offlineSince = performance.now()
      newStatus = s
      if (s.phase !== 'ready' || !first) return
      first = false
      engine.takeSnapshot('앱을 시작할 때', true)
    })
    analysis = new Analysis()
    client.on('meters', (frame) => {
      analysis.add(frame)
      newMeters = true
    })
    client.on('change', (v) => {
      Object.assign(newValues, v)
      assistant.changed(v)
    })
    db.setSetting('mixerIp', host)
    broadcast(fullState())
  }

  /** 믹서 주소를 모르거나 바뀌었을 때: 딱 한 대만 보이면 그 믹서에 붙는다 */
  async function refind() {
    const before = client
    const mixers = await find()
    // 찾는 사이 사람이 연결했거나 저절로 돌아왔으면 그대로 둔다
    if (closed || client !== before || (client && client.status.phase !== 'offline')) return
    if (mixers.length === 1 && mixers[0].ip !== client?.status.host) connect(mixers[0].ip)
  }

  const shared = (): Shared => ({
    strips: settings.strips(),
    limits: settings.limits(),
    ai: assistant.settings(),
    aiKeys: assistant.keys(),
  })
  const adminOnly = (who: Who) => {
    if (who.role !== 'admin') throw new Error('관리자만 할 수 있습니다.')
  }
  /** 화면이 부를 수 있는 기능. 인자는 밖에서 온 값이므로 그대로 믿지 않는다 */
  const api: {
    [K in keyof Api]: (
      who: Who,
      ...args: Parameters<Api[K]>
    ) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>>
  } = {
    connect(who, host) {
      adminOnly(who)
      if (!isIPv4(host)) throw new Error('주소는 192.168.0.10 처럼 숫자로 적어 주세요.')
      connect(host)
    },
    search: () => find(),
    change: (who, items, confirmed) =>
      engine.apply({
        who,
        source: 'manual',
        items: items.map(({ address, value }) => ({ address, value })),
        confirmed: confirmed === true,
      }),
    undo: (who, id, confirmed) => engine.undo(who, Number(id), confirmed === true),
    history: () => engine.history(),
    snapshots: () => engine.snapshots(),
    takeSnapshot(who, name) {
      if (who.role === 'reporter') throw new Error('보기만 할 수 있는 역할입니다.')
      engine.takeSnapshot(String(name).trim().slice(0, 60) || '이름 없음')
    },
    diff: (who, id) => engine.diff(who, Number(id)),
    restore(who, id) {
      const name = engine.snapshots().find((s) => s.id === Number(id))?.reason
      return engine.restore(who, `복원: ${name}`, engine.diff(who, Number(id)))
    },
    saveStrip(who, info) {
      adminOnly(who)
      settings.saveStrip(info)
      broadcast({ t: 'shared', shared: shared() })
    },
    saveLimits(who, limits) {
      adminOnly(who)
      settings.saveLimits(limits)
      broadcast({ t: 'shared', shared: shared() })
    },
    exportAll(who) {
      adminOnly(who)
      return settings.exportAll()
    },
    importAll(who, json) {
      adminOnly(who)
      settings.importAll(json)
      broadcast({ t: 'shared', shared: shared() })
    },
    saveAiKey(who, provider, key) {
      adminOnly(who)
      assistant.saveKey(provider, key)
      broadcast({ t: 'shared', shared: shared() })
    },
    saveAi(who, next) {
      adminOnly(who)
      assistant.save(next)
      broadcast({ t: 'shared', shared: shared() })
    },
    aiModels(who, provider) {
      adminOnly(who)
      return assistant.models(provider)
    },
    testAi(who, slot) {
      adminOnly(who)
      return assistant.test(slot)
    },
    ask: (who, text, precise) => void assistant.ask(who, text, precise === true),
    stopAi: (who) => assistant.stop(who),
    newChat: (who) => assistant.clear(who),
    applyProposal: (who, id, option, half, confirmed) =>
      assistant.apply(who, Number(id), Number(option), half === true, confirmed === true),
    rejectProposal: (who, id) => assistant.reject(who, Number(id)),
    saveOutcome: (who, id, outcome) => assistant.saveOutcome(who, Number(id), outcome),
  }

  wss.on('connection', (ws) => {
    const who: Who = { name: '방송실 PC', role: 'admin' }
    send(ws, fullState())
    send(ws, { t: 'shared', shared: shared() })
    send(ws, { t: 'alerts', alerts })
    send(ws, { t: 'chat', chat: assistant.chat() })
    ws.on('error', () => {})
    ws.on('message', async (raw) => {
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (typeof msg?.id !== 'number') return
      const reply = (m: { value?: unknown; error?: string }) => {
        if (ws.readyState === ws.OPEN) send(ws, { t: 'reply', id: msg.id, ...m })
      }
      try {
        if (!Object.hasOwn(api, msg.name) || !Array.isArray(msg.args))
          throw new Error('모르는 요청입니다.')
        const call = api[msg.name] as (who: Who, ...args: unknown[]) => unknown
        reply({ value: await call(who, ...msg.args) })
      } catch (e) {
        reply({ error: (e as Error).message })
      }
    })
  })

  const flush = setInterval(() => {
    if (!newStatus && !Object.keys(newValues).length) return
    broadcast({ t: 'delta', status: newStatus, values: newValues })
    newStatus = undefined
    newValues = {}
  }, FLUSH_MS)
  const meterTimer = setInterval(() => {
    if (newMeters) broadcast({ t: 'meters', meters: rounded(analysis.latest()) })
    newMeters = false
  }, METER_MS)
  const alertTimer = setInterval(() => {
    const ids = settings
      .strips()
      .filter((s) => s.kind === '방송 송출')
      .map((s) => s.id.replace('/0', '/'))
    const next = client?.status.phase === 'offline' ? [] : analysis.alerts(ids)
    if (JSON.stringify(next) === JSON.stringify(alerts)) return
    alerts = next
    broadcast({ t: 'alerts', alerts })
  }, ALERT_MS)
  const watch = setInterval(() => {
    const lost = !client || client.status.phase === 'offline'
    if (lost && performance.now() - offlineSince >= REFIND_MS) void refind()
  }, REFIND_MS)
  let closed = false

  const saved = db.getSetting('mixerIp')
  if (saved) connect(saved)
  else void refind()

  return {
    url,
    close() {
      closed = true
      clearInterval(flush)
      clearInterval(watch)
      clearInterval(meterTimer)
      clearInterval(alertTimer)
      assistant.close()
      client?.close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
    },
  }
}

// 앱 내부 서버: 화면 파일을 내주고, 믹서 상태를 WebSocket 으로 보낸다.
// 방송실 PC 창은 이 PC 에서만 닿는 포트로, 태블릿은 원격 모드를 켰을 때만 여는 다른 포트로 들어온다.
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { once } from 'node:events'
import { extname, join, normalize } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  headampUsers,
  HOLD_MS,
  PC_NAME,
  quickText,
  SCENES,
  SYMPTOMS,
  PLACES,
  type Alert,
  type Api,
  type ChangeResult,
  type ClientMessage,
  type Handover,
  type Me,
  type MeterFrame,
  type MixerStatus,
  type RemoteState,
  type Report,
  type ServerMessage,
  type Shared,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import { Assistant, type Secret } from '../ai/assistant.ts'
import type { Db } from '../db/db.ts'
import { NO_LOG, scrub, type Log } from '../log.ts'
import { ChangeEngine } from '../engine/engine.ts'
import { X32Client } from '../mixer/client.ts'
import { readScene } from '../mixer/scene.ts'
import { discover } from '../mixer/discover.ts'
import { Analysis } from '../state/analysis.ts'
import { config } from '../state/config.ts'
import { gainsIn, precheck } from '../state/precheck.ts'
import { ServiceMode } from '../state/service.ts'
import { summarize } from '../state/summary.ts'
import { naming } from '../ai/tools.ts'
import type { Updater } from '../updater.ts'
import type { Sim } from '../../../../tools/x32-sim/sim.ts'
import { createAccess, isLan, lanAddresses, type Session } from './access.ts'

const FLUSH_MS = 50 // 바뀐 값을 모아서 보내는 간격
const METER_MS = 66 // 화면 미터는 초당 15번이면 충분하다
const REMOTE_METER_MS = 100 // 원격은 Wi-Fi 부담을 줄이려고 덜 보낸다
const REMOTE_BACKLOG = 64 * 1024 // 이만큼 밀린 기기에는 미터를 건너뛴다
const SLOT_MS = 5000
const PING_MS = 10_000
const MAX_REPORTS = 20
const KICKED = 4001
const ALERT_MS = 250
const REFIND_MS = 10_000
const HOT_DB = -3 // 메인이 이보다 크면 소리를 키우는 제안을 막는다
const SILENT_MS = 30_000
const ALERT_LOG_MS = 60_000 // 깜빡이는 경고로 기록이 넘치지 않게 한다
const LOG_CHANGES = 5000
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

/** 이어진 화면 하나. me 가 없으면 아직 PIN 을 넣지 않은 기기 */
type Peer = { ws: WebSocket; ip: string; me?: Me; session?: Session; seen: boolean }
/** 신고자가 부를 수 있는 기능. 나머지는 모두 막는다 */
const REPORTER_CAN = new Set<keyof Api>(['report', 'logout', 'logError'])
/** 화면이 저절로 부르거나 너무 잦아 기록하지 않는 기능. 변경은 변경 이력에 남는다 */
const QUIET = new Set<keyof Api>(['change', 'history', 'handover', 'logError'])

/** 데모 예시 믹서의 채널 맵 */
export const DEMO_STRIPS = [
  { id: 'bus/01', name: '인도자 모니터', kind: '모니터' },
  { id: 'bus/16', name: '유튜브 방송', kind: '방송 송출' },
]

export type Options = {
  db: Db
  /** AI 설정과 기록 내보내기에 쓰는 실제 DB. 데모가 아니면 db 와 같다 */
  appDb?: Db
  /** 데모 모드면 그 가상 믹서 */
  demo?: Sim
  switchDemo?: (on: boolean) => Promise<void>
  log?: Log
  uiDir: string
  port: number
  /** 개발 서버처럼 주소가 다른 화면을 허용할 때 */
  devOrigin?: string
  mixerPort?: number
  remotePort?: number
  /** 시험 때는 이 PC 안에서만 열어 방화벽 창이 뜨지 않게 한다 */
  remoteHost?: string
  find?: typeof discover
  secret: Secret
  /** 설치한 프로그램일 때만 있다 */
  updater?: Updater
  /** 시험용 가짜 AI 서버 */
  aiURL?: string
}

export async function startServer({
  db,
  appDb = db,
  demo,
  switchDemo,
  log = NO_LOG,
  uiDir,
  port,
  devOrigin,
  mixerPort,
  remotePort = port + 1,
  remoteHost = '0.0.0.0',
  find = discover,
  secret,
  updater,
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
  engine.viewOnly = db.getSetting('viewOnly') === 'on'
  const assistant = new Assistant({
    db,
    appDb,
    log: log.add,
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

  const files = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url!, 'http://x').pathname))
      const file = join(uiDir, path.endsWith('\\') || path.endsWith('/') ? 'index.html' : path)
      const body = await readFile(file)
      res.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
        'content-security-policy':
          "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      })
      res.end(body)
    } catch {
      res.writeHead(404).end()
    }
  }
  const http = createServer(files)
  http.listen(port, '127.0.0.1')
  await once(http, 'listening')
  const url = `http://127.0.0.1:${(http.address() as { port: number }).port}`

  // 다른 웹사이트가 이 PC 의 서버에 몰래 붙지 못하게 출처를 확인한다
  const wss = new WebSocketServer({
    server: http,
    maxPayload: 32 << 20, // 프리셋이 든 백업 파일은 몇 MB 가 된다
    verifyClient: ({ origin }: { origin: string }) => origin === url || origin === devOrigin,
  })
  const peers = new Set<Peer>()
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
  }
  /** 대화·기록·신고는 신고자에게, 원격 관리와 새 버전은 관리자가 아닌 사람에게 보내지 않는다 */
  const maySee = (me: Me, t: ServerMessage['t']) =>
    t === 'remote' || t === 'update'
      ? me.role === 'admin'
      : me.role !== 'reporter' || !['chat', 'log', 'reports'].includes(t)
  const broadcast = (msg: ServerMessage, to: (p: Peer) => boolean = () => true) => {
    const text = JSON.stringify(msg)
    for (const p of peers)
      if (p.me && maySee(p.me, msg.t) && to(p) && p.ws.readyState === p.ws.OPEN) p.ws.send(text)
  }

  const updateState = (): ServerMessage => ({ t: 'update', update: updater?.state() ?? null })
  updater?.onChange(() => broadcast(updateState()))

  const access = createAccess(db)
  let remote: { http: Server; wss: WebSocketServer; port: number } | undefined
  let remoteError: string | undefined
  let reports: Report[] = []
  let lastReport = 0
  const remoteState = (): RemoteState => ({
    on: !!remote,
    urls: remote ? lanAddresses().map((ip) => `http://${ip}:${remote!.port}`) : [],
    pins: access.roles(),
    devices: access.sessions().map((s) => ({
      ...s,
      online: [...peers].some((p) => p.session === s),
    })),
    error: remoteError,
  })
  const tellRemote = () => broadcast({ t: 'remote', remote: remoteState() })
  /** 세션이 없어진 기기를 끊는다 */
  function dropStale() {
    for (const p of peers)
      if (p.session && !access.valid(p.session)) p.ws.close(KICKED, 'session ended')
    tellRemote()
  }

  let switching: Promise<void> = Promise.resolve()
  /** 켜기·끄기가 겹쳐도 차례대로 한다 */
  function setRemote(on: boolean): Promise<void> {
    switching = switching
      .catch(() => {})
      .then(async () => {
        if (on === !!remote || closed) return
        if (!on) {
          closeRemote()
          db.setSetting('remote', 'off')
          return
        }
        if (!access.roles().length) throw new Error('먼저 역할별 PIN을 정해 주세요.')
        const server = createServer((req, res) =>
          isLan(req.socket.remoteAddress) ? files(req, res) : req.socket.destroy(),
        )
        server.listen(remotePort, remoteHost)
        try {
          await once(server, 'listening')
        } catch (e) {
          throw new Error(
            (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
              ? `다른 프로그램이 ${remotePort}번 포트를 쓰고 있어 원격 모드를 켜지 못했습니다.`
              : `원격 모드를 켜지 못했습니다. ${(e as Error).message}`,
          )
        }
        const wssRemote = new WebSocketServer({
          server,
          maxPayload: 1 << 20,
          // 이 서버가 내준 화면만 받는다. 이름으로 된 주소는 다른 웹사이트가 꾸밀 수 있어 받지 않는다
          verifyClient: ({ origin, req }: { origin: string; req: IncomingMessage }) =>
            isLan(req.socket.remoteAddress) &&
            isIPv4((req.headers.host ?? '').split(':')[0]) &&
            origin === `http://${req.headers.host}`,
        })
        wssRemote.on('connection', (ws, req) => {
          const peer: Peer = { ws, ip: req.socket.remoteAddress!, seen: true }
          ws.on('pong', () => (peer.seen = true))
          serve(peer)
          send(ws, { t: 'login' })
        })
        remote = { http: server, wss: wssRemote, port: (server.address() as { port: number }).port }
        db.setSetting('remote', 'on')
      })
      .then(
        () => {
          remoteError = undefined
          tellRemote()
        },
        (e: Error) => {
          remoteError = e.message
          tellRemote()
          throw e
        },
      )
    return switching
  }
  function closeRemote() {
    for (const ws of remote?.wss.clients ?? []) ws.terminate()
    remote?.wss.close()
    remote?.http.close()
    remote?.http.closeAllConnections()
    remote = undefined
  }

  /** 지금 누가 움직이는 값인지. 같은 페이더를 두 사람이 잡고 씨름하지 않게 한다 */
  const held = new Map<string, { peer: Peer; until: number }>()
  async function manual(
    peer: Peer,
    items: { address: string; value: Values[string] }[],
    confirmed: boolean,
  ): Promise<ChangeResult> {
    // 켜고 끄기는 급히 뮤트해야 할 수 있으므로 잠그지 않는다
    const levels = items.filter((i) => typeof i.value === 'number').map((i) => i.address)
    for (const a of levels) {
      const h = held.get(a)
      if (h && h.peer !== peer && h.until > Date.now())
        return { ok: false, need: 'no', text: `${h.peer.me!.name} 님이 조작하는 중입니다.` }
    }
    const hold = (on: boolean) => {
      for (const address of levels) {
        if (on) held.set(address, { peer, until: Date.now() + HOLD_MS })
        else held.delete(address)
        broadcast({ t: 'held', address, name: on ? peer.me!.name : '' }, (p) => p !== peer)
      }
    }
    hold(true)
    const r = await engine.apply({ who: peer.me!, source: 'manual', items, confirmed })
    // 거절된 변경으로 남의 손을 묶어 두지 않는다
    hold(r.ok)
    return r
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
    let phase = ''
    client.on('status', (s) => {
      if (s.phase !== phase) {
        phase = s.phase
        const { model, firmware, missing } = s
        log.add('mixer', { phase, host, model, firmware, ...(missing.length && { missing }) })
      }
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

  /** 그동안의 변경을 글로 모은다. hide 면 사람이 적은 이름을 뺀다 */
  const facts = (from: number, to: number, hide = false) => {
    const values = naming(Object.fromEntries(client?.values ?? []), settings.strips(), hide)
    return summarize(engine.between(from, to), values, from, to, !hide)
  }
  const handover = (): Handover | null => JSON.parse(db.getSetting('handover') ?? 'null')
  const saveHandover = (h: Handover) => {
    db.setSetting('handover', JSON.stringify(h))
    return h
  }
  const service = new ServiceMode({
    db,
    engine,
    slots: settings.slots,
    onChange(on, since) {
      log.add('service', { on })
      const at = Date.now()
      if (!on) saveHandover({ from: since, at, text: facts(since, at) })
      broadcast({ t: 'shared', shared: shared() })
    },
  })

  const shared = (): Shared => ({
    service: engine.service,
    viewOnly: engine.viewOnly,
    demo: demo?.scene ?? null,
    slots: settings.slots(),
    strips: settings.strips(),
    limits: settings.limits(),
    ai: assistant.settings(),
    aiKeys: assistant.keys(),
  })
  const adminOnly = (who: Me) => {
    if (who.role !== 'admin') throw new Error('관리자만 할 수 있습니다.')
  }
  /** 암호화되지 않은 Wi-Fi 로 키나 PIN 이 오가지 않게 한다 */
  const pcOnly = (who: Me) => {
    if (!who.local) throw new Error('방송실 PC에서만 할 수 있습니다.')
  }
  /** 화면이 부를 수 있는 기능. 인자는 밖에서 온 값이므로 그대로 믿지 않는다 */
  const api: {
    [K in Exclude<keyof Api, 'login' | 'resume' | 'change' | 'logout'>]: (
      who: Me,
      ...args: Parameters<Api[K]>
    ) => ReturnType<Api[K]> | Promise<ReturnType<Api[K]>>
  } = {
    connect(who, host) {
      adminOnly(who)
      if (demo) throw new Error('데모 모드를 끝낸 뒤에 연결할 수 있습니다.')
      if (!isIPv4(host)) throw new Error('주소는 192.168.0.10 처럼 숫자로 적어 주세요.')
      connect(host)
    },
    search: () => find(),
    undo: (who, id, confirmed) => engine.undo(who, Number(id), confirmed === true),
    history: () => engine.history(),
    snapshots: () => engine.snapshots(),
    takeSnapshot(_who, name) {
      engine.takeSnapshot(String(name).trim().slice(0, 60) || '이름 없음')
    },
    diff: (who, id) => engine.diff(who, Number(id)),
    restore(who, id) {
      const name = engine.snapshots().find((s) => s.id === Number(id))?.reason
      return engine.restore(who, `복원: ${name}`, engine.diff(who, Number(id)))
    },
    async precheck() {
      if (client?.status.phase !== 'ready')
        throw new Error('믹서와 연결된 뒤에 점검할 수 있습니다.')
      const scene = await client.scene()
      const base: { at: number; gains: Values } | null = JSON.parse(
        db.getSetting('gainBase') ?? 'null',
      )
      const values = Object.fromEntries(client.values)
      return {
        scene,
        baseAt: base?.at ?? null,
        findings: precheck(values, settings.strips(), base?.gains),
      }
    },
    saveGains(who) {
      adminOnly(who)
      const gains = gainsIn(engine.current())
      db.setSetting('gainBase', JSON.stringify({ at: Date.now(), gains }))
    },
    presets: () => settings.presets(),
    savePreset(who, name, scope) {
      adminOnly(who)
      settings.savePreset(name, scope, engine.current())
    },
    deletePreset(who, id) {
      adminOnly(who)
      settings.deletePreset(Number(id))
    },
    presetDiff: (who, id) => engine.compare(who, settings.preset(Number(id)).data),
    loadPreset(who, id) {
      // 예배 중에 한꺼번에 바뀌면 위험하다. 급할 때의 복구는 스냅샷 복원으로 한다
      if (engine.service) throw new Error('예배 모드에서는 프리셋을 불러올 수 없습니다.')
      const { name, data } = settings.preset(Number(id))
      return engine.restore(who, `프리셋: ${name}`, engine.compare(who, data))
    },
    setService(who, on) {
      if (on !== true) adminOnly(who)
      service.set(on === true)
    },
    setViewOnly(who, on) {
      adminOnly(who)
      engine.viewOnly = on === true
      db.setSetting('viewOnly', engine.viewOnly ? 'on' : 'off')
      broadcast({ t: 'shared', shared: shared() })
    },
    setDemo(who, on) {
      pcOnly(who)
      if (!switchDemo) throw new Error('여기서는 데모 모드를 쓸 수 없습니다.')
      if (on === true && engine.service)
        throw new Error('예배 모드에서는 데모 모드를 켤 수 없습니다.')
      // 서버가 닫히기 전에 답이 나가야 한다
      setTimeout(() => void switchDemo(on === true), 100)
    },
    setScene(who, scene) {
      adminOnly(who)
      if (!demo || !Object.hasOwn(SCENES, String(scene))) throw new Error('모르는 상황입니다.')
      demo.scene = scene
      broadcast({ t: 'shared', shared: shared() })
    },
    loadScene(who, text) {
      adminOnly(who)
      if (!demo) throw new Error('씬 파일은 데모 모드에서만 열 수 있습니다.')
      const { values, missing } = readScene(text)
      demo.load(values)
      assistant.expireAll()
      // 예시 채널 맵만 치우고, 사람이 가져오거나 고친 것은 둔다
      for (const d of DEMO_STRIPS) {
        const now = settings.strips().find((s) => s.id === d.id)
        if (now?.name === d.name) settings.saveStrip({ ...now, name: '', kind: '' })
      }
      broadcast({ t: 'shared', shared: shared() })
      return missing
    },
    exportLog(who) {
      // 대화와 이름이 들어 있어 암호화되지 않은 Wi-Fi 로는 보내지 않는다
      pcOnly(who)
      const changes = appDb.sql
        .prepare('SELECT * FROM change_log ORDER BY id DESC LIMIT ?')
        .all(LOG_CHANGES)
        .map((r) => ({ ...r, items: JSON.parse(String(r.items)) }))
      return JSON.stringify({
        app: 'sorijigi-log',
        at: new Date().toLocaleString('sv'),
        ai: assistant.settings(),
        config: JSON.parse(config(appDb).exportAll()),
        mixer: demo ? null : { status: client?.status, values: engine.current() },
        changes,
        log: log.read().map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return line // 적는 도중에 PC 가 꺼진 줄
          }
        }),
      })
    },
    logError: (who, text) => log.add('ui-error', { who: who.name, error: scrub(text) }),
    saveSlots(who, slots) {
      adminOnly(who)
      settings.saveSlots(slots)
      service.tick()
      broadcast({ t: 'shared', shared: shared() })
    },
    handover,
    async makeHandover(_who, ai) {
      const now = Date.now()
      const old = handover()
      if (ai !== true || !old) {
        const from = new Date(now).setHours(0, 0, 0, 0)
        return saveHandover({ from, at: now, text: facts(from, now) })
      }
      const text = await assistant.rewrite((hide) => facts(old.from, old.at, hide))
      // 기다리는 사이 새 요약이 만들어졌으면 덮어쓰지 않는다
      if (handover()?.at !== old.at) throw new Error('그사이 새 요약이 만들어졌습니다.')
      return saveHandover({ ...old, ai: text })
    },
    diagnose: (who, quick, target) => assistant.diagnose(who, quick, target) as unknown as void,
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
      pcOnly(who)
      settings.importAll(json)
      service.tick()
      broadcast({ t: 'shared', shared: shared() })
    },
    saveAiKey(who, provider, key) {
      pcOnly(who)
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
    report(who, raw, picked) {
      const quick = picked &&
        Object.hasOwn(SYMPTOMS, String(picked.symptom)) && {
          symptom: picked.symptom,
          place: PLACES.find((p) => p === picked.place) ?? ('' as const),
        }
      const text = quick ? quickText(quick) : String(raw).trim().slice(0, 200)
      if (!text) throw new Error('어떤 점이 불편한지 적어 주세요.')
      const report = {
        id: ++lastReport,
        at: Date.now(),
        who: who.name,
        text,
        ...(quick && { quick }),
      }
      reports = [...reports, report].slice(-MAX_REPORTS)
      broadcast({ t: 'reports', reports })
    },
    closeReport(_who, id) {
      reports = reports.filter((r) => r.id !== id)
      broadcast({ t: 'reports', reports })
    },
    setRemote(who, on) {
      pcOnly(who)
      return setRemote(on === true) as unknown as void
    },
    async savePin(who, role, pin) {
      pcOnly(who)
      await access.savePin(role, pin)
      dropStale()
    },
    kick(who, id) {
      adminOnly(who)
      access.kick(Number(id))
      dropStale()
    },
    checkUpdate(who) {
      pcOnly(who)
      if (!updater) throw new Error('설치한 프로그램에서만 확인할 수 있습니다.')
      return updater.check()
    },
    downloadUpdate(who) {
      pcOnly(who)
      // 방송과 같은 인터넷을 쓰므로 예배 중에는 큰 파일을 받지 않는다
      if (engine.service) throw new Error('예배 모드에서는 새 버전을 받을 수 없습니다.')
      return updater?.download() as unknown as void
    },
  }

  /** 누구인지 정해졌으니 화면에 필요한 것을 모두 보낸다 */
  function welcome(peer: Peer, me: Me, session?: Session) {
    peer.me = me
    peer.session = session
    const first: ServerMessage[] = [
      { t: 'me', me },
      fullState(),
      { t: 'shared', shared: shared() },
      { t: 'alerts', alerts },
      { t: 'chat', chat: assistant.chat() },
      { t: 'reports', reports },
      { t: 'remote', remote: remoteState() },
      updateState(),
    ]
    for (const m of first) if (maySee(me, m.t)) send(peer.ws, m)
    if (session) tellRemote()
  }
  async function enter(peer: Peer, { name, args }: ClientMessage): Promise<unknown> {
    if (name === 'resume') {
      const s = access.resume(args[0])
      if (s) welcome(peer, { name: s.name, role: s.role, local: false }, s)
      return !!s
    }
    if (name !== 'login') throw new Error('PIN을 먼저 넣어 주세요.')
    const { token, session: s } = await access.login(peer.ip, args[0], args[1])
    welcome(peer, { name: s.name, role: s.role, local: false }, s)
    return token
  }
  async function run(peer: Peer, msg: ClientMessage): Promise<unknown> {
    if (!Array.isArray(msg.args)) throw new Error('모르는 요청입니다.')
    const { me, session } = peer
    if (!me) return enter(peer, msg)
    if (session && !access.valid(session)) {
      dropStale()
      throw new Error('접속 시간이 끝났습니다. PIN을 다시 넣어 주세요.')
    }
    if (me.role === 'reporter' && !REPORTER_CAN.has(msg.name))
      throw new Error('보기만 할 수 있는 역할입니다.')
    if (msg.name === 'change') {
      const [items, confirmed] = msg.args as Parameters<Api['change']>
      const clean = items.map(({ address, value }) => ({ address: String(address), value }))
      return manual(peer, clean, confirmed === true)
    }
    if (msg.name === 'logout') {
      if (session) access.kick(session.id)
      return dropStale()
    }
    if (!Object.hasOwn(api, msg.name)) throw new Error('모르는 요청입니다.')
    return (api as unknown as Record<string, (who: Me, ...args: unknown[]) => unknown>)[msg.name](
      me,
      ...msg.args,
    )
  }

  function serve(peer: Peer) {
    const { ws } = peer
    peers.add(peer)
    ws.on('close', () => {
      peers.delete(peer)
      if (peer.session) tellRemote()
    })
    ws.on('error', () => {})
    ws.on('message', async (raw) => {
      let msg: ClientMessage
      try {
        msg = JSON.parse(String(raw))
      } catch {
        return
      }
      if (typeof msg?.id !== 'number') return
      try {
        const value = await run(peer, msg)
        send(ws, { t: 'reply', id: msg.id, value })
        const who = peer.me?.name
        // 인자에는 키나 PIN 이 있을 수 있어 적지 않는다
        if (!QUIET.has(msg.name)) log.add('call', { name: msg.name, who })
        const r = value as ChangeResult | undefined
        if (r?.ok === false) log.add('refused', { name: msg.name, who, text: r.text })
      } catch (e) {
        const name = String(msg.name).slice(0, 40)
        log.add('error', { name, who: peer.me?.name, error: scrub((e as Error).message) })
        send(ws, { t: 'reply', id: msg.id, error: (e as Error).message })
      }
    })
  }
  wss.on('connection', (ws) => {
    const peer: Peer = { ws, ip: '127.0.0.1', seen: true }
    serve(peer)
    welcome(peer, { name: PC_NAME, role: 'admin', local: true })
  })

  const flush = setInterval(() => {
    if (!newStatus && !Object.keys(newValues).length) return
    broadcast({ t: 'delta', status: newStatus, values: newValues })
    newStatus = undefined
    newValues = {}
  }, FLUSH_MS)
  const meterTimer = setInterval(() => {
    if (newMeters)
      broadcast({ t: 'meters', meters: rounded(analysis.latest()) }, (p) => !!p.me?.local)
    remoteMeters ||= newMeters
    newMeters = false
  }, METER_MS)
  let remoteMeters = false
  const remoteMeterTimer = setInterval(() => {
    if (remoteMeters)
      broadcast(
        { t: 'meters', meters: rounded(analysis.latest()) },
        (p) => !p.me?.local && p.ws.bufferedAmount < REMOTE_BACKLOG,
      )
    remoteMeters = false
  }, REMOTE_METER_MS)
  // Wi-Fi 가 끊긴 기기는 닫힘 신호를 못 보내므로 직접 확인한다
  const pingTimer = setInterval(() => {
    for (const p of peers) {
      if (p.me?.local) continue
      if (!p.seen) p.ws.terminate()
      else if (p.session && !access.valid(p.session)) p.ws.close(KICKED, 'session ended')
      p.seen = false
      if (p.ws.readyState === p.ws.OPEN) p.ws.ping()
    }
    for (const [a, h] of held) if (h.until < Date.now()) held.delete(a)
  }, PING_MS)
  const alertLogged = new Map<string, number>()
  const alertTimer = setInterval(() => {
    const ids = settings
      .strips()
      .filter((s) => s.kind === '방송 송출')
      .map((s) => s.id.replace('/0', '/'))
    const next = client?.status.phase === 'offline' ? [] : analysis.alerts(ids)
    if (JSON.stringify(next) === JSON.stringify(alerts)) return
    alerts = next
    for (const a of alerts) {
      const key = `${a.kind} ${a.ch}`
      if (Date.now() - (alertLogged.get(key) ?? 0) < ALERT_LOG_MS) continue
      alertLogged.set(key, Date.now())
      log.add('alert', { what: a.kind, ch: a.ch, text: a.text })
    }
    broadcast({ t: 'alerts', alerts })
  }, ALERT_MS)
  service.tick()
  const slotTimer = setInterval(() => service.tick(), SLOT_MS)
  const watch = setInterval(() => {
    const lost = !client || client.status.phase === 'offline'
    if (lost && performance.now() - offlineSince >= REFIND_MS) void refind()
  }, REFIND_MS)
  let closed = false

  const saved = db.getSetting('mixerIp')
  if (saved) connect(saved)
  else void refind()
  // 켜지 못해도 앱은 떠야 한다. 이유는 설정 화면에 보인다
  if (db.getSetting('remote') === 'on') await setRemote(true).catch(() => {})

  return {
    url,
    inService: () => engine.service,
    remoteURL: () => remote && `http://127.0.0.1:${remote.port}`,
    close() {
      closed = true
      clearInterval(flush)
      clearInterval(watch)
      clearInterval(slotTimer)
      clearInterval(meterTimer)
      clearInterval(alertTimer)
      clearInterval(remoteMeterTimer)
      clearInterval(pingTimer)
      closeRemote()
      assistant.close()
      client?.close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
    },
  }
}

// 앱 내부 서버: 화면 파일을 내주고, 믹서 상태를 WebSocket 으로 보낸다.
// 방송실 PC 창은 이 PC 에서만 닿는 포트로, 태블릿은 원격 모드를 켰을 때만 여는 다른 포트로 들어온다.
import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { once } from 'node:events'
import nodePath, { extname } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  CONTACT_MAX,
  ISSUES,
  headampUsers,
  HOLD_MS,
  NOTE_MAX,
  PC_NAME,
  two,
  quickText,
  RECORDING,
  SCENES,
  slotId,
  slotNext,
  slotText,
  SUPPORT_NAME,
  SYMPTOMS,
  PLACES,
  VOICES,
  type Alert,
  type Api,
  type ChangeResult,
  type DiffItem,
  type Checks,
  type ClientMessage,
  type Handover,
  type LastNext,
  type Me,
  type MeterFrame,
  type MixerStatus,
  type Noted,
  type Notes,
  type Precheck,
  type RemoteState,
  type SceneAct,
  type Report,
  type ServerMessage,
  type Shared,
  type SupportState,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import { CHECK_ITEMS, CHECKLIST } from '../../../../packages/shared/learn.ts'
import type { IeumBy, IeumResult, IeumStatus } from '../../../../packages/shared/ieum.ts'
import { Assistant, type Secret } from '../ai/assistant.ts'
import type { Db } from '../db/db.ts'
import { NO_LOG, scrub, type Log } from '../log.ts'
import { NO_RECORD, type Recorder } from '../record.ts'
import { ChangeEngine } from '../engine/engine.ts'
import { X32Client } from '../mixer/client.ts'
import { readScene } from '../mixer/scene.ts'
import { discover } from '../mixer/discover.ts'
import { Analysis } from '../state/analysis.ts'
import { config } from '../state/config.ts'
import { baseIn, gainsOnly, precheck } from '../state/precheck.ts'
import { argsOf, COPIES, keeper, SAVED } from '../state/recording.ts'
import { ServiceMode } from '../state/service.ts'
import { Sweeper } from '../state/sweep.ts'
import { summarize } from '../state/summary.ts'
import { naming, TOOLS, usedStrips } from '../ai/tools.ts'
import type { Updater } from '../updater.ts'
import type { Sim } from '../../../../tools/x32-sim/sim.ts'
import { openIeum, type IeumPlace } from './ieum.ts'
import { mask, supportKey, type OpenTunnel, type Tunnel } from './support.ts'
import { createAccess, isLan, lanAddresses, type Session } from './access.ts'

const FLUSH_MS = 50 // 바뀐 값을 모아서 보내는 간격
const METER_MS = 66 // 화면 미터는 초당 15번이면 충분하다
const REMOTE_METER_MS = 100 // 원격은 Wi-Fi 부담을 줄이려고 덜 보낸다
const REMOTE_BACKLOG = 64 * 1024 // 이만큼 밀린 기기에는 미터를 건너뛴다
const SLOT_MS = 5000
const PING_MS = 10_000
const BEAT_MS = 1000
const MAX_REPORTS = 20
const REPORT_MS = 5000
const NOTED_MS = 3600_000 // 지난 예배의 확인이 다시 보이지 않게 한다
const KICKED = 4001
const SUPPORT_MS = 3600_000
const GOODBYE_MS = 500
const SUPPORT_TRIES = 3
const RETRY_MS = 2000
const SUPPORT_BODY = 64 * 1024
const SUPPORT_LOG = 200 // 처음 훑을 때 주는 기록 줄 수
const ALERT_MS = 250
const REFIND_MS = 10_000
const HOT_DB = -3 // 메인이 이보다 크면 소리를 키우는 제안을 막는다
const SILENT_MS = 30_000
const ALERT_LOG_MS = 60_000 // 깜빡이는 경고로 기록이 넘치지 않게 한다
const LOG_CHANGES = 5000
const IEUM_METER_MS = 1000
const IEUM_FINDINGS = 5
/** 예배 전 점검이 보는 묶음. 나머지를 못 읽은 것은 점검과 관계없다 */
const CHECKED = /^(main\/st\/mix|config\/mute|dca\/|(ch|bus)\/\d\d\/(mix|grp|config)|headamp\/)/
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

/** 이어진 화면 하나. me 가 없으면 아직 PIN 을 넣지 않은 기기, outside 는 인터넷 쪽 문으로 온 것 */
type Peer = {
  ws: WebSocket
  ip: string
  me?: Me
  session?: Session
  seen: boolean
  outside?: boolean
}
/** 사람 이름이 아니라 프로그램이 쓰는 이름 */
const PROGRAMS = [PC_NAME, SUPPORT_NAME, '이음길']
/** 신고자가 부를 수 있는 기능. 나머지는 모두 막는다 */
const REPORTER_CAN = new Set<keyof Api>(['report', 'logout', 'logError'])
/** 원격 지원이 부를 수 있는 기능. 믹서를 바꾸는 것은 하나도 없다 */
const SUPPORT_CAN = new Set<keyof Api>(['history', 'precheck', 'diagnose', 'say', 'logError'])
/** 늦게 도착하면 버리는 기능. Wi-Fi 가 막혔다 풀릴 때 상황이 바뀐 뒤에 믹서가 바뀌지 않게 한다 */
const MIXES = new Set<keyof Api>([
  'change',
  'undo',
  'restore',
  'loadPreset',
  'applyProposal',
  'runScene',
  'startSweep',
])
const LATE_BEATS = 3
/** 화면이 저절로 부르거나 너무 잦아 기록하지 않는 기능. 변경은 변경 이력에 남는다 */
const QUIET = new Set<keyof Api>(['change', 'history', 'handover', 'logError', 'tellRemote'])

/** 데모 예시 믹서의 채널 맵 */
export const DEMO_STRIPS = [
  { id: 'bus/01', name: '인도자 모니터', kind: '모니터' },
  { id: 'bus/16', name: '유튜브 방송', kind: '방송 송출' },
]

/** 주소가 가리키는 화면 파일. 화면 폴더 안이 아니면 없다 */
export function uiFile(uiDir: string, address: string, { join, sep } = nodePath) {
  const path = decodeURIComponent(new URL(address, 'http://x').pathname)
  const file = join(uiDir, path.endsWith('/') ? 'index.html' : path)
  return file.startsWith(join(uiDir, sep)) ? file : undefined
}

export type Options = {
  db: Db
  /** AI 설정과 기록 내보내기에 쓰는 실제 DB. 데모가 아니면 db 와 같다 */
  appDb?: Db
  /** 데모 모드면 그 가상 믹서 */
  demo?: Sim
  switchDemo?: (on: boolean) => Promise<void>
  log?: Log
  /** 상세 기록(docs/RECORD.md) */
  record?: Recorder
  /** 로그 수집을 켜고 끈다. 세 프로그램이 함께 쓰는 파일에 적는다 */
  switchRecord?: (on: boolean, by: string) => Promise<void>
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
  version?: string
  /** 원격 지원 때 인터넷 쪽 문을 연다. 없으면 원격 지원을 쓸 수 없다 */
  openTunnel?: OpenTunnel
  /** 이음길에 내주는 창구를 열 곳. 없으면 열지 않는다 */
  ieum?: IeumPlace
  /** 시험용 가짜 AI 서버 */
  aiURL?: string
  /** 적용한 뒤 소리를 다시 재기까지. 시험에서만 줄인다 */
  recheckMs?: number
  /** 채널 점검의 빠르기. 시험에서만 줄인다 */
  sweepPace?: ConstructorParameters<typeof Sweeper>[0]['pace']
}

export async function startServer({
  db: store,
  appDb = store,
  demo,
  switchDemo,
  log = NO_LOG,
  record = NO_RECORD,
  switchRecord,
  uiDir,
  port,
  devOrigin,
  mixerPort,
  remotePort = port + 1,
  remoteHost = '0.0.0.0',
  find = discover,
  secret,
  updater,
  version = '',
  openTunnel,
  ieum,
  aiURL,
  recheckMs,
  sweepPace,
}: Options) {
  const keep = keeper(record)
  const db: Db = {
    ...store,
    setSetting(key, value) {
      store.setSetting(key, value)
      keep.setting(key, value)
    },
  }
  let client: X32Client | undefined
  let newStatus: MixerStatus | undefined
  let newValues: Values = {}
  let offlineSince = performance.now()
  const settings = config(db)
  let analysis = new Analysis()
  let newMeters = false
  let newChat = false
  /** 한꺼번에 여러 번 바뀌어도(카드 여러 장이 만료될 때) 긴 대화를 한 번만 보낸다 */
  const tellChat = () => {
    if (!newChat) return
    newChat = false
    broadcast({ t: 'chat', chat: assistant.chat() })
  }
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
    named: (values) => naming(values, settings.strips(), false),
    isProtected: (address, group) => settings.isProtected(address, client?.values, group),
    sendsTo(bus) {
      const s = settings.strips().find((x) => x.id === `bus/${bus}`)
      if (s?.kind === '방송 송출') return '방송으로 나가는 소리가 바뀝니다.'
      if (s?.kind !== '모니터') return
      const who = [s.name, s.place].filter(Boolean).join(', ')
      return `무대 모니터로 가는 소리가 바뀝니다${who && `(${who})`}. 그 모니터를 듣는 사람에게 알려 주세요.`
    },
    isClipping: (address) => channelsOf(address).some((c) => analysis.clipping(`ch/${c}`)),
    isHot: () => [1, 2].some((n) => (analysis.summary(`main/${n}`)?.peak ?? -128) >= HOT_DB),
    isSilent(address) {
      const users = channelsOf(address)
      return (
        users.length > 0 && users.every((c) => analysis.summary(`ch/${c}`, SILENT_MS)?.noSignal)
      )
    },
    slots: settings.slots,
    onLog: (entry) => broadcast({ t: 'log', entry }),
  })
  engine.viewOnly = db.getSetting('viewOnly') === 'on'
  const assistant = new Assistant({
    db,
    appDb,
    log: log.add,
    record: record.add,
    engine,
    client: () => client,
    analysis: () => analysis,
    alerts: () => alerts,
    strips: settings.strips,
    limits: settings.limits,
    church: settings.church,
    secret,
    baseURL: aiURL,
    recheckMs,
    onChat: () => (newChat = true),
  })
  const sweep = new Sweeper({
    db,
    engine,
    client: () => client,
    analysis: () => analysis,
    voices: () =>
      usedStrips(Object.fromEntries(client?.values ?? []), settings.strips(), false)
        .filter((s) => VOICES.includes(s.kind))
        .map((s) => Number(s.id.slice(3))),
    log: log.add,
    onChange: () => broadcast({ t: 'sweep', sweep: sweep.state }),
    pace: sweepPace,
  })

  const files = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const file = uiFile(uiDir, req.url!)
      if (!file) throw new Error('화면 폴더 밖')
      const body = await readFile(file)
      // 이름에 내용의 해시가 든 파일은 바뀌지 않고, 나머지는 새 버전이 바로 보여야 한다
      const fixed = new URL(req.url!, 'http://x').pathname.startsWith('/assets/')
      res.writeHead(200, {
        'cache-control': fixed ? 'max-age=31536000, immutable' : 'no-cache',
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

  // 다른 웹사이트가 이 PC 의 서버에 몰래 붙지 못하게 출처를 확인한다. 출처를 적지 않은 것도 받지 않는다
  const wss = new WebSocketServer({
    server: http,
    maxPayload: 32 << 20, // 프리셋이 든 백업 파일은 몇 MB 가 된다
    verifyClient: ({ origin }: { origin?: string }) =>
      !!origin && (origin === url || origin === devOrigin),
  })
  const peers = new Set<Peer>()
  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
  }
  /** 대화·기록·신고는 신고자에게, 원격 관리와 새 버전은 관리자가 아닌 사람에게 보내지 않는다 */
  const maySee = (me: Me, t: ServerMessage['t']) => {
    if (t === 'support') return me.local
    return t === 'remote' || t === 'update'
      ? me.role === 'admin'
      : me.role !== 'reporter' || !!me.support || !['chat', 'log', 'reports', 'sweep'].includes(t)
  }
  /** 사람이 적은 이름들. 이름을 보내지 않기로 한 원격 지원에서 글 속의 이름을 지울 때 쓴다 */
  const names = () => {
    // 지원하는 사이에 나간 사람의 이름도 남겨 둔다
    for (const s of access.sessions()) support?.people.add(s.name)
    return [...written(), ...(support?.people ?? [])].filter((n) => !PROGRAMS.includes(n))
  }
  const written = () => [
    ...settings.strips().flatMap((s) => [s.name, s.place, s.memo]),
    ...[...(client?.values ?? [])].flatMap(([a, v]) =>
      a.endsWith('/config/name') ? [String(v)] : [],
    ),
    ...Object.values(prep().items).map((c) => c.who),
  ]
  /** 지금까지 믹서를 바꾼 사람들. 접속이 끝난 사람도 이력의 글에 이름이 남아 있다 */
  const everyone = () =>
    db.sql
      .prepare('SELECT DISTINCT who FROM change_log')
      .all()
      .map((r) => String(r.who).replace(/^이음길 · /, ''))
  /** 신고자 화면에 쓰지 않는 메모와 이름은 그 기기에 보내지 않는다 */
  const forReporter = (s: Shared): Shared => ({
    ...s,
    strips: s.strips.map((x) => ({ ...x, place: '', memo: '' })),
    ai: { ...s.ai, note: '' },
    church: { gear: '', symptoms: [] },
    checks: {},
    notes: { note: '', next: '' },
    lastNext: null,
    contact: '',
  })
  const forPeer = <T>(me: Me | undefined, v: T): T => {
    const m = v as ServerMessage | undefined
    if (me?.support) {
      // 이름을 보내기로 했어도 연락처는 교회 밖으로 내보내지 않는다
      const own = (m?.t === 'shared' ? { ...m, shared: { ...m.shared, contact: '' } } : v) as T
      return support?.names ? own : mask(own, names())
    }
    return me?.role === 'reporter' && m?.t === 'shared'
      ? ({ ...m, shared: forReporter(m.shared) } as T)
      : v
  }
  const broadcast = (msg: ServerMessage, to: (p: Peer) => boolean = () => true) => {
    keep.message(msg)
    const text = JSON.stringify(msg)
    for (const p of peers)
      if (p.me && maySee(p.me, msg.t) && to(p) && p.ws.readyState === p.ws.OPEN) {
        const own = forPeer(p.me, msg)
        p.ws.send(own === msg ? text : JSON.stringify(own))
      }
  }

  const updateState = (): ServerMessage => ({ t: 'update', update: updater?.state() ?? null })
  updater?.onChange(() => broadcast(updateState()))

  const access = createAccess(db)
  let remote: { http: Server; wss: WebSocketServer; port: number } | undefined
  let remoteError: string | undefined
  let reports: Report[] = []
  let lastReport = 0
  /** 기기 이름마다 마지막으로 알린 때 */
  const reportedAt = new Map<string, number>()
  /** 기기 이름마다 방송실에서 확인한 마지막 신고 */
  const noted = new Map<string, Noted>()
  /** 같은 이름으로 나중에 들어온 다른 사람에게는 주지 않는다 */
  const notedFor = (s: Session) => {
    const n = noted.get(s.name)
    return n && s.at <= n.at && Date.now() - n.at < NOTED_MS ? n : null
  }
  const tellNoted = (name: string) => {
    for (const { ws, session } of peers)
      if (session?.name === name) send(ws, { t: 'noted', noted: notedFor(session) })
  }
  const remoteState = (): RemoteState => ({
    on: !!remote,
    urls: remote ? lanAddresses().map((ip) => `http://${ip}:${remote!.port}`) : [],
    pins: access.roles(),
    devices: access.sessions().map((s) => ({
      ...s,
      seen: s.seen ?? s.at,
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
          send(ws, { t: 'login', version })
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

  // ── 원격 지원: 요청한 동안만 인터넷 쪽에 여는 세 번째 문 ──
  type Support = {
    http: Server
    wss: WebSocketServer
    key: ReturnType<typeof supportKey>
    /** 채널 이름과 사람 이름도 보내는지 */
    names: boolean
    /** 이름을 보내지 않을 때 글에서 지울 사람들 */
    people: Set<string>
    until: number
    timer: NodeJS.Timeout
    tunnel?: Tunnel
    /** 여는 데 실패한 횟수 */
    failed: number
  }
  let support: Support | undefined
  const supportState = (): SupportState | null =>
    support
      ? {
          stage: support.tunnel ? 'on' : support.failed ? 'retrying' : 'starting',
          url: support.tunnel ? `${support.tunnel.url}/#${support.key.text}` : '',
          until: support.until,
          watching: [...peers].filter((p) => p.me?.support).length,
        }
      : null
  const tellSupport = () => broadcast({ t: 'support', support: supportState() })

  async function startSupport(names: boolean) {
    if (!openTunnel) throw new Error('여기서는 원격 지원을 쓸 수 없습니다.')
    if (support) throw new Error('이미 원격 지원 중입니다.')
    const server = createServer((req, res) =>
      req.url === '/support' ? supportApi(req, res) : files(req, res),
    )
    const wssSupport = new WebSocketServer({
      server,
      maxPayload: SUPPORT_BODY,
      verifyClient: ({ origin }: { origin?: string }) => !!origin && origin === mine.tunnel?.url,
    })
    const mine: Support = {
      http: server,
      wss: wssSupport,
      key: supportKey(),
      names,
      people: new Set(everyone()),
      failed: 0,
      until: Date.now() + SUPPORT_MS,
      timer: setTimeout(() => stopSupport('시간이 다 됨'), SUPPORT_MS),
    }
    support = mine
    wssSupport.on('connection', (ws) => {
      const peer: Peer = { ws, ip: SUPPORT_NAME, seen: true, outside: true }
      ws.on('pong', () => (peer.seen = true))
      serve(peer)
      send(ws, { t: 'login', version })
    })
    tellSupport()
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const { port } = server.address() as { port: number }
      while (!mine.tunnel)
        try {
          const tunnel = await openTunnel(port, () => {
            if (support === mine) stopSupport('인터넷 연결이 끊김')
          })
          // 여는 사이에 끝냈으면 바로 닫는다
          if (support !== mine) return tunnel.close()
          mine.tunnel = tunnel
        } catch (e) {
          if (support !== mine) return
          log.add('support-fail', { error: scrub((e as Error).message) })
          if (++mine.failed >= SUPPORT_TRIES) throw e
          tellSupport()
          await new Promise((r) => setTimeout(r, RETRY_MS))
          if (support !== mine) return
        }
    } catch (e) {
      if (support === mine) stopSupport('열지 못함')
      throw e
    }
    log.add('support', { on: true, names })
    tellSupport()
    broadcast({ t: 'shared', shared: shared() })
  }
  function stopSupport(why: string) {
    if (!support) return
    const s = support
    support = undefined
    clearTimeout(s.timer)
    for (const ws of s.wss.clients) ws.close(KICKED, 'support ended')
    // 터널을 바로 닫으면 끝났다는 신호가 가지 못해 개발자 화면이 이어진 것처럼 남는다
    setTimeout(
      () => {
        for (const ws of s.wss.clients) ws.terminate()
        s.tunnel?.close()
      },
      closed ? 0 : GOODBYE_MS,
    )
    s.wss.close()
    s.http.close()
    s.http.closeAllConnections()
    log.add('support', { on: false, why })
    if (closed) return
    tellSupport()
    broadcast({ t: 'shared', shared: shared() })
  }
  const parsed = (text: string): unknown => {
    try {
      return JSON.parse(text)
    } catch {
      return text // 글로 된 답이거나, 적는 도중에 PC 가 꺼진 기록 줄
    }
  }
  /** 브라우저 없이 읽는 문(docs/SUPPORT.md). GET 은 한 번에 훑어보기, POST 는 도구 하나 */
  async function supportApi(req: IncomingMessage, res: ServerResponse) {
    const reply = (code: number, body: unknown) =>
      void res
        .writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
        .end(JSON.stringify(body, null, 1))
    const now = support
    if (!now?.key.ok(req.headers.authorization?.replace(/^Bearer /, '')))
      return reply(401, { error: '열쇠가 맞지 않거나 지원이 끝났습니다.' })
    try {
      if (req.method !== 'POST') {
        record.add('support-ask', { tool: 'report' })
        return reply(200, await supportReport(!now.names))
      }
      const parts: Buffer[] = []
      let size = 0
      for await (const part of req) {
        parts.push(part)
        if ((size += part.length) > SUPPORT_BODY) return reply(413, { error: '너무 깁니다.' })
      }
      const { tool, input = {} } = JSON.parse(Buffer.concat(parts).toString('utf8'))
      // 글을 받는 사이에 끝났을 수 있다
      if (support !== now) return reply(401, { error: '지원이 끝났습니다.' })
      if (tool === 'say') {
        record.add('support-ask', { tool, input })
        assistant.say('ai', SUPPORT_NAME, input.text)
        return reply(200, { result: '보냈습니다.' })
      }
      const r = await assistant.support({ id: '', name: String(tool), input }, !now.names)
      record.add('support-ask', { tool, input, answer: r })
      reply(r.error ? 400 : 200, { [r.error ? 'error' : 'result']: parsed(r.text) })
    } catch (e) {
      reply(400, { error: (e as Error).message })
    }
  }
  /** 무엇이 잘못됐는지 처음 훑을 때 볼 것. hide 면 이름을 뺀다 */
  async function supportReport(hide: boolean) {
    const look = async (name: string) =>
      parsed((await assistant.support({ id: '', name, input: {} }, hide)).text)
    const report = {
      app: 'sorijigi-support',
      version,
      at: new Date().toLocaleString('sv'),
      demo: !!demo,
      view_only: engine.viewOnly,
      mixer: client?.status ?? null,
      overview: await look('get_overview'),
      precheck: await checkNow().catch((e: Error) => e.message),
      spectrum: await look('get_spectrum_summary'),
      feedback: await look('get_feedback_alerts'),
      changes: await look('get_recent_changes'),
      chat: assistant.chat().items.slice(-20),
      log: log.read().slice(-SUPPORT_LOG).map(parsed),
      tools: [
        ...TOOLS.filter((t) => t.name !== 'ask_user_choice').map((t) => ({
          name: t.name,
          description: t.description,
          schema: t.schema,
        })),
        { name: 'say', description: '교회 화면의 대화에 글을 남긴다. input: {"text": "…"}' },
      ],
    }
    return hide ? mask(report, names()) : report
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
    sweep.stop('다른 믹서에 연결해 멈췄습니다.')
    assistant.expireAll()
    newStatus = undefined
    newValues = {}
    offlineSince = performance.now()
    client = new X32Client(host, mixerPort)
    keep.newMixer()
    keep.set({ status: client.status })
    client.on('other', (address, args) => keep.set({ [`other${address}`]: args }))
    client.on('sent', (address, args) => record.add('sent', { address, args }))
    let first = true
    let phase = ''
    client.on('status', (s) => {
      keep.set({ status: s })
      if (s.phase !== phase) {
        phase = s.phase
        const { model, firmware, missing } = s
        log.add('mixer', { phase, host, model, firmware, ...(missing.length && { missing }) })
      }
      if (s.phase === 'offline') offlineSince = performance.now()
      newStatus = s
      sweep.status(s)
      if (s.phase !== 'ready' || !first) return
      first = false
      engine.takeSnapshot('앱을 시작할 때', true)
    })
    analysis = new Analysis()
    client.on('meters', (frame, blob) => {
      keep.meters(frame, blob)
      if (!sweep.take(frame)) analysis.add(frame)
      newMeters = true
    })
    client.on('change', (v) => {
      keep.set(v)
      Object.assign(newValues, v)
      assistant.changed(v)
      sweep.changed(v)
    })
    db.setSetting('mixerIp', host)
    broadcast(fullState())
  }

  /** 믹서 주소를 모르거나 바뀌었을 때: 딱 한 대만 보이면 그 믹서에 붙는다 */
  async function refind() {
    const before = client
    const mixers = await find()
    keep.set({ found: mixers })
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
      if (on) sweep.stop('예배 모드가 켜져 멈췄습니다.')
      const at = Date.now()
      try {
        if (!on) saveHandover({ from: since, at, text: facts(since, at) })
      } catch (e) {
        log.add('save-fail', { error: scrub(String(e)) })
      }
      broadcast({ t: 'shared', shared: shared() })
    },
  })

  const dayOf = (at: number) => new Date(at).toLocaleDateString('sv')
  const today = () => dayOf(Date.now())
  /** 체크한 것과 적은 글. 지난 예배의 것이 이번에 한 것처럼 보이지 않게 그 기간의 날이 아니면 버린다 */
  function prep(from = Date.now(), to = from): { items: Checks } & Notes {
    const saved = JSON.parse(db.getSetting('checks') ?? 'null')
    const fits = saved && dayOf(from) <= saved.day && saved.day <= dayOf(to)
    const { items = {}, note = '', next = '' } = fits ? saved : {}
    return { items, note, next }
  }
  /** 지난번에 남긴 말. 그 뒤로 새로 남긴 말이 없으면 더 앞의 것이 이어진다 */
  function lastNext(): LastNext | null {
    const saved = JSON.parse(db.getSetting('checks') ?? 'null')
    if (saved?.next && saved.day !== today()) return { day: saved.day, next: saved.next }
    return saved?.last ?? null
  }
  function savePrep(change: Partial<{ items: Checks } & Notes>) {
    db.setSetting(
      'checks',
      JSON.stringify({ day: today(), last: lastNext(), ...prep(), ...change }),
    )
    broadcast({ t: 'shared', shared: shared() })
  }
  const recording = (): Shared['record'] => {
    const { on, error } = record.state()
    return !on ? 'off' : error ? 'fail' : 'on'
  }
  const shared = (): Shared => {
    const { items, ...notes } = prep()
    return {
      service: engine.service,
      ending: service.ending(),
      support: !!support?.tunnel,
      viewOnly: engine.viewOnly,
      record: recording(),
      demo: demo?.scene ?? null,
      slots: settings.slots(),
      strips: settings.strips(),
      limits: settings.limits(),
      church: settings.church(),
      ai: assistant.settings(),
      aiKeys: assistant.keys(),
      checks: items,
      notes,
      lastNext: lastNext(),
      // 데모에서도 실제로 연락할 곳이 보여야 한다
      contact: appDb.getSetting('contact') ?? '',
    }
  }
  const adminOnly = (who: Me) => {
    if (who.role !== 'admin') throw new Error('관리자만 할 수 있습니다.')
  }
  /** 암호화되지 않은 Wi-Fi 로 키나 PIN 이 오가지 않게 한다 */
  const pcOnly = (who: Me) => {
    if (!who.local) throw new Error('방송실 PC에서만 할 수 있습니다.')
  }
  /** 데모의 PIN 과 접속은 끝내면 사라져, 바꾼 줄 알고 넘어가게 된다 */
  const notDemo = () => {
    if (demo) throw new Error('데모를 끝낸 뒤에 바꿔 주세요.')
  }
  // gains 라는 이름은 게인만 저장하던 v0.13 까지의 것과 같이 읽으려고 그대로 둔다
  type Base = { at: number; gains: Values }
  /** 예배마다(slotId) 따로 저장한 기준. 없는 예배는 공통 기준(gainBase)을 쓴다 */
  const ownBases = (): Record<string, Base> => JSON.parse(db.getSetting('gainBases') ?? '{}')
  const slotOf = (id: unknown) => settings.slots().find((s) => slotId(s) === id)
  async function checkNow(picked?: unknown): Promise<Precheck> {
    if (client?.status.phase !== 'ready') throw new Error('믹서와 연결된 뒤에 점검할 수 있습니다.')
    const scene = await client.scene()
    const slot = typeof picked === 'string' ? slotOf(picked) : slotNext(settings.slots())
    const own = slot && ownBases()[slotId(slot)]
    const base: Base | null = own ?? JSON.parse(db.getSetting('gainBase') ?? 'null')
    const values = Object.fromEntries(client.values)
    const unread = client.status.missing.some((node) => CHECKED.test(node))
    return {
      scene,
      slot: slot ? slotText(slot) : '',
      own: !!own,
      baseAt: base?.at ?? null,
      gainsOnly: !!base && gainsOnly(base.gains),
      findings: [
        ...(unread
          ? [
              {
                bad: true,
                text: '믹서에서 아직 못 읽은 항목이 있어 점검이 완전하지 않습니다. 잠시 뒤에 다시 점검하고, 계속 나오면 믹서 화면에서 뮤트와 페이더를 직접 봐 주세요.',
              },
            ]
          : []),
        ...precheck(values, settings.strips(), base?.gains),
      ],
    }
  }
  // ── 이음 창구: 이음길이 보는 것과 부를 수 있는 것 ──
  /** 같은 경고가 언제부터 이어졌는지 */
  const alertSince = new Map<string, number>()
  function ieumAlerts(offline: boolean) {
    const found = new Map<string, { level: 'warn' | 'bad'; text: string }>()
    if (offline && engine.service)
      found.set('mixer', {
        level: 'bad',
        text: '예배 모드인데 믹서와 연결이 끊겼습니다. 믹서의 전원과 랜선을 확인해 주세요.',
      })
    // 하울링은 주파수가 조금씩 달라져도 한 문제로 본다
    for (const { kind, ch, text } of alerts) {
      const id = ch ? `${kind}-${ch}` : kind
      if (!found.has(id)) found.set(id, { level: 'warn', text: ch ? `채널 ${ch}: ${text}` : text })
    }
    for (const id of alertSince.keys()) if (!found.has(id)) alertSince.delete(id)
    return [...found].map(([id, a]) => {
      if (!alertSince.has(id)) alertSince.set(id, Date.now())
      return { id, ...a, at: alertSince.get(id)! }
    })
  }
  function ieumStatus(): IeumStatus {
    const phase = client?.status.phase ?? 'offline'
    const on = engine.service
    const list = ieumAlerts(phase === 'offline')
    const mixer = { ready: '믹서 연결됨', syncing: '믹서를 읽는 중', offline: '믹서와 끊김' }[phase]
    const meter = (id: string, label: string, key: string) => {
      const s = phase === 'ready' ? analysis.summary(key, IEUM_METER_MS) : undefined
      const value = !s ? '–' : s.noSignal ? '소리 없음' : `${Math.round(s.peak)} dB`
      return { id, label, value, bar: s ? Math.min(1, Math.max(0, (s.peak + 60) / 60)) : 0 }
    }
    const air = settings.strips().find((s) => s.kind === '방송 송출')
    const stop = demo ? { blocked: '소리지기가 데모 모드입니다.' } : undefined
    const wait = phase === 'ready' ? undefined : { blocked: '믹서와 연결된 뒤에 할 수 있습니다.' }
    return {
      level: list.some((a) => a.level === 'bad')
        ? 'bad'
        : demo || phase !== 'ready' || list.length
          ? 'warn'
          : 'ok',
      headline: demo ? '데모 모드' : on ? '예배 모드' : '예배 모드 꺼짐',
      detail: [mixer, engine.viewOnly && '보기만'].filter(Boolean).join(' · '),
      metrics: [
        meter('main', '메인 소리', 'main/1'),
        ...(air ? [meter('air', '방송으로 가는 소리', air.id.replace('/0', '/'))] : []),
        { id: 'record', label: '로그 수집', value: RECORDING[recording()] },
      ],
      alerts: list,
      actions: [
        { id: 'service.on', label: '예배 모드 켜기', auto: true, done: on, ...stop },
        { id: 'service.off', label: '예배 모드 끄기', auto: true, done: !on, ...stop },
        { id: 'precheck', label: '예배 전 점검', auto: true, ...wait, ...stop },
      ],
    }
  }
  async function ieumRun(action: string, by: IeumBy): Promise<IeumResult> {
    const who = by.how === 'auto' ? '이음길' : `이음길 · ${by.name}`
    log.add('ieum', { action, who, how: by.how })
    if (action === 'precheck') {
      const bad = (await checkNow()).findings.filter((f) => f.bad)
      if (!bad.length) return { ok: true, text: '걸린 것이 없습니다.' }
      // 채널 이름이 들어 있다. 이음길은 「」 안의 글을 원격 지원에서 가린다
      const lines = bad.slice(0, IEUM_FINDINGS).map((f) => `「${f.text.replace(/[「」]/g, "'")}」`)
      const more = bad.length - lines.length
      return {
        ok: true,
        text: [`살펴볼 것 ${bad.length}개`, ...lines, ...(more ? [`그 밖에 ${more}개`] : [])].join(
          '\n',
        ),
      }
    }
    const on = action === 'service.on'
    if (engine.service === on)
      return { ok: true, already: true, text: `이미 예배 모드가 ${on ? '켜져' : '꺼져'} 있습니다.` }
    // 소리지기 화면에서와 같다
    if (!on && by.role !== 'admin' && by.how !== 'auto')
      return {
        ok: false,
        need: 'no',
        text: '예배 모드를 끄는 것은 관리자나 시간표만 할 수 있습니다.',
      }
    service.set(on)
    return { ok: true, text: `예배 모드를 ${on ? '켰습니다' : '껐습니다'}.` }
  }
  /** 그날의 체크와 적은 글, 그동안 바꾼 것. 채널과 사람의 이름은 빼고, 남긴 것이 없으면 비운다.
   *  이음길 v0.9.0 까지는 마지막 하나만 요약에 넣으므로 하나로 묶는다 */
  function ieumJournal(from: number, to: number) {
    if (demo) return []
    // 체크는 방송 전에 하고 글은 방송 뒤에 적기도 해서, 시각이 아니라 날로 고른다
    const { items, note, next } = prep(from, to)
    const done = CHECK_ITEMS.filter((i) => items[i.id]).length
    // 이음길은 「」 안의 글을 원격 지원에서 가린다
    const said = (text: string) => `「${text.replace(/\s+/g, ' ').replace(/[「」]/g, "'")}」`
    const ready = [
      done && `${CHECKLIST.title} ${done}/${CHECK_ITEMS.length}`,
      note && `특이사항 ${said(note)}`,
      next && `다음 사람에게 ${said(next)}`,
    ].filter(Boolean)
    const changed = engine.between(from, to).length > 0 && facts(from, to, true)
    const text = [ready.join(' · '), changed].filter(Boolean).join('\n')
    return text ? [{ at: to, text, ok: true }] : []
  }

  /** 화면이 부를 수 있는 기능. 인자는 밖에서 온 값이므로 그대로 믿지 않는다 */
  const listOf = (seen: unknown) => (Array.isArray(seen) ? (seen as DiffItem[]) : undefined)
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
    undoDiff: (who, id) => engine.undoDiff(who, Number(id)),
    history: () => engine.history(),
    snapshots: () => engine.snapshots(),
    takeSnapshot(_who, name) {
      engine.takeSnapshot(String(name).trim().slice(0, 60) || '이름 없음')
    },
    diff: (who, id) => engine.diff(who, Number(id)),
    restore(who, id, seen) {
      const name = engine.snapshots().find((s) => s.id === Number(id))?.reason
      return engine.restore(who, `복원: ${name}`, engine.diff(who, Number(id)), listOf(seen))
    },
    precheck: (_who, slot) => checkNow(slot),
    check(who, id, on) {
      if (!CHECK_ITEMS.some((i) => i.id === id)) throw new Error('모르는 항목입니다.')
      const { items } = prep()
      // 둘이 같이 눌러도 먼저 한 사람을 남긴다
      if (on === true) items[id] ??= { who: who.name, at: Date.now() }
      else delete items[id]
      savePrep({ items })
    },
    saveNote(_who, kind, text) {
      if (kind !== 'note' && kind !== 'next') throw new Error('모르는 항목입니다.')
      savePrep({ [kind]: String(text).trim().slice(0, NOTE_MAX) })
    },
    saveBase(who, picked) {
      adminOnly(who)
      const slot = slotOf(picked)
      if (picked && !slot) throw new Error('시간표에 없는 예배입니다. 다시 골라 주세요.')
      // 저장할 상태(current)에는 마이크 전원이 빠져 있어, 읽기만 하는 기준에는 믹서 값을 그대로 쓴다
      const gains = baseIn({ ...engine.current(), ...Object.fromEntries(client?.values ?? []) })
      const base: Base = { at: Date.now(), gains }
      if (slot) db.setSetting('gainBases', JSON.stringify({ ...ownBases(), [slotId(slot)]: base }))
      else db.setSetting('gainBase', JSON.stringify(base))
    },
    scenes: () => engine.scenes(),
    runScene(who, act, confirmed) {
      if (act?.do !== 'load' && act?.do !== 'save') throw new Error('모르는 요청입니다.')
      const clean: SceneAct = {
        do: act.do,
        n: Number(act.n),
        name: String(act.name ?? '').trim(),
        ...(act.do === 'save' && typeof act.old === 'string' && { old: act.old }),
      }
      return engine.scene(who, clean, 'manual', confirmed === true)
    },
    setSlotScene(who, id, scene) {
      adminOnly(who)
      if (!slotOf(id)) throw new Error('시간표에 없는 예배입니다. 다시 골라 주세요.')
      settings.saveSlots(
        settings.slots().map((s) => (slotId(s) === id ? { ...s, scene: scene ?? undefined } : s)),
      )
      broadcast({ t: 'shared', shared: shared() })
    },
    startSweep: (who, chs) => sweep.start(who, Array.isArray(chs) ? chs.map(Number) : undefined),
    stopSweep: () => sweep.stop('사람이 멈췄습니다.'),
    async sweepCard(who, ch, what) {
      const result = sweep.state.results.find((r) => r.ch === ch)
      if (result?.stale)
        throw new Error('이 마이크의 음색이 바뀌었습니다. 다시 들은 뒤에 카드를 만들어 주세요.')
      const found = Object.hasOwn(ISSUES, String(what))
        ? result?.issues.find((f) => f.what === what)
        : undefined
      if (!found) throw new Error('점검 결과가 바뀌었습니다. 다시 골라 주세요.')
      await assistant.suggest(who, `ch/${two(ch)}`, found)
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
    loadPreset(who, id, seen) {
      // 예배 중에 한꺼번에 바뀌면 위험하다. 급할 때의 복구는 스냅샷 복원으로 한다
      if (engine.service) throw new Error('예배 모드에서는 프리셋을 불러올 수 없습니다.')
      const { name, data } = settings.preset(Number(id))
      return engine.restore(who, `프리셋: ${name}`, engine.compare(who, data), listOf(seen))
    },
    setService(who, on) {
      if (on !== true) adminOnly(who)
      service.set(on === true)
    },
    extendService() {
      service.extend()
      broadcast({ t: 'shared', shared: shared() })
    },
    setViewOnly(who, on) {
      adminOnly(who)
      engine.viewOnly = on === true
      if (on === true) sweep.stop('보기만 하는 상태가 되어 멈췄습니다.')
      db.setSetting('viewOnly', engine.viewOnly ? 'on' : 'off')
      broadcast({ t: 'shared', shared: shared() })
    },
    setRecording(who, on) {
      adminOnly(who)
      if (!switchRecord) throw new Error('여기서는 로그 수집을 쓸 수 없습니다.')
      return switchRecord(on === true, `소리지기 · ${who.name}`) as unknown as void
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
    async exportLog(who) {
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
        // 인터넷이 안 되어 원격 지원을 못 열 때 이 파일로 대신한다
        now: { ...(await supportReport(false)), log: undefined, tools: undefined },
        log: log.read().map(parsed),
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
        if (!engine.between(from, now).length)
          throw new Error(`오늘 바꾼 것이 없습니다.${old ? ' 지난 요약을 그대로 두었습니다.' : ''}`)
        return saveHandover({ from, at: now, text: facts(from, now) })
      }
      const text = await assistant.rewrite((hide) => facts(old.from, old.at, hide))
      // 기다리는 사이 새 요약이 만들어졌으면 덮어쓰지 않는다
      if (handover()?.at !== old.at) throw new Error('그사이 새 요약이 만들어졌습니다.')
      return saveHandover({ ...old, ai: text })
    },
    diagnose: (who, quick, target) =>
      assistant.diagnose(
        // 진단은 안내나 카드만 만든다. 적용은 교회에서 누른다
        who.support ? { name: SUPPORT_NAME, role: 'volunteer' } : who,
        quick,
        target,
      ) as unknown as void,
    say(who, text) {
      if (!who.support) throw new Error('원격 지원에서만 쓸 수 있습니다.')
      assistant.say('ai', SUPPORT_NAME, text)
    },
    async startSupport(who, problem, names) {
      pcOnly(who)
      await startSupport(names === true)
      const text = String(problem ?? '')
        .trim()
        .slice(0, 300)
      if (support) assistant.say('user', who.name, `원격 지원을 요청했습니다. ${text}`)
    },
    stopSupport: (who) => stopSupport(who.name),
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
    saveChurch(who, church) {
      adminOnly(who)
      settings.saveChurch(church)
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
      const at = Date.now()
      const again = reports.find((r) => r.who === who.name && r.text === text)
      if (!who.local && at - (reportedAt.get(who.name) ?? 0) < REPORT_MS) {
        if (again) return
        throw new Error('조금 전에 알렸습니다. 5초 뒤에 다시 보내 주세요.')
      }
      reportedAt.set(who.name, at)
      if (noted.delete(who.name)) tellNoted(who.name)
      // 답답해서 여러 번 눌러도 방송실에는 한 줄로 보인다
      reports = again
        ? reports.map((r) => (r === again ? { ...r, at } : r))
        : [
            ...reports,
            { id: ++lastReport, at, who: who.name, text, ...(quick && { quick }) },
          ].slice(-MAX_REPORTS)
      broadcast({ t: 'reports', reports })
    },
    closeReport(_who, id) {
      const r = reports.find((x) => x.id === id)
      if (!r) return // 다른 기기에서 먼저 눌렀다
      reports = reports.filter((x) => x !== r)
      broadcast({ t: 'reports', reports })
      noted.set(r.who, { id: r.id, at: Date.now(), text: r.text })
      tellNoted(r.who)
    },
    saveContact(who, text) {
      adminOnly(who)
      appDb.setSetting(
        'contact',
        String(text ?? '')
          .trim()
          .slice(0, CONTACT_MAX),
      )
      broadcast({ t: 'shared', shared: shared() })
    },
    setRemote(who, on) {
      pcOnly(who)
      notDemo()
      return setRemote(on === true) as unknown as void
    },
    async savePin(who, role, pin) {
      pcOnly(who)
      notDemo()
      await access.savePin(role, pin)
      dropStale()
    },
    tellRemote,
    kick(who, id) {
      adminOnly(who)
      notDemo()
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

  /** 믹서 값 말고 화면에 필요한 것 모두 */
  const rest = (): ServerMessage[] => [
    { t: 'shared', shared: shared() },
    { t: 'alerts', alerts },
    { t: 'sweep', sweep: sweep.state },
    { t: 'chat', chat: assistant.chat() },
    { t: 'reports', reports },
    { t: 'remote', remote: remoteState() },
    updateState(),
    { t: 'support', support: supportState() },
  ]
  const keepPeers = () =>
    keep.set({ peers: [...peers].map(({ ip, me, outside }) => ({ ip, ...me, outside })) })
  let presetsTold = ''
  /** 프리셋의 내용은 커서 값이 아니라 일로 적는다: 처음, 목록이 바뀔 때, 날이 바뀔 때, 기록을 다시 켤 때 */
  function keepSaved() {
    const presets = settings.presets()
    keep.set({ presets, snapshots: engine.snapshots() })
    const now = record.state().on ? `${today()} ${JSON.stringify(presets)}` : ''
    if (now && now !== presetsTold) record.add('presets', JSON.parse(settings.exportAll()).presets)
    presetsTold = now
  }
  /** 누구인지 정해졌으니 화면에 필요한 것을 모두 보낸다 */
  function welcome(peer: Peer, me: Me, session?: Session) {
    peer.me = me
    peer.session = session
    keepPeers()
    const first: ServerMessage[] = [{ t: 'me', me, version }, fullState(), ...rest()]
    for (const m of first) if (maySee(me, m.t)) send(peer.ws, forPeer(me, m))
    if (!session) return
    send(peer.ws, { t: 'noted', noted: notedFor(session) })
    tellRemote()
  }
  async function enter(peer: Peer, { name, args }: ClientMessage): Promise<unknown> {
    // 인터넷 쪽에서는 지원 열쇠만 받는다. 교회 PIN 은 여기서 맞혀 볼 수 없다
    if (peer.outside) {
      if (name !== 'resume') throw new Error('원격 지원 링크로만 들어올 수 있습니다.')
      if (!support?.key.ok(args[0])) return false
      welcome(peer, { name: SUPPORT_NAME, role: 'reporter', local: false, support: true })
      tellSupport()
      return true
    }
    if (name === 'resume') {
      const s = access.resume(args[0], peer.ip)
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
    if (peer.outside && !support) throw new Error('원격 지원이 끝났습니다.')
    if (!me) return enter(peer, msg)
    if (session && !access.valid(session)) {
      dropStale()
      throw new Error('접속 시간이 끝났습니다. PIN을 다시 넣어 주세요.')
    }
    if (me.role === 'reporter' && !(me.support ? SUPPORT_CAN : REPORTER_CAN).has(msg.name))
      throw new Error('보기만 할 수 있는 역할입니다.')
    if (MIXES.has(msg.name) && typeof msg.beat === 'number' && beat - msg.beat > LATE_BEATS)
      throw new Error(
        '연결이 끊겼다 이어져 늦게 도착했기 때문에 적용하지 않았습니다. 지금 값을 보고 다시 눌러 주세요.',
      )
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

  let calls = 0
  function serve(peer: Peer) {
    const { ws } = peer
    peers.add(peer)
    keepPeers()
    ws.on('close', () => {
      peers.delete(peer)
      keepPeers()
      if (peer.session) {
        peer.session.seen = Date.now()
        tellRemote()
      }
      if (peer.outside) tellSupport()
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
      // 들어오기 전의 것에는 PIN 이나 열쇠가 있고 누구나 보낼 수 있어, 무엇을 했는지만 적는다
      const { me, ip } = peer
      const n = ++calls
      const known = me && (msg.name === 'change' || Object.hasOwn(api, String(msg.name)))
      record.add('call', {
        n,
        name: String(msg.name).slice(0, 40),
        args: known && Array.isArray(msg.args) ? argsOf(msg.name, msg.args) : undefined,
        who: me?.name,
        role: me?.role,
        ip,
        late: typeof msg.beat === 'number' ? beat - msg.beat : undefined,
      })
      try {
        const value = await run(peer, msg)
        record.add('reply', { n, value: me && !COPIES.has(msg.name) ? value : undefined })
        tellChat() // 답보다 먼저 보내야 답을 받았을 때 대화가 바뀌어 있다
        send(ws, { t: 'reply', id: msg.id, value: forPeer(peer.me, value) })
        const who = peer.me?.name
        // 인자에는 키나 PIN 이 있을 수 있어 적지 않는다
        if (!QUIET.has(msg.name)) log.add('call', { name: msg.name, who })
        const r = value as ChangeResult | undefined
        if (r?.ok === false) log.add('refused', { name: msg.name, who, text: r.text })
      } catch (e) {
        tellChat()
        record.add('reply', { n, error: scrub((e as Error).message) })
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

  let beat = 0
  let recorded = recording()
  const beatTimer = setInterval(() => {
    beat++
    for (const p of peers) send(p.ws, { t: 'beat', n: beat })
    if (recorded === recording()) return
    recorded = recording()
    broadcast({ t: 'shared', shared: shared() })
  }, BEAT_MS)
  const flush = setInterval(() => {
    tellChat()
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
    keep.set({ feedback: analysis.feedback() })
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
  let day = today()
  let ending = service.ending()
  const slotTimer = setInterval(() => {
    service.tick()
    keepSaved()
    if (day === today() && ending === service.ending()) return
    day = today()
    ending = service.ending()
    broadcast({ t: 'shared', shared: shared() })
  }, SLOT_MS)
  const watch = setInterval(() => {
    const lost = !client || client.status.phase === 'offline'
    if (lost && performance.now() - offlineSince >= REFIND_MS) void refind()
  }, REFIND_MS)
  let closed = false

  for (const key of SAVED) keep.setting(key, db.getSetting(key))
  for (const m of rest()) keep.message(m)
  keepSaved()
  const saved = db.getSetting('mixerIp')
  if (saved) connect(saved)
  else void refind()
  // 켜지 못해도 앱은 떠야 한다. 이유는 설정 화면에 보인다
  if (db.getSetting('remote') === 'on') await setRemote(true).catch(() => {})

  const ieumFail = (e: unknown) => log.add('ieum-fail', { error: scrub(String(e)) })
  // 열지 못해도 이음길에 보이지 않을 뿐이다
  const gate =
    ieum &&
    (await openIeum({
      ...ieum,
      ...{ version, ui: `${url}/` },
      status() {
        const now = ieumStatus()
        keep.set({ 'ieum/status': now })
        return now
      },
      ...{ run: ieumRun, journal: ieumJournal, fail: ieumFail, record: record.add },
    }).catch((e) => void ieumFail(e)))

  return {
    url,
    inService: () => engine.service,
    /** 지금 접속해 있는 태블릿·휴대폰 수 */
    devices: () => new Set([...peers].flatMap((p) => p.session ?? [])).size,
    remoteOn: () => !!remote,
    remoteURL: () => remote && `http://127.0.0.1:${remote.port}`,
    /** 닫은 뒤 다른 서버가 같은 기록에 이어 적기 전에 */
    forget: () => keep.end(),
    close() {
      closed = true
      gate?.close()
      clearInterval(flush)
      clearInterval(beatTimer)
      clearInterval(watch)
      clearInterval(slotTimer)
      clearInterval(meterTimer)
      clearInterval(alertTimer)
      clearInterval(remoteMeterTimer)
      clearInterval(pingTimer)
      closeRemote()
      stopSupport('프로그램을 끔')
      sweep.close()
      assistant.close()
      client?.close()
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      http.close()
    },
  }
}

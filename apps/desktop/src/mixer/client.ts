// X32 연결: 전체 읽기(/node), 실시간 반영(/xremote), 끊김 감지와 다시 연결.
// 쓰기는 write·recall·store·aim 뿐이고 engine 의 ChangeEngine 만 부른다(tests/engine.test.ts 가 지킨다).
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import {
  SCENE_MAX,
  two,
  type MixerStatus,
  type SceneInfo,
  type Value,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import { METERS, readMeters, type Frame } from './meters.ts'
import { decode, encode, type OscArg, type OscMessage } from './osc.ts'
import { LEAVES, looksSame, NODES, parseNode, readLeaf, writeLeaf } from './params.ts'

const SCENE = '/-show/prepos/current'
/** 분석기(RTA)가 듣는 곳. 비공식 문서: 0–31 채널 1–32 의 EQ 앞, 70 메인, 98–129 채널의 EQ 뒤 */
const RTA = '/-stat/rtasource'
const AIM_TRIES = 2
const sceneAt = (n: number, leaf: string) =>
  `/-show/showfile/scene/${String(n).padStart(3, '0')}/${leaf}`
const ORDER_MS = 3000 // 씬 부르기·저장의 답을 기다리는 시간
const SETTLE_MS = 1000 // 믹서는 씬을 다 부르기 전에 답할 수 있다
const SYNC_MS = 15_000
const READS = ['/info', '/node', '/xremote', '/batchsubscribe', '/renew']
const RENEW_MS = 4000 // 미터 구독도 10초면 끊긴다
const METER_LOST_MS = 2000
const READ_WAIT_MS = 200
const READ_TRIES = 4
const TICK_MS = 50
const REMOTE_MS = 2000 // 10초가 지나면 구독이 끊긴다. X32-Edit 와 같은 주기
const ALIVE_MS = 800
const DEAD_MS = 3000 // ALIVE_MS 확인이 두 번 빠져도 견딘다
const RETRY_MS = 500
const MAX_TRIES = 6
// 답을 기다리는 질문 수. 답이 와야 다음을 물으므로 믹서가 느리면 저절로 느려진다
const WINDOW = 8
// 이만큼 답이 없으면 빠진 것으로 보고 자리를 비운다(다시 묻는 것은 RETRY_MS 뒤)
const SLOT_MS = 100

// 알림이 빠지면 옛 값이 남으므로 연결된 동안 조금씩 다시 묻는다. 소리 크기와 켜짐은 약 13초,
// 나머지는 약 11분에 한 바퀴라 1초에 6번만 묻는다
const REFRESH_MS = 200
const LOUD = /^(ch|bus|mtx)\/\d\d\/mix$|^dca\/\d$|^config\/mute$|^main\/st\/mix$/
const [HOT, COLD] = [true, false].map((loud) => NODES.filter((n) => LOUD.test(n) === loud))

const scene = (n: number): OscArg[] => [
  { t: 's', v: 'scene' },
  { t: 'i', v: n },
]

export class X32Client extends EventEmitter<{
  status: [MixerStatus]
  change: [Values]
  /** 뒤의 것은 받은 그대로의 묶음 */
  meters: [Frame, Buffer]
  /** 값으로 다루지 않는 알림과 물어본 답. 기록에만 쓴다 */
  other: [string, unknown[]]
  /** 믹서에 보낸 쓰기. 기록에만 쓴다 */
  sent: [string, unknown[]]
}> {
  readonly values = new Map<string, Value>()
  status: MixerStatus
  readonly port: number
  #sock = dgram.createSocket('udp4')
  #timer: NodeJS.Timeout
  #closed = false
  /** 씬 정보를 물어보거나 시키고 답을 기다리는 곳: 주소 → 받을 곳들 */
  #asking = new Map<string, ((args: unknown[]) => void)[]>()
  #scene: Promise<string> | undefined
  #meterAt = new Map<number, number>()
  #renewAt = -Infinity
  #queue: string[] = []
  #waiters = new Map<string, ((v: Value) => void)[]>()
  #asked = new Map<string, { tries: number; at: number }>()
  #heard = -Infinity
  #remoteAt = -Infinity
  #aliveAt = -Infinity
  #freshAt = -Infinity
  #fresh = 0

  constructor(host: string, port = 10023) {
    super()
    this.port = port
    this.status = {
      phase: 'offline',
      host,
      progress: 0,
      model: '',
      firmware: '',
      missing: [],
    }
    this.#sock.on('message', (buf, from) => {
      if (from.address !== host) return
      try {
        this.receive(decode(buf))
      } catch {
        // 깨진 메시지는 버린다. 빠진 값은 다시 묻는다
      }
    })
    this.#sock.on('error', () => {}) // 끊김은 DEAD_MS 로 판단한다
    this.#sock.bind(0)
    this.#timer = setInterval(() => this.#tick(), TICK_MS)
    this.#tick()
  }

  close() {
    clearInterval(this.#timer)
    this.#closed = true
    this.#sock.close()
    this.removeAllListeners()
  }

  #send(address: string, args: OscArg[] = []) {
    // 인자 없이 주소만 보내면 값을 묻는 것이다
    if (!READS.includes(address) && !(LEAVES.has(address) && !args.length))
      throw new Error(`읽기 명령이 아님: ${address}`)
    this.#raw(address, args)
  }

  #raw(address: string, args: OscArg[]) {
    if (this.#closed) return
    // 랜선이 빠졌을 때의 오류는 무시한다(끊김은 DEAD_MS 로 판단)
    this.#sock.send(encode(address, args), this.port, this.status.host, () => {})
    if (args.length && !READS.includes(address))
      this.emit(
        'sent',
        address,
        args.map((a) => a.v),
      )
  }

  /** 값 하나를 믹서에 지금 물어본다. 답이 없으면 오류 */
  async read(address: string): Promise<Value> {
    for (let i = 0; i < READ_TRIES; i++) {
      const value = await new Promise<Value | undefined>((done) => {
        this.#waiters.set(address, [...(this.#waiters.get(address) ?? []), done])
        setTimeout(() => done(undefined), READ_WAIT_MS)
        this.#send(address)
      })
      if (value !== undefined) return value
    }
    throw new Error('믹서가 답하지 않습니다.')
  }

  /** 마지막으로 부른 씬의 번호와 이름. 없거나 믹서가 답하지 않으면 빈 글 */
  scene(): Promise<string> {
    return (this.#scene ??= this.#readScene().finally(() => (this.#scene = undefined)))
  }
  async #readScene() {
    const n = await this.#ask(SCENE)
    if (typeof n !== 'number' || n < 0) return ''
    const name = await this.#ask(sceneAt(n, 'name'))
    return `${two(n)} ${name ?? ''}`.trim()
  }
  async #ask(address: string): Promise<unknown> {
    for (let i = 0; i < READ_TRIES; i++) {
      const reply = await this.#order(address, [], READ_WAIT_MS)
      if (reply) return reply[0]
    }
  }
  /** 한 번 보내고 같은 주소로 오는 답을 기다린다. 답이 없으면 undefined */
  #order(address: string, args: OscArg[], ms: number) {
    return new Promise<unknown[] | undefined>((done) => {
      const all = this.#asking.get(address) ?? []
      this.#asking.set(address, [...all, done])
      setTimeout(() => {
        const left = this.#asking.get(address)?.filter((d) => d !== done) ?? []
        if (left.length) this.#asking.set(address, left)
        else this.#asking.delete(address)
        done(undefined)
      }, ms)
      this.#raw(address, args)
    })
  }

  /** 씬 하나의 이름. 비어 있는 칸이면 undefined, 믹서가 답하지 않으면 오류 */
  async sceneName(n: number): Promise<string | undefined> {
    const has = await this.#ask(sceneAt(n, 'hasdata'))
    if (has === undefined) throw new Error('믹서가 답하지 않습니다.')
    if (has !== 1) return
    const name = await this.#ask(sceneAt(n, 'name'))
    if (name === undefined) throw new Error('믹서가 답하지 않습니다.')
    return String(name).trim()
  }
  /** 믹서에 저장된 씬 모두 */
  async scenes(): Promise<SceneInfo[]> {
    const out: SceneInfo[] = []
    for (let from = 0; from <= SCENE_MAX; from += WINDOW) {
      const part = Array.from(
        { length: Math.min(WINDOW, SCENE_MAX + 1 - from) },
        (_, i) => from + i,
      )
      const names = await Promise.all(part.map((n) => this.sceneName(n)))
      names.forEach((name, i) => name !== undefined && out.push({ n: from + i, name }))
    }
    return out
  }

  /** ChangeEngine 전용. 씬을 부르고 모두 다시 읽는다. 확인되면 true.
   *  다시 보내면 그사이 사람이 만진 것까지 덮으므로 답이 없어도 한 번만 보낸다 */
  async recall(n: number): Promise<boolean> {
    const reply = await this.#order('/load', scene(n), ORDER_MS)
    const done = reply?.[1] === 1
    // 답을 못 받았어도 불렀을 수 있으니 거절(0)이 아니면 다시 읽는다
    if (reply && !done) return false
    await new Promise((r) => setTimeout(r, SETTLE_MS))
    // 믹서 화면과 예배 전 점검에 부른 씬이 보이게 한다. 표시만 옮겨지고 씬을 다시 부르지는 않는다
    if (done && (await this.#ask(SCENE)) !== n) this.#raw(SCENE, [{ t: 'i', v: n }])
    if (this.status.phase === 'offline') return false
    this.#sync()
    await new Promise<void>((end) => {
      const timer = setTimeout(end, SYNC_MS)
      const look = (s: MixerStatus) => {
        if (s.phase === 'syncing') return
        clearTimeout(timer)
        this.off('status', look)
        end()
      }
      this.on('status', look)
    })
    return done && this.status.phase === 'ready'
  }

  /** ChangeEngine 전용. 지금 상태를 씬으로 저장하고, 이름을 다시 읽어 맞으면 true */
  async store(n: number, name: string): Promise<boolean> {
    const texts = [name, ''].map((v): OscArg => ({ t: 's', v }))
    const reply = await this.#order('/save', [...scene(n), ...texts], ORDER_MS)
    if (reply?.[1] !== 1) return false
    await new Promise((r) => setTimeout(r, SETTLE_MS))
    return (await this.sceneName(n)) === name
  }

  /** 분석기가 지금 듣는 곳의 번호. 믹서가 답하지 않으면 undefined */
  async rtaSource(): Promise<number | undefined> {
    const n = await this.#ask(RTA)
    return typeof n === 'number' ? n : undefined
  }
  /** ChangeEngine 전용. 분석기가 들을 곳을 바꾸고, 다시 읽어 맞으면 true. 소리는 그대로다 */
  async aim(n: number): Promise<boolean> {
    for (let i = 0; i < AIM_TRIES; i++) {
      this.#raw(RTA, [{ t: 'i', v: n }])
      if ((await this.rtaSource()) === n) return true
    }
    return false
  }

  /** ChangeEngine 전용. 믹서는 보낸 쪽에 알려 주지 않으므로 쓴 뒤 read 로 확인해야 한다 */
  write(address: string, value: Value) {
    this.#raw(address, [writeLeaf(address, value)])
  }

  #setStatus(patch: Partial<MixerStatus>) {
    this.status = { ...this.status, ...patch }
    this.emit('status', this.status)
  }

  #tick() {
    const now = performance.now()
    if (this.status.phase !== 'offline' && now - this.#heard > DEAD_MS) {
      this.#queue = []
      this.#asked.clear()
      this.#setStatus({ phase: 'offline', progress: 0 })
    }
    if (now - this.#aliveAt >= ALIVE_MS) {
      this.#aliveAt = now
      this.#send('/info')
    }
    if (now - this.#remoteAt >= REMOTE_MS) {
      this.#remoteAt = now
      this.#send('/xremote')
    }
    if (this.status.phase !== 'offline') this.#keepMeters(now)
    if (this.status.phase === 'ready' && now - this.#freshAt >= REFRESH_MS) {
      this.#freshAt = now
      const n = this.#fresh++
      this.#send('/node', [{ t: 's', v: HOT[n % HOT.length] }])
      if (n % 2) this.#send('/node', [{ t: 's', v: COLD[((n - 1) / 2) % COLD.length] }])
    }
    for (const [node, q] of this.#asked) {
      if (now - q.at < RETRY_MS) continue
      if (q.tries >= MAX_TRIES) {
        this.#asked.delete(node)
        this.#setStatus({ missing: [...this.status.missing, node] })
      } else {
        q.tries++
        q.at = now
        this.#send('/node', [{ t: 's', v: node }])
      }
    }
    this.#pump()
  }

  /** 미터 구독을 이어 간다. 한동안 안 오면 새로 구독한다 */
  #keepMeters(now: number) {
    const renew = now - this.#renewAt >= RENEW_MS
    if (renew) this.#renewAt = now
    for (const n of METERS) {
      const alias: OscArg = { t: 's', v: `meters/${n}` }
      if (now - (this.#meterAt.get(n) ?? -Infinity) > METER_LOST_MS) {
        this.#meterAt.set(n, now) // 답을 METER_LOST_MS 만큼 기다린다
        const all: OscArg[] = [0, 0, 1].map((v) => ({ t: 'i', v })) // 끝 1 = 가장 촘촘하게(약 50ms)
        this.#send('/batchsubscribe', [alias, { t: 's', v: `/meters/${n}` }, ...all])
      } else if (renew) this.#send('/renew', [alias])
    }
  }

  /** 전체 읽기를 처음부터 시작한다 */
  #sync() {
    this.#queue = [...NODES]
    this.#asked.clear()
    // 구독을 먼저 해야 읽는 동안 바뀐 값을 놓치지 않는다
    this.#remoteAt = performance.now()
    this.#send('/xremote')
    this.#setStatus({ phase: 'syncing', progress: 0, missing: [] })
    this.#pump()
  }

  #pump() {
    if (this.status.phase !== 'syncing') return
    const now = performance.now()
    let waiting = 0
    for (const q of this.#asked.values()) if (now - q.at < SLOT_MS) waiting++
    while (waiting < WINDOW && this.#queue.length) {
      waiting++
      const node = this.#queue.shift()!
      this.#asked.set(node, { tries: 1, at: now })
      this.#send('/node', [{ t: 's', v: node }])
    }
    const left = this.#queue.length + this.#asked.size
    if (left === 0) this.#setStatus({ phase: 'ready', progress: 1 })
    else if (left % 20 === 0) this.#setStatus({ progress: 1 - left / NODES.length })
  }

  /** 믹서에서 온 메시지 하나를 처리한다 */
  receive({ address, args }: OscMessage) {
    this.#heard = performance.now()
    if (address === '/info') {
      this.emit('other', address, args)
      if (this.status.phase !== 'offline') return
      this.status = { ...this.status, model: String(args[2]), firmware: String(args[3]) }
      return this.#sync()
    }
    // 끊긴 동안 늦게 온 값은 쓰지 않는다. 다시 연결되면 전부 새로 읽는다
    if (this.status.phase === 'offline') return
    const meter = address.match(/^\/?meters\/(\d+)$/)
    if (meter && Buffer.isBuffer(args[0])) {
      const frame = readMeters(Number(meter[1]), args[0])
      if (!frame) return
      this.#meterAt.set(Number(meter[1]), this.#heard)
      this.emit('meters', frame, args[0])
    } else if (address === 'node' || address === '/node') {
      const r = parseNode(String(args[0]))
      if (!r) return
      // 글자로 온 값은 반올림되어 있어, 같아 보이면 알고 있던 값을 둔다
      this.#apply(
        r.values.filter(([a, v]) => {
          const old = this.values.get(a)
          return old === undefined || !looksSame(a, old, v)
        }),
      )
      if (this.status.missing.includes(r.node))
        this.#setStatus({ missing: this.status.missing.filter((n) => n !== r.node) })
      if (this.#asked.delete(r.node)) this.#pump()
    } else if (this.#asking.has(address)) {
      // 물어본 답이다. 씬을 불렀다는 알림과 주소가 같아서 먼저 가른다
      this.emit('other', address, args)
      const waiting = this.#asking.get(address)!
      this.#asking.delete(address)
      for (const done of waiting) done(args)
    } else if (address === SCENE) {
      this.emit('other', address, args)
      // 씬을 부르면 알림이 한꺼번에 쏟아져 빠질 수 있다
      this.#sync()
    } else {
      const value = readLeaf(address, args[0])
      if (value === undefined) return void this.emit('other', address, args)
      this.#apply([[address, value]])
      const waiting = this.#waiters.get(address)
      this.#waiters.delete(address)
      for (const done of waiting ?? []) done(value)
    }
  }

  #apply(entries: [string, Value][]) {
    const changed = entries.filter(([a, v]) => this.values.get(a) !== v)
    if (!changed.length) return
    for (const [a, v] of changed) this.values.set(a, v)
    this.emit('change', Object.fromEntries(changed))
  }
}

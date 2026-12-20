// X32 연결: 전체 읽기(/node), 실시간 반영(/xremote), 끊김 감지와 다시 연결.
// 이 파일에서 나가는 것은 READS 에 적힌 읽기 명령뿐이다.
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import type { MixerStatus, Value, Values } from '../../../../packages/shared/mixer.ts'
import { decode, encode, type OscArg, type OscMessage } from './osc.ts'
import { NODES, parseNode, readLeaf } from './params.ts'

const READS = ['/info', '/node', '/xremote']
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

export class X32Client extends EventEmitter<{ status: [MixerStatus]; change: [Values] }> {
  readonly values = new Map<string, Value>()
  status: MixerStatus
  readonly port: number
  #sock = dgram.createSocket('udp4')
  #timer: NodeJS.Timeout
  #queue: string[] = []
  #asked = new Map<string, { tries: number; at: number }>()
  #heard = -Infinity
  #remoteAt = -Infinity
  #aliveAt = -Infinity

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
    this.#sock.close()
    this.removeAllListeners()
  }

  #send(address: string, args: OscArg[] = []) {
    if (!READS.includes(address)) throw new Error(`읽기 명령이 아님: ${address}`)
    // 랜선이 빠졌을 때의 오류는 무시한다(끊김은 DEAD_MS 로 판단)
    this.#sock.send(encode(address, args), this.port, this.status.host, () => {})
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
      if (this.status.phase !== 'offline') return
      this.status = { ...this.status, model: String(args[2]), firmware: String(args[3]) }
      return this.#sync()
    }
    // 끊긴 동안 늦게 온 값은 쓰지 않는다. 다시 연결되면 전부 새로 읽는다
    if (this.status.phase === 'offline') return
    if (address === 'node' || address === '/node') {
      const r = parseNode(String(args[0]))
      if (!r) return
      this.#apply(r.values)
      if (this.#asked.delete(r.node)) this.#pump()
    } else if (address === '/-show/prepos/current') {
      // 씬을 부르면 알림이 한꺼번에 쏟아져 빠질 수 있다
      this.#sync()
    } else {
      const value = readLeaf(address, args[0])
      if (value !== undefined) this.#apply([[address, value]])
    }
  }

  #apply(entries: [string, Value][]) {
    const changed = entries.filter(([a, v]) => this.values.get(a) !== v)
    if (!changed.length) return
    for (const [a, v] of changed) this.values.set(a, v)
    this.emit('change', Object.fromEntries(changed))
  }
}

// 가상 믹서: 실물 X32 Compact 대신 OSC 질문에 답한다. 소리는 나지 않는다.
import dgram from 'node:dgram'
import { once } from 'node:events'
import { headamp, headampOf, two, type Scene, type Value } from '../../packages/shared/mixer.ts'
import { decode, encode, type OscArg } from '../../apps/desktop/src/mixer/osc.ts'
import { formatNode, LEAVES, writeLeaf } from '../../apps/desktop/src/mixer/params.ts'

/** 실물과 같은 값: 구독은 10초 뒤 끊기고, 동시에 4대까지 */
const REMOTE_MS = 10_000
const REMOTE_MAX = 4
const METER_MS = 50

export type { Scene }

export type Sim = {
  port: number
  scene: Scene
  /** 받은 쓰기 명령(테스트 확인용) */
  writes: string[]
  /** true 를 돌려주면 그 메시지를 못 받은 것으로 친다(유실 흉내) */
  drop: (address: string, args: unknown[]) => boolean
  /** 분석기(RTA)가 듣는 곳. 70 이 메인, 98–129 가 채널의 EQ 뒤 */
  rta: number
  get: (address: string) => Value
  /** 믹서 앞에서 손으로 바꾼 것처럼 값을 바꾸고 구독자에게 알린다 */
  /** quiet 는 알림이 빠진 상황 흉내 */
  set: (address: string, value: Value, quiet?: boolean) => void
  /** 씬을 부른 것처럼 한꺼번에 바꾸고, 전체를 다시 읽으라고 알린다 */
  load: (entries: [string, Value][]) => void
  /** 저장된 씬의 이름. 이름을 주면 믹서 앞에서 고친 것처럼 바꾼다 */
  sceneName: (n: number, name?: string) => string | undefined
  close: () => void
}

const NAMES =
  '설교,사회,인도자,보컬 1,보컬 2,보컬 3,킥,스네어,탐,오버헤드 L,오버헤드 R,베이스,일렉,어쿠스틱,건반 L,건반 R'
const DCA_NAMES = '드럼,베이스,기타,건반,코러스,인도자,설교,효과'

function initialValues() {
  const values = new Map<string, OscArg>()
  for (const [address, kind] of LEAVES)
    values.set(address, { t: kind.osc, v: kind.osc === 's' ? '' : 0 } as OscArg)
  const put = (address: string, value: Value) => values.set(address, writeLeaf(address, value))

  for (const address of LEAVES.keys()) {
    if (/\/(mix(\/\d\d)?|dca\/\d|eq)\/on$/.test(address) || /^\/dca\/\d\/on$/.test(address))
      put(address, true)
    else if (/\/mix\/fader$/.test(address) || /^\/dca\/\d\/fader$/.test(address)) put(address, 0)
    else if (/\/pan$|\/trim$|\/eq\/\d\/g$/.test(address)) put(address, 0)
    else if (/\/mix\/st$/.test(address)) put(address, true)
    else if (/\/eq\/\d\/type$/.test(address)) put(address, 'PEQ')
    else if (/\/eq\/\d\/q$/.test(address)) put(address, 2)
    else if (/\/eq\/\d\/f$/.test(address))
      put(address, [125, 500, 2000, 8000, 4000, 12000][Number(address.at(-3)) - 1])
    else if (/\/headamp\/\d+\/gain$/.test(address)) put(address, 25)
    else if (/\/dyn\/ratio$/.test(address)) put(address, 3)
    else if (/\/dyn\/thr$/.test(address)) put(address, 0)
    else if (/\/gate\/mode$/.test(address)) put(address, 'GATE')
  }
  for (let c = 1; c <= 32; c++) {
    put(`/ch/${two(c)}/config/source`, c)
    put(`/ch/${two(c)}/config/name`, NAMES.split(',')[c - 1] ?? '')
    put(`/ch/${two(c)}/preamp/hpf`, 100)
  }
  DCA_NAMES.split(',').forEach((n, i) => put(`/dca/${i + 1}/config/name`, n))
  for (const bank of ['IN', 'PLAY'])
    ['AN1-8', 'AN9-16', 'A1-8', 'A9-16'].forEach((b, i) =>
      put(`/config/routing/${bank}/${i * 8 + 1}-${i * 8 + 8}`, b),
    )
  put(`${headamp(0)}/phantom`, true)
  // 1–6 은 버스 1–6, 7·8 은 메인
  ;[4, 5, 6, 7, 8, 9, 1, 2].forEach((src, i) => put(`/outputs/main/0${i + 1}/src`, src))
  return values
}

/** 예시 씬: 이름과, 처음 상태에서 다른 값 */
const EXAMPLES: [string, [string, Value][]][] = [
  [
    'SUNDAY 1',
    [
      ['/ch/04/mix/fader', -5],
      ['/ch/12/mix/on', false],
    ],
  ],
  [
    'SUNDAY 2',
    [
      ['/ch/04/mix/fader', -10],
      ['/dca/1/fader', -5],
      ['/main/st/mix/fader', -3],
    ],
  ],
]

/** 보통 말소리의 대역별 크기: [Hz, dB] */
const VOICE = [
  [20, -75],
  [63, -61],
  [100, -46],
  [200, -40],
  [500, -38],
  [1000, -46],
  [2000, -51],
  [4000, -54],
  [8000, -56],
  [20_000, -70],
]
/** 채널 점검을 연습할 수 있게 목소리마다 흠을 하나씩 둔다: 1 먹먹함, 2 웅웅거림, 4 ㅅ 소리. 나머지는 깨끗하다 */
function voiceAt(ch: number, hz: number, scene: Scene): number {
  const n = Math.max(1, VOICE.findIndex(([f]) => f >= hz)) // prettier-ignore
  const [[f0, d0], [f1, d1]] = [VOICE[n - 1], VOICE[n]]
  const db = d0 + ((d1 - d0) * Math.log(hz / f0)) / Math.log(f1 / f0)
  if (scene === 'feedback' && ch === 1 && Math.abs(hz / 2480 - 1) < 0.04) return -12
  if (ch === 1 && hz > 160 && hz < 450) return db + 13
  if (ch === 2 && hz < 90) return db + 25
  if (ch === 4 && hz > 5000 && hz < 10_000)
    return db + (Math.floor(Date.now() / 100) % 5 ? -10 : 25)
  return db
}
/** 저음 잘라내기와 EQ 가 이 음을 바꾸는 양(dB) */
function toneAt(get: Sim['get'], id: string, hz: number): number {
  const num = (leaf: string) => Number(get(`/${id}/${leaf}`))
  const low = get(`/${id}/preamp/hpon`) ? Math.min(0, 18 * Math.log2(hz / num('preamp/hpf'))) : 0
  if (!get(`/${id}/eq/on`)) return low
  return [1, 2, 3, 4].reduce((sum, b) => {
    const off = num(`eq/${b}/q`) * (hz / num(`eq/${b}/f`) - num(`eq/${b}/f`) / hz)
    return sum + num(`eq/${b}/g`) / (1 + off ** 2)
  }, low)
}

/** 시나리오에 맞는 미터 한 장. 실물과 같은 리틀 엔디언 */
/** boost 는 처음보다 게인을 올린 만큼(dB). 쓰지 않는 채널이면 undefined */
function meterBlob(
  n: number,
  scene: Scene,
  get: Sim['get'],
  boost: (ch: number) => number | undefined,
  rta: number,
): Buffer {
  /** 버스·메인은 페이더와 뮤트를 따라간다 */
  const out = (at: string, db: number) =>
    get(`${at}/mix/on`) ? jitter(db) + Number(get(`${at}/mix/fader`)) : -128
  const jitter = (db: number, by = 3) => db + (Math.random() - 0.5) * 2 * by
  if (n === 15) {
    const b = Buffer.alloc(4 + 200)
    b.writeInt32LE(50)
    const ch = rta >= 98 && rta < 130 ? rta - 97 : rta >= 0 && rta < 32 ? rta + 1 : 0
    if (ch) {
      const gain = scene === 'dead' && ch === 1 ? undefined : boost(ch)
      for (let i = 0; i < 100; i++) {
        const hz = 20 * 1000 ** (i / 99)
        const tone = rta >= 98 ? toneAt(get, `ch/${two(ch)}`, hz) : 0
        const db = gain === undefined ? -128 : jitter(voiceAt(ch, hz, scene), 1) + gain + tone
        b.writeInt16LE(Math.round(Math.min(0, Math.max(-128, db)) * 256), 4 + i * 2)
      }
      return b
    }
    const beat = Math.floor(Date.now() / 400) % 5 // 음이 계속 바뀌는 음악
    for (let i = 0; i < 100; i++) {
      let db = jitter(-35 - i * 0.2)
      if ([20 + beat * 4, 32 + beat * 4, 44 + beat * 4].includes(i)) db += 18
      if (scene === 'feedback' && Math.abs(i - 69) <= 1) db = i === 69 ? -12 : -25
      b.writeInt16LE(Math.round(db * 256), 4 + i * 2)
    }
    return b
  }
  const levels = n === 1 ? Array(96).fill(-128) : Array(49).fill(-128)
  if (n === 1) {
    for (let c = 1; c <= 32; c++) levels[c - 1] = jitter(-20)
    if (scene === 'clip') levels[6] = jitter(0, 1)
    if (scene === 'buried') for (const c of [3, 4, 5, 6]) levels[c - 1] = jitter(-38)
    // 게인을 바꾸면 레벨도 바뀌어야 라인 체크를 연습할 수 있다
    for (let c = 1; c <= 32; c++) levels[c - 1] += boost(c) ?? -Infinity
    if (scene === 'dead') levels[0] = -128
  } else if (n === 2) {
    for (let b = 1; b <= 16; b++) levels[b - 1] = out(`/bus/${two(b)}`, -24)
    if (scene === 'nocast') levels[15] = -128
    levels[22] = out('/main/st', -14)
    levels[23] = out('/main/st', -14)
  }
  const b = Buffer.alloc(4 + levels.length * 4)
  b.writeInt32LE(levels.length)
  levels.forEach((db, i) => b.writeFloatLE(db <= -128 ? 0 : 10 ** (db / 20), 4 + i * 4))
  return b
}

/** port 0 이면 빈 포트를 쓴다(테스트용). 이 컴퓨터 안에서만 접속된다. */
export async function startSim(port = 10023): Promise<Sim> {
  const values = initialValues()
  const scenes = new Map(
    [['가상 믹서', []] as (typeof EXAMPLES)[number], ...EXAMPLES].map(([name, diff], n) => {
      const own = new Map(values)
      for (const [address, value] of diff) own.set(address, writeLeaf(address, value))
      return [n, { name, values: own }]
    }),
  )
  let current = 0
  const remotes = new Map<string, { port: number; address: string; until: number }>()
  const sock = dgram.createSocket('udp4')
  const meters = new Map<string, { port: number; address: string; n: number; until: number }>()
  const key = (r: { port: number; address: string }) => `${r.address}:${r.port}`

  const notify = (address: string, except?: string) => {
    for (const [k, r] of remotes) {
      if (r.until < Date.now()) remotes.delete(k)
      else if (k !== except) sock.send(encode(address, [values.get(address)!]), r.port, r.address)
    }
  }

  // 씬마다 게인이 다르므로, 불러온 때의 게인에서 알맞은 레벨이 나온다고 본다
  let heads: (number | undefined)[] = []
  let base: number[] = []
  const gain = (ch: number) => {
    const head = heads[ch - 1]
    const trim = Number(sim.get(`/ch/${two(ch)}/preamp/trim`))
    return trim + (head === undefined ? 0 : Number(sim.get(`${headamp(head)}/gain`)))
  }
  const rebase = () => {
    const all = Object.fromEntries([...LEAVES.keys()].map((a) => [a, sim.get(a)]))
    const channels = Array.from({ length: 32 }, (_, i) => i + 1)
    heads = channels.map((c) => headampOf(all, c))
    base = channels.map(gain)
  }
  const boost = (ch: number) =>
    sim.get(`/ch/${two(ch)}/config/name`) ? gain(ch) - base[ch - 1] : undefined

  const tellScene = (except?: string) => {
    for (const [k, r] of remotes)
      if (k !== except)
        sock.send(encode('/-show/prepos/current', [{ t: 'i', v: current }]), r.port, r.address)
  }

  const sim: Sim = {
    port: 0,
    scene: 'normal',
    writes: [],
    drop: () => false,
    rta: 70,
    get: (address) => LEAVES.get(address)!.fromOsc(values.get(address)!.v as string | number),
    set(address, value, quiet) {
      values.set(address, writeLeaf(address, value))
      if (!quiet) notify(address)
    },
    load(entries) {
      for (const [address, value] of entries) values.set(address, writeLeaf(address, value))
      rebase()
      current = 0
      tellScene()
    },
    sceneName(n, name) {
      const s = scenes.get(n)
      if (s && name !== undefined) s.name = name
      return s?.name
    },
    close() {
      clearInterval(timer)
      sock.close()
    },
  }

  rebase()

  const timer = setInterval(() => {
    for (const [k, m] of meters) {
      if (m.until < Date.now()) meters.delete(k)
      else
        sock.send(
          encode(`meters/${m.n}`, [
            { t: 'b', v: meterBlob(m.n, sim.scene, sim.get, boost, sim.rta) },
          ]),
          m.port,
          m.address,
        )
    }
  }, METER_MS)

  sock.on('message', (buf, from) => {
    let msg
    try {
      msg = decode(buf)
    } catch {
      return // 실물처럼 깨진 메시지는 조용히 버린다
    }
    const { address, args } = msg
    if (sim.drop(address, args)) return
    const reply = (to: string, out: OscArg[]) => sock.send(encode(to, out), from.port, from.address)
    const texts = (...all: string[]) => all.map((v): OscArg => ({ t: 's', v }))

    if (address === '/info') return reply(address, texts('V2.07', 'osc-server', 'X32C', '4.06'))
    if (address === '/xinfo') return reply(address, texts('127.0.0.1', '가상 믹서', 'X32C', '4.06'))
    if (address === '/xremote') {
      if (remotes.has(key(from)) || remotes.size < REMOTE_MAX)
        remotes.set(key(from), { ...from, until: Date.now() + REMOTE_MS })
      return
    }
    if (address === '/batchsubscribe') {
      const n = Number(String(args[1]).match(/^\/meters\/(\d+)$/)?.[1])
      if (args[0] === `meters/${n}`)
        meters.set(`${key(from)} ${args[0]}`, { ...from, n, until: Date.now() + REMOTE_MS })
      return
    }
    if (address === '/renew') {
      const m = meters.get(`${key(from)} ${args[0]}`)
      if (m) m.until = Date.now() + REMOTE_MS
      return
    }
    if (address === '/node') {
      const line = formatNode(String(args[0]), sim.get)
      if (line) reply('node', texts(line)) // 실물도 답 주소에는 앞의 / 가 없다
      return
    }

    if (address === '/-stat/rtasource') {
      if (!args.length) return reply(address, [{ t: 'i', v: sim.rta }])
      sim.writes.push(address)
      sim.rta = Number(args[0])
      return
    }
    if (address === '/-show/prepos/current') {
      if (!args.length) return reply(address, [{ t: 'i', v: current }])
      // 화면에 고른 씬만 옮겨지고 부르지는 않는다
      current = Number(args[0])
      return tellScene(key(from))
    }
    const [, slot, what] =
      address.match(/^\/-show\/showfile\/scene\/(\d{3})\/(name|hasdata)$/) ?? []
    if (slot) {
      const s = scenes.get(Number(slot))
      return reply(address, what === 'name' ? texts(s?.name ?? '') : [{ t: 'i', v: s ? 1 : 0 }])
    }
    if ((address === '/load' || address === '/save') && args[0] === 'scene') {
      sim.writes.push(address)
      const n = Number(args[1])
      const s = scenes.get(n)
      if (address === '/save') scenes.set(n, { name: String(args[2]), values: new Map(values) })
      else if (s) {
        for (const [a, v] of s.values) values.set(a, v)
        current = n
        rebase()
        tellScene(key(from))
      }
      const ok = address === '/save' || !!s
      return reply(address, [...texts('scene'), { t: 'i', v: ok ? 1 : 0 }])
    }

    const now = values.get(address)
    if (!now) return
    if (args.length === 0) return reply(address, [now])
    sim.writes.push(address)
    const [v] = args
    if (typeof v !== typeof now.v) return
    values.set(address, { t: now.t, v } as OscArg)
    notify(address, key(from)) // 보낸 쪽에는 알리지 않는다
    // 스테레오로 짝지은 버스는 한쪽을 바꾸면 다른 쪽도 따라간다
    const [, bus, leaf] = address.match(/^\/bus\/(\d\d)\/mix\/(fader|on)$/) ?? []
    const left = Number(bus) - ((Number(bus) + 1) % 2)
    if (bus && sim.get(`/config/buslink/${left}-${left + 1}`)) {
      const pair = `/bus/${two(Number(bus) === left ? left + 1 : left)}/mix/${leaf}`
      values.set(pair, values.get(address)!)
      notify(pair)
    }
  })

  sock.bind(port, '127.0.0.1')
  await once(sock, 'listening')
  sim.port = sock.address().port
  return sim
}

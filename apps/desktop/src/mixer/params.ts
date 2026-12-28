// X32 주소표: /node 로 읽을 묶음과 그 안의 값 순서, 값마다의 변환.
// /node 답은 씬 파일 한 줄과 같은 글자(예: /ch/01/mix ON -10.0 ON +0 OFF -oo)이고,
// 실시간 알림은 값 하나짜리 OSC(예: /ch/01/mix/fader 0.5)라서 둘을 같은 단위로 맞춘다.
import { OFF_DB, two, type Value } from '../../../../packages/shared/mixer.ts'
import type { OscArg } from './osc.ts'
import * as x from './xconv.ts'

type Arg = string | number
export type Kind = {
  osc: 's' | 'i' | 'f'
  parse: (text: string) => Value
  format: (v: Value) => string
  fromOsc: (a: Arg) => Value
  toOsc: (v: Value) => Arg
}

const num = (
  conv: { fromOsc: (f: number) => number; toOsc: (v: number) => number },
  format: (v: number) => string,
  parse: (s: string) => number = Number,
): Kind => ({
  osc: 'f',
  parse,
  format: (v) => format(v as number),
  fromOsc: (a) => conv.fromOsc(a as number),
  toOsc: (v) => conv.toOsc(v as number),
})
const signed = (digits: number) => (v: number) => (v < 0 ? '' : '+') + v.toFixed(digits)
const dB = (steps: number) =>
  num(
    {
      fromOsc: (f) => Math.max(OFF_DB, x.faderToDb(f)),
      toOsc: (v) => x.dbToFader(v, steps),
    },
    (v) => (v <= OFF_DB ? '-oo' : (v > 0 ? '+' : '') + v.toFixed(1)),
    (s) => (s === '-oo' ? OFF_DB : Number(s)),
  )
const enumOf = (names: string[]): Kind => ({
  osc: 'i',
  parse: (s) => s,
  format: String,
  fromOsc: (a) => names[a as number] ?? `?${a}`,
  toOsc: (v) => names.indexOf(v as string),
})

const text: Kind = {
  osc: 's',
  parse: (s) => s,
  format: (v) => `"${v}"`,
  fromOsc: String,
  toOsc: (v) => v as string,
}
const int: Kind = {
  osc: 'i',
  parse: Number,
  format: String,
  fromOsc: (a) => a,
  toOsc: (v) => v as number,
}
const onOff: Kind = {
  osc: 'i',
  parse: (s) => s === 'ON',
  format: (v) => (v ? 'ON' : 'OFF'),
  fromOsc: (a) => a === 1,
  toOsc: (v) => (v ? 1 : 0),
}
/** %00000101 → 5. 맨 오른쪽이 1번 */
const bits = (n: number): Kind => ({
  ...int,
  parse: (s) => parseInt(s.slice(1), 2),
  format: (v) => '%' + (v as number).toString(2).padStart(n, '0'),
})

const fader = dB(1024)
const level = dB(161)
const pan = num(x.pan, signed(0))
// 1k35 = 1350
const freq = num(
  x.eqFreq,
  (v) => {
    if (v < 999.95) return v.toFixed(1)
    const tens = Math.round(v / 10)
    return `${Math.floor(tens / 100)}k${two(tens % 100)}`
  },
  (s) => {
    const [k, rest] = s.split('k')
    return rest === undefined ? Number(s) : Number(k) * 1000 + Number(rest.padEnd(3, '0'))
  },
)
const eqType = enumOf(
  'LCut LShv PEQ VEQ HShv HCut BU6 BU12 BS12 LR12 BU18 BU24 BS24 LR24'.split(' '),
)
const RATIOS = [1.1, 1.3, 1.5, 2, 2.5, 3, 4, 5, 7, 10, 20, 100]
/** 정해진 비율만 있어 가장 가까운 것으로 맞춘다 */
const ratio: Kind = {
  osc: 'i',
  parse: Number,
  format: (v) => (v as number).toFixed((v as number) < 10 ? 1 : 0),
  fromOsc: (a) => RATIOS[a as number] ?? NaN,
  toOsc: (v) =>
    RATIOS.reduce((best, r, i) => {
      const off = (x: number) => Math.abs(x - (v as number))
      return off(r) < off(RATIOS[best]) ? i : best
    }, 0),
}
const color = enumOf('OFF RD GN YE BL MG CY WH OFFi RDi GNi YEi BLi MGi CYi WHi'.split(' '))
const block8 = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${name}${i * 8 + 1}-${i * 8 + 8}`)
const inputBlock = enumOf([
  ...block8('AN', 4),
  ...block8('A', 6),
  ...block8('B', 6),
  ...block8('CARD', 4),
  ...block8('UIN', 4),
])

type Leaf = [name: string, kind: Kind]
/** 묶음(앞의 / 없는 주소) → 값 목록. 안 쓰는 뒤쪽 값은 적지 않는다 */
const table = new Map<string, Leaf[]>()
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

const config: Leaf[] = [
  ['name', text],
  ['icon', int],
  ['color', color],
]
const eqBand: Leaf[] = [
  ['type', eqType],
  ['f', freq],
  ['g', num(x.eqGain, signed(2))],
  ['q', num(x.eqQ, (v) => v.toFixed(1))],
]
const on: Leaf[] = [['on', onOff]]
const whole = (v: number) => v.toFixed(0)
const times: Leaf[] = [
  ['attack', num(x.attack, whole)],
  ['hold', num(x.hold, (v) => v.toFixed(v < 10 ? 2 : 1))],
  ['release', num(x.release, whole)],
]
/** 그 줄에 끼운 장치. 하울링을 잡는 그래픽 EQ 가 여기에 걸려 있을 수 있다 */
const insert: Leaf[] = [
  ...on,
  ['pos', enumOf(['PRE', 'POST'])],
  [
    'sel',
    enumOf([
      'OFF',
      ...Array.from({ length: 16 }, (_, i) => `FX${(i >> 1) + 1}${'LR'[i % 2]}`),
      ...Array.from({ length: 6 }, (_, i) => `AUX${i + 1}`),
    ]),
  ],
]
const mix: Leaf[] = [['on', onOff], ['fader', fader]] // prettier-ignore
const fullMix: Leaf[] = [...mix, ['st', onOff], ['pan', pan], ['mono', onOff], ['mlevel', level]]
const grp: Leaf[] = [['dca', bits(8)], ['mute', bits(6)]] // prettier-ignore

function strip(at: string, bands: number, sends: number, mixLeaves: Leaf[]) {
  table.set(`${at}/mix`, mixLeaves)
  table.set(`${at}/dyn`, on)
  table.set(`${at}/insert`, insert)
  table.set(`${at}/eq`, on)
  for (const b of range(bands)) table.set(`${at}/eq/${b}`, eqBand)
  // 팬은 홀수 번호 센드에만 있다
  for (const s of range(sends))
    table.set(`${at}/mix/${two(s)}`, [
      ...on,
      ['level', level],
      ...(s % 2 ? [['pan', pan] as Leaf] : []),
    ])
  table.set(`${at}/grp`, grp)
}

table.set(
  'config/mute',
  range(6).map((n): Leaf => [String(n), onOff]),
)
// 스테레오로 짝지은 버스. 짝의 페이더와 뮤트는 믹서가 같이 움직인다
table.set(
  'config/buslink',
  [1, 3, 5, 7, 9, 11, 13, 15].map((n): Leaf => [`${n}-${n + 1}`, onOff]),
)
table.set('config/routing', [['routswitch', enumOf(['REC', 'PLAY'])]])
for (const bank of ['IN', 'PLAY'])
  table.set(
    `config/routing/${bank}`,
    ['1-8', '9-16', '17-24', '25-32'].map((b): Leaf => [b, inputBlock]),
  )
table.set(
  'config/userrout/in',
  range(32).map((n): Leaf => [two(n), int]),
)
for (const c of range(32)) {
  const at = `ch/${two(c)}`
  table.set(`${at}/config`, [...config, ['source', int]])
  table.set(`${at}/preamp`, [
    ['trim', num(x.trim, signed(1))],
    ['invert', onOff],
    ['hpon', onOff],
    ['hpslope', enumOf(['12', '18', '24'])],
    ['hpf', num(x.hpfFreq, (v) => v.toFixed(0))],
  ])
  table.set(`${at}/gate`, [
    ...on,
    ['mode', enumOf(['EXP2', 'EXP3', 'EXP4', 'GATE', 'DUCK'])],
    ['thr', num(x.gateThr, signed(1))],
    ['range', num(x.gateRange, (v) => v.toFixed(1))],
    ...times,
  ])
  strip(at, 4, 16, fullMix)
  // 버스와 메인의 컴프레서는 켜짐만 본다(strip)
  table.set(`${at}/dyn`, [
    ...on,
    ['mode', enumOf(['COMP', 'EXP'])],
    ['det', enumOf(['PEAK', 'RMS'])],
    ['env', enumOf(['LIN', 'LOG'])],
    ['thr', num(x.dynThr, (v) => v.toFixed(1))],
    ['ratio', ratio],
    ['knee', num(x.knee, whole)],
    ['mgain', num(x.makeup, (v) => v.toFixed(2))],
    ...times,
  ])
}
for (const b of range(16)) {
  table.set(`bus/${two(b)}/config`, config)
  strip(`bus/${two(b)}`, 6, 6, fullMix)
}
for (const m of range(6)) {
  table.set(`mtx/${two(m)}/config`, config)
  strip(`mtx/${two(m)}`, 6, 0, mix)
}
table.set('main/st/config', config)
strip('main/st', 6, 6, [...mix, ['pan', pan]])
table.set('main/m/config', config)
strip('main/m', 6, 6, mix)
for (const d of range(8)) {
  table.set(`dca/${d}`, mix)
  table.set(`dca/${d}/config`, config)
}
// 뒷면 출력 구멍마다 무엇이 나가는지
for (const [kind, count] of [
  ['main', 16],
  ['aux', 6],
] as const)
  // prettier-ignore
  for (const n of range(count)) table.set(`outputs/${kind}/${two(n)}`, [['src', int]])
for (let h = 0; h < 128; h++)
  table.set(`headamp/${String(h).padStart(3, '0')}`, [
    ['gain', num(x.headampGain, signed(1))],
    ['phantom', onOff],
  ])

export const NODES = [...table.keys()]
export const LEAVES = new Map<string, Kind>(
  [...table].flatMap(([node, leaves]) => leaves.map(([n, k]) => [`/${node}/${n}`, k] as const)),
)

/** /node 답 한 줄 → 묶음 이름과 값들. 모르는 묶음이거나 값이 모자라면 undefined */
export function parseNode(line: string): { node: string; values: [string, Value][] } | undefined {
  const [address, ...v] = [...line.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2])
  const node = address?.slice(1)
  const leaves = table.get(node ?? '')
  if (!leaves || v.length < leaves.length) return
  const values = leaves.map(([n, k], i): [string, Value] => [`${address}/${n}`, k.parse(v[i])])
  return values.some(([, x]) => Number.isNaN(x)) ? undefined : { node, values }
}

/** 가상 믹서가 /node 에 답할 글 */
export function formatNode(node: string, get: (address: string) => Value): string | undefined {
  const leaves = table.get(node)
  if (!leaves) return
  return `/${node} ${leaves.map(([n, k]) => k.format(get(`/${node}/${n}`))).join(' ')}\n`
}

/** 값 하나짜리 OSC 알림 → 값. 모르는 주소나 형식이면 undefined */
export function readLeaf(address: string, arg: unknown): Value | undefined {
  const kind = LEAVES.get(address)
  if (!kind || typeof arg !== (kind.osc === 's' ? 'string' : 'number')) return
  return kind.fromOsc(arg as Arg)
}

export function writeLeaf(address: string, value: Value): OscArg {
  const kind = LEAVES.get(address)
  if (!kind) throw new Error(`모르는 주소 ${address}`)
  return { t: kind.osc, v: kind.toOsc(value) } as OscArg
}

/** 들어온 값이 주소에 맞는지 보고 믹서 눈금에 맞춘다. 맞지 않으면 undefined */
export function normalize(address: string, value: unknown): Value | undefined {
  const kind = LEAVES.get(address)
  const sample = kind?.fromOsc(kind.osc === 's' ? '' : 0)
  if (!kind || typeof value !== typeof sample || Number.isNaN(value)) return
  const raw = kind.toOsc(value as Value)
  return raw === -1 ? undefined : kind.fromOsc(raw)
}

/** 두 값이 믹서에서 같은 눈금인지 */
export function same(address: string, a: Value, b: Value): boolean {
  const kind = LEAVES.get(address)!
  if (kind.osc !== 'f') return a === b
  return Math.abs((kind.toOsc(a) as number) - (kind.toOsc(b) as number)) < 1e-6
}

/** /node 로 읽은 값은 0.1 단위 글자라 같은 값도 조금 달라 보인다. 화면에서 같아 보이면 같다고 본다 */
export function looksSame(address: string, a: Value, b: Value) {
  if (typeof a !== 'number') return a === b
  const { format, parse } = LEAVES.get(address)!
  const [x, y] = [a, b].map((v) => parse(format(v)) as number)
  return Math.abs(x - y) <= Math.max(0.1, Math.abs(y) * 0.001) + 1e-9
}

/** from 에서 to 로 가는 중간값들(끝값 포함). 페이더 위치가 고르게 움직이도록 믹서 눈금에서 나눈다 */
export function ramp(address: string, from: Value, to: Value, steps: number): Value[] {
  const kind = LEAVES.get(address)!
  const [a, b] = [kind.toOsc(from) as number, kind.toOsc(to) as number]
  return Array.from({ length: steps }, (_, i) =>
    i === steps - 1 ? to : kind.fromOsc(a + ((b - a) * (i + 1)) / steps),
  )
}

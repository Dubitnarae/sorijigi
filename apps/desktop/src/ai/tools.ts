// AI 가 쓰는 도구. 읽기와 제안만 있고, 믹서 값을 바꾸는 도구는 만들지 않는다.
// 입력은 AI 가 쓴 것이라 형식이 틀릴 수 있으므로 하나하나 확인한다.
import { label, stripName, valueText } from '../../../../packages/shared/labels.ts'
import {
  busPair,
  guessKind,
  headamp,
  headampOf,
  membersOf,
  mutedBy,
  SCENE_MAX,
  sceneText,
  slotText,
  socketsOf,
  two,
  type Outcome as Felt,
  type Alert,
  type Proposal,
  type ProposalOption,
  type SceneAct,
  type StripInfo,
  type Value,
  type Values,
  type Who,
} from '../../../../packages/shared/mixer.ts'
import type { ChangeEngine } from '../engine/engine.ts'
import { canHalve, kindOf, QUIET_DB } from '../engine/rules.ts'
import type { Analysis } from '../state/analysis.ts'
import type { Call, ToolSpec } from './providers.ts'

export type Context = {
  connected: boolean
  /** 이름을 채널 맵대로 바꾼 값(naming) */
  values: Values
  /** 믹서 값 그대로 */
  real: Values
  strips: StripInfo[]
  analysis: Analysis
  alerts: Alert[]
  engine: ChangeEngine
  who: Who
  hideNames: boolean
}
/** 도구 결과. 카드나 되묻기가 만들어지면 그 질문은 여기서 끝난다 */
export type Outcome =
  | { text: string; error?: boolean }
  | { proposal: Proposal }
  | { question: string; choices: string[] }

type Tool = ToolSpec & {
  run: (input: Record<string, unknown>, c: Context) => Outcome | Promise<Outcome>
}

const STRIPS = [
  ...Array.from({ length: 32 }, (_, i) => `ch/${two(i + 1)}`),
  ...Array.from({ length: 16 }, (_, i) => `bus/${two(i + 1)}`),
  ...Array.from({ length: 6 }, (_, i) => `mtx/${two(i + 1)}`),
  ...Array.from({ length: 8 }, (_, i) => `dca/${i + 1}`),
]
const FOUND_MAX = 10
/** 거의 내려가 있던 것을 올릴 때는 적어도 QUIET_DB 보다 이만큼은 커야 들린다 */
const HEARD_DB = 2
/** 그때 AI 에게 권하는 폭 */
const LIFT_DB = 6

/** 채널 맵의 이름을 믹서 이름 대신 넣는다. 이름을 숨기는 설정이면 모두 비운다 */
export function naming(values: Values, strips: StripInfo[], hide: boolean): Values {
  const out = { ...values }
  for (const id of STRIPS) {
    const own = strips.find((s) => s.id === id)?.name
    if (hide) out[`/${id}/config/name`] = ''
    else if (own) out[`/${id}/config/name`] = own
  }
  return out
}

/** 이름 바로 뒤에 올 수 있는 말. 「인도자」의 「인도」처럼 다른 낱말의 앞부분은 이름으로 보지 않는다 */
const TAIL =
  '(?=님?(?:(?:이|가|은|는|을|를|의|도|만|에|에서|에게|한테|께|께서|와|과|랑|이랑|하고|로|으로|보다|처럼|까지|부터|요|이요)(?:도|만|는|은)?)?(?![\\p{L}\\p{N}]))'
/** 악기와 맡은 일을 부르는 말. 사람 이름이 아니라 남겨도 되고, 지우면 AI 가 무슨 소리인지 모른다 */
const COMMON =
  /^(?:설교자?|사회자?|인도자?|보컬|싱어|코러스|성가대|찬양팀?|드럼|킥|스네어|탐|심벌|오버헤드|하이햇|베이스|일렉|어쿠스틱|(?:일렉 ?|어쿠스틱 ?|통)?기타|건반|피아노|신디|악기|반주|효과)(?: ?(?:\d{1,2}번?|[LR]))?(?: 모니터| 마이크)?$/
/** 사람이 쓴 질문 속의 이름을 「채널 5」처럼 번호로 바꾼다. 똑같이 적혀 있을 때만 바꾸고, 여러 곳의 이름이면 모두 적는다 */
export function numbering(real: Values, strips: StripInfo[]): (text: string) => string {
  const owners = new Map<string, Set<string>>()
  for (const id of STRIPS) {
    const s = strips.find((x) => x.id === id)
    // 버스는 듣는 사람으로 부른다(「인도자」, 「인도자 모니터」)
    const heard = s?.place && /^(bus|mtx)/.test(id) ? [s.place, `${s.place} ${s.kind}`] : []
    for (const raw of [s?.name, real[`/${id}/config/name`], ...heard]) {
      const name = String(raw ?? '').trim()
      // 「3」이나 「A」는 값이나 카드 번호일 수 있다
      if (/[가-힣]|\p{L}.|.\p{L}/u.test(name))
        owners.set(name, (owners.get(name) ?? new Set()).add(id))
    }
  }
  if (!owners.size) return (text) => text
  // 긴 이름부터 본다. 숫자로 끝나는 이름은 「보컬 1번」처럼도 부른다
  const all = [...owners.keys()]
    .toSorted((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (/\d$/.test(n) ? '번?' : ''))
  const found = new RegExp(`(?<![\\p{L}\\p{N}])(?:${all.join('|')})${TAIL}`, 'gu')
  return (text) =>
    text.replace(found, (name) => {
      const ids = owners.get(name) ?? owners.get(name.slice(0, -1))!
      const where = [...ids].map((id) => stripName({}, id)).join(' 또는 ')
      return COMMON.test(name) ? `${name}(${where})` : where
    })
}

export type Strip = {
  id: string
  name: string
  kind: string
  grp: string
  place: string
  memo: string
  protected: boolean
}
/** 쓰는 채널·버스만. 종류는 사람이 적은 것이 없으면 믹서 이름으로 짐작한다 */
export function usedStrips(real: Values, strips: StripInfo[], hide: boolean): Strip[] {
  return STRIPS.flatMap((id) => {
    const s = strips.find((x) => x.id === id)
    const name = s?.name || String(real[`/${id}/config/name`] ?? '')
    if (!name && !s) return []
    return {
      id,
      name: hide ? '' : name,
      kind: s?.kind || (id.startsWith('ch') ? guessKind(name) : ''),
      grp: s?.grp ?? '',
      place: hide ? '' : (s?.place ?? ''),
      memo: hide ? '' : (s?.memo ?? ''),
      protected: s?.protected ?? false,
    }
  })
}

const round = (v: Value) => (typeof v === 'number' ? +v.toFixed(1) : v)
const meterId = (id: string) => id.replace('/0', '/')
const level = (c: Context, id: string, seconds = 5) => {
  const s = c.analysis.summary(meterId(id), seconds * 1000)
  return (
    s && {
      peak_dBFS: Math.round(s.peak),
      average_dBFS: Math.round(s.average),
      clips: s.clips,
      no_signal: s.noSignal,
    }
  )
}
/** 그 줄에 끼운 장치(하울링을 잡는 그래픽 EQ 등). 안쪽 값은 이 프로그램이 읽지 못한다 */
const inserted = (values: Values, id: string) =>
  values[`/${id}/insert/on`] === true &&
  values[`/${id}/insert/sel`] !== 'OFF' &&
  `끼운 장치 ${values[`/${id}/insert/sel`]}`
const phantom = (values: Values, id: string) => {
  const h = id.startsWith('ch') ? headampOf(values, Number(id.slice(3))) : undefined
  return h !== undefined && values[`${headamp(h)}/phantom`] === true && '마이크 전원(48V) 켜짐'
}
const json = (v: unknown): Outcome => ({ text: JSON.stringify(v) })

/** 질문마다 함께 보내는 지금 상태. 도구를 부르는 횟수를 줄인다 */
export function overview(c: Context) {
  const used = usedStrips(c.real, c.strips, c.hideNames)
  return {
    connected: c.connected,
    service_mode: c.engine.service,
    main: {
      on: c.values['/main/st/mix/on'],
      fader_dB: round(c.values['/main/st/mix/fader'] ?? 0),
      wiring: [socketsOf(c.values, 'main/st'), inserted(c.values, 'main/st')]
        .filter(Boolean)
        .join(' | '),
      ...level(c, 'main/1'),
    },
    alerts: c.alerts.map((a) => (a.ch ? `ch/${two(a.ch)}: ${a.text}` : a.text)),
    muted_groups: [1, 2, 3, 4, 5, 6].filter((g) => c.values[`/config/mute/${g}`] === true),
    // 사람은 번호를 모른다. 누가 묶였는지 알아야 AI 가 묻지 않고 고른다
    mute_groups: [1, 2, 3, 4, 5, 6].flatMap((g) => {
      const members = membersOf(c.values, 'mute', g)
      return members.length ? [`뮤트 그룹 ${g} | 묶인 것 ${members.join(' ')}`] : []
    }),
    strips: used.map((s) => {
      const isDca = s.id.startsWith('dca')
      const mix = isDca ? `/${s.id}` : `/${s.id}/mix`
      const why = s.id.startsWith('ch')
        ? mutedBy(c.values, Number(s.id.slice(3)))
        : c.values[`${mix}/on`] === false
          ? ['뮤트']
          : []
      const l = isDca ? undefined : level(c, s.id)
      // 사람은 DCA 번호를 모른다. 무엇이 묶였는지 알아야 AI 가 묻지 않고 고른다
      const members =
        isDca && used.filter((m) => dcasOf(c.values, m.id).includes(s.id)).map((m) => m.id)
      return [
        s.id,
        s.name,
        socketsOf(c.values, s.id),
        phantom(c.values, s.id),
        inserted(c.values, s.id),
        `fader ${round(c.values[`${mix}/fader`] ?? 0)}`,
        members && members.length && `묶인 것 ${members.join(' ')}`,
        l && (l.no_signal ? '무신호' : `peak ${l.peak_dBFS} avg ${l.average_dBFS}`),
        l?.clips && `찌그러짐 ${l.clips}회`,
        why.length && `꺼짐(${why.join(', ')})`,
        s.id.startsWith('ch') && c.values[`/${s.id}/mix/st`] === false && '메인 보내기 꺼짐',
      ]
        .filter(Boolean)
        .join(' | ')
    }),
  }
}

function settings(c: Context, id: string, sends: boolean) {
  const out: Values = {}
  for (const [address, v] of Object.entries(c.values)) {
    const kind = kindOf(address)
    // 제안할 수 없는 것은 알려 주지 않는다. 믹서에 적힌 이름은 아래에서 따로 넣는다
    if (!address.startsWith(`/${id}/`) || !kind || ['pan', 'copyOnly', 'name'].includes(kind))
      continue
    if (!sends && /\/mix\/\d\d\//.test(address)) continue
    out[address] = round(v)
  }
  if (id.startsWith('ch')) {
    const h = headampOf(c.values, Number(id.slice(3)))
    if (h !== undefined) out[`${headamp(h)}/gain`] = round(c.values[`${headamp(h)}/gain`])
  }
  const name = `/${id}/config/name`
  if (!c.hideNames && name in c.real) out[name] = c.real[name]
  return out
}
/** 소리가 끊기거나 안 나가는 이유가 되지만 이 프로그램으로는 못 바꾸는 것 */
const fixed = (c: Context, id: string) => ({
  '게이트 방식': c.values[`/${id}/gate/mode`],
  '컴프레서 방식': c.values[`/${id}/dyn/mode`],
  '메인으로 보내기': c.values[`/${id}/mix/st`] === false ? '꺼짐' : '켜짐',
})
export const dcasOf = (values: Values, id: string) => {
  const bits = Number(values[`/${id}/grp/dca`] ?? 0)
  return [1, 2, 3, 4, 5, 6, 7, 8].filter((d) => (bits >> (d - 1)) & 1).map((d) => `dca/${d}`)
}

const text = (v: unknown, max = 300) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const record = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const within = (v: unknown, lo: number, hi: number, usual: number) =>
  typeof v === 'number' && v >= lo ? Math.min(v, hi) : usual
/** 값은 회사마다 형식 지원이 달라 글자로 받는다: "-3.5", "true", "PEQ" */
function toValue(v: unknown): Value | undefined {
  if (typeof v === 'number' || typeof v === 'boolean') return v
  const s = text(v)
  if (s === 'true' || s === 'false') return s === 'true'
  return s === '' ? undefined : Number.isNaN(Number(s)) ? s : Number(s)
}

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  required,
})
const str = (description: string) => ({ type: 'string', description })

export type Draft = Pick<ProposalOption, 'title' | 'reason' | 'effect'> & {
  items: { address: string; value: Value }[]
  copy?: true
}
/** 짝지은 버스의 페이더와 뮤트는 믹서가 같이 움직이므로 카드에도 둘 다 넣는다. 서로 다른 값이면 먼저 적은 쪽을 따른다 */
function withPairs(values: Values, items: Draft['items']): Draft['items'] {
  const added = new Set<string>()
  return items.flatMap((i) => {
    if (added.has(i.address)) return []
    const [, bus, leaf] = i.address.match(/^\/(bus\/\d\d)\/mix\/(fader|on)$/) ?? []
    const other = bus && busPair(values, bus)
    if (!other) return [i]
    const address = `/${other}/mix/${leaf}`
    added.add(address)
    return [i, { address, value: i.value }]
  })
}
type Moves = ProposalOption['items']
/** 꺼진 것은 올려도 들리지 않는다. 같은 카드에서 함께 켜면 괜찮다 */
function unheard(values: Values, items: Moves): string | undefined {
  const next: Values = { ...values, ...Object.fromEntries(items.map((i) => [i.address, i.to])) }
  for (const { address, from, to } of items) {
    const [, ch, leaf] = address.match(/^\/ch\/(\d\d)\/(.+)$/) ?? []
    const strip = address.match(/^\/(ch|bus|mtx)\/\d\d/)?.[0]
    const louder = +to > +from
    if (leaf === 'mix/fader' && louder) {
      const why = mutedBy(next, Number(ch))
      if (why.length) return `소리가 꺼져 있어(${why.join(', ')}) 페이더를 올려도 들리지 않습니다.`
    }
    const group = address.match(/^(\/(?:bus|mtx)\/\d\d\/mix|\/dca\/\d)\/fader$/)?.[1]
    if (group && louder && next[`${group}/on`] === false)
      return '소리가 꺼져 있어 페이더를 올려도 들리지 않습니다.'
    const send = address.match(/^(.*\/mix\/\d\d)\/level$/)?.[1]
    if (send && louder && next[`${send}/on`] === false)
      return '그 버스로 보내기가 꺼져 있어 올려도 들리지 않습니다.'
    if (/\/eq\/\d\//.test(address) && next[`${strip}/eq/on`] === false)
      return '이 채널의 음색(EQ)이 꺼져 있어 바꿔도 들리지 않습니다.'
    const unit = leaf?.match(/^(gate|dyn)\/(?!on$)/)?.[1]
    if (unit && next[`/ch/${ch}/${unit}/on`] === false)
      return `${unit === 'gate' ? '게이트' : '컴프레서'}가 꺼져 있어 바꿔도 들리지 않습니다.`
    if (leaf === 'preamp/hpf' && next[`/ch/${ch}/preamp/hpon`] === false)
      return '저음 잘라내기가 꺼져 있어 바꿔도 들리지 않습니다.'
  }
}
/** 말소리 크기와 게이트 기준 사이에 두는 여유 */
const GATE_ROOM = 10
/** 게이트가 말소리까지 막게 되는 제안인지. 소리가 없으면 알 수 없어 한도(rules)만 본다 */
function chokes(c: Context, items: Moves): string | undefined {
  const next: Values = { ...c.values, ...Object.fromEntries(items.map((i) => [i.address, i.to])) }
  for (const { address, from, to } of items) {
    const [, id] = address.match(/^\/(ch\/\d\d)\/gate\/(?:on|thr)$/) ?? []
    if (!id || !next[`/${id}/gate/on`] || +to < +from) continue
    const s = c.analysis.summary(meterId(id), HEARD_MS)
    const most = s && !s.noSignal && Math.floor(s.average) - GATE_ROOM
    if (typeof most === 'number' && +next[`/${id}/gate/thr`] > most)
      return `게이트 기준이 지금 소리(평균 ${Math.round(s!.average)} dB)와 너무 가까워 말까지 끊깁니다. ${most} dB보다 낮게 정하세요.`
  }
}
const HEARD_MS = 30_000
/** 소리가 없을 때 짐작하는 최대 크기. 라인 체크의 목표와 같다 */
const USUAL_PEAK = -14
/** 컴프레서를 지나며 커지는 양(dB, 눌리면 음수). 가장 큰 소리에서 어림한다 */
function squeezed(values: Values, id: string, peak: number): number {
  const at = `/${id}/dyn`
  if (!values[`${at}/on`]) return 0
  const over = Math.max(0, peak - Number(values[`${at}/thr`]))
  return Number(values[`${at}/mgain`]) - over * (1 - 1 / Number(values[`${at}/ratio`]))
}
/** 게인·트림·페이더·DCA·컴프레서를 저마다 한도까지 움직이면 한 채널에서는 몇 배가 된다. 가장 많이 겹친 dB */
function stacked(c: Context, items: Moves): number {
  const { values } = c
  const next: Values = { ...values, ...Object.fromEntries(items.map((i) => [i.address, i.to])) }
  const move = (address: string) => {
    const i = items.find((x) => x.address === address)
    if (!i) return 0
    // 거의 안 들리던 데서 올라오는 폭은 한도에서처럼 세지 않는다
    const floor = address.endsWith('/fader') ? QUIET_DB : -Infinity
    return Math.max(+i.to, floor) - Math.max(+i.from, floor)
  }
  const sums = Array.from({ length: 32 }, (_, n) => {
    const id = `ch/${two(n + 1)}`
    const h = headampOf(values, n + 1)
    const moves = [
      h === undefined ? 0 : move(`${headamp(h)}/gain`),
      move(`/${id}/preamp/trim`),
      move(`/${id}/mix/fader`),
      ...dcasOf(values, id).map((d) => move(`/${d}/fader`)),
    ].filter(Boolean)
    const s = c.analysis.summary(meterId(id), HEARD_MS)
    const peak = s && !s.noSignal ? s.peak : USUAL_PEAK
    const comp = squeezed(next, id, peak) - squeezed(values, id, peak)
    // 하나뿐이면 그 항목의 한도로 이미 보았다
    return moves.length > 1 || comp ? Math.abs(moves.reduce((a, b) => a + b, comp)) : 0
  })
  return Math.max(...sums)
}
/** 안전 규칙을 통과하면 카드 한 장, 걸리면 이유(rule 은 주소로 적은 AI 용) */
export async function makeOption(
  c: Context,
  { title, reason, effect, items, copy }: Draft,
): Promise<ProposalOption | { refused: string; rule?: string }> {
  const r = await c.engine.review({
    who: c.who,
    source: 'proposal',
    items: withPairs(c.values, items),
    copy,
  })
  if (!r.ok) return { refused: r.text, rule: r.rule }
  if (!r.items.length) return { refused: '이미 그 값이라 바뀌는 것이 없습니다.' }
  // 한도는 지켰지만 올려도 들리지 않는 제안은 사람을 헷갈리게 할 뿐이다
  for (const { address, before, after } of r.items) {
    const kind = kindOf(address)
    if ((kind !== 'fader' && kind !== 'group' && kind !== 'send') || after <= before) continue
    const most = c.engine.once(kind)
    // 0.3 은 믹서 눈금 반올림
    const enough = QUIET_DB + Math.min(HEARD_DB, most) - 0.3
    if (+after > QUIET_DB && (+after >= enough || +before > QUIET_DB - HEARD_DB)) continue
    const why = `${round(after)} dB로 올려도 거의 들리지 않습니다. ${QUIET_DB} dB까지 올리는 것은 한도로 세지 않으니 ${QUIET_DB + Math.min(LIFT_DB, most)} dB로 정하세요.`
    return { refused: why, rule: `${address}: ${why}` }
  }
  const moves = r.items.map((x) => ({ address: x.address, from: x.before, to: x.after }))
  if (copy) return { title, reason, effect, items: moves, caution: true, canHalve: false, copy }
  const choked = chokes(c, moves)
  if (choked) return { refused: choked }
  const off = unheard(c.values, moves)
  if (off) return { refused: off, rule: `${off} 켜는 항목을 같은 제안에 함께 넣으세요.` }
  const most = c.engine.once('fader')
  const sum = stacked(c, moves)
  if (sum > most + 0.3)
    return {
      refused: `한 채널의 소리가 모두 더해 ${round(sum)} dB 바뀝니다. 한 번에 ${most} dB까지만 됩니다.`,
    }
  return {
    title,
    reason,
    effect,
    items: moves,
    caution: r.question !== '',
    canHalve: r.items.some((x) => canHalve(x.address)),
  }
}

const DB = /\/(fader|level|gain|trim|g)$/
/** 적은 말과 반대로 움직이거나 맞춰 둔 음색 칸을 덮어쓰는 제안이면 AI 에게 돌려줄 이유 */
function mistaken(values: Values, title: string, items: ProposalOption['items']) {
  const up = /올리|올려|키우|키워|크게/.test(title)
  const down = /내리|내려|줄이|줄여|낮추|낮춰|깎|작게/.test(title)
  const moves = items.filter((i) => DB.test(i.address)).map((i) => +i.to - +i.from)
  // 게인을 내리고 페이더를 올리는 것처럼 두 방향이 섞인 카드는 바른 것이다
  if (up !== down && moves.length && moves.every((m) => (up ? m < 0 : m > 0)))
    return `제목은 ${up ? '올리기' : '내리기'}인데 적은 값으로 바꾸면 소리가 ${up ? '작아집니다' : '커집니다'}. value 는 더할 양이 아니라 바꾼 뒤의 값입니다.`
  for (const { address, from, to } of items) {
    const [, band, leaf] = address.match(/^(.*\/eq\/\d)\/(f|type)$/) ?? []
    const used = Math.abs(Number(values[`${band}/g`] ?? 0)) >= 0.5
    if (!band || !used || from === to) continue
    // 조금 맞추는 것은 괜찮다. 반 옥타브 넘게 옮기면 다른 소리를 위해 맞춘 것이 사라진다
    if (leaf === 'type' || Math.abs(Math.log2(+to / +from)) > 0.5)
      return `${address}: 이미 쓰고 있는 칸(세기가 0이 아님)이라 옮기면 맞춰 둔 것이 사라집니다. 빈 칸을 쓰고, 빈 칸이 없으면 가장 가까운 칸의 세기만 바꾸거나 페이더로 하세요.`
  }
}

/** 씬 이름은 가리기로 했을 수 있어 번호만 남긴다 */
const unnamed = (text: string) => text.replace(/^(씬 \d\d) .*?( 부르기| 저장)$/, '$1$2')

const COPY_MAX = 8
/** 베낄 수 있는 묶음 */
const PARTS: Record<string, RegExp> = {
  eq: /^eq\//,
  lowcut: /^preamp\/hp/,
  gate: /^gate\//,
  comp: /^dyn\//,
}
export const TOOLS: Tool[] = [
  {
    name: 'get_overview',
    description:
      '연결 상태, 예배 모드, 메인 레벨, 경고, 채널마다 페이더·레벨·꺼진 이유를 다시 읽는다.',
    schema: object({}),
    run: (_, c) => json(overview(c)),
  },
  {
    name: 'get_channels',
    description:
      '채널·버스·매트릭스·DCA의 현재 설정을 주소와 값으로 읽는다. 제안하기 전에 주소와 지금 값을 여기서 확인한다. 이름·종류·그룹·번호(ch/03)로 찾는다.',
    schema: object(
      {
        find: {
          type: 'array',
          items: { type: 'string' },
          description: '찾을 말 목록. 예: ["보컬", "ch/07", "드럼"]',
        },
        sends: { type: 'boolean', description: '모니터·효과 버스로 보내는 양도 읽을지' },
      },
      ['find'],
    ),
    run(input, c) {
      const words = list(input.find)
        .map((w) => text(w).toLowerCase())
        .filter(Boolean)
      if (!words.length) return { text: 'find 에 찾을 말을 넣어 주세요.', error: true }
      const named = usedStrips(c.real, c.strips, c.hideNames)
      const all = STRIPS.map(
        (id) =>
          named.find((s) => s.id === id) ?? {
            id,
            name: '',
            kind: '',
            grp: '',
            place: '',
            memo: '',
            protected: false,
          },
      )
      const found = all.filter((s) =>
        words.some(
          (w) => s.id === w || [s.name, s.kind, s.grp].some((t) => t.toLowerCase().includes(w)),
        ),
      )
      return json({
        found: found.slice(0, FOUND_MAX).map((s) => ({
          ...s,
          dca: dcasOf(c.values, s.id),
          level: s.id.startsWith('dca') ? undefined : level(c, s.id),
          settings: settings(c, s.id, input.sends === true),
          ...(s.id.startsWith('ch') && { '참고(바꿀 수 없음, 믹서에서 확인)': fixed(c, s.id) }),
        })),
        ...(found.length > FOUND_MAX && { more: found.slice(FOUND_MAX).map((s) => s.id) }),
      })
    },
  },
  {
    name: 'get_meter_summary',
    description: '최근 몇 초 동안의 피크·평균·찌그러진 횟수·무신호 여부를 읽는다.',
    schema: object(
      {
        ids: {
          type: 'array',
          items: { type: 'string' },
          description: 'ch/01, bus/03, mtx/01, main/1(왼쪽), main/2(오른쪽)',
        },
        seconds: { type: 'number', description: '1–30, 안 적으면 5' },
      },
      ['ids'],
    ),
    run: (input, c) =>
      json(
        Object.fromEntries(
          list(input.ids)
            .map((id) => text(id))
            .map((id) => [id, level(c, id, within(input.seconds, 1, 30, 5)) ?? '미터 값 없음']),
        ),
      ),
  },
  {
    name: 'get_spectrum_summary',
    description: '믹서의 주파수 분석(RTA, 보통 메인 출력)을 대역마다 평균 dB로 읽는다.',
    schema: object({}),
    run: (_, c) => json(c.analysis.spectrum() ?? '분석 값 없음'),
  },
  {
    name: 'get_recent_changes',
    description: '이 프로그램에서 최근에 바꾼 내용을 읽는다.',
    schema: object({ count: { type: 'number', description: '1–20, 안 적으면 10' } }),
    run: (input, c) =>
      json(
        c.engine.history(within(input.count, 1, 20, 10)).map((e) => ({
          minutes_ago: Math.round((Date.now() - e.at) / 60_000),
          ...(!c.hideNames && { who: e.who }),
          by: { manual: '직접 조작', proposal: '제안 적용', restore: '되돌리기' }[e.source],
          undone: e.undone,
          ...(!e.items.length && { scene: c.hideNames ? unnamed(e.reason) : e.reason }),
          changes: e.items
            .slice(0, 8)
            .map((i) =>
              c.hideNames && kindOf(i.address) === 'name'
                ? `${label(c.values, i.address)} (${i.address}): 바꿈`
                : `${label(c.values, i.address)} (${i.address}): ${valueText(i.address, i.before)} → ${valueText(i.address, i.after)}`,
            ),
        })),
      ),
  },
  {
    name: 'get_feedback_alerts',
    description: '삐 소리(하울링)가 의심되는 주파수와 이어진 시간을 읽는다.',
    schema: object({}),
    run: (_, c) => json(c.analysis.feedback()),
  },
  {
    name: 'ask_user_choice',
    description:
      '말만으로 알 수 없을 때 버튼으로 되묻는다. 부르면 이번 답은 여기서 끝나고, 사용자가 고른 글이 다음 질문으로 온다.',
    schema: object(
      {
        question: str('짧고 쉬운 질문'),
        choices: { type: 'array', items: { type: 'string' }, description: '버튼 글 2–4개' },
      },
      ['question', 'choices'],
    ),
    run(input, c) {
      const question = text(input.question)
      const choices = list(input.choices)
        .map((x) => text(x, 40))
        .filter(Boolean)
      if (/dca/i.test([question, ...choices].join(' ')))
        return {
          text: '사용자는 DCA가 무엇인지 모릅니다. 어느 DCA인지는 [지금 상태]의 DCA 이름과 묶인 것, 채널 맵의 종류·그룹으로 직접 찾으세요. 그래도 되물어야 하면 악기나 사람 이름으로 물으세요.',
          error: true,
        }
      // 이름을 숨기는 설정에서는 AI 도 번호밖에 모른다
      if (!c.hideNames && choices.some((x) => /^(버스|bus|뮤트 ?그룹)[ /]*\d+번?$/i.test(x)))
        return {
          text: '사용자는 버스와 뮤트 그룹의 번호를 모릅니다. 누가 듣는 모니터인지, 어떤 악기나 사람인지를 버튼에 적으세요.',
          error: true,
        }
      if (!question || choices.length < 2 || choices.length > 4)
        return { text: '질문과 버튼 2–4개를 넣어 주세요.', error: true }
      return { question, choices }
    },
  },
  {
    name: 'propose_changes',
    description:
      '제안 카드를 만든다. 믹서는 바뀌지 않고 사용자가 버튼을 눌러야 적용된다. 부르면 이번 답은 여기서 끝난다. 안전 규칙에 걸리면 이유가 돌아오니 고쳐서 다시 부른다.',
    schema: object(
      {
        options: {
          type: 'array',
          description: '서로 다른 해결 방법 1–3개. 확실하면 하나만',
          items: object(
            {
              title: str('쉬운 말 제목. 예: 보컬 2번이 묻혀요 → 2 dB 올리기'),
              reason: str('왜 이렇게 하는지 한두 문장'),
              effect: str('적용하면 어떻게 들릴지 한 문장'),
              changes: {
                type: 'array',
                description:
                  '바꿀 항목. 서로 다른 항목은 4가지까지이고, 같은 항목은 여러 채널에 하나씩 적는다(예배 모드에서는 모두 합쳐 4개까지)',
                items: object(
                  {
                    address: str('get_channels 가 알려 준 주소'),
                    value: str('바꾼 뒤의 값(더할 양이 아님). 예: "-3.5", "true", "PEQ"'),
                  },
                  ['address', 'value'],
                ),
              },
            },
            ['title', 'reason', 'effect', 'changes'],
          ),
        },
      },
      ['options'],
    ),
    async run(input, c) {
      const raw = list(input.options).map(record)
      if (raw.length < 1 || raw.length > 3)
        return { text: 'options 는 1–3개여야 합니다.', error: true }
      const options: ProposalOption[] = []
      const wrong: string[] = []
      for (const [i, o] of raw.entries()) {
        const title = text(o.title, 120)
        const reason = text(o.reason)
        const effect = text(o.effect)
        const items = list(o.changes)
          .map(record)
          .map((x) => {
            const address = text(x.address)
            // 이름은 「1」이나 「true」여도 글자다
            const name = kindOf(address) === 'name'
            return { address, value: (name ? text(x.value) : toValue(x.value)) as Value }
          })
        if (!title || !reason || !effect || !items.length) {
          wrong.push(`${i + 1}번: title, reason, effect, changes 를 모두 채워 주세요.`)
          continue
        }
        const r = await makeOption(c, { title, reason, effect, items })
        if ('refused' in r) wrong.push(`${i + 1}번: ${r.rule ?? r.refused}`)
        else {
          const why = mistaken(c.values, title, r.items)
          if (why) wrong.push(`${i + 1}번: ${why}`)
          else options.push(r)
        }
      }
      return wrong.length
        ? { text: wrong.join('\n'), error: true }
        : { proposal: { options, status: 'open' } }
    },
  },
  {
    name: 'propose_copy',
    description:
      '한 채널의 음색(EQ)·저음 잘라내기·게이트·컴프레서 설정을 다른 채널에 그대로 베끼는 제안 카드를 만든다. 게인·페이더·모니터·이름은 베끼지 않는다. 예배 모드에서는 못 쓴다. 부르면 이번 답은 여기서 끝난다.',
    schema: object(
      {
        from: str('베낄 채널. 예: ch/04'),
        to: {
          type: 'array',
          items: { type: 'string' },
          description: `바꿀 채널 1–${COPY_MAX}개. 예: ["ch/05", "ch/06"]`,
        },
        parts: {
          type: 'array',
          items: { type: 'string', enum: Object.keys(PARTS) },
          description: '베낄 것. 말하지 않았으면 모두',
        },
        title: str('쉬운 말 제목. 예: 보컬 1번 음색을 보컬 2번에 그대로'),
        reason: str('왜 이렇게 하는지 한두 문장'),
        effect: str('적용하면 어떻게 들릴지 한 문장'),
      },
      ['from', 'to', 'parts', 'title', 'reason', 'effect'],
    ),
    async run(input, c) {
      const from = text(input.from)
      const to = [...new Set(list(input.to).map((x) => text(x)))]
      const parts = list(input.parts).flatMap((p) => PARTS[text(p)] ?? [])
      const [title, reason, effect] = [
        text(input.title, 120),
        text(input.reason),
        text(input.effect),
      ]
      const isChannel = (id: string) => id.startsWith('ch/') && STRIPS.includes(id)
      if (
        ![from, ...to].every(isChannel) ||
        to.includes(from) ||
        !to.length ||
        to.length > COPY_MAX
      )
        return { text: `from 과 다른 채널을 to 에 1–${COPY_MAX}개 적어 주세요.`, error: true }
      if (!parts.length || !title || !reason || !effect)
        return { text: 'parts, title, reason, effect 를 모두 채워 주세요.', error: true }
      const wanted = Object.entries(c.real).flatMap(([a, value]) => {
        const leaf = a.startsWith(`/${from}/`) ? a.slice(from.length + 2) : ''
        return leaf && kindOf(a) && parts.some((p) => p.test(leaf)) ? [{ leaf, value }] : []
      })
      // 덕킹은 어느 채널을 듣고 줄이는지까지 맞아야 해서 값만 베끼면 엉뚱하게 움직인다
      if (wanted.some((w) => w.value === 'DUCK'))
        return { text: '이 채널의 게이트는 덕킹으로 쓰고 있어 베낄 수 없습니다.', error: true }
      const items = to.flatMap((id) =>
        wanted.map(({ leaf, value }) => ({ address: `/${id}/${leaf}`, value })),
      )
      const r = await makeOption(c, { title, reason, effect, items, copy: true })
      return 'refused' in r
        ? { text: r.rule ?? r.refused, error: true }
        : { proposal: { options: [r], status: 'open' } }
    },
  },
  {
    name: 'get_scenes',
    description:
      '믹서에 저장된 씬의 번호와 이름, 예배 시간표마다 부르기로 정해 둔 씬을 읽는다. 씬을 부르거나 저장하는 제안을 하기 전에 부른다.',
    schema: object({}),
    async run(_, c) {
      try {
        const scenes = await c.engine.scenes()
        return json({
          scenes: scenes.map(({ n, name }) => (c.hideNames ? { n } : { n, name })),
          services: c.engine.slots().map((s) => ({
            service: slotText(c.hideNames ? { ...s, name: '' } : s),
            scene: s.scene ?? '정하지 않음',
          })),
        })
      } catch (e) {
        return { text: (e as Error).message, error: true }
      }
    },
  },
  {
    name: 'propose_scene',
    description:
      '믹서에 저장된 씬을 부르거나, 지금 상태를 새 씬으로 저장하는 제안 카드를 만든다. 사용자가 버튼을 눌러야 된다. 부르기는 예배 모드에서 못 쓴다. 저장은 프로그램이 고른 빈 칸에만 한다. 부르면 이번 답은 여기서 끝난다.',
    schema: object(
      {
        action: { type: 'string', enum: ['load', 'save'], description: 'load 부르기, save 저장' },
        scene: { type: 'number', description: '부를 씬 번호. 저장할 때는 적지 않는다' },
        name: str('저장할 이름. 영문·숫자 16자까지. 예: EASTER 1. 부를 때는 적지 않는다'),
        reason: str('왜 이렇게 하는지 한두 문장'),
      },
      ['action', 'reason'],
    ),
    async run(input, c) {
      const reason = text(input.reason)
      const load = input.action === 'load'
      if (!reason || (!load && input.action !== 'save'))
        return { text: 'action 은 load 나 save 로, reason 도 채워 주세요.', error: true }
      let act: SceneAct
      try {
        const scenes = await c.engine.scenes()
        if (load) {
          const found = scenes.find((s) => s.n === Number(input.scene))
          if (!found)
            return { text: '그 번호에는 씬이 없습니다. get_scenes 로 보세요.', error: true }
          act = { do: 'load', ...found }
        } else {
          const free = Array.from({ length: SCENE_MAX }, (_, i) => i + 1).find(
            (n) => !scenes.some((s) => s.n === n),
          )
          if (!free)
            return {
              text: '빈 칸이 없습니다. 관리자가 점검 탭에서 덮어쓸 씬을 직접 고르게 안내하세요.',
              error: true,
            }
          act = { do: 'save', n: free, name: text(input.name) }
        }
        const r = await c.engine.reviewScene(c.who, act)
        if (!r.ok) return { text: r.text, error: true }
      } catch (e) {
        return { text: (e as Error).message, error: true }
      }
      const option: ProposalOption = {
        title: sceneText(act),
        reason,
        effect: load
          ? '채널·메인·마이크 전원·라우팅까지 저장된 대로 한꺼번에 바뀝니다.'
          : '소리는 바뀌지 않고, 지금 믹서 상태가 빈 칸에 저장됩니다.',
        items: [],
        caution: load,
        canHalve: false,
        scene: act,
      }
      return { proposal: { options: [option], status: 'open' } }
    },
  },
]

export async function runTool(call: Call, c: Context): Promise<Outcome> {
  const tool = TOOLS.find((t) => t.name === call.name)
  if (!tool) return { text: '없는 도구입니다.', error: true }
  if (!call.input || typeof call.input !== 'object')
    return { text: '입력이 올바른 JSON 객체가 아닙니다.', error: true }
  return tool.run(call.input as Record<string, unknown>, c)
}

export const FELT: Record<Felt, string> = {
  better: '좋아졌다고 함',
  more: '조금 나아졌지만 모자란다고 함',
  same: '그대로라고 함',
  worse: '더 나빠졌다고 함',
}
const MOVES_MAX = 12
/** 이름은 가리기로 했을 수 있어 바꿨다는 것만 적는다 */
export const movesText = (items: ProposalOption['items']) =>
  items
    .slice(0, MOVES_MAX)
    .map((x) =>
      kindOf(x.address) === 'name'
        ? `${x.address} 바꿈`
        : `${x.address} ${round(x.from)} → ${round(x.to)}`,
    )
    .join(', ') + (items.length > MOVES_MAX ? ` 외 ${items.length - MOVES_MAX}개` : '')
/** 대화 기록에 남길 제안 한 줄 */
export function proposalText(p: Proposal): string {
  const status = {
    open: '아직 고르지 않음',
    applied: '적용함',
    half: '절반만 적용함',
    rejected: '거절함',
    expired: '만료됨',
  }[p.status]
  const result = [
    status,
    p.outcome && FELT[p.outcome],
    p.check && `적용 뒤 다시 재 보니: ${p.check.text}`,
  ]
    .filter(Boolean)
    .join(', ')
  return p.options
    .map((o, i) => {
      const mark = p.chosen === undefined || p.chosen === i ? result : '고르지 않음'
      const what = o.scene
        ? sceneText({ ...o.scene, name: '' })
        : `${o.title} (${movesText(o.items)})`
      return `[제안 카드: ${what} — ${mark}]`
    })
    .join('\n')
}

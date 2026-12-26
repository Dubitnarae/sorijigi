// 주소와 값을 사람이 읽는 말로
import { headampUsers, OFF_DB, two, type StripInfo, type Value, type Values } from './mixer.ts'

export const dbText = (v: Value | undefined) =>
  typeof v !== 'number' ? '–' : v <= OFF_DB ? '-∞' : `${v > 0 ? '+' : ''}${+v.toFixed(1)}`
export const hzText = (v: number) =>
  v >= 1000 ? `${+(v / 1000).toFixed(2)} kHz` : `${Math.round(v)} Hz`

export function stripName(values: Values, strip: string): string {
  const [kind, n] = strip.split('/')
  if (kind === 'main') return '메인'
  const name = values[`/${strip}/config/name`]
  const what = { ch: '채널', bus: '버스', mtx: '매트릭스', dca: 'DCA' }[kind] ?? kind
  return `${what} ${Number(n)}${name ? ` ${name}` : ''}`
}

/** 채널 맵에 적은 이름을 믹서 이름보다 먼저 쓴다. 값이 수천 개라 베끼지 않고 겹쳐 본다(주소로 읽기만 된다) */
export const named = (values: Values, strips: StripInfo[]): Values =>
  Object.assign(
    Object.create(values) as Values,
    Object.fromEntries(strips.flatMap((s) => (s.name ? [[`/${s.id}/config/name`, s.name]] : []))),
  )

/** 이름이 많으면 앞의 몇 개만 */
export const some = (texts: string[], most = 6) =>
  texts.slice(0, most).join(', ') + (texts.length > most ? ` 외 ${texts.length - most}개` : '')

const FIXED: Record<string, string> = {
  'mix/fader': '페이더',
  fader: '페이더',
  'mix/on': '소리',
  'mix/pan': '좌우 위치(팬)',
  on: '소리',
  'preamp/trim': '디지털 게인(트림)',
  'preamp/hpon': '저음 잘라내기(하이패스 필터)',
  'preamp/hpf': '저음 잘라내기 주파수',
  'eq/on': '음색 조절(EQ)',
}

export function label(values: Values, address: string): string {
  let m = address.match(/^\/headamp\/(\d{3})\/(gain|phantom)$/)
  if (m) {
    const users = headampUsers(values, Number(m[1])).map((c) => stripName(values, `ch/${two(c)}`))
    const what = m[2] === 'gain' ? '입력 게인' : '마이크 전원(팬텀 +48V)'
    return `${users.join('·') || `마이크 입력 ${Number(m[1]) + 1}`} ${what}`
  }
  if ((m = address.match(/^\/config\/mute\/(\d)$/))) return `뮤트 그룹 ${m[1]}`
  m = address.match(/^\/((?:ch|bus|mtx|main|dca)\/\w+)\/(.+)$/)
  if (!m) return address
  const [, strip, rest] = m
  const name = stripName(values, strip)
  if (FIXED[rest]) return `${name} ${FIXED[rest]}`
  if ((m = rest.match(/^mix\/(\d\d)\/(level|on)$/))) {
    const to = stripName(values, `${strip.startsWith('ch') ? 'bus' : 'mtx'}/${m[1]}`)
    return `${name} → ${to} ${m[2] === 'on' ? '보내기' : '보내는 양(센드)'}`
  }
  if ((m = rest.match(/^eq\/(\d)\/(type|f|g|q)$/))) {
    const what = { type: '모양', f: '주파수', g: '세기', q: '폭(Q)' }[m[2]]
    return `${name} EQ ${m[1]}번 ${what}`
  }
  return `${name} ${rest}`
}

export function valueText(address: string, v: Value): string {
  if (/^\/config\/mute\//.test(address)) return v ? '뮤트' : '뮤트 해제'
  if (/(^\/dca\/\d|\/mix)\/on$/.test(address)) return v ? '켜짐' : '뮤트'
  if (typeof v === 'boolean') return v ? '켜짐' : '꺼짐'
  if (typeof v === 'string') return v
  if (/\/(fader|level|gain|trim|g)$/.test(address)) return `${dbText(v)} dB`
  if (/\/(f|hpf)$/.test(address)) return hzText(v)
  if (address.endsWith('/pan'))
    return Math.round(v) ? `${v < 0 ? '왼쪽' : '오른쪽'} ${Math.abs(Math.round(v))}` : '가운데'
  return String(+v.toFixed(1))
}

/** 크기가 바뀌는 항목이면 어느 쪽으로 얼마나. 음수끼리는 어느 쪽이 큰지 알아보기 어렵다 */
export function moveText(address: string, from: Value, to: Value): string {
  if (!/\/(fader|level|gain|trim|g)$/.test(address)) return ''
  const by = (to as number) - (from as number)
  if (!by) return ''
  const amount =
    Math.min(from as number, to as number) <= OFF_DB
      ? ''
      : `${dbText(Math.abs(by)).replace('+', '')} dB `
  return `${amount}${by > 0 ? '커짐' : '작아짐'}`
}

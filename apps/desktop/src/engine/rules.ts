// 안전 규칙. 계획서 「안전장치와 변경 엔진」의 표를 옮긴 것이며, 여기 없는 항목은 바꿀 수 없다.
import type { Limits, Role, Source, Value } from '../../../../packages/shared/mixer.ts'

/** fader–eqGain 은 dB 한도가 있는 값 */
export type Kind =
  | 'fader'
  | 'group'
  | 'send'
  | 'gain'
  | 'eqGain'
  | 'eqShape'
  | 'hpf'
  | 'hpon'
  | 'pan'
  | 'gateOn'
  | 'gateThr'
  | 'gateShape'
  | 'dynOn'
  | 'dynThr'
  | 'dynShape'
  | 'makeup'
  /** 다른 채널의 설정을 베끼거나 되돌릴 때만 바꾼다 */
  | 'copyOnly'
  | 'name'
  | 'color'
  | 'on'
  | 'muteGroup'
  | 'main'
  | 'phantom'

const PATTERNS: [RegExp, Kind][] = [
  [/^\/ch\/\d\d\/mix\/fader$/, 'fader'],
  [/^\/(bus|mtx)\/\d\d\/mix\/fader$|^\/dca\/\d\/fader$/, 'group'],
  [/^\/ch\/\d\d\/mix\/\d\d\/level$/, 'send'],
  [/^\/headamp\/\d{3}\/gain$|^\/ch\/\d\d\/preamp\/trim$/, 'gain'],
  [/^\/(ch|bus|mtx)\/\d\d\/eq\/\d\/g$/, 'eqGain'],
  [/^\/(ch|bus|mtx)\/\d\d\/eq\/(on|\d\/(f|q|type))$/, 'eqShape'],
  [/^\/ch\/\d\d\/preamp\/hpf$/, 'hpf'],
  [/^\/ch\/\d\d\/preamp\/hpon$/, 'hpon'],
  [/^\/ch\/\d\d\/gate\/on$/, 'gateOn'],
  [/^\/ch\/\d\d\/gate\/thr$/, 'gateThr'],
  [/^\/ch\/\d\d\/gate\/(range|attack|hold|release)$/, 'gateShape'],
  [/^\/ch\/\d\d\/dyn\/on$/, 'dynOn'],
  [/^\/ch\/\d\d\/dyn\/thr$/, 'dynThr'],
  [/^\/ch\/\d\d\/dyn\/(ratio|knee|attack|hold|release)$/, 'dynShape'],
  [/^\/ch\/\d\d\/dyn\/mgain$/, 'makeup'],
  [/^\/ch\/\d\d\/(gate\/mode|dyn\/(mode|det|env)|preamp\/hpslope)$/, 'copyOnly'],
  [/^\/((ch|bus|mtx)\/\d\d|dca\/\d)\/config\/name$/, 'name'],
  [/^\/((ch|bus|mtx)\/\d\d|dca\/\d)\/config\/color$/, 'color'],
  [/^\/(ch|bus|mtx)\/\d\d\/mix\/on$|^\/ch\/\d\d\/mix\/\d\d\/on$|^\/dca\/\d\/on$/, 'on'],
  [/^\/(ch|bus)\/\d\d\/mix\/pan$/, 'pan'],
  [/^\/config\/mute\/\d$/, 'muteGroup'],
  [/^\/main\/st\/mix\/(fader|on)$/, 'main'],
  [/^\/headamp\/\d{3}\/phantom$/, 'phantom'],
]
export const kindOf = (address: string) => PATTERNS.find(([re]) => re.test(address))?.[1]

const HPF_MAX = 150
/** 게이트 기준이 이보다 높으면 작은 말이 끊긴다 */
const GATE_MAX = -40
const RANGE_MAX = 20
/** 컴프레서 기준이 이보다 낮거나 비율이 이보다 크면 소리가 늘 눌려 있다 */
const DYN_MIN = -40
const RATIO_MAX = 5
/** 다른 채널에서 베낄 수 있는 것. 크기를 정하는 게인·페이더·센드는 넣지 않는다 */
const COPIES: Kind[] = [
  ...(['eqGain', 'eqShape', 'hpf', 'hpon', 'gateOn', 'gateThr', 'gateShape'] as const),
  ...(['dynOn', 'dynThr', 'dynShape', 'makeup', 'copyOnly'] as const),
]
/** 믹서 화면에는 한글이 나오지 않는다 */
const NAME = /^[\x20-\x21\x23-\x7e]{0,12}$/
/** 이보다 작은 소리는 거의 들리지 않으므로, 페이더를 맨 아래에서 여기까지 올리는 것은 한도로 세지 않는다 */
export const QUIET_DB = -30

export type Check = {
  address: string
  to: Value
  now: Value
  /** 30초 안에 처음 바뀌기 전의 값. 바뀐 적이 없으면 now */
  before: Value
  role: Role
  source: Source
  /** 예배 모드 */
  service: boolean
  limits: Limits
  /** 사람이 보호로 표시한 채널·버스 */
  isProtected: boolean
  /** 모니터나 방송으로 보내는 양이면 누구에게 들리는지 알리는 글 */
  sendsTo?: string
  /** 이 입력이 지금 찌그러지고 있음 */
  clipping?: boolean
  /** 메인 출력이 이미 크다 */
  hot?: boolean
  /** 이 채널에 들어오는 소리가 없다 */
  silent?: boolean
  /** 게이트·컴프레서가 지금 꺼져 있어 값을 바꿔도 소리가 그대로임 */
  idle?: boolean
  /** 게이트·컴프레서를 다른 방식(덕킹, 익스팬더)으로 쓰는 중 */
  odd?: boolean
  /** 다른 채널의 설정을 그대로 베끼는 카드 */
  copy?: boolean
}
/** no: 안 됨, confirm: 한 번 더 확인하면 됨 */
export type Verdict = { need: 'no' | 'confirm'; text: string } | undefined
const no = (text: string): Verdict => ({ need: 'no', text })
const confirm = (text: string): Verdict => ({ need: 'confirm', text })

/** 빠른 버튼의 답에서는 AI 라는 말을 빼려고 이 글을 알아본다 */
export const GUARDED = '보호 표시된 채널이라 AI 제안으로 바꿀 수 없습니다.'
export const GUARDED_GROUP = '보호 표시된 채널이 묶여 있어 AI 제안으로 바꿀 수 없습니다.'

/** 되돌리기·복원도 지켜야 하는 잠금 */
function locked(kind: Kind | undefined, c: Check): Verdict {
  if (!kind) return no('이 프로그램에서는 바꿀 수 없는 항목입니다.')
  if (c.role === 'reporter') return no('보기만 할 수 있는 역할입니다.')
  if (kind === 'main' || kind === 'phantom') {
    const what = kind === 'main' ? '메인 출력' : '마이크 전원(팬텀)'
    if (c.source === 'proposal') return no(`${what}은 AI 제안으로 바꿀 수 없습니다.`)
    if (c.service) return no(`예배 모드에서는 ${what}을 바꿀 수 없습니다.`)
    if (c.role !== 'admin') return no(`${what}은 관리자만 바꿀 수 있습니다.`)
  }
  if (kind === 'pan' && c.source === 'proposal')
    return no('좌우 위치(팬)는 AI 제안으로 바꿀 수 없습니다.')
  if (c.isProtected) {
    if (c.source === 'proposal')
      return no(kind === 'muteGroup' || c.address.startsWith('/dca/') ? GUARDED_GROUP : GUARDED)
    if (c.role !== 'admin') return no('보호 표시된 채널이라 관리자만 바꿀 수 있습니다.')
  }
}

const LEVELS: Kind[] = ['fader', 'group', 'send', 'gain', 'eqGain', 'makeup']
const louder = (kind: Kind, c: Check) =>
  kind === 'on'
    ? c.to === true
    : kind === 'muteGroup'
      ? c.to === false
      : (LEVELS.includes(kind) || (kind === 'dynThr' && !c.idle)) &&
        (c.to as number) > (c.now as number)

/** 「절반만 적용」의 값. dB 로 움직이는 항목만 절반이 되고 나머지는 그대로 */
export const canHalve = (address: string) =>
  [...LEVELS, 'gateThr', 'dynThr'].includes(kindOf(address)!)
export function halfway(address: string, from: Value, to: Value): Value {
  if (!canHalve(address)) return to
  const quiet = ['fader', 'group', 'send'].includes(kindOf(address)!) ? QUIET_DB : -Infinity
  const start = Math.max(from as number, quiet)
  return start + (Math.max(to as number, quiet) - start) / 2
}

/** 꺼진 소리가 켜지는 변경이면 묻는 글 */
export function opens(address: string, to: Value): Verdict {
  const kind = kindOf(address)
  if (kind === 'on' && to) return confirm('소리를 켭니다. 열린 마이크는 삐 소리가 날 수 있습니다.')
  if (kind === 'muteGroup' && !to) return confirm('이 그룹의 소리를 모두 켭니다.')
  if (kind === 'main' && to === true) return confirm('메인 소리를 켭니다.')
}

export function check(c: Check): Verdict {
  const kind = kindOf(c.address)
  const lock = locked(kind, c)
  if (lock || c.source === 'restore') return lock
  if (c.copy) {
    if (c.service) return no('예배 모드에서는 다른 채널의 설정을 베낄 수 없습니다.')
    return COPIES.includes(kind!)
      ? confirm('다른 채널의 설정을 그대로 옮깁니다. 적용한 뒤 꼭 들어 보세요.')
      : no('베낄 수 없는 항목입니다.')
  }
  if (c.odd)
    return no('게이트나 컴프레서를 다른 방식으로 쓰고 있는 채널입니다. 믹서에서 직접 봐 주세요.')

  if (c.source === 'proposal' && louder(kind!, c)) {
    if (c.hot) return no('메인 출력이 이미 커서 소리를 더 키우는 제안은 할 수 없습니다.')
    if (c.silent && kind !== 'on')
      return no('들어오는 소리가 없는 채널입니다. 마이크 전원·배터리·케이블을 먼저 확인해 주세요.')
  }

  switch (kind!) {
    case 'pan':
      return // 소리 크기가 거의 그대로라 한도를 두지 않는다
    case 'on':
    case 'muteGroup':
      return opens(c.address, c.to)
    case 'phantom':
      return confirm('마이크 전원을 바꾸면 큰 잡음이 날 수 있습니다. 먼저 소리를 꺼 주세요.')
    case 'eqShape':
      return c.service ? no('예배 모드에서는 EQ의 세기만 바꿀 수 있습니다.') : undefined
    case 'hpon':
      return c.service && !c.to ? no('예배 모드에서는 저음 잘라내기를 끌 수 없습니다.') : undefined
    case 'hpf':
      if (c.service) return no('예배 모드에서는 저음 잘라내기 주파수를 바꿀 수 없습니다.')
      // 이미 더 높게 맞춰 둔 채널을 내리는 것은 막지 않는다. 1 은 믹서 눈금 반올림
      return (c.to as number) > Math.max(HPF_MAX + 1, c.now as number)
        ? no(`저음 잘라내기는 ${HPF_MAX} Hz까지만 올릴 수 있습니다.`)
        : undefined
    case 'gateOn':
      return c.service && c.to
        ? no('예배 모드에서는 게이트를 켤 수 없습니다. 작은 말이 끊길 수 있습니다.')
        : undefined
    case 'gateThr':
      if (c.service && (c.to as number) > (c.now as number))
        return no('예배 모드에서는 게이트 기준을 낮추기만 할 수 있습니다.')
      return (c.to as number) > Math.max(GATE_MAX, c.now as number)
        ? no(`게이트 기준은 ${GATE_MAX} dB까지만 올릴 수 있습니다. 더 높으면 작은 말이 끊깁니다.`)
        : undefined
    case 'gateShape':
    case 'dynShape': {
      if (c.service) return no('예배 모드에서는 게이트와 컴프레서의 기준만 바꿀 수 있습니다.')
      const most = { range: RANGE_MAX, ratio: RATIO_MAX }[c.address.split('/').at(-1)!]
      return most !== undefined && (c.to as number) > Math.max(most, c.now as number)
        ? no(`이 값은 ${most}까지만 올릴 수 있습니다.`)
        : undefined
    }
    case 'dynOn':
      return c.service ? no('예배 모드에서는 컴프레서를 켜거나 끌 수 없습니다.') : undefined
    case 'dynThr':
      if ((c.to as number) < Math.min(DYN_MIN, c.now as number))
        return no(`컴프레서 기준은 ${DYN_MIN} dB까지만 내릴 수 있습니다.`)
      return c.idle ? undefined : limit(c, 'eqGain')
    case 'makeup':
      return limit(c, 'gain')
    case 'copyOnly':
      return no('이 프로그램에서는 바꿀 수 없는 항목입니다.')
    case 'name':
      return NAME.test(c.to as string)
        ? undefined
        : no('믹서에 적는 이름은 영문·숫자 12자까지입니다. 한글은 설정의 채널 맵에 적어 주세요.')
    case 'color':
      return
    case 'main':
      if (typeof c.to !== 'boolean') return limit(c, 'group')
      return opens(c.address, c.to) ?? confirm('메인 소리를 끕니다. 예배당 전체가 조용해집니다.')
    case 'gain':
      if (c.clipping && (c.to as number) > (c.now as number))
        return no('지금 소리가 찌그러지고 있어 더 올릴 수 없습니다.')
      return limit(c, 'gain')
    case 'send':
      return (
        limit(c, 'send') ??
        (c.source === 'proposal'
          ? confirm(
              c.sendsTo ?? '버스로 보내는 소리가 바뀝니다. 그 버스를 어디에 쓰는지 확인해 주세요.',
            )
          : undefined)
      )
    default:
      return limit(c, kind as keyof Limits)
  }
}

function limit(c: Check, name: keyof Limits): Verdict {
  const mode = c.service ? 1 : 0
  const quiet = name === 'eqGain' || name === 'gain' ? -Infinity : QUIET_DB
  const [to, now, before] = [c.to, c.now, c.before].map((v) => Math.max(v as number, quiet))
  // 사람이 소리를 줄이는 것은 위험이 낮고 급할 때 바로 되어야 한다
  const freeDown = c.source === 'manual' && name !== 'eqGain'
  if (freeDown && to <= now) return
  const once = c.limits[name][mode]
  const total = c.limits.total[mode]
  const slack = 0.15 // 믹서 눈금 반올림

  // 방금 있던 자리로 돌아가는 것은 한도로 세지 않는다
  const up = to - Math.max(now, before)
  const down = Math.min(now, before) - to
  const other =
    c.source === 'manual'
      ? ' 급하면 믹서 본체에서 조절하거나, 이 프로그램에서 바꾼 것이면 기록 탭에서 되돌려 주세요.'
      : ''
  if (Math.max(up, down) > once + slack)
    return no(`한 번에 ${once} dB까지만 바꿀 수 있습니다.${other}`)
  const moved = freeDown ? to - before : Math.abs(to - before)
  if (moved > total + slack)
    return no(`30초 동안 ${total} dB까지만 바꿀 수 있습니다. 30초쯤 뒤에 다시 해 주세요.${other}`)
}

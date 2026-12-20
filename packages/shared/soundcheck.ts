// 리허설 때 쓰는 계산: 라인 체크 판정, 게인 맞추기, 악기별 EQ 시작점. 믹서에는 아무것도 쓰지 않는다.
import { headamp, headampOf, two, type ChangeItem, type Values } from './mixer.ts'

// 가장 큰 순간의 레벨(dBFS) 기준. 실물 믹서에서 조정할 수 있다
const NO_SIGNAL_DB = -60
const LOW_DB = -24
const HIGH_DB = -6
const TARGET_DB = -14

export const CHECKS = {
  none: '소리 없음',
  low: '작음',
  ok: '좋음',
  high: '조금 큼',
  clip: '찌그러짐',
}
export type CheckResult = keyof typeof CHECKS
export const judge = (peak: number): CheckResult =>
  peak < NO_SIGNAL_DB
    ? 'none'
    : peak < LOW_DB
      ? 'low'
      : peak <= HIGH_DB
        ? 'ok'
        : peak < 0
          ? 'high'
          : 'clip'

/** 알맞은 크기로 가는 게인 한 걸음. 한도를 넘지 않으며, 바꿀 것이 없으면 undefined */
export function gainStep(values: Values, ch: number, peak: number, max: number) {
  if (['none', 'ok'].includes(judge(peak))) return
  const h = headampOf(values, ch)
  const address = h === undefined ? `/ch/${two(ch)}/preamp/trim` : `${headamp(h)}/gain`
  const now = values[address]
  if (typeof now !== 'number') return
  const [lo, hi] = h === undefined ? [-18, 18] : [-12, 60]
  const want = now + Math.max(-max, Math.min(max, TARGET_DB - peak))
  const value = Math.round(Math.max(lo, Math.min(hi, want)) * 2) / 2
  return Math.abs(value - now) < 0.5 ? undefined : { address, value, by: value - now }
}

type Band = [type: 'LShv' | 'PEQ' | 'HShv', f: number, g: number, q: number]
/** 흔히 쓰는 출발점. 폭을 작게 잡았고, 그다음은 귀로 맞춘다. hpf 가 없으면 저음 잘라내기는 그대로 둔다 */
export const EQ_STARTS: Record<string, { hpf?: number; bands: [Band, Band, Band, Band] }> = {
  설교: { hpf: 100, bands: [['PEQ', 200, -3, 1.5], ['PEQ', 500, -2, 2], ['PEQ', 3000, 2, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
  사회: { hpf: 100, bands: [['PEQ', 200, -3, 1.5], ['PEQ', 500, -2, 2], ['PEQ', 3000, 2, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
  보컬: { hpf: 100, bands: [['PEQ', 250, -3, 1.5], ['PEQ', 800, -1, 2], ['PEQ', 3500, 2, 1.5], ['HShv', 10000, 2, 1]] }, // prettier-ignore
  코러스: { hpf: 120, bands: [['PEQ', 250, -3, 1.5], ['PEQ', 1000, -2, 1.5], ['PEQ', 4000, 1, 1.5], ['HShv', 10000, 2, 1]] }, // prettier-ignore
  킥: { bands: [['PEQ', 60, 3, 1.5], ['PEQ', 350, -4, 1.5], ['PEQ', 3500, 3, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
  스네어: { hpf: 80, bands: [['PEQ', 200, 2, 1.5], ['PEQ', 500, -3, 2], ['PEQ', 5000, 3, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
  탐: { bands: [['PEQ', 100, 2, 1.5], ['PEQ', 400, -4, 1.5], ['PEQ', 4000, 2, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
  심벌: { hpf: 150, bands: [['PEQ', 400, -3, 1.5], ['PEQ', 1000, -1, 1.5], ['PEQ', 3000, -2, 2], ['HShv', 10000, 2, 1]] }, // prettier-ignore
  베이스: { bands: [['PEQ', 80, 2, 1.5], ['PEQ', 250, -3, 1.5], ['PEQ', 800, 2, 1.5], ['HShv', 8000, 0, 1]] }, // prettier-ignore
  '일렉 기타': { hpf: 100, bands: [['PEQ', 250, -2, 1.5], ['PEQ', 500, -1, 2], ['PEQ', 3000, 1, 1.5], ['HShv', 8000, -2, 1]] }, // prettier-ignore
  '어쿠스틱 기타': { hpf: 100, bands: [['PEQ', 200, -3, 1.5], ['PEQ', 800, -2, 1.5], ['PEQ', 5000, 2, 1.5], ['HShv', 10000, 2, 1]] }, // prettier-ignore
  건반: { hpf: 40, bands: [['PEQ', 250, -2, 1.5], ['PEQ', 500, -1, 1.5], ['PEQ', 3000, 1, 1.5], ['HShv', 10000, 0, 1]] }, // prettier-ignore
}

/** 시작점을 넣는 변경 목록. 세기는 한 번에 max 까지만 움직이고, 남았으면 short 가 true */
export function eqStart(values: Values, id: string, kind: string, max: number) {
  const { hpf, bands } = EQ_STARTS[kind]
  let short = false
  const items: ChangeItem[] = bands.flatMap(([type, f, g, q], i) => {
    const at = `/${id}/eq/${i + 1}`
    const now = Number(values[`${at}/g`] ?? 0)
    const value = Math.max(now - max, Math.min(now + max, g))
    if (value !== g) {
      // 덜 줄인 채 자리를 옮기면 엉뚱한 음이 커진다. 세기부터 맞추고 다음에 옮긴다
      short = true
      return [{ address: `${at}/g`, value }]
    }
    return [
      { address: `${at}/type`, value: type },
      { address: `${at}/f`, value: f },
      { address: `${at}/q`, value: q },
      { address: `${at}/g`, value },
    ]
  })
  if (hpf)
    items.push(
      { address: `/${id}/preamp/hpf`, value: hpf },
      { address: `/${id}/preamp/hpon`, value: true },
    )
  items.push({ address: `/${id}/eq/on`, value: true })
  return { items, short }
}

// 이음 규격 v1 가운데 소리지기가 쓰는 모양. 기준은 이음길 저장소의 docs/MODULES.md 와 packages/shared/module.ts 다.
export const IEUM = 1

export type IeumBy = {
  name: string
  role: 'admin' | 'volunteer' | 'viewer'
  how: 'button' | 'ask' | 'auto'
}
export type IeumResult =
  { ok: true; text: string; already?: boolean } | { ok: false; need: 'no'; text: string }
export type IeumAction = {
  id: string
  label: string
  /** 사람 없이 시간표만으로 실행해도 되는지 */
  auto: boolean
  /** 지금 누를 수 없는 이유 */
  blocked?: string
  /** 이미 된 일 */
  done?: boolean
}
export type IeumStatus = {
  level: 'ok' | 'warn' | 'bad' | 'off'
  headline: string
  detail: string
  metrics: { id: string; label: string; value: string; sub?: string; bar?: number }[]
  alerts: { id: string; level: 'warn' | 'bad'; text: string; at: number }[]
  actions: IeumAction[]
}

// 적용한 뒤 소리를 다시 재서, 새로 생긴 문제(하울링, 찌그러짐, 무신호)가 있는지 AI 없이 알려 준다.
import { stripName } from '../../../../packages/shared/labels.ts'
import {
  headampUsers,
  two,
  type MeterSummary,
  type Proposal,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import type { Analysis } from '../state/analysis.ts'

/** 믹서에 쓰는 동안을 지나, 잰 5초가 모두 바뀐 뒤의 소리가 되는 때 */
export const RECHECK_MS = 6500
/** 반음 두 개보다 가까우면 같은 울림으로 본다 */
const SAME_HZ = 1 / 6

export type Heard = { levels: [string, MeterSummary | undefined][]; hz: number[] }

/** 이 변경이 드러나는 미터. 채널 미터는 페이더를 지나기 전이라 페이더와 음색은 메인에서 본다 */
export function metersOf(values: Values, addresses: string[]): string[] {
  const ids = addresses.flatMap((a) => {
    const head = a.match(/^\/headamp\/(\d{3})\/gain$/)?.[1]
    if (head) return headampUsers(values, Number(head)).map((c) => `ch/${two(c)}`)
    const send = a.match(/^\/ch\/\d\d\/mix\/(\d\d)\//)?.[1]
    if (send) return [`bus/${send}`]
    return a.match(/^\/(ch\/\d\d(?=\/(?:preamp\/trim|mix\/on)$)|(?:bus|mtx)\/\d\d)/)?.[1] ?? []
  })
  return [...new Set([...ids, 'main'])]
}

export function listen(analysis: Analysis, ids: string[]): Heard {
  const read = (id: string) => analysis.summary(id.replace('/0', '/'))
  const louder = (a?: MeterSummary, b?: MeterSummary) => (a && b && b.average > a.average ? b : a)
  return {
    levels: ids.map((id) => [
      id,
      id === 'main' ? louder(read('main/1'), read('main/2')) : read(id),
    ]),
    hz: analysis.feedback().map((f) => f.hz),
  }
}

export function compare(values: Values, before: Heard, after: Heard): Proposal['check'] {
  if (!after.levels.some(([, s]) => s))
    return { text: '소리 크기를 읽지 못해 다시 확인하지 못했습니다.', bad: false }
  const bad = after.hz
    .filter((hz) => !before.hz.some((old) => Math.abs(Math.log2(hz / old)) < SAME_HZ))
    .map((hz) => `삐 소리(하울링)가 새로 의심됩니다(${hz} Hz). 되돌리는 것이 안전합니다.`)
  const moves: string[] = []
  after.levels.forEach(([id, now], i) => {
    if (!now) return
    const name = stripName(values, id)
    const old = before.levels[i][1]
    const db = (s?: MeterSummary) => (!s || s.noSignal ? '소리 없음' : `${Math.round(s.average)}`)
    moves.push(`${name} ${db(old)} → ${db(now)}${now.noSignal ? '' : ' dB'}`)
    if (now.clips) bad.push(`${name}: ${old?.clips ? '아직' : '새로'} 찌그러집니다.`)
    if (now.noSignal && id.startsWith('ch'))
      bad.push(`${name}: 들어오는 소리가 없습니다. 마이크 전원·배터리·케이블을 확인해 주세요.`)
  })
  return { text: [...bad, `잰 크기: ${moves.join(', ')}`].join(' '), bad: bad.length > 0 }
}

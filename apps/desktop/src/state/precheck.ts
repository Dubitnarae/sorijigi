// 예배 전 점검: 믹서 값만 보고 놓치기 쉬운 것을 찾는다. 아무것도 바꾸지 않는다.
import { dbText, label, stripName } from '../../../../packages/shared/labels.ts'
import {
  headamp,
  headampOf,
  two,
  type Finding,
  type StripInfo,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import { naming, usedStrips } from '../ai/tools.ts'

const LOW_DB = -20
const DOWN_DB = -60
const DRIFT_DB = 6
const NAMES = 6

/** 이 채널의 게인 주소들: 디지털 게인과, 있으면 마이크 입력 게인 */
const gainsOf = (values: Values, ch: number) => {
  const h = headampOf(values, ch)
  return [`/ch/${two(ch)}/preamp/trim`, ...(h === undefined ? [] : [`${headamp(h)}/gain`])]
}
/** 나중에 비교할 게인만 고른다 */
export const gainsIn = (values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([a]) => /^\/headamp\/.*gain$|\/trim$/.test(a)))

/** base 는 잘 맞았을 때 저장해 둔 게인 */
export function precheck(real: Values, strips: StripInfo[], base?: Values): Finding[] {
  const values = naming(real, strips, false)
  const used = usedStrips(real, strips, false)
  const num = (address: string) => Number(values[address] ?? 0)
  const off = (address: string) => values[address] === false
  const names = (ids: string[]) =>
    ids
      .slice(0, NAMES)
      .map((id) => stripName(values, id))
      .join(', ') + (ids.length > NAMES ? ` 외 ${ids.length - NAMES}개` : '')
  const members = (what: 'dca' | 'mute', n: number) =>
    used.filter((s) => (num(`/${s.id}/grp/${what}`) >> (n - 1)) & 1).map((s) => s.id)

  const bad: string[] = []
  const note: string[] = []

  if (off('/main/st/mix/on')) bad.push('메인 소리가 꺼져 있습니다. 예배당 전체에 소리가 안 납니다.')
  else if (num('/main/st/mix/fader') < LOW_DB)
    bad.push(`메인 페이더가 많이 내려가 있습니다(${dbText(num('/main/st/mix/fader'))} dB).`)

  for (let g = 1; g <= 6; g++)
    if (values[`/config/mute/${g}`] === true) {
      const who = members('mute', g)
      bad.push(`뮤트 그룹 ${g}: 켜져 있습니다.${who.length ? ` 꺼진 것: ${names(who)}` : ''}`)
    }
  for (let d = 1; d <= 8; d++) {
    const who = members('dca', d)
    if (!who.length) continue
    const name = stripName(values, `dca/${d}`)
    if (off(`/dca/${d}/on`)) bad.push(`${name}: 뮤트되어 있습니다. 꺼진 것: ${names(who)}`)
    else if (num(`/dca/${d}/fader`) < LOW_DB)
      bad.push(`${name}: 페이더가 많이 내려가 있습니다. 묶인 것: ${names(who)}`)
  }

  for (const { id, kind } of used) {
    if (!['방송 송출', '모니터'].includes(kind)) continue
    const what = `${stripName(values, id)}(${kind})`
    if (off(`/${id}/mix/on`)) bad.push(`${what}: 꺼져 있습니다.`)
    else if (num(`/${id}/mix/fader`) <= DOWN_DB) bad.push(`${what}: 페이더가 맨 아래에 있습니다.`)
  }

  const channels = used.filter((s) => s.id.startsWith('ch'))
  if (base) {
    const addresses = new Set(channels.flatMap((s) => gainsOf(values, Number(s.id.slice(3)))))
    for (const a of addresses) {
      const [was, now] = [base[a], values[a]]
      if (typeof was !== 'number' || typeof now !== 'number') continue
      const by = now - was
      // 믹서가 0.1 단위로 알려 주는 값이라 딱 6 dB 도 조금 모자라 보일 수 있다
      if (Math.abs(by) >= DRIFT_DB - 0.05)
        bad.push(
          `${label(values, a)}: 기준보다 ${Math.abs(by).toFixed(1)} dB ${by > 0 ? '높습니다' : '낮습니다'}(${dbText(was)} → ${dbText(now)} dB).`,
        )
    }
  }

  // 안 쓰는 마이크는 꺼 두는 것이 맞으므로 알려만 준다
  const inputs = channels.filter((s) => s.kind !== '기타').map((s) => s.id)
  const muted = inputs.filter((id) => off(`/${id}/mix/on`))
  const down = inputs.filter((id) => !muted.includes(id) && num(`/${id}/mix/fader`) <= DOWN_DB)
  if (muted.length) note.push(`채널 뮤트: ${names(muted)}`)
  if (down.length) note.push(`페이더가 맨 아래인 채널: ${names(down)}`)

  return [
    ...bad.map((text) => ({ bad: true, text })),
    ...note.map((text) => ({ bad: false, text })),
  ]
}

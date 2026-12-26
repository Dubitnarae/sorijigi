// 예배 전 점검: 믹서 값만 보고 놓치기 쉬운 것을 찾는다. 아무것도 바꾸지 않는다.
import { dbText, label, some, stripName } from '../../../../packages/shared/labels.ts'
import {
  busPair,
  headamp,
  headampOf,
  OFF_DB,
  two,
  type Finding,
  type StripInfo,
  type Values,
} from '../../../../packages/shared/mixer.ts'
import { naming, usedStrips } from '../ai/tools.ts'
import { kindOf, QUIET_DB } from '../engine/rules.ts'

const LOW_DB = -20
const DOWN_DB = -60
const DRIFT_DB = 6

/** 이 채널의 게인 주소들: 디지털 게인과, 있으면 마이크 입력 게인 */
const gainsOf = (values: Values, ch: number) => {
  const h = headampOf(values, ch)
  return [`/ch/${two(ch)}/preamp/trim`, ...(h === undefined ? [] : [`${headamp(h)}/gain`])]
}
const BASE = ['gain', 'fader', 'group', 'main', 'on', 'muteGroup', 'send', 'phantom']
/** 나중에 비교할 값만 고른다 */
export const baseIn = (values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([a]) => BASE.includes(kindOf(a) ?? '')))
export const gainsOnly = (base: Values) => base['/main/st/mix/fader'] === undefined

// 믹서가 0.1 단위로 알려 주는 값이라 딱 6 dB 도 조금 모자라 보일 수 있다
const drifted = (by: number) => Math.abs(by) >= DRIFT_DB - 0.05

/** base 는 잘 맞았을 때 저장해 둔 값(baseIn) */
export function precheck(real: Values, strips: StripInfo[], base?: Values): Finding[] {
  const values = naming(real, strips, false)
  const used = usedStrips(real, strips, false)
  const num = (address: string) => Number(values[address] ?? 0)
  const off = (address: string) => values[address] === false
  const names = (ids: string[]) => some(ids.map((id) => stripName(values, id)))
  const members = (what: 'dca' | 'mute', n: number) =>
    used.filter((s) => (num(`/${s.id}/grp/${what}`) >> (n - 1)) & 1).map((s) => s.id)

  const bad: string[] = []
  const note: string[] = []
  /** 이미 알린 주소. 기준과 견줄 때 같은 것을 두 번 알리지 않는다 */
  const told = new Set<string>()
  const tell = (address: string, text: string) => {
    told.add(address)
    bad.push(text)
  }

  if (off('/main/st/mix/on'))
    tell(
      '/main/st/mix/on',
      '메인 소리가 꺼져 있습니다. 예배당 전체에 소리가 안 납니다. 관리자가 메인을 켜거나 믹서 본체에서 메인(LR)의 MUTE를 눌러 푸세요(예배 모드에서는 본체로만 됩니다).',
    )
  else if (num('/main/st/mix/fader') < LOW_DB)
    tell(
      '/main/st/mix/fader',
      `메인 페이더가 많이 내려가 있습니다(${dbText(num('/main/st/mix/fader'))} dB).`,
    )

  for (let g = 1; g <= 6; g++)
    if (values[`/config/mute/${g}`] === true) {
      const who = members('mute', g)
      bad.push(
        `뮤트 그룹 ${g}: 소리를 끄고 있습니다.${who.length ? ` 꺼진 것: ${names(who)}.` : ''} 믹서 탭의 뮤트 그룹에서 ${g}번을 눌러 푸세요.`,
      )
    }
  const dcas: string[] = []
  for (let d = 1; d <= 8; d++) {
    const who = members('dca', d)
    if (!who.length) continue
    dcas.push(`dca/${d}`)
    const name = stripName(values, `dca/${d}`)
    if (off(`/dca/${d}/on`))
      tell(
        `/dca/${d}/on`,
        `${name}: 뮤트되어 있습니다. 꺼진 것: ${names(who)}. 믹서 탭 → DCA(묶음)에서 뮤트를 눌러 푸세요.`,
      )
    else if (num(`/dca/${d}/fader`) < LOW_DB)
      tell(`/dca/${d}/fader`, `${name}: 페이더가 많이 내려가 있습니다. 묶인 것: ${names(who)}`)
  }

  for (const { id, kind } of used) {
    if (!['방송 송출', '모니터'].includes(kind)) continue
    const what = `${stripName(values, id)}(${kind})`
    if (off(`/${id}/mix/on`)) tell(`/${id}/mix/on`, `${what}: 꺼져 있습니다.`)
    else if (num(`/${id}/mix/fader`) <= DOWN_DB)
      tell(`/${id}/mix/fader`, `${what}: 페이더가 맨 아래에 있습니다.`)
  }

  const channels = used.filter((s) => s.id.startsWith('ch'))
  if (base && !gainsOnly(base)) {
    const at = (id: string, leaf: 'on' | 'fader') =>
      `/${id}${dcas.includes(id) ? '' : '/mix'}/${leaf}`
    const ids = [
      'main/st',
      ...used.filter((s) => !s.id.startsWith('dca')).map((s) => s.id),
      ...dcas,
    ]
    // 기준에서도 지금도 꺼져 있으면 안 쓰는 것이라 크기는 보지 않는다
    const live = ids.filter((id) => base[at(id, 'on')] !== false || !off(at(id, 'on')))
    const turned = (on: boolean) =>
      ids.filter((id) => {
        const a = at(id, 'on')
        return base[a] === !on && values[a] === on && !told.has(a)
      })
    const cut = turned(false)
    for (const id of cut) told.add(at(id, 'on'))
    if (cut.length) bad.push(`기준에서는 켜져 있었는데 꺼진 것: ${names(cut)}`)
    const opened = turned(true)
    if (opened.length) bad.push(`기준에서는 꺼져 있었는데 켜진 것: ${names(opened)}`)
    for (let g = 1; g <= 6; g++)
      if (
        base[`/config/mute/${g}`] === true &&
        off(`/config/mute/${g}`) &&
        members('mute', g).length
      )
        bad.push(`뮤트 그룹 ${g}: 기준에서는 켜져 있었는데 풀려 있습니다.`)

    // 거의 들리지 않는 곳에서 움직인 것은 세지 않는다
    const moved = (was: number, now: number) => Math.max(now, QUIET_DB) - Math.max(was, QUIET_DB)
    const change = (id: string, was: number, now: number) =>
      `${stripName(values, id)}(${dbText(was)} → ${dbText(now)} dB)`
    const faders = live.flatMap((id) => {
      const a = at(id, 'fader')
      const [was, now] = [base[a], values[a]]
      if (typeof was !== 'number' || typeof now !== 'number' || told.has(a)) return []
      const by = moved(was, now)
      if (!drifted(by)) return []
      told.add(a)
      return [{ by, text: change(id, was, now) }]
    })
    for (const [what, sign] of [
      ['낮은', -1],
      ['높은', 1],
    ] as const) {
      const list = faders.filter((f) => f.by * sign > 0).map((f) => f.text)
      if (list.length) bad.push(`기준보다 페이더가 ${what} 것: ${some(list)}`)
    }

    const buses = used.filter(
      (s) => /^bus/.test(s.id) && ['방송 송출', '모니터'].includes(s.kind) && live.includes(s.id),
    )
    const paired = (id: string) => buses.find((b) => b.id === busPair(values, id))?.id
    for (const { id, kind } of buses) {
      const other = paired(id)
      if (other && other < id) continue // 왼쪽에서 함께 봤다
      const sides = other ? [id, other] : [id]
      const list = live
        .filter((ch) => ch.startsWith('ch'))
        .flatMap((ch) => {
          for (const bus of sides) {
            const send = `/${ch}/mix/${bus.slice(4)}`
            const [was, now] = [base, values].map((v) =>
              v[`${send}/on`] === false ? OFF_DB : Number(v[`${send}/level`] ?? OFF_DB),
            )
            if (drifted(moved(was, now))) return [change(ch, was, now)]
          }
          return []
        })
      const name = other
        ? `버스 ${sides.map((b) => Number(b.slice(4))).join('·')}`
        : stripName(values, id)
      if (list.length) bad.push(`${name}(${kind}): 보내는 양이 기준과 다릅니다. ${some(list)}`)
    }
  }
  // 옛 기준에는 마이크 전원이 없다
  const powered = new Set(
    channels.flatMap((s) => {
      const h = headampOf(values, Number(s.id.slice(3)))
      return h === undefined ? [] : [`${headamp(h)}/phantom`]
    }),
  )
  for (const a of powered)
    if (typeof base?.[a] === 'boolean' && base[a] !== values[a])
      bad.push(
        `${label(values, a)}: 기준에서는 ${base[a] ? '켜져 있었는데 꺼졌습니다' : '꺼져 있었는데 켜졌습니다'}. 바꾸면 큰 잡음이 날 수 있으니 그 채널을 뮤트하고 관리자가 바꾸세요.`,
      )
  if (base) {
    const addresses = new Set(channels.flatMap((s) => gainsOf(values, Number(s.id.slice(3)))))
    for (const a of addresses) {
      const [was, now] = [base[a], values[a]]
      if (typeof was !== 'number' || typeof now !== 'number') continue
      const by = now - was
      if (drifted(by))
        bad.push(
          `${label(values, a)}: 기준보다 ${Math.abs(by).toFixed(1)} dB ${by > 0 ? '높습니다' : '낮습니다'}(${dbText(was)} → ${dbText(now)} dB).`,
        )
    }
  }

  // 안 쓰는 마이크는 꺼 두는 것이 맞으므로 알려만 준다
  const inputs = channels.filter((s) => s.kind !== '기타').map((s) => s.id)
  const muted = inputs.filter((id) => off(`/${id}/mix/on`))
  const down = inputs.filter(
    (id) =>
      !muted.includes(id) && num(`/${id}/mix/fader`) <= DOWN_DB && !told.has(`/${id}/mix/fader`),
  )
  const quiet = muted.filter((id) => !told.has(`/${id}/mix/on`))
  if (quiet.length) note.push(`채널 뮤트: ${names(quiet)}`)
  if (down.length) note.push(`페이더가 맨 아래인 채널: ${names(down)}`)

  return [
    ...bad.map((text) => ({ bad: true, text })),
    ...note.map((text) => ({ bad: false, text })),
  ]
}

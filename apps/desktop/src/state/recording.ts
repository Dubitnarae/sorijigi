// 상세 기록에 무엇을 어떤 이름으로 적는지 정한다. 이름의 뜻은 docs/RECORD.md 에 있고, 새 값이 생기면 함께 고친다.
// 듣기만 한다. 기록하려고 믹서에 묻거나 쓰지 않는다.
import type { Api, ServerMessage } from '../../../../packages/shared/mixer.ts'
import type { Log } from '../log.ts'
import { readRest, type Frame } from '../mixer/meters.ts'
import type { Recorder } from '../record.ts'

/** 화면에 보내지 않는 설정 가운데 적는 것. PIN·접속 열쇠·API 키가 섞이지 않게 고른 것만 적는다 */
export const SAVED = ['service', 'gainBase', 'gainBases', 'handover', 'rtaBack']

const size = ([text]: unknown[]) => [`${String(text).length}자`]
/** 인자를 그대로 적지 않는 기능. 비밀값을 받는 기능을 새로 만들면 여기에 넣는다 */
const ARGS: Partial<Record<keyof Api, (args: unknown[]) => unknown[]>> = {
  saveAiKey: ([provider]) => [provider],
  savePin: ([role]) => [role],
  logError: () => [], // 긴 열쇠를 지운 글이 log/ui-error 로 남는다
  importAll: size,
  loadScene: size,
}
export const argsOf = (name: keyof Api, args: unknown[]) => ARGS[name]?.(args) ?? args
/** 답이 다른 자리에 이미 적히는 기능 */
export const COPIES = new Set<keyof Api>(['history', 'exportLog', 'exportAll'])

/** 기본 로그에 적는 것을 상세 기록에도 적는다 */
export const logTo = (log: Log, record: Recorder): Log => ({
  ...log,
  add(kind, data) {
    log.add(kind, data)
    record.add(`log/${kind}`, data)
  },
})

const tenth = (list: number[]) => list.map((v) => Math.round(v * 10) / 10)

export function keeper(record: Recorder) {
  const names = new Set<string>()
  let ended = false
  function set(values: Record<string, unknown>) {
    if (ended) return
    for (const name in values) names.add(name)
    record.set(values)
  }
  /** head 로 시작하는 값 전부를 이것으로 바꾼다. 여기 없는 것은 없어진 것으로 적는다 */
  function swap(head: string, values: Record<string, unknown> = {}) {
    const all = Object.fromEntries(Object.entries(values).map(([k, v]) => [head + k, v]))
    const gone = [...names].filter((n) => n.startsWith(head) && !Object.hasOwn(all, n))
    set(Object.fromEntries(gone.map((n) => [n, undefined])))
    for (const n of gone) names.delete(n)
    set(all)
  }
  return {
    set,
    /** 다른 믹서에 연결할 때. 앞 믹서의 값이 남아 섞이지 않게 한다 */
    newMixer: () => ['/', 'other/', 'meter/', 'feedback'].forEach((head) => swap(head)),
    /** 데모와 실제를 바꿀 때. 이 서버가 적은 것을 비우고, 늦게 끝난 일도 더 적지 않는다 */
    end() {
      swap('')
      ended = true
    },
    meters(frame: Frame, blob: Buffer) {
      const rest = tenth(readRest(frame.kind, blob))
      if (frame.kind === 'rta') set({ 'meter/rta': tenth(frame.bands) })
      else if (frame.kind === 'inputs') set({ 'meter/ch': tenth(frame.ch), 'meter/chCut': rest })
      else {
        const [mono, ...cut] = rest
        const out = tenth([...frame.bus, ...frame.mtx, ...frame.main])
        set({ 'meter/out': [...out, mono], 'meter/outCut': cut })
      }
    },
    setting(key: string, value: string | undefined) {
      if (SAVED.includes(key)) set({ [`saved/${key}`]: value ? JSON.parse(value) : undefined })
    },
    /** 화면에 보내는 것. 믹서 값과 미터는 받은 자리에서 더 자세히 적는다 */
    message(m: ServerMessage) {
      if (m.t === 'shared') swap('shared/', m.shared)
      else if (m.t === 'chat') {
        const { items, ...now } = m.chat
        swap('chat/', { now, ...Object.fromEntries(items.map((i) => [i.id, i])) })
      } else if (m.t === 'alerts') set({ alerts: m.alerts })
      else if (m.t === 'sweep') set({ sweep: m.sweep })
      else if (m.t === 'reports') set({ reports: m.reports })
      else if (m.t === 'remote') set({ remote: m.remote })
      else if (m.t === 'update') set({ update: m.update })
      // 링크에는 열쇠가 들어 있다
      else if (m.t === 'support') set({ support: m.support && { ...m.support, url: undefined } })
      else if (m.t === 'log') record.add('change', m.entry)
      else if (m.t === 'held') record.add('held', { address: m.address, name: m.name })
    },
  }
}

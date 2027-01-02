import { useState, useSyncExternalStore } from 'react'
import { version } from '../../../package.json'
import { label, valueText } from '../../../packages/shared/labels.ts'
import {
  DEFAULT_LIMITS,
  HOLD_MS,
  type Alert,
  type Api,
  type MeterFrame,
  type ChangeItem,
  type ChangeResult,
  type Chat,
  type LogEntry,
  type Me,
  type MixerStatus,
  type Noted,
  type RemoteState,
  type Report,
  type SceneAct,
  type ServerMessage,
  type Shared,
  type SupportState,
  type Sweep,
  type UpdateState,
  type Value,
  type Values,
} from '../../../packages/shared/mixer.ts'

type Store = {
  online: boolean // 앱 내부 서버와 이어져 있는지(믹서 연결은 status)
  /** 로그인한 사람. 없으면 PIN 을 넣어야 한다 */
  me: Me | null
  needPin: boolean
  /** 신고자의 기기. 끊겨도 남아 있어 쓰던 신고 칸이 사라지지 않는다 */
  reporter: boolean
  /** 방송실 PC 는 새 버전인데 이 화면은 옛것이다 */
  stale: boolean
  /** 다른 기기가 움직이는 값: 주소 → 그 기기 이름 */
  held: Record<string, string>
  reports: Report[]
  /** 이 기기에서 알린 것 가운데 방송실에서 확인한 마지막 것 */
  noted: Noted | null
  remote: RemoteState | null
  update: UpdateState | null
  support: SupportState | null
  status: MixerStatus | null
  values: Values
  shared: Shared
  log: LogEntry[]
  alerts: Alert[]
  /** 채널 점검 */
  sweep: Sweep
  chat: Chat
  toast: string
  /** 사람에게 묻는 중인 확인창 */
  ask: { text: string; answer: (yes: boolean) => void } | null
}
let store: Store = {
  online: false,
  me: null,
  needPin: false,
  reporter: false,
  stale: false,
  held: {},
  reports: [],
  noted: null,
  remote: null,
  update: null,
  support: null,
  status: null,
  values: {},
  shared: {
    service: false,
    ending: false,
    support: false,
    viewOnly: false,
    record: 'off',
    demo: null,
    slots: [],
    strips: [],
    limits: DEFAULT_LIMITS,
    church: { gear: '', symptoms: [] },
    ai: { fast: null, precise: null, backups: [], monthlyLimit: 0, hideNames: false, note: '' },
    aiKeys: [],
    checks: {},
    notes: { note: '', next: '' },
    lastNext: null,
    contact: '',
  },
  log: [],
  alerts: [],
  sweep: { on: false, by: '', chs: [], results: [], end: '' },
  chat: { items: [], busy: false, spent: 0 },
  toast: '',
  ask: null,
}
const listeners = new Set<() => void>()
function set(patch: Partial<Store>) {
  store = { ...store, ...patch }
  for (const l of listeners) l()
}
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => void listeners.delete(l)
}

export const useStore = <T>(pick: (s: Store) => T) =>
  useSyncExternalStore(subscribe, () => pick(store))
export const useValue = (address: string): Value | undefined => useStore((s) => s.values[address])

/** 미터는 초당 15번 오므로 React 를 거치지 않고 그리는 쪽에 바로 준다 */
const meterListeners = new Set<(m: MeterFrame) => void>()
export function onMeters(l: (m: MeterFrame) => void) {
  meterListeners.add(l)
  return () => void meterListeners.delete(l)
}

const calls = new Map<number, { done: (v: never) => void; fail: (e: Error) => void }>()
let lastId = 0
let ws: WebSocket
let beat: number | undefined
/** 서버에서 아무 소식이 없는 동안 1초마다 1씩 는다 */
let quiet = 0
const QUIET_MAX = 3
const CONNECT_MAX = 10

/** 서버 기능 부르기: api.change([...]) */
export const api = new Proxy(
  {} as { [K in keyof Api]: (...a: Parameters<Api[K]>) => Promise<ReturnType<Api[K]>> },
  {
    get:
      (_, name) =>
      (...args: unknown[]) =>
        new Promise((done, fail) => {
          if (ws.readyState !== WebSocket.OPEN)
            return fail(new Error('프로그램과 연결이 끊겼습니다.'))
          calls.set(++lastId, { done, fail })
          ws.send(JSON.stringify({ id: lastId, name, args, beat }))
        }),
  },
)

const ENDED = 4001 // 서버가 세션을 끝냄(강제 끊기, 시간 지남, PIN 바뀜)

/** 원격 지원 링크의 열쇠. # 뒤의 글은 브라우저가 주소에 실어 보내지 않아 중간 기록에 남지 않는다 */
export const supportKey = location.hash.slice(1)

/** 데모에서 받은 열쇠는 데모가 끝나면 쓸모없다. 실제 열쇠를 덮어쓰면 데모 뒤에 PIN 을 다시 넣어야 한다 */
const TOKENS = ['token', 'demoToken']
let used = TOKENS[0]
/** 지난번에 받은 열쇠가 있으면 PIN 없이 들어간다 */
async function enter() {
  for (const name of TOKENS) {
    const token = supportKey || localStorage.getItem(name)
    if (!token || !(await api.resume(token).catch(() => false))) continue
    used = name
    return
  }
  set({ online: true, needPin: true })
}
/** 안 되면 이유를 돌려준다 */
export async function login(name: string, pin: string): Promise<string | undefined> {
  try {
    const token = await api.login(name, pin)
    used = TOKENS[store.shared.demo ? 1 : 0]
    localStorage.setItem(used, token)
    localStorage.setItem('name', name)
  } catch (e) {
    return (e as Error).message
  }
}

const releases = new Map<string, number>()
function hold(address: string, name: string) {
  clearTimeout(releases.get(address))
  const { [address]: _, ...rest } = store.held
  set({ held: name ? { ...rest, [address]: name } : rest })
  if (name)
    releases.set(
      address,
      window.setTimeout(() => hold(address, ''), HOLD_MS),
    )
}

function lost() {
  set({ online: false, me: null, held: {}, alerts: [] })
  for (const c of calls.values())
    c.fail(
      new Error(
        '방송실 PC의 답을 받지 못했습니다. 다시 이어지면 값을 보고, 그대로면 다시 눌러 주세요.',
      ),
    )
  calls.clear()
}
// Wi-Fi 가 막히면 닫힘 신호도 오지 않으므로, 소식이 끊기면 스스로 끊고 새로 붙는다
setInterval(() => {
  if (ws.readyState === WebSocket.CLOSED) return // 곧 다시 연다
  if (++quiet <= (ws.readyState === WebSocket.OPEN ? QUIET_MAX : CONNECT_MAX)) return
  ws.onclose = ws.onmessage = null // 옛 연결의 늦은 신호는 듣지 않는다
  ws.close()
  lost()
  open()
}, 1000)
// 화면이 꺼져 있던 동안 끊겼을 수 있으니 켜지면 한 번만 더 기다려 본다
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) quiet = Math.max(quiet, QUIET_MAX - 1)
})

function open() {
  const page = import.meta.env.DEV ? 'http://127.0.0.1:8932' : location.origin
  ws = new WebSocket(page.replace('http', 'ws'))
  quiet = 0
  beat = undefined
  ws.onclose = (e) => {
    if (e.code === ENDED) localStorage.removeItem(used)
    lost()
    setTimeout(open, 1000)
  }
  ws.onmessage = (e) => {
    quiet = 0
    const m: ServerMessage = JSON.parse(e.data)
    if ('version' in m && m.version) set({ stale: m.version !== version })
    if (m.t === 'beat') beat = m.n
    else if (m.t === 'state') set({ status: m.status, values: m.values })
    else if (m.t === 'delta')
      set({
        status: m.status ?? store.status,
        values: m.values ? { ...store.values, ...m.values } : store.values,
      })
    else if (m.t === 'meters') for (const l of meterListeners) l(m.meters)
    else if (m.t === 'alerts') set({ alerts: m.alerts })
    else if (m.t === 'sweep') set({ sweep: m.sweep })
    else if (m.t === 'chat') set({ chat: m.chat })
    else if (m.t === 'shared') set({ shared: m.shared })
    else if (m.t === 'me') {
      const reporter = m.me.role === 'reporter' && !m.me.support
      set({ online: true, needPin: false, me: m.me, reporter })
      if (!reporter)
        void api.history().then(
          (log) => set({ log }),
          () => {},
        )
    } else if (m.t === 'login') void enter()
    else if (m.t === 'held') hold(m.address, m.name)
    else if (m.t === 'reports') set({ reports: m.reports })
    else if (m.t === 'noted') {
      // 믹서 탭을 보고 있어도 알 수 있게 한 번 띄운다
      if (m.noted && m.noted.id !== store.noted?.id) toast('방송실에서 확인했습니다.')
      set({ noted: m.noted })
    } else if (m.t === 'remote') set({ remote: m.remote })
    else if (m.t === 'update') set({ update: m.update })
    else if (m.t === 'support') set({ support: m.support })
    else if (m.t === 'log')
      set({
        log: [m.entry, ...store.log.filter((l) => l.id !== m.entry.id)].sort((a, b) => b.id - a.id),
      })
    else {
      const c = calls.get(m.id)
      calls.delete(m.id)
      if (m.error) c?.fail(new Error(m.error))
      else c?.done(m.value as never)
    }
  }
}
open()

let errorsLeft = 20 // 같은 오류가 되풀이돼도 기록이 넘치지 않게 한다
const logError = (e: unknown) => {
  if (errorsLeft-- > 0) api.logError(String((e as Error)?.stack ?? e)).catch(() => {})
}
window.addEventListener('error', (e) => logError(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => logError(e.reason))

const drafts = new Map<string, unknown>()
/** 저장하지 않은 초안. 다른 탭을 보고 와도 남는다. 없으면 null */
export function useDraft<T extends object>(key: string) {
  const [draft, show] = useState((drafts.get(key) as T | undefined) ?? null)
  const setDraft = (next: T | null) => {
    drafts.set(key, next)
    show(next)
  }
  return [draft, setDraft] as const
}

/** 글을 파일로 내려받는다 */
export function download(name: string, json: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  a.download = `${name}_${new Date().toLocaleDateString('sv')}.json`
  a.click()
  URL.revokeObjectURL(a.href)
}

let toastTimer = 0
export function toast(text: string) {
  clearTimeout(toastTimer)
  set({ toast: text })
  toastTimer = window.setTimeout(() => set({ toast: '' }), 5000)
}
export function ask(text: string): Promise<boolean> {
  store.ask?.answer(false)
  return new Promise((done) =>
    set({
      ask: {
        text,
        answer: (yes) => {
          set({ ask: null })
          done(yes)
        },
      },
    }),
  )
}

/** 서버가 확인을 바라면 묻고, 거절하면 이유를 보여 준다. 되면 true */
async function confirmed(run: (yes: boolean) => Promise<ChangeResult>): Promise<boolean> {
  try {
    let r = await run(false)
    if (!r.ok && r.need === 'confirm') {
      if (!(await ask(r.text))) return false
      r = await run(true)
    }
    if (!r.ok) toast(r.text)
    else if (r.note) toast(r.note)
    return r.ok
  } catch (e) {
    toast((e as Error).message)
    return false
  }
}
export const change = (items: ChangeItem[]) => confirmed((yes) => api.change(items, yes))
export const undo = async (id: number, seen = false) => {
  let done: LogEntry | null = null
  let noted = false
  const ok = await confirmed(async (yes) => {
    const r = await api.undo(id, yes || seen)
    if (r.ok) done = r.entry
    noted = r.ok && !!r.note
    return r
  })
  if (ok && !noted) toast(`되돌렸습니다. ${done ? changes(done) : ''}`)
  return ok
}
const changes = ({ items: [i, ...more] }: LogEntry) =>
  `${label(store.values, i.address)} → ${valueText(i.address, i.after)}${more.length ? ` 외 ${more.length}개` : ''}`

/** 누가 언제 한 무엇인지, 여럿이면 바뀔 것을 모두 보여 주고 되돌린다 */
export async function undoAsked(e: LogEntry) {
  const list = await tryCall(api.undoDiff(e.id))
  if (!list) return
  const when = new Date(e.at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
  const lines = list.map(
    (i) =>
      `${label(store.values, i.address)}: ${valueText(i.address, i.from)} → ${valueText(i.address, i.to)}${i.blocked ? ` (제외: ${i.blocked})` : ''}`,
  )
  const text = [`되돌릴 것: ${when}`, e.who, e.reason].filter(Boolean).join(' · ')
  if (
    !(await ask(
      [text, ...(lines.length ? lines : ['지금 값과 같아 바뀌는 것이 없습니다.'])].join('\n'),
    ))
  )
    return
  // 바뀔 값을 이미 보고 승인했으므로 또 묻지 않는다
  await undo(e.id, true)
}
export const runScene = (act: SceneAct) => confirmed((yes) => api.runScene(act, yes))
export const applyProposal = (chatId: number, option: number, half: boolean) =>
  confirmed((yes) => api.applyProposal(chatId, option, half, yes))
/** 실패하면 이유를 보여 주고 undefined */
export async function tryCall<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p
  } catch (e) {
    toast((e as Error).message)
  }
}

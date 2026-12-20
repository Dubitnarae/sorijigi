import { useSyncExternalStore } from 'react'
import {
  DEFAULT_LIMITS,
  type Alert,
  type Api,
  type MeterFrame,
  type ChangeItem,
  type ChangeResult,
  type Chat,
  type LogEntry,
  type MixerStatus,
  type ServerMessage,
  type Shared,
  type Value,
  type Values,
} from '../../../packages/shared/mixer.ts'

type Store = {
  online: boolean // 앱 내부 서버와 이어져 있는지(믹서 연결은 status)
  status: MixerStatus | null
  values: Values
  shared: Shared
  log: LogEntry[]
  alerts: Alert[]
  chat: Chat
  toast: string
  /** 사람에게 묻는 중인 확인창 */
  ask: { text: string; answer: (yes: boolean) => void } | null
}
let store: Store = {
  online: false,
  status: null,
  values: {},
  shared: {
    strips: [],
    limits: DEFAULT_LIMITS,
    ai: { fast: null, precise: null, monthlyLimit: 0, hideNames: false },
    aiKeys: [],
  },
  log: [],
  alerts: [],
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
          ws.send(JSON.stringify({ id: lastId, name, args }))
        }),
  },
)

function open() {
  ws = new WebSocket(`ws://${import.meta.env.DEV ? '127.0.0.1:8932' : location.host}`)
  ws.onopen = async () => {
    set({ online: true })
    set({ log: await api.history() })
  }
  ws.onclose = () => {
    set({ online: false })
    for (const c of calls.values()) c.fail(new Error('프로그램과 연결이 끊겼습니다.'))
    calls.clear()
    setTimeout(open, 1000)
  }
  ws.onmessage = (e) => {
    const m: ServerMessage = JSON.parse(e.data)
    if (m.t === 'state') set({ status: m.status, values: m.values })
    else if (m.t === 'delta')
      set({
        status: m.status ?? store.status,
        values: m.values ? { ...store.values, ...m.values } : store.values,
      })
    else if (m.t === 'meters') for (const l of meterListeners) l(m.meters)
    else if (m.t === 'alerts') set({ alerts: m.alerts })
    else if (m.t === 'chat') set({ chat: m.chat })
    else if (m.t === 'shared') set({ shared: m.shared })
    else if (m.t === 'log')
      set({
        log: [m.entry, ...store.log.filter((l) => l.id !== m.entry.id)].toSorted(
          (a, b) => b.id - a.id,
        ),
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
    return r.ok
  } catch (e) {
    toast((e as Error).message)
    return false
  }
}
export const change = (items: ChangeItem[]) => confirmed((yes) => api.change(items, yes))
export const undo = (id: number) => confirmed((yes) => api.undo(id, yes))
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

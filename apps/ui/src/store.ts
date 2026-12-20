import { useSyncExternalStore } from 'react'
import type {
  ClientMessage,
  MixerInfo,
  MixerStatus,
  ServerMessage,
  Value,
  Values,
} from '../../../packages/shared/mixer.ts'

type Store = {
  online: boolean // 앱 내부 서버와 이어져 있는지(믹서 연결은 status)
  status: MixerStatus | null
  values: Values
  found: MixerInfo[] | null
  error: string
}
let store: Store = { online: false, status: null, values: {}, found: null, error: '' }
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

let ws: WebSocket
function open() {
  const host = import.meta.env.DEV ? '127.0.0.1:8932' : location.host
  ws = new WebSocket(`ws://${host}`)
  ws.onopen = () => set({ online: true })
  ws.onclose = () => {
    set({ online: false })
    setTimeout(open, 1000)
  }
  ws.onmessage = (e) => {
    const m: ServerMessage = JSON.parse(e.data)
    if (m.t === 'state') set({ status: m.status, values: m.values, error: '' })
    else if (m.t === 'delta')
      set({
        status: m.status ?? store.status,
        values: m.values ? { ...store.values, ...m.values } : store.values,
      })
    else if (m.t === 'found') set({ found: m.mixers })
    else set({ error: m.text })
  }
}
open()

export function send(msg: ClientMessage) {
  if (msg.t === 'search') set({ found: null })
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg))
}

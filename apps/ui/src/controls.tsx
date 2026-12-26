import { useEffect, useRef, useState } from 'react'
import * as x from '../../desktop/src/mixer/xconv.ts'
import { label, valueText } from '../../../packages/shared/labels.ts'
import { OFF_DB, type MeterFrame } from '../../../packages/shared/mixer.ts'
import { change, onMeters, useStore, useValue } from './store.ts'

/** 믹서 눈금(0–1)과 실제 단위 사이 변환과 눈금 수 */
type Scale = { fromOsc: (f: number) => number; toOsc: (v: number) => number; steps: number }
const db = (steps: number): Scale => ({
  fromOsc: (f) => Math.max(OFF_DB, x.faderToDb(f)),
  toOsc: (v) => x.dbToFader(v, steps),
  steps,
})
export const SCALES = {
  fader: db(1024),
  send: db(161),
  gain: { ...x.headampGain, steps: 145 },
  trim: { ...x.trim, steps: 145 },
  hpf: { ...x.hpfFreq, steps: 101 },
  f: { ...x.eqFreq, steps: 201 },
  g: { ...x.eqGain, steps: 121 },
  q: { ...x.eqQ, steps: 72 },
  pan: { ...x.pan, steps: 101 },
}

const DRAG_MS = 120
/** 이만큼은 움직여야 끌기로 본다(px) */
const SLOP = 5

export function Slider(p: {
  address: string
  scale: keyof typeof SCALES
  disabled?: boolean
  vertical?: boolean
  className?: string
}) {
  const { address } = p
  const scale = SCALES[p.scale]
  const value = useValue(address) as number | undefined
  const name = useStore((s) => label(s.values, address))
  const locked = useStore((s) => s.me?.role === 'reporter' || address in s.held)
  const [held, setHeld] = useState<number | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; from: number; live?: boolean }>(null)
  const job = useRef({ next: null as number | null, busy: false, alive: true })
  useEffect(() => {
    const j = job.current
    j.alive = true
    return () => void (j.alive = false)
  }, [])

  // 끄는 동안 가장 최근 값만, 앞의 것이 끝난 뒤에 보낸다
  async function push(v: number) {
    const j = job.current
    setHeld(v)
    j.next = v
    if (j.busy) return
    j.busy = true
    while (j.next !== null) {
      const next = j.next
      j.next = null
      if (!(await change([{ address, value: next }]))) j.next = null
      else await new Promise((r) => setTimeout(r, DRAG_MS))
    }
    j.busy = false
    if (j.alive) setHeld(null)
  }

  const shown = held ?? value
  const last = scale.steps - 1
  const step = shown === undefined ? 0 : Math.round(scale.toOsc(shown) * last)
  const off = p.disabled || locked || value === undefined

  /** 손을 댄 자리로 뛰지 않고 움직인 만큼만 바꾼다. 화면을 넘기려고 쓸거나 스친 것은 값을 바꾸지 않는다 */
  function move(e: React.PointerEvent) {
    const d = drag.current
    if (off || d?.id !== e.pointerId) return
    const [across, up] = [e.clientX - d.x, d.y - e.clientY]
    const [by, aside] = p.vertical ? [up, across] : [across, up]
    if (!d.live) {
      if (Math.abs(by) < SLOP || Math.abs(by) <= Math.abs(aside)) return
      Object.assign(d, { x: e.clientX, y: e.clientY, live: true })
      return
    }
    const box = e.currentTarget.getBoundingClientRect()
    const room = p.vertical ? box.height - 44 : box.width - 14 // 손잡이 크기를 뺀 길이
    const next = Math.max(0, Math.min(last, Math.round(d.from + (by / room) * last)))
    if (next !== step) void push(scale.fromOsc(next / last))
  }
  const drop = (e: React.PointerEvent) => {
    if (drag.current?.id === e.pointerId) drag.current = null
  }

  return (
    <span
      className={`slide ${p.vertical ? 'tall' : ''} ${p.className ?? ''}`}
      onPointerDown={(e) => {
        if (off || e.button || drag.current) return
        // 좁은 팬 줄은 화면을 넘기는 자리이기도 해서, 손으로는 손잡이를 잡았을 때만 움직인다
        const grip = (e.target as Element).className === 'grip'
        if (p.className === 'panner' && e.pointerType !== 'mouse' && !grip) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        input.current?.focus({ preventScroll: true })
        drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, from: step }
      }}
      onPointerMove={move}
      onPointerUp={drop}
      onPointerCancel={drop}
    >
      {/* 마우스와 손은 위에서 받고, 여기로는 키보드와 화면 읽기 프로그램만 온다 */}
      <input
        ref={input}
        type="range"
        className={p.vertical ? 'vertical' : p.className}
        min={0}
        max={last}
        value={step}
        disabled={off}
        aria-label={name}
        aria-valuetext={shown === undefined ? '' : valueText(address, shown)}
        onChange={(e) => push(scale.fromOsc(Number(e.target.value) / last))}
      />
      {p.className === 'panner' && (
        <i className="grip" style={{ '--at': step / last } as React.CSSProperties} />
      )}
    </span>
  )
}

const CLIP_SHOW_MS = 2000

/** 레벨 막대. -60–0 dB, 커질수록 초록→노랑→주황, 찌그러지면 잠시 빨간색 */
export function Meter({ group, index }: { group: keyof MeterFrame; index: number }) {
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let clipAt = -Infinity
    return onMeters((m) => {
      const db = m[group][index]
      if (!bar.current || db === undefined) return
      const now = performance.now()
      if (db >= 0) clipAt = now
      bar.current.style.clipPath = `inset(${Math.max(0, Math.min(100, (-db / 60) * 100))}% 0 0)`
      bar.current.classList.toggle('clip', now - clipAt < CLIP_SHOW_MS)
    })
  }, [group, index])
  return (
    <div className="meter" aria-hidden>
      <div ref={bar} />
    </div>
  )
}

export function ValueText({ address }: { address: string }) {
  const v = useValue(address)
  const by = useStore((s) => s.held[address])
  return (
    <output title={by && `${by} 조작 중`}>
      {v === undefined ? '–' : valueText(address, v)}
      {by && <small className="by">{by} 조작 중</small>}
    </output>
  )
}

/** 켜짐·꺼짐 버튼. bad 쪽이 빨간색 */
export function Toggle(p: {
  address: string
  on: string
  off: string
  bad?: boolean
  disabled?: boolean
  /** 켜져 있어도 소리가 안 나는 채널이면 초록으로 칠하지 않는다 */
  mute?: boolean
  children?: React.ReactNode
}) {
  const v = useValue(p.address) as boolean | undefined
  const name = useStore((s) => label(s.values, p.address))
  const locked = useStore((s) => s.me?.role === 'reporter')
  return (
    <button
      className={`toggle ${v === p.bad ? 'bad' : v && !p.mute ? 'on' : ''}`}
      disabled={p.disabled || locked || v === undefined}
      aria-label={`${name}: ${v ? p.on : p.off}`}
      onClick={() => change([{ address: p.address, value: !v }])}
    >
      {v ? p.on : p.off}
      {p.children}
    </button>
  )
}

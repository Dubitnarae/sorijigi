import { useEffect, useState } from 'react'
import { guessKind, two } from '../../../packages/shared/mixer.ts'
import { CHECKS, gainStep, judge } from '../../../packages/shared/soundcheck.ts'
import { Checklist, LastNext, Precheck } from './Precheck.tsx'
import { Scenes } from './Scenes.tsx'
import { useName } from './Mixer.tsx'
import { ChannelCheck } from './Sweep.tsx'
import { change, onMeters, useStore } from './store.ts'

const DRAW_MS = 300
/** 점검하는 동안 채널마다 가장 컸던 레벨. 다른 탭을 보고 와도 이어지도록 화면 밖에 둔다 */
let peaks: number[] = []
let stop: (() => void) | undefined
const reset = () => void (peaks = Array(32).fill(-128))
function start() {
  reset()
  stop = onMeters((m) =>
    m.ch.forEach((db, i) => {
      if (db > peaks[i]) peaks[i] = db
    }),
  )
}
function finish() {
  stop?.()
  stop = undefined
}

function Line({ ch, peak }: { ch: number; peak: number }) {
  const id = `ch/${two(ch)}`
  const name = useName(id)
  const kind = useStore((s) => s.shared.strips.find((x) => x.id === id)?.kind) || guessKind(name)
  const max = useStore((s) => s.shared.limits.gain[s.shared.service ? 1 : 0])
  const values = useStore((s) => s.values)
  const canChange = useStore((s) => s.me?.role !== 'reporter')
  const step = gainStep(values, ch, peak, max)
  const result = judge(peak)
  // 쓰지 않는 채널은 소리가 들어올 때만 보인다
  if (!name && !kind && result === 'none') return null
  const again = () => void (peaks[ch - 1] = -128)
  return (
    <tr>
      <th>{ch}</th>
      <td>
        {name || '–'} {kind && <small className="dim">{kind}</small>}
      </td>
      <td>{result === 'none' ? '–' : `${peak} dB`}</td>
      <td className={`check ${result}`}>{CHECKS[result]}</td>
      <td className="banks">
        {step && canChange && (
          <button className="primary" onClick={async () => (await change([step])) && again()}>
            게인 {step.by > 0 ? '+' : ''}
            {step.by.toFixed(1)} dB
          </button>
        )}
        {result !== 'none' && <button onClick={again}>다시 재기</button>}
      </td>
    </tr>
  )
}

export function LineCheck({ onCard }: { onCard: () => void }) {
  const [on, setOn] = useState(!!stop)
  const [, draw] = useState(0)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => draw((n) => n + 1), DRAW_MS)
    return () => clearInterval(timer)
  }, [on])
  return (
    <div className="page">
      <LastNext />
      <Scenes />
      <Precheck />
      <Checklist />
      <h2>라인 체크</h2>
      <p className="dim">
        시작을 누르고 마이크와 악기를 하나씩 평소 크기로 소리 내 주세요. 채널마다 가장 컸던 소리로
        판정합니다. 게인 버튼은 한 번에 조금씩만 바꾸니, 누른 뒤 다시 소리를 내서 확인합니다. “소리
        없음”이면 마이크 전원·배터리·케이블을 봐 주세요.
      </p>
      <div className="banks">
        <button
          className={on ? '' : 'primary'}
          disabled={!on && !ready}
          onClick={() => {
            if (on) finish()
            else start()
            setOn(!on)
          }}
        >
          {on ? '끝내기' : '시작'}
        </button>
        {on && <button onClick={reset}>모두 다시 재기</button>}
      </div>
      {peaks.length > 0 && (
        <table className="map linecheck">
          <thead>
            <tr>
              <th />
              <th>이름</th>
              <th>가장 큰 소리</th>
              <th>판정</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {peaks.map((peak, i) => (
              <Line key={i} ch={i + 1} peak={peak} />
            ))}
          </tbody>
        </table>
      )}
      <ChannelCheck onCard={onCard} />
    </div>
  )
}

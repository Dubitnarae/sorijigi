import { useState } from 'react'
import { hzText, stripName } from '../../../packages/shared/labels.ts'
import { guessKind, ISSUES, two, VOICES, type SweepResult } from '../../../packages/shared/mixer.ts'
import { useName } from './Mixer.tsx'
import { api, toast, tryCall, useStore } from './store.ts'

const stop = () => tryCall(api.stopSweep())

/** 어느 탭에서나 보인다. 점검하는 동안에는 하울링 경고가 쉬므로 누구나 멈출 수 있어야 한다 */
export function SweepBar() {
  const { on, by, ch, chs } = useStore((s) => s.sweep)
  const support = useStore((s) => s.me?.support)
  const name = useName(`ch/${two(ch ?? 0)}`)
  if (!on) return null
  return (
    <div className="alerts" role="status">
      <span>
        채널 점검 중({by}) —{' '}
        {ch
          ? `채널 ${ch} ${name} 듣는 중 (${chs.indexOf(ch) + 1}/${chs.length})`
          : '믹서의 분석기(RTA)를 준비하거나 되돌리는 중'}
        . 삐 소리(하울링) 경고는 잠시 쉽니다
      </span>
      {!support && <button onClick={stop}>멈추기</button>}
    </div>
  )
}

function Row({ r, onCard }: { r: SweepResult; onCard: () => void }) {
  const name = useName(`ch/${two(r.ch)}`)
  const canChange = useStore((s) => !s.me?.support && s.online && s.status?.phase === 'ready')
  const [busy, setBusy] = useState(false)
  return (
    <li>
      <b>
        채널 {r.ch} {name}
      </b>{' '}
      <small className="dim">
        {new Date(r.at).toLocaleTimeString('ko-KR', { timeStyle: 'short' })}
      </small>
      {r.problem && <p className="warn">{r.problem}</p>}
      {!r.problem && !r.issues.length && <p className="check ok">거슬리는 소리가 없습니다.</p>}
      {r.stale && <p className="dim">들은 뒤에 음색이 바뀌었습니다. 다시 들어 보세요.</p>}
      {r.issues.map(({ what, hz }) => (
        <div key={what}>
          <p>
            <span className="check high">{ISSUES[what].name}</span>{' '}
            {what !== 'rumble' && `· ${hzText(hz)} 근처`}
            <small className="dim"> {ISSUES[what].todo}</small>
          </p>
          {canChange && !r.stale && (
            <button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                const done = await tryCall(api.sweepCard(r.ch, what).then(() => true))
                setBusy(false)
                if (!done) return
                toast('도우미 대화에 제안 카드를 띄웠습니다. 읽어 보고 적용을 누르세요.')
                onCard()
              }}
            >
              제안 카드 보기
            </button>
          )}
        </div>
      ))}
    </li>
  )
}

export function ChannelCheck({ onCard }: { onCard: () => void }) {
  const { on, results, end } = useStore((s) => s.sweep)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const service = useStore((s) => s.shared.service)
  const support = useStore((s) => s.me?.support)
  const values = useStore((s) => s.values)
  const strips = useStore((s) => s.shared.strips)
  const [picked, pick] = useState('')
  const mics = Array.from({ length: 32 }, (_, i) => `ch/${two(i + 1)}`).flatMap((id) => {
    const own = strips.find((s) => s.id === id)
    const name = own?.name || String(values[`/${id}/config/name`] ?? '')
    if (!VOICES.includes(own?.kind || guessKind(name))) return []
    return { ch: Number(id.slice(3)), label: stripName({ [`/${id}/config/name`]: name }, id) }
  })
  const start = (chs?: number[]) => tryCall(api.startSweep(chs))
  // 지난 날의 결과는 보이지 않는다
  const today = results.filter((r) => new Date(r.at).toDateString() === new Date().toDateString())
  return (
    <section className="sweep">
      <h2>채널 점검</h2>
      <p className="dim">
        목소리 마이크를 하나씩 따로 들어 웅웅거림, 먹먹함, 또렷하지 않은 말, 센 ㅅ 소리, 삐
        소리(하울링) 조짐을 찾습니다. 라인 체크로 크기를 맞춘 뒤, 평소처럼 말하거나 노래하는 동안
        누르세요. 마이크 하나에 6초쯤 걸립니다. 소리는 바꾸지 않습니다. 믹서의 분석 화면(RTA)이
        마이크를 따라 바뀌었다가 끝나면 돌아오고, 그동안 삐 소리 경고는 쉽니다.
      </p>
      {service && <p className="warn">예배 모드에서는 할 수 없습니다. 예배 전에 해 주세요.</p>}
      {!support && (
        <div className="banks">
          {on ? (
            <button onClick={stop}>멈추기</button>
          ) : (
            <>
              <button className="primary" disabled={!ready || service} onClick={() => start()}>
                지금 소리 나는 목소리 마이크 모두 듣기
              </button>
              <label>
                하나만{' '}
                <select value={picked} onChange={(e) => pick(e.target.value)}>
                  <option value="">마이크 고르기</option>
                  {mics.map((m) => (
                    <option key={m.ch} value={m.ch}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                disabled={!ready || service || !picked}
                onClick={() => start([Number(picked)])}
              >
                이 마이크 듣기
              </button>
            </>
          )}
        </div>
      )}
      <div role="status">
        {end && <p className="warn">{end}</p>}
        {today.length > 0 && (
          <ul>
            {today.map((r) => (
              <Row key={r.ch} r={r} onCard={onCard} />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}

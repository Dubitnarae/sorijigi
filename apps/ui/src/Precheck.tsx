import { useState } from 'react'
import { CHECKLIST } from '../../../packages/shared/learn.ts'
import type { Precheck as Result } from '../../../packages/shared/mixer.ts'
import { api, ask, toast, tryCall, useStore } from './store.ts'

const when = (at: number) =>
  new Date(at).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })

export function Precheck() {
  const admin = useStore((s) => s.me?.role === 'admin')
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  const [result, setResult] = useState<Result & { at: number }>()
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const r = await tryCall(api.precheck())
    setBusy(false)
    // 실패하면 앞의 결과를 지금 것으로 잘못 보지 않게 지운다
    setResult(r && { ...r, at: Date.now() })
  }
  const bad = result?.findings.filter((f) => f.bad) ?? []
  const notes = result?.findings.filter((f) => !f.bad) ?? []
  return (
    <section className="card precheck">
      <h3>예배 전 점검</h3>
      <p className="dim">
        씬을 부른 뒤 누르면 꺼져 있거나 달라진 것을 찾아 줍니다. 믹서는 바꾸지 않습니다.
      </p>
      <div className="banks">
        <button className="primary" disabled={!ready || busy} onClick={run}>
          {busy ? '점검하는 중…' : result ? '다시 점검' : '점검하기'}
        </button>
        {admin && (
          <button
            disabled={!ready}
            onClick={async () => {
              const yes = await ask(
                '지금 게인을 기준으로 저장합니다. 소리가 잘 맞을 때 누르세요. 전에 저장한 기준은 지워집니다.',
              )
              if (!yes || (await tryCall(api.saveGains().then(() => true))) !== true) return
              toast('지금 게인을 기준으로 저장했습니다.')
              if (result) void run()
            }}
          >
            지금 게인을 기준으로 저장
          </button>
        )}
      </div>
      {result && (
        <div role="status">
          <p>
            마지막으로 부른 씬: <b>{result.scene || '읽지 못했습니다. 믹서 화면에서 봐 주세요.'}</b>{' '}
            <small className="dim">{when(result.at)} 점검</small>
          </p>
          {bad.length ? (
            <ul>
              {bad.map((f) => (
                <li key={f.text} className="check high">
                  {f.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="check ok">꺼져 있거나 달라진 것이 없습니다.</p>
          )}
          {notes.length > 0 && (
            <>
              <p className="dim">안 쓰는 것이면 그대로 두세요.</p>
              <ul className="dim">
                {notes.map((f) => (
                  <li key={f.text}>{f.text}</li>
                ))}
              </ul>
            </>
          )}
          <p className="dim">
            {result.baseAt
              ? `게인은 ${when(result.baseAt)}에 저장한 기준과 견줬습니다.`
              : '게인 기준이 없어 게인은 견주지 않았습니다. 소리가 잘 맞을 때 관리자가 기준을 저장해 주세요.'}
          </p>
        </div>
      )}
      <p>
        배터리·앰프 전원처럼 직접 봐야 하는 것은{' '}
        <a href={CHECKLIST} target="_blank" rel="noreferrer">
          소리길 체크리스트
        </a>
      </p>
    </section>
  )
}

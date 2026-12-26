import { useState } from 'react'
import { version } from '../../../package.json'
import { api, toast, tryCall, useStore } from './store.ts'

/** 버전과 새 버전 받기 */
export function About() {
  const local = useStore((s) => s.me?.local)
  const update = useStore((s) => s.update)
  const service = useStore((s) => s.shared.service)
  const [busy, setBusy] = useState(false)
  return (
    <section className="card">
      <h3>버전 {version}</h3>
      {update && (
        <>
          <p>
            새 버전 <b>{update.version}</b>이 있습니다. 바뀐 내용:
          </p>
          <p className="handover">{update.notes || '(설명 없음)'}</p>
        </>
      )}
      {update?.stage === 'loading' && <p role="status">받는 중 {update.percent}%</p>}
      {update?.stage === 'ready' && (
        <p role="status">
          다 받았습니다. PC를 끄기 전에 소리지기 창을 먼저 닫으면 설치됩니다(예배 모드에서는
          설치하지 않음).
        </p>
      )}
      {!local ? (
        <p className="dim">새 버전은 방송실 PC에서만 받을 수 있습니다.</p>
      ) : update?.stage === 'found' ? (
        <button
          className="primary"
          disabled={service}
          title={service ? '예배 모드에서는 받을 수 없습니다' : ''}
          onClick={() => tryCall(api.downloadUpdate())}
        >
          받아 두고 끌 때 설치
        </button>
      ) : (
        !update && (
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              if ((await tryCall(api.checkUpdate())) === false) toast('최신 버전입니다.')
              setBusy(false)
            }}
          >
            {busy ? '확인하는 중…' : '새 버전 확인'}
          </button>
        )
      )}
      <p>
        <a
          href="https://github.com/Dubitnarae/sorijigi/blob/main/docs/MANUAL.md"
          target="_blank"
          rel="noreferrer"
        >
          사용 설명서
        </a>{' '}
        ·{' '}
        <a href="/guide.html" target="_blank">
          봉사자용 1장 요약(인쇄)
        </a>
      </p>
    </section>
  )
}

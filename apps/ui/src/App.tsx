import { useState } from 'react'
import { version } from '../../../package.json'
import { chan, headamp, headampOf, OFF_DB } from '../../../packages/shared/mixer.ts'
import { send, useStore, useValue } from './store.ts'

const dbText = (v: unknown) =>
  typeof v !== 'number' ? '–' : v <= OFF_DB ? '-∞' : `${v > 0 ? '+' : ''}${v.toFixed(1)}`

function StatusBar() {
  const online = useStore((s) => s.online)
  const status = useStore((s) => s.status)
  const phase = online ? (status?.phase ?? 'none') : 'app'
  const text = {
    app: '프로그램과 연결이 끊겼습니다',
    none: '믹서를 찾는 중입니다',
    offline: '믹서 연결 끊김 — 다시 연결하는 중',
    syncing: `믹서 상태를 읽는 중 ${Math.round((status?.progress ?? 0) * 100)}%`,
    ready: '믹서 연결됨',
  }[phase]
  return (
    <header className={`bar ${phase}`}>
      <strong>소리지기</strong>
      <span role="status">{text}</span>
      {phase === 'syncing' && <progress value={status!.progress} aria-label="읽은 정도" />}
      {phase === 'ready' && (
        <span className="dim">
          {status!.model} · 펌웨어 {status!.firmware} · {status!.host}
        </span>
      )}
      {phase === 'ready' && status!.missing.length > 0 && (
        <span className="warn" title={status!.missing.join('\n')}>
          읽지 못한 항목 {status!.missing.length}개
        </span>
      )}
    </header>
  )
}

function Connect() {
  const found = useStore((s) => s.found)
  const error = useStore((s) => s.error)
  const host = useStore((s) => s.status?.host)
  const [typed, setTyped] = useState('')
  const [searching, setSearching] = useState(false)
  return (
    <section className="connect">
      <h1>믹서 연결</h1>
      <p>
        {host
          ? `${host} 믹서가 답하지 않습니다. 믹서 전원과 랜선을 확인해 주세요. 켜지면 저절로 다시 연결됩니다.`
          : '믹서와 이 컴퓨터가 같은 공유기에 연결되어 있는지 확인해 주세요.'}
      </p>
      <button
        onClick={() => {
          setSearching(true)
          setTimeout(() => setSearching(false), 1800)
          send({ t: 'search' })
        }}
        disabled={searching}
      >
        {searching ? '찾는 중…' : '믹서 찾기'}
      </button>
      {!searching && found?.length === 0 && <p>찾은 믹서가 없습니다.</p>}
      {found?.map((m) => (
        <button key={m.ip} onClick={() => send({ t: 'connect', host: m.ip })}>
          {m.name || m.model} ({m.ip}) 연결
        </button>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          send({ t: 'connect', host: typed.trim() })
        }}
      >
        <label>
          주소 직접 입력
          <input
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder="192.168.0.10"
            inputMode="decimal"
          />
        </label>
        <button>연결</button>
      </form>
      {error && (
        <p className="warn" role="alert">
          {error}
        </p>
      )}
    </section>
  )
}

function ChannelRow({ ch }: { ch: number }) {
  const at = chan(ch)
  const name = useValue(`${at}/config/name`)
  const on = useValue(`${at}/mix/on`)
  const fader = useValue(`${at}/mix/fader`)
  const h = useStore((s) => headampOf(s.values, ch))
  const gain = useValue(h === undefined ? '' : `${headamp(h)}/gain`)
  return (
    <tr className={on ? '' : 'muted'}>
      <td>{ch}</td>
      <td>{name || <span className="dim">이름 없음</span>}</td>
      <td>{dbText(fader)}</td>
      <td>{on ? '소리 남' : '뮤트'}</td>
      <td>{h === undefined ? '–' : `${dbText(gain)} dB`}</td>
    </tr>
  )
}

export function App() {
  const phase = useStore((s) => s.status?.phase)
  return (
    <>
      <StatusBar />
      <main>
        {!phase || phase === 'offline' ? (
          <Connect />
        ) : (
          <table>
            <thead>
              <tr>
                <th>채널</th>
                <th>이름</th>
                <th>페이더(dB)</th>
                <th>상태</th>
                <th>입력 게인(프리앰프)</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 32 }, (_, i) => (
                <ChannelRow key={i} ch={i + 1} />
              ))}
            </tbody>
          </table>
        )}
      </main>
      <footer>버전 {version} · 개발 KIM YEONGDO</footer>
    </>
  )
}

import { useEffect, useRef, useState } from 'react'
import { version } from '../../../package.json'
import { label, stripName } from '../../../packages/shared/labels.ts'
import { ROLES, two, type MixerInfo, type Role } from '../../../packages/shared/mixer.ts'
import { Chat } from './Chat.tsx'
import { History } from './History.tsx'
import { Login } from './Login.tsx'
import { Mixer } from './Mixer.tsx'
import { ServiceButton } from './Service.tsx'
import { ReportForm, Reports } from './Report.tsx'
import { Settings, StripMap } from './Setup.tsx'
import { api, ask, tryCall, undo, useStore } from './store.ts'

type Tab = '믹서' | '대화' | '기록' | '채널 맵' | '설정'
/** 대화 탭은 채팅을 옆에 둘 수 없는 작은 화면에만 나온다 */
const TABS: Record<Role, Tab[]> = {
  admin: ['믹서', '대화', '기록', '채널 맵', '설정'],
  volunteer: ['믹서', '대화', '기록'],
  reporter: ['믹서', '대화'],
}

/** 마지막 변경 되돌리기. 바꾼 뒤 10초 동안 눈에 띄게 한다 */
function UndoButton() {
  // 되돌리기 자체는 다시 되돌릴 대상으로 세지 않는다
  const last = useStore((s) => s.log.find((e) => !e.undone && e.source !== 'restore'))
  const what = useStore((s) => (last ? label(s.values, last.items[0].address) : ''))
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    const left = last ? last.at + 10_000 - Date.now() : 0
    setFresh(left > 0)
    if (left <= 0) return
    const timer = setTimeout(() => setFresh(false), left)
    return () => clearTimeout(timer)
  }, [last])
  return (
    <button
      className={fresh ? 'primary' : ''}
      disabled={!last}
      title={what}
      onClick={() => last && undo(last.id)}
    >
      되돌리기{fresh && `: ${what}`}
    </button>
  )
}

function StatusBar({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
  const online = useStore((s) => s.online)
  const status = useStore((s) => s.status)
  const me = useStore((s) => s.me)
  const devices = useStore((s) =>
    s.remote?.on ? s.remote.devices.filter((d) => d.online).length : undefined,
  )
  const newVersion = useStore(
    (s) => s.me?.local && !s.shared.service && s.update?.stage === 'found',
  )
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
      <nav>
        {me &&
          TABS[me.role].map((t) => (
            <button
              key={t}
              className={t === '대화' ? 'small-only' : ''}
              aria-pressed={t === tab}
              onClick={() => setTab(t)}
            >
              {t === '대화' && me.role === 'reporter' ? '신고' : t}
            </button>
          ))}
      </nav>
      <span role="status">{text}</span>
      {phase === 'syncing' && <progress value={status!.progress} aria-label="읽은 정도" />}
      {phase === 'ready' && status!.missing.length > 0 && (
        <span className="warn" title={status!.missing.join('\n')}>
          읽지 못한 항목 {status!.missing.length}개
        </span>
      )}
      <span className="push" />
      {newVersion && <button onClick={() => setTab('설정')}>새 버전이 있습니다</button>}
      {devices !== undefined && <span className="dim">원격 {devices}대</span>}
      {me && !me.local && (
        <button
          title="이 기기의 접속을 끝냅니다"
          onClick={async () => {
            if (await ask('이 기기의 접속을 끝냅니다. 다시 쓰려면 PIN이 필요합니다.'))
              await api.logout().catch(() => {})
          }}
        >
          {me.name} · {ROLES[me.role]}
        </button>
      )}
      <ServiceButton />
      {me && me.role !== 'reporter' && <UndoButton />}
    </header>
  )
}

function Connect() {
  const status = useStore((s) => s.status)
  const [found, setFound] = useState<MixerInfo[] | null>(null)
  const [typed, setTyped] = useState('')
  const [searching, setSearching] = useState(false)
  return (
    <section className="card connect">
      <h3>믹서 연결</h3>
      <p>
        {status?.phase === 'ready'
          ? `${status.host} (${status.model}, 펌웨어 ${status.firmware})에 연결되어 있습니다.`
          : status
            ? `${status.host} 믹서가 답하지 않습니다. 믹서 전원과 랜선을 확인해 주세요. 켜지면 저절로 다시 연결됩니다.`
            : '믹서와 이 컴퓨터가 같은 공유기에 연결되어 있는지 확인해 주세요.'}
      </p>
      <button
        disabled={searching}
        onClick={async () => {
          setSearching(true)
          setFound((await tryCall(api.search())) ?? null)
          setSearching(false)
        }}
      >
        {searching ? '찾는 중…' : '믹서 찾기'}
      </button>
      {found?.length === 0 && <p>찾은 믹서가 없습니다.</p>}
      {found?.map((m) => (
        <button key={m.ip} onClick={() => tryCall(api.connect(m.ip))}>
          {m.name || m.model} ({m.ip}) 연결
        </button>
      ))}
      <form
        className="inline"
        onSubmit={(e) => {
          e.preventDefault()
          void tryCall(api.connect(typed.trim()))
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
    </section>
  )
}

function Ask() {
  const ask = useStore((s) => s.ask)
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    if (ask) ref.current?.showModal()
    else ref.current?.close()
  }, [ask])
  return (
    <dialog ref={ref} onCancel={() => ask?.answer(false)}>
      <p>{ask?.text}</p>
      <button onClick={() => ask?.answer(false)}>취소</button>
      <button className="primary" onClick={() => ask?.answer(true)}>
        계속
      </button>
    </dialog>
  )
}

function Alerts() {
  const alerts = useStore((s) => s.alerts)
  const values = useStore((s) => s.values)
  if (!alerts.length) return null
  return (
    <div className="alerts" role="alert">
      {alerts.map((a, i) => (
        <span key={i} className={a.kind}>
          {a.ch && `${stripName(values, `ch/${two(a.ch)}`)}: `}
          {a.text}
        </span>
      ))}
    </div>
  )
}

export function App() {
  const [tab, setTab] = useState<Tab>('믹서')
  const phase = useStore((s) => (s.online ? s.status?.phase : undefined))
  const toast = useStore((s) => s.toast)
  const role = useStore((s) => s.me?.role)
  const needPin = useStore((s) => s.needPin)
  const service = useStore((s) => s.shared.service)
  // 다른 역할로 다시 들어오면 못 쓰는 탭에 남아 있을 수 있다
  const shown = role && !TABS[role].includes(tab) ? '믹서' : tab
  if (needPin)
    return (
      <>
        <Login />
        {toast && <div className="toast">{toast}</div>}
      </>
    )
  return (
    <>
      {service && <div className="service-edge" />}
      <StatusBar tab={shown} setTab={setTab} />
      <Alerts />
      <Reports onAsk={() => setTab('대화')} />
      {/* 다 읽기 전에는 만질 수 없게 한다 */}
      <div className={`with-chat ${shown === '대화' ? 'talking' : ''}`}>
        <main inert={phase === 'syncing' && shown !== '설정'} className={phase}>
          {(shown === '믹서' || shown === '대화') &&
            (phase && phase !== 'offline' ? (
              <Mixer />
            ) : role === 'admin' ? (
              <Connect />
            ) : (
              <p className="page">믹서와 연결되기를 기다리는 중입니다.</p>
            ))}
          {shown === '기록' && <History />}
          {shown === '채널 맵' && <StripMap />}
          {shown === '설정' && <Settings connect={<Connect />} />}
        </main>
        {role === 'reporter' ? <ReportForm /> : <Chat onSettings={() => setTab('설정')} />}
      </div>
      <footer>
        버전 {version} · 개발 KIM YEONGDO ·{' '}
        <a href="/guide.html" target="_blank">
          사용법
        </a>
      </footer>
      <Ask />
      {toast && (
        <div className="toast" role="alert">
          {toast}
        </div>
      )}
    </>
  )
}

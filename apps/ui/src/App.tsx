import { useEffect, useRef, useState } from 'react'
import { version } from '../../../package.json'
import { label, stripName } from '../../../packages/shared/labels.ts'
import {
  ROLES,
  SCENES,
  two,
  UNDO,
  type Me,
  type MixerInfo,
  type Role,
  type Scene,
} from '../../../packages/shared/mixer.ts'
import { Chat } from './Chat.tsx'
import { History } from './History.tsx'
import { LineCheck } from './LineCheck.tsx'
import { Login } from './Login.tsx'
import { DetailPage, Mixer, MuteGroups, type View } from './Mixer.tsx'
import { Ending, ServiceButton } from './Service.tsx'
import { ReportForm, Reports } from './Report.tsx'
import { Settings, StripMap } from './Setup.tsx'
import { SupportBar } from './Support.tsx'
import { SweepBar } from './Sweep.tsx'
import { api, ask, toast as tell, tryCall, undo, undoAsked, useStore } from './store.ts'

type Tab = '믹서' | '상세' | '점검' | '대화' | '기록' | '채널 맵' | '설정'
/** 대화 탭은 채팅을 옆에 둘 수 없는 작은 화면에만 나온다 */
const TABS: Record<Role, Tab[]> = {
  admin: ['믹서', '상세', '점검', '대화', '기록', '채널 맵', '설정'],
  volunteer: ['믹서', '상세', '점검', '대화', '기록'],
  reporter: ['믹서', '대화'],
}
const SUPPORT_TABS: Tab[] = ['믹서', '상세', '점검', '대화', '기록']
const tabsOf = (me: Me) => (me.support ? SUPPORT_TABS : TABS[me.role])
const ICONS: Record<Tab, string> = {
  믹서: 'M6 3v18M12 3v18M18 3v18M3.5 15h5M9.5 8h5M15.5 13h5',
  상세: 'M3 20h18M3 14c4 0 4-9 8-9s4 12 10 6',
  점검: 'M9 4h6v3H9zM9 5H5v16h14V5h-4M8 14l3 3l5-6',
  대화: 'M4 5h16v11H11l-5 4v-4H4z',
  기록: 'M12 4a8 8 0 1 1-8 8M4 5v4h4M12 8v4l3 2',
  '채널 맵': 'M4 6h3M4 12h3M4 18h3M10 6h10M10 12h10M10 18h10',
  설정: 'M4 7h9M19 7h1M4 17h1M11 17h9M16 4.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M8 14.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5',
}

/** 마지막 변경 되돌리기. 바꾼 뒤 10초 동안 눈에 띄게 한다 */
function UndoButton() {
  // 되돌리기 자체는 다시 되돌릴 대상으로 세지 않는다
  const last = useStore((s) => s.log.find((e) => !e.undone && e.items.length && e.reason !== UNDO))
  const mine = useStore((s) => last?.who === s.me?.name)
  const what = useStore((s) => {
    if (!last) return ''
    const more = last.items.length - 1
    const first = label(s.values, last.items[0].address)
    return more ? last.reason || `${first} 외 ${more}개` : first
  })
  const [busy, setBusy] = useState(false)
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    // 기기 시계가 달라 앞으로도 뒤로도 어긋날 수 있다
    const left = last ? 10_000 - Math.abs(Date.now() - last.at) : 0
    setFresh(left > 0)
    if (left <= 0) return
    const timer = setTimeout(() => setFresh(false), left)
    return () => clearTimeout(timer)
  }, [last])
  return (
    <button
      className={fresh ? 'primary' : ''}
      disabled={!last || busy}
      title={what}
      onClick={async () => {
        if (!last) return
        setBusy(true)
        // 방금 내가 한 것은 바로, 나머지는 누가 언제 한 무엇인지 보여 주고
        await (fresh && mine && last.source !== 'restore' ? undo(last.id) : undoAsked(last))
        setBusy(false)
      }}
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
  const phase = online ? (status?.phase ?? 'none') : 'lost'
  const text = {
    lost: '방송실 PC와 연결이 끊겼습니다',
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
          tabsOf(me).map((t) => (
            <button
              key={t}
              className={t === '대화' ? 'small-only' : ''}
              aria-pressed={t === tab}
              onClick={() => setTab(t)}
            >
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d={ICONS[t]} />
              </svg>
              {t === '대화' && me.role === 'reporter' && !me.support ? '신고' : t}
            </button>
          ))}
      </nav>
      <span role="status">{text}</span>
      <Alerts />
      {phase === 'syncing' && <progress value={status!.progress} aria-label="읽은 정도" />}
      {phase === 'ready' && status!.missing.length > 0 && (
        <span className="warn" title={status!.missing.join('\n')}>
          읽지 못한 항목 {status!.missing.length}개
        </span>
      )}
      <span className="push" />
      {newVersion && <button onClick={() => setTab('설정')}>새 버전이 있습니다</button>}
      {devices !== undefined && <span className="dim">원격 {devices}대</span>}
      {me?.support && <span className="dim">원격 지원 · 보기와 제안만</span>}
      {me && !me.local && !me.support && (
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
    </header>
  )
}

/** 방송실 PC 만 새 버전이 되면 옛 화면이 새 기능을 잘못 부를 수 있다. 만지는 중일 수 있어 저절로 고치지는 않는다 */
function Stale() {
  if (!useStore((s) => s.stale)) return null
  return (
    <div className="alerts" role="status">
      <span>소리지기가 새 버전이 되었습니다. 이 화면은 옛것입니다</span>
      <button className="primary" onClick={() => location.reload()}>
        새로 고치기
      </button>
    </div>
  )
}

/** 어느 탭에서나 보이는 왼쪽 줄. 휴대폰에서는 위쪽 한 줄 */
function Rail(p: { mixing: boolean; sending: boolean; onSending: () => void }) {
  const role = useStore((s) => s.me?.role)
  const ready = useStore((s) => s.online && s.status?.phase === 'ready')
  return (
    <aside className={`rail ${p.mixing ? 'mixing' : ''}`} aria-label="빠른 조작">
      {/* 다 읽기 전에는 만질 수 없게 한다 */}
      <div inert={!ready}>
        <MuteGroups />
      </div>
      <ServiceButton />
      {role && role !== 'reporter' && <UndoButton />}
      {role && role !== 'reporter' && (
        <button
          aria-pressed={p.sending}
          title="페이더로 모니터·효과 버스에 보내는 양을 조절합니다(Sends on Faders)"
          onClick={p.onSending}
        >
          모니터 보내기
        </button>
      )}
    </aside>
  )
}

function Connect() {
  const demo = useStore((s) => s.shared.demo)
  const local = useStore((s) => s.me?.local)
  const status = useStore((s) => s.status)
  const [found, setFound] = useState<MixerInfo[] | null>(null)
  const [typed, setTyped] = useState('')
  const [searching, setSearching] = useState(false)
  if (demo) return null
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
      {local && (
        <>
          <h3>데모 모드</h3>
          <p className="dim">
            믹서 없이 가상 믹서로 모든 기능을 써 봅니다. 실제 믹서와는 연결을 끊고, 데모에서 바꾼
            내용은 끝내면 사라집니다(AI 키와 모델 설정은 남음).
          </p>
          <button onClick={() => tryCall(api.setDemo(true))}>데모 모드 시작</button>
        </>
      )}
    </section>
  )
}

function DemoBar() {
  const demo = useStore((s) => s.shared.demo)
  const me = useStore((s) => s.me)
  if (!demo) return null
  return (
    <div className="alerts" role="status">
      <span>데모 모드 — 가상 믹서입니다. 실제 소리는 바뀌지 않습니다</span>
      {me?.role === 'admin' && (
        <label>
          상황{' '}
          <select value={demo} onChange={(e) => tryCall(api.setScene(e.target.value as Scene))}>
            {Object.entries(SCENES).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {me?.role === 'admin' && (
        <label className="file">
          우리 교회 씬 파일 열기
          <input
            type="file"
            accept=".scn"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              const missing = await tryCall(api.loadScene(await file.text()))
              if (missing === undefined) return
              tell(
                missing
                  ? `씬을 열었습니다. 파일에 없는 ${missing}줄은 예시 값 그대로입니다.`
                  : '씬을 열었습니다.',
              )
            }}
          />
        </label>
      )}
      {me?.local && <button onClick={() => tryCall(api.setDemo(false))}>데모 끝내기</button>}
    </div>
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

/** 믹서를 밀거나 가리지 않게 위쪽 줄의 남는 자리에 둔다 */
function Alerts() {
  const alerts = useStore((s) => s.alerts)
  const values = useStore((s) => s.values)
  if (!alerts.length) return null
  // 가장 급한 하울링부터
  const all = [...alerts]
    .sort((a, b) => Number(b.kind === 'feedback') - Number(a.kind === 'feedback'))
    .map((a) => (a.ch ? `${stripName(values, `ch/${two(a.ch)}`)}: ` : '') + a.text)
  return (
    <span className="alert" role="alert" title={all.join('\n')}>
      {all.join(' · ')}
    </span>
  )
}

export function App() {
  const [picked, setTab] = useState<Tab>()
  const [view, setView] = useState<View>({
    bank: '',
    picked: 'ch/01',
    bus: '',
    sending: false,
  })
  const phase = useStore((s) => (s.online ? s.status?.phase : undefined))
  const online = useStore((s) => s.online)
  const toast = useStore((s) => s.toast)
  const me = useStore((s) => s.me)
  const role = me?.role
  const needPin = useStore((s) => s.needPin)
  const service = useStore((s) => s.shared.service)
  const viewOnly = useStore((s) => s.shared.viewOnly)
  const reporter = useStore((s) => s.reporter)
  // 신고하러 들어온 사람이 좁은 화면에서 신고 칸을 찾지 않게 한다
  const narrow = () => matchMedia('(max-width: 1200px)').matches
  const tab = picked ?? (reporter && narrow() ? '대화' : '믹서')
  // 다른 역할로 다시 들어오면 못 쓰는 탭에 남아 있을 수 있다
  const shown = me && !tabsOf(me).includes(tab) ? '믹서' : tab
  if (needPin)
    return (
      <>
        <Stale />
        <Login />
        {toast && <div className="toast">{toast}</div>}
      </>
    )
  const mixing = shown === '믹서' || shown === '대화' || shown === '상세'
  return (
    <div className="app">
      {service && <div className="service-edge" />}
      <StatusBar tab={shown} setTab={setTab} />
      <Stale />
      <DemoBar />
      {viewOnly && (
        <div className="alerts" role="status">
          <span>보기만 하는 중 — 이 프로그램으로는 믹서가 바뀌지 않습니다</span>
        </div>
      )}
      <Ending />
      <SweepBar />
      <SupportBar />
      <Reports onAsk={() => setTab('대화')} />
      {/* 다 읽기 전에는 만질 수 없게 한다 */}
      <div className={`with-chat ${shown === '대화' ? 'talking' : ''}`}>
        <Rail
          mixing={shown === '믹서' || shown === '상세'}
          sending={shown === '믹서' && view.sending}
          onSending={() => {
            // 다른 탭에서 누르면 믹서로 가서 켠다
            setView({ ...view, sending: shown !== '믹서' || !view.sending })
            setTab('믹서')
          }}
        />
        <main inert={phase === 'syncing' && shown !== '설정'} className={phase}>
          {mixing &&
            (phase && phase !== 'offline' ? (
              shown === '상세' ? (
                <DetailPage view={view} setView={setView} />
              ) : (
                <Mixer view={view} setView={setView} onDetail={() => setTab('상세')} />
              )
            ) : role === 'admin' ? (
              <Connect />
            ) : (
              <p className="page">
                {online
                  ? '믹서와 연결되기를 기다리는 중입니다. 소리는 그대로 나옵니다. 급하면 믹서를 직접 만지고, 믹서의 전원과 랜선, 공유기를 확인해 주세요. 이어지면 저절로 돌아옵니다.'
                  : '방송실 PC에 소리지기가 켜져 있는지(꺼졌으면 다시 켜기), 이 기기의 Wi-Fi가 교회 것인지 확인해 주세요. 저절로 다시 이어집니다. 급하면 믹서를 직접 만지세요.'}
              </p>
            ))}
          {shown === '점검' && <LineCheck onCard={() => narrow() && setTab('대화')} />}
          {shown === '기록' && <History />}
          {shown === '채널 맵' && <StripMap />}
          {shown === '설정' && <Settings connect={<Connect />} />}
        </main>
        {reporter ? (
          <ReportForm />
        ) : (
          <Chat shown={shown === '대화'} onSettings={() => setTab('설정')} />
        )}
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
    </div>
  )
}

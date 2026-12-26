import { useState } from 'react'
import {
  PLACES,
  quickText,
  SYMPTOMS,
  type Place,
  type QuickPick,
  type Symptom,
} from '../../../packages/shared/mixer.ts'
import { api, toast, tryCall, useStore } from './store.ts'

const clock = (at: number) =>
  new Date(at).toLocaleTimeString('ko', { hour: '2-digit', minute: '2-digit' })

/** 글을 쓰지 않고 누르기만 해서 증상을 알린다 */
export function Quick({ onPick }: { onPick: (q: QuickPick) => void }) {
  const [place, setPlace] = useState<Place | ''>('')
  return (
    <div className="quick">
      <div className="banks">
        <span className="dim">어디서</span>
        {PLACES.map((p) => (
          <button key={p} aria-pressed={p === place} onClick={() => setPlace(p === place ? '' : p)}>
            {p}
          </button>
        ))}
      </div>
      <div className="symptoms">
        {(Object.keys(SYMPTOMS) as Symptom[]).map((symptom) => (
          <button
            key={symptom}
            onClick={() => {
              onPick({ symptom, place })
              setPlace('')
            }}
          >
            {SYMPTOMS[symptom]}
          </button>
        ))}
      </div>
    </div>
  )
}

/** 신고자의 화면 */
export function ReportForm() {
  const [text, setText] = useState('')
  const noted = useStore((s) => s.noted)
  const send = async (t: string, quick?: QuickPick) => {
    if ((await tryCall(api.report(t, quick).then(() => true))) !== true) return false
    toast('방송실에 알렸습니다.')
    return true
  }
  return (
    <aside className="chat" aria-label="신고">
      <header>
        <strong>방송실에 알리기</strong>
      </header>
      <div role="status">
        {noted && (
          <p className="check ok">{`방송실에서 확인했습니다(${clock(noted.at)}): ${noted.text}`}</p>
        )}
      </div>
      <p className="dim">어디서 어떤 소리가 불편한지 눌러 주세요.</p>
      <Quick onPick={(q) => void send(quickText(q), q)} />
      <form
        className="inline"
        onSubmit={async (e) => {
          e.preventDefault()
          if (await send(text)) setText('')
        }}
      >
        <label>
          직접 적기
          <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} />
        </label>
        <button className="primary" disabled={!text.trim()}>
          보내기
        </button>
      </form>
    </aside>
  )
}

/** 들어온 신고: 조작할 수 있는 화면에 뜬다 */
export function Reports({ onAsk }: { onAsk: () => void }) {
  const reports = useStore((s) => s.reports)
  const ai = useStore((s) => !!(s.shared.ai.fast || s.shared.ai.precise))
  const busy = useStore((s) => s.chat.busy)
  const support = useStore((s) => s.me?.support)
  // 여럿이 한꺼번에 눌러도 믹서를 밀어내지 않게, 같은 말끼리 묶어 한 묶음씩 보인다
  const r = reports[0]
  if (!r) return null
  const same = reports.filter((x) => x.text === r.text)
  const rest = reports.length - same.length
  const close = () => {
    for (const x of same) void tryCall(api.closeReport(x.id))
  }
  return (
    <div className="reports" role="alert">
      <span>
        신고 · {r.who}: <strong>{r.text}</strong>
        {same.length > 1 && ` (같은 신고 ${same.length}건)`} <small>{clock(r.at)}</small>
      </span>
      {r.quick && !support && (
        <button
          onClick={async () => {
            if (!(await tryCall(api.diagnose(r.quick!).then(() => true)))) return
            close()
            onAsk()
          }}
        >
          바로 진단
        </button>
      )}
      {ai && !support && (
        <button
          disabled={busy}
          onClick={async () => {
            if (!(await tryCall(api.ask(r.text, false).then(() => true)))) return
            close()
            onAsk()
          }}
        >
          AI에게 묻기
        </button>
      )}
      {!support && <button onClick={close}>확인</button>}
      {rest > 0 && <small>그 밖에 {rest}건</small>}
    </div>
  )
}

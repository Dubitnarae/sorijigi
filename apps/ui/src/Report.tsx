import { useState } from 'react'
import { api, toast, tryCall, useStore } from './store.ts'

const SYMPTOMS = [
  '잘 안 들려요',
  '너무 커요',
  '삐 소리가 나요(하울링)',
  '보컬이 묻혀요',
  '소리가 찌그러져요',
  '방송 소리가 이상해요',
]
const PLACES = ['앞', '중간', '뒤', '방송', '무대']

/** 글을 쓰지 않고 누르기만 해서 증상을 알린다 */
export function Quick({ onPick, disabled }: { onPick: (t: string) => void; disabled?: boolean }) {
  const [place, setPlace] = useState('')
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
        {SYMPTOMS.map((s) => (
          <button
            key={s}
            disabled={disabled}
            onClick={() => {
              onPick(place ? `${place}에서 들었을 때: ${s}` : s)
              setPlace('')
            }}
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  )
}

/** 신고자의 화면 */
export function ReportForm() {
  const [text, setText] = useState('')
  const send = async (t: string) => {
    if ((await tryCall(api.report(t).then(() => true))) !== true) return false
    toast('방송실에 알렸습니다.')
    return true
  }
  return (
    <aside className="chat" aria-label="신고">
      <header>
        <strong>방송실에 알리기</strong>
      </header>
      <p className="dim">어디서 어떤 소리가 불편한지 눌러 주세요.</p>
      <Quick onPick={(t) => void send(t)} />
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
  if (!reports.length) return null
  return (
    <ul className="reports" role="alert">
      {reports.map((r) => (
        <li key={r.id}>
          <span>
            신고 · {r.who}: <strong>{r.text}</strong>{' '}
            <small>
              {new Date(r.at).toLocaleTimeString('ko', { hour: '2-digit', minute: '2-digit' })}
            </small>
          </span>
          {ai && (
            <button
              disabled={busy}
              onClick={async () => {
                const sent = await tryCall(api.ask(r.text, false).then(() => true))
                if (!sent) return
                void tryCall(api.closeReport(r.id))
                onAsk()
              }}
            >
              AI에게 묻기
            </button>
          )}
          <button onClick={() => tryCall(api.closeReport(r.id))}>확인</button>
        </li>
      ))}
    </ul>
  )
}

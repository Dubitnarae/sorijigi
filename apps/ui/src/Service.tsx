import { useEffect, useState } from 'react'
import type { Handover, Slot } from '../../../packages/shared/mixer.ts'
import { api, ask, toast, tryCall, useDraft, useStore } from './store.ts'
import { Discard } from './Discard.tsx'

const DAYS = [...'일월화수목금토']

/** 왼쪽 줄 버튼. 켜기는 누구나, 끄기는 관리자만 */
export function ServiceButton() {
  const on = useStore((s) => s.shared.service)
  const role = useStore((s) => s.me?.role)
  if (!role || (role === 'reporter' && !on)) return null
  if (on && role !== 'admin') return <strong className="serving">예배 모드</strong>
  return (
    <button
      aria-pressed={on}
      title="바꿀 수 있는 폭을 줄이고 메인과 마이크 전원을 잠급니다"
      onClick={async () => {
        if (on && !(await ask('예배 모드를 끕니다. 메인과 마이크 전원의 잠금도 풀립니다.'))) return
        await tryCall(api.setService(!on))
      }}
    >
      예배 모드{on ? ' 켜짐' : ''}
    </button>
  )
}

/** 예배가 길어질 때. 시간표를 고칠 수 없는 봉사자도 늦출 수 있다 */
export function Ending() {
  const show = useStore((s) => s.shared.ending && s.online)
  const role = useStore((s) => s.me?.role)
  if (!show || !role || role === 'reporter') return null
  return (
    <div className="alerts" role="status">
      <span>곧 예배 모드가 저절로 꺼집니다. 예배가 길어지면 늦추세요</span>
      <button className="primary" onClick={() => tryCall(api.extendService())}>
        15분 더
      </button>
    </div>
  )
}

export function Schedule() {
  const saved = useStore((s) => s.shared.slots)
  const [draft, setDraft] = useDraft<Slot[]>('slots')
  const slots = draft ?? saved
  const edit = (n: number, patch: Partial<Slot>) =>
    setDraft(slots.map((s, i) => (i === n ? { ...s, ...patch } : s)))
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault()
        if ((await tryCall(api.saveSlots(slots).then(() => true))) !== true) return
        setDraft(null)
        toast('저장했습니다.')
      }}
    >
      <h3>예배 시간표</h3>
      <p className="dim">
        이 시간이 되면 예배 모드가 저절로 켜지고, 끝나면 꺼지면서 변경 요약을 남깁니다.
      </p>
      {slots.map((s, n) => (
        <div key={n} className="slot">
          <select
            value={s.day}
            aria-label="요일"
            onChange={(e) => edit(n, { day: Number(e.target.value) })}
          >
            {DAYS.map((d, i) => (
              <option key={d} value={i}>
                {d}요일
              </option>
            ))}
          </select>
          <input
            type="time"
            required
            value={s.start}
            aria-label="시작"
            onChange={(e) => edit(n, { start: e.target.value })}
          />
          <input
            type="time"
            required
            value={s.end}
            aria-label="끝"
            onChange={(e) => edit(n, { end: e.target.value })}
          />
          <input
            value={s.name}
            aria-label="예배 이름"
            placeholder="예: 주일 2부"
            onChange={(e) => edit(n, { name: e.target.value })}
          />
          <button type="button" onClick={() => setDraft(slots.filter((_, i) => i !== n))}>
            빼기
          </button>
        </div>
      ))}
      <div className="banks">
        <button
          type="button"
          onClick={() => setDraft([...slots, { day: 0, start: '11:00', end: '12:30', name: '' }])}
        >
          예배 추가
        </button>
        <button className="primary" disabled={!draft}>
          저장
        </button>
        {draft && <Discard onClick={() => setDraft(null)} />}
      </div>
    </form>
  )
}

export function HandoverCard() {
  const [note, setNote] = useState<Handover | null>(null)
  const [busy, setBusy] = useState(false)
  const service = useStore((s) => s.shared.service)
  const ai = useStore((s) => !!(s.shared.ai.fast || s.shared.ai.precise))
  // 예배 모드가 꺼지면 새 요약이 만들어진다
  useEffect(() => {
    void tryCall(api.handover()).then((h) => setNote(h ?? null))
  }, [service])
  const make = async (withAi: boolean) => {
    if (
      !withAi &&
      note &&
      !(await ask(
        '오늘 바꾼 것이 있으면 지난 요약을 지우고 새로 만듭니다. 바꾼 기록은 기록 탭에, 「다음 사람에게」 적은 글은 점검 탭에 그대로 있습니다.',
      ))
    )
      return
    setBusy(true)
    const h = await tryCall(api.makeHandover(withAi))
    if (h) setNote(h)
    setBusy(false)
  }
  return (
    <section className="card">
      <h3>다음 봉사자에게(변경 요약)</h3>
      {note?.ai && <p className="handover">{note.ai}</p>}
      <p className={note?.ai ? 'handover dim' : 'handover'}>
        {note?.text ?? '아직 요약이 없습니다. 예배 모드를 끄면 저절로 만들어집니다.'}
      </p>
      <div className="banks">
        <button disabled={busy} onClick={() => make(false)}>
          오늘 변경 모으기
        </button>
        {ai && note && (
          <button disabled={busy} onClick={() => make(true)}>
            {busy ? '정리하는 중…' : 'AI로 한 단락 정리'}
          </button>
        )}
      </div>
    </section>
  )
}

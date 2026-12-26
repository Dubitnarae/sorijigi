import {
  CHURCH_SYMPTOMS_MAX,
  GEAR_MAX,
  SAY_MAX,
  TODO_MAX,
  type Church,
} from '../../../packages/shared/mixer.ts'
import { Discard } from './Discard.tsx'
import { api, toast, useDraft, useStore } from './store.ts'

/** AI 가 우리 교회 장비에 맞게 답하도록 관리자가 적어 두는 것 */
export function ChurchForm() {
  const saved = useStore((s) => s.shared.church)
  const [draft, setDraft] = useDraft<Church>('church')
  const { gear, symptoms } = draft ?? saved
  const set = (patch: Partial<Church>) => setDraft({ gear, symptoms, ...patch })
  const edit = (n: number, patch: Partial<Church['symptoms'][number]>) =>
    set({ symptoms: symptoms.map((s, i) => (i === n ? { ...s, ...patch } : s)) })
  return (
    <section className="card ai-setup">
      <h3>우리 교회 장비와 증상</h3>
      <p className="dim">
        AI가 답할 때마다 읽습니다. <b>무료 AI에도 보내니 사람 이름과 연락처는 적지 마세요.</b> 채널
        맵과 똑같이 적은 채널 이름은 무료 AI에 “채널 5”처럼 번호로 바꿔 보냅니다. 채널이 꽂힌 구멍
        번호와 마이크 전원은 믹서에서 저절로 읽으니 적지 않아도 됩니다.
      </p>
      <label className="church-note">
        장비
        <textarea
          rows={8}
          maxLength={GEAR_MAX}
          value={gear}
          placeholder={
            '한 줄에 하나씩: 모델, 전원이 있는 곳, 표시등의 뜻\n예: 메인 스피커 — 전원이 없는 스피커. 장비장 맨 아래 앰프에서 소리를 보냄'
          }
          onChange={(e) => set({ gear: e.target.value })}
        />
      </label>
      <h4>증상 사전</h4>
      <p className="dim">우리 교회에서 자주 있는 증상과, 그때 AI가 안내할 일을 적습니다.</p>
      {symptoms.map((s, n) => (
        <fieldset key={n} className="church-note">
          <legend>증상 {n + 1}</legend>
          <input
            value={s.say}
            maxLength={SAY_MAX}
            aria-label={`증상 ${n + 1}`}
            placeholder="이런 말이 나오면. 예: 자모실에 소리가 안 나와요"
            onChange={(e) => edit(n, { say: e.target.value })}
          />
          <textarea
            rows={2}
            value={s.todo}
            maxLength={TODO_MAX}
            aria-label={`증상 ${n + 1}에 할 일`}
            placeholder="이렇게. 예: 자모실 스피커 전원부터 확인"
            onChange={(e) => edit(n, { todo: e.target.value })}
          />
          <div className="banks">
            <button
              type="button"
              aria-label={`증상 ${n + 1} 지우기`}
              onClick={() => set({ symptoms: symptoms.filter((_, i) => i !== n) })}
            >
              지우기
            </button>
          </div>
        </fieldset>
      ))}
      <div className="banks">
        <button
          type="button"
          disabled={symptoms.length >= CHURCH_SYMPTOMS_MAX}
          onClick={() => set({ symptoms: [...symptoms, { say: '', todo: '' }] })}
        >
          증상 추가
        </button>
        <button
          className="primary"
          disabled={!draft}
          onClick={() =>
            api.saveChurch({ gear, symptoms }).then(
              () => {
                setDraft(null)
                toast('저장했습니다.')
              },
              (e: Error) => toast(e.message),
            )
          }
        >
          저장
        </button>
        {draft && <Discard onClick={() => setDraft(null)} />}
      </div>
    </section>
  )
}

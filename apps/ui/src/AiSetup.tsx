import { useState } from 'react'
import {
  BACKUPS_MAX,
  PROVIDERS,
  type AiSettings,
  type AiSlot,
  type Provider,
} from '../../../packages/shared/mixer.ts'
import { api, toast, tryCall, useDraft, useStore } from './store.ts'
import { Discard } from './Discard.tsx'

const ALL = Object.keys(PROVIDERS) as Provider[]
const KEY_PAGE: Record<Provider, string> = {
  claude: 'https://platform.claude.com/settings/keys',
  gemini: 'https://aistudio.google.com/apikey',
  openai: 'https://platform.openai.com/api-keys',
}
/** 2026-11 기준 100만 토큰마다 USD. 여기 없는 모델은 비싸게 잡아 두고 사람이 고친다 */
const PRICES: Record<string, [number, number]> = {
  'claude-fable-5-2': [8, 40],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
}
const UNKNOWN: [number, number] = [15, 75]
/** 무료로 쓸 수 있는 모델. gemini-3.8-flash 는 연결 시험이 25초까지 걸려 뺐다(2026-12-20) */
const FREE: AiSlot = { provider: 'gemini', model: 'gemini-3.5-flash-lite', price: [0, 0] }

function Key({ provider }: { provider: Provider }) {
  const saved = useStore((s) => s.shared.aiKeys.includes(provider))
  const [key, setKey] = useState('')
  const save = async (value: string) => {
    await api.saveAiKey(provider, value).then(
      () => {
        setKey('')
        toast(value ? '키를 저장했습니다.' : '키를 지웠습니다.')
      },
      (e: Error) => toast(e.message),
    )
  }
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault()
        void save(key)
      }}
    >
      <label>
        <span>
          {PROVIDERS[provider]} {saved ? '· 저장됨' : ''}{' '}
          <a href={KEY_PAGE[provider]} target="_blank" rel="noreferrer">
            키 만들기
          </a>
        </span>
        <input
          type="password"
          autoComplete="off"
          value={key}
          placeholder={saved ? '바꾸려면 새 키를 붙여 넣으세요' : 'API 키 붙여 넣기'}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <button disabled={!key.trim()}>저장</button>
      {saved && (
        <button type="button" onClick={() => save('')}>
          지우기
        </button>
      )}
    </form>
  )
}

function Slot(p: { name: string; slot: AiSlot | null; onChange: (s: AiSlot | null) => void }) {
  const keys = useStore((s) => s.shared.aiKeys)
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const { slot, onChange } = p
  const run = async (job: () => Promise<void>) => {
    setBusy(true)
    await job()
    setBusy(false)
  }
  const load = (provider: Provider) =>
    run(async () => setModels((await tryCall(api.aiModels(provider))) ?? []))
  return (
    <fieldset>
      <legend>{p.name}</legend>
      <div className="banks">
        <select
          value={slot?.provider ?? ''}
          aria-label={`${p.name} 회사`}
          onChange={(e) => {
            const provider = e.target.value as Provider | ''
            setModels([])
            onChange(provider ? { provider, model: '', price: UNKNOWN } : null)
            if (provider) void load(provider)
          }}
        >
          <option value="">쓰지 않음</option>
          {ALL.map((k) => (
            <option key={k} value={k} disabled={!keys.includes(k) && slot?.provider !== k}>
              {PROVIDERS[k]}
              {!keys.includes(k) && ' (키 없음)'}
            </option>
          ))}
        </select>
        {slot && (
          <>
            <select
              value=""
              disabled={busy || !models.length}
              aria-label={`${p.name} 모델 목록`}
              onChange={(e) =>
                onChange({
                  ...slot,
                  model: e.target.value,
                  price: PRICES[e.target.value] ?? UNKNOWN,
                })
              }
            >
              <option value="">{models.length ? '목록에서 고르기' : '목록 없음'}</option>
              {models.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
            <button type="button" disabled={busy} onClick={() => load(slot.provider)}>
              모델 목록 받기
            </button>
          </>
        )}
      </div>
      {slot && (
        <div className="banks">
          <label>
            모델{' '}
            <input
              value={slot.model}
              placeholder="모델 이름"
              onChange={(e) => onChange({ ...slot, model: e.target.value })}
            />
          </label>
          {(['보낸 글', '받은 글'] as const).map((what, i) => (
            <label key={what}>
              {what} 요금{' '}
              <input
                type="number"
                min={0}
                step="any"
                value={Number.isNaN(slot.price[i]) ? '' : slot.price[i]}
                onChange={(e) => {
                  const price: [number, number] = [...slot.price]
                  price[i] = e.target.valueAsNumber
                  onChange({ ...slot, price })
                }}
              />
            </label>
          ))}
          <button
            type="button"
            disabled={busy || !slot.model.trim()}
            onClick={() =>
              run(async () => {
                const seconds = await tryCall(api.testAi(slot))
                if (seconds !== undefined) toast(`연결됐습니다(${seconds}초).`)
              })
            }
          >
            {busy ? '확인하는 중…' : '연결 시험'}
          </button>
        </div>
      )}
    </fieldset>
  )
}

export function AiSetup() {
  const saved = useStore((s) => s.shared.ai)
  const gemini = useStore((s) => s.shared.aiKeys.includes('gemini'))
  const [draft, setDraft] = useDraft<AiSettings>('ai')
  const ai = draft ?? saved
  const set = (patch: Partial<AiSettings>) => setDraft({ ...ai, ...patch })
  return (
    <section className="card ai-setup">
      <h3>AI 도우미</h3>
      <p className="dim">
        키는 이 컴퓨터에만 잠가서 저장하고 다시 보여 주지 않습니다. AI 회사에는 질문과 채널
        이름·설정값·레벨 숫자만 보내고 소리는 보내지 않습니다.
      </p>
      {ALL.map((p) => (
        <Key key={p} provider={p} />
      ))}
      <p className="dim">
        <b>무료로 쓰기</b>: 결제를 연결하지 않은 구글 계정의 Gemini 키를 저장하고 아래 버튼을
        누르세요. 무료 사용에서는 보낸 내용을 구글이 제품 개선에 쓰고 사람이 볼 수 있어, 채널 이름과
        메모는 저절로 빼고 보냅니다(아래 「우리 교회 장비와 증상」은 보냅니다). 질문에 채널 맵의
        이름을 똑같이 적으면 “채널 5”처럼 번호로 바꿔 보냅니다. 다르게 적었거나 같은 이름이 둘이면
        바뀌지 않고 그대로 나가니 번호로 적어 주세요. 결제를 연결한 계정이면 실제 요금이 나가고
        여기에는 0으로 보입니다.
      </p>
      <p>
        <button type="button" disabled={!gemini} onClick={() => set({ fast: FREE })}>
          {gemini ? '무료 Gemini로 채우기' : '무료로 쓰려면 Gemini 키를 먼저 저장하세요'}
        </button>
      </p>
      <Slot name="빠른 모델(평소·예배)" slot={ai.fast} onChange={(fast) => set({ fast })} />
      <Slot
        name="꼼꼼한 모델(리허설·점검)"
        slot={ai.precise}
        onChange={(precise) => set({ precise })}
      />
      <p className="dim">
        예비 모델을 정해 두면 위 모델이 한도나 장애로 답하지 못할 때 저절로 차례대로 물어봅니다.
      </p>
      {[...ai.backups, null].slice(0, BACKUPS_MAX).map((slot, n) => (
        <Slot
          key={n}
          name={`예비 모델 ${n + 1}`}
          slot={slot}
          onChange={(next) => {
            const backups = [...ai.backups]
            backups.splice(n, 1, ...(next ? [next] : []))
            set({ backups })
          }}
        />
      ))}
      <p className="dim">
        요금은 100만 토큰마다 달러이고, 둘 다 0이면 무료로 봅니다. 모르는 모델은 비싸게 잡아 두니
        회사 요금표를 보고 고쳐 주세요. 화면의 사용액은 이 값으로 어림한 것입니다.
      </p>
      <p>
        <label>
          한 달 한도(달러){' '}
          <input
            type="number"
            min={0}
            step="any"
            value={Number.isNaN(ai.monthlyLimit) ? '' : ai.monthlyLimit}
            onChange={(e) => set({ monthlyLimit: e.target.valueAsNumber })}
          />
        </label>
      </p>
      <p>
        <label>
          <input
            type="checkbox"
            checked={ai.hideNames}
            onChange={(e) => set({ hideNames: e.target.checked })}
          />{' '}
          채널 이름·메모·바꾼 사람은 AI 회사에 보내지 않기(질문에 적은 이름은 채널 맵과 똑같을 때만
          번호로 바뀝니다)
        </label>
      </p>
      <label className="church-note">
        우리 교회 메모
        <textarea
          rows={4}
          maxLength={1000}
          value={ai.note}
          placeholder="예: 예배당이 많이 울림. 설교자는 목소리가 작음. 2부 예배는 밴드, 1부는 피아노만."
          onChange={(e) => set({ note: e.target.value })}
        />
        <small className="dim">
          AI가 답할 때마다 함께 읽습니다. 위의 “보내지 않기”를 켜면 이 메모도 보내지 않습니다.
        </small>
      </label>
      <div className="banks">
        <button
          className="primary"
          disabled={!draft}
          onClick={() =>
            api.saveAi(ai).then(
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

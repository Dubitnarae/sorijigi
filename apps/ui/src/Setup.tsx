import { useState } from 'react'
import {
  BUS_KINDS,
  KINDS,
  two,
  type Limits,
  type StripInfo,
} from '../../../packages/shared/mixer.ts'
import { api, ask, toast, tryCall, useStore } from './store.ts'

/** 믹서에 적힌 이름으로 종류를 짐작한다. 맞지 않으면 사람이 고친다 */
const GUESS: [RegExp, string][] = [
  [/설교|목사|pastor|sermon/i, '설교'],
  [/사회|대표기도|mc\b/i, '사회'],
  [/코러스|bgv|choir|성가/i, '코러스'],
  [/보컬|인도|싱어|vo[cx]|leader|singer/i, '보컬'],
  [/킥|kick|^bd/i, '킥'],
  [/스네어|snare|^sn\b/i, '스네어'],
  [/탐|\btom/i, '탐'],
  [/오버|심벌|하이햇|over|^oh|hat|\bhh/i, '심벌'],
  [/베이스|bass/i, '베이스'],
  [/일렉|elec|e\.?g(tr)?\b/i, '일렉 기타'],
  [/어쿠|통기타|aco|a\.?g(tr)?\b/i, '어쿠스틱 기타'],
  [/건반|피아노|신디|key|piano|syn/i, '건반'],
  [/pc|노트북|music|play|bgm/i, '재생 음원'],
]
const guess = (name: string) => GUESS.find(([re]) => re.test(name))?.[1] ?? ''

function StripRow({ id }: { id: string }) {
  const saved = useStore((s) => s.shared.strips.find((x) => x.id === id))
  const mixerName = useStore((s) => String(s.values[`/${id}/config/name`] ?? ''))
  const isCh = id.startsWith('ch')
  const info: StripInfo = saved ?? {
    id,
    name: '',
    kind: isCh ? guess(mixerName) : '',
    grp: '',
    place: '',
    protected: false,
    memo: '',
  }
  const save = (patch: Partial<StripInfo>) => void tryCall(api.saveStrip({ ...info, ...patch }))
  // 다 쓰고 칸을 벗어날 때 저장한다
  const text = (key: 'name' | 'grp' | 'place' | 'memo', what: string, hint = '') => (
    <td>
      <input
        key={info[key]}
        defaultValue={info[key]}
        placeholder={hint}
        aria-label={`${id} ${what}`}
        onBlur={(e) => e.target.value !== info[key] && save({ [key]: e.target.value })}
      />
    </td>
  )
  return (
    <tr>
      <th>{Number(id.split('/')[1])}</th>
      {text('name', '이름', mixerName)}
      <td>
        <select
          value={info.kind}
          aria-label={`${id} 종류`}
          className={!saved && info.kind ? 'dim' : ''}
          onChange={(e) => save({ kind: e.target.value })}
        >
          <option value="">–</option>
          {(isCh ? KINDS : BUS_KINDS).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </td>
      {text('grp', '그룹', isCh ? '예: 드럼' : '')}
      {text('place', isCh ? '무대 위치' : '누가 듣는지', isCh ? '예: 왼쪽 앞' : '예: 인도자')}
      <td>
        <input
          type="checkbox"
          checked={info.protected}
          aria-label={`${id} 보호`}
          onChange={(e) => save({ protected: e.target.checked })}
        />
      </td>
      {text('memo', '메모')}
    </tr>
  )
}

export function StripMap() {
  const [kind, setKind] = useState<'ch' | 'bus' | 'mtx'>('ch')
  const count = { ch: 32, bus: 16, mtx: 6 }[kind]
  return (
    <div className="page">
      <h2>채널 맵</h2>
      <p className="dim">
        이름을 비워 두면 믹서에 적힌 이름을 씁니다. 흐린 종류는 이름으로 짐작한 것이니 맞는지 보고
        골라 주세요. 보호한 채널은 관리자만 바꿀 수 있고 AI도 건드리지 않습니다.
      </p>
      <div className="banks">
        {(['ch', 'bus', 'mtx'] as const).map((k) => (
          <button key={k} aria-pressed={k === kind} onClick={() => setKind(k)}>
            {{ ch: '채널', bus: '버스', mtx: '매트릭스' }[k]}
          </button>
        ))}
      </div>
      <table className="map">
        <thead>
          <tr>
            <th />
            <th>이름</th>
            <th>{kind === 'ch' ? '종류' : '쓰임새'}</th>
            <th>그룹</th>
            <th>{kind === 'ch' ? '무대 위치' : '누가 듣는지'}</th>
            <th>보호</th>
            <th>메모</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: count }, (_, i) => `${kind}/${two(i + 1)}`).map((id) => (
            <StripRow key={id} id={id} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

const LIMIT_NAMES: Record<keyof Limits, string> = {
  fader: '채널 페이더',
  gain: '입력 게인·트림',
  eqGain: 'EQ 세기',
  send: '모니터 센드',
  group: '버스·DCA·메인 페이더',
  total: '같은 항목 30초 누적',
}

function LimitsForm() {
  const saved = useStore((s) => s.shared.limits)
  const [draft, setDraft] = useState<Limits | null>(null)
  const limits = draft ?? saved
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault()
        await api.saveLimits(limits).then(
          () => {
            setDraft(null)
            toast('저장했습니다.')
          },
          (err: Error) => toast(err.message),
        )
      }}
    >
      <h3>한 번에 바꿀 수 있는 폭(dB)</h3>
      <table>
        <thead>
          <tr>
            <th />
            <th>평상시</th>
            <th>예배 모드</th>
          </tr>
        </thead>
        <tbody>
          {(Object.keys(LIMIT_NAMES) as (keyof Limits)[]).map((k) => (
            <tr key={k}>
              <th>{LIMIT_NAMES[k]}</th>
              {[0, 1].map((m) => (
                <td key={m}>
                  <input
                    type="number"
                    min={0.5}
                    max={20}
                    step={0.5}
                    value={limits[k][m]}
                    aria-label={`${LIMIT_NAMES[k]} ${m ? '예배 모드' : '평상시'}`}
                    onChange={(e) => {
                      const next = structuredClone(limits)
                      next[k][m] = e.target.valueAsNumber
                      setDraft(next)
                    }}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <button className="primary" disabled={!draft}>
        저장
      </button>
    </form>
  )
}

function Backup() {
  return (
    <section className="card">
      <h3>설정 백업</h3>
      <p className="dim">채널 맵과 한도를 파일 하나로 저장하고 다시 불러옵니다.</p>
      <button
        onClick={async () => {
          const json = await tryCall(api.exportAll())
          if (!json) return
          const a = document.createElement('a')
          a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
          a.download = `소리지기_설정_${new Date().toLocaleDateString('sv')}.json`
          a.click()
          URL.revokeObjectURL(a.href)
        }}
      >
        내보내기
      </button>
      <label className="file">
        가져오기
        <input
          type="file"
          accept=".json"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (!file || !(await ask('지금 채널 맵과 한도를 파일 내용으로 바꿉니다.'))) return
            await api.importAll(await file.text()).then(
              () => toast('가져왔습니다.'),
              (err: Error) => toast(err.message),
            )
          }}
        />
      </label>
    </section>
  )
}

export function Settings({ connect }: { connect: React.ReactNode }) {
  return (
    <div className="page two">
      <LimitsForm />
      <div>
        <Backup />
        {connect}
      </div>
    </div>
  )
}

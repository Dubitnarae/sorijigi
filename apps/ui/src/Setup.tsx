import { useState } from 'react'
import {
  BUS_KINDS,
  CONTACT_MAX,
  guessKind,
  KINDS,
  RECORDING,
  two,
  type Limits,
  type StripInfo,
} from '../../../packages/shared/mixer.ts'
import { About } from './About.tsx'
import { AiSetup } from './AiSetup.tsx'
import { ChurchForm } from './Church.tsx'
import { Remote } from './Remote.tsx'
import { Schedule } from './Service.tsx'
import { Support } from './Support.tsx'
import { api, ask, download, toast, tryCall, useDraft, useStore } from './store.ts'
import { Discard } from './Discard.tsx'

function StripRow({ id }: { id: string }) {
  const saved = useStore((s) => s.shared.strips.find((x) => x.id === id))
  const mixerName = useStore((s) => String(s.values[`/${id}/config/name`] ?? ''))
  const isCh = id.startsWith('ch')
  const info: StripInfo = saved ?? {
    id,
    name: '',
    kind: isCh ? guessKind(mixerName) : '',
    grp: '',
    place: '',
    protected: false,
    memo: '',
  }
  const [unsaved, setUnsaved] = useState<string[]>([])
  const save = async (patch: Partial<StripInfo>) => {
    const done = await tryCall(api.saveStrip({ ...info, ...patch }).then(() => true))
    const [key] = Object.keys(patch)
    setUnsaved((list) => [...list.filter((k) => k !== key), ...(done ? [] : [key])])
  }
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
      {unsaved.includes(key) && <small className="warn">저장 안 됨</small>}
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
        골라 주세요. 보호한 채널은 관리자만 바꿀 수 있고 AI도 건드리지 않습니다. 묶인 DCA와 뮤트
        그룹은 사람이 누르면 함께 바뀝니다.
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
  const [draft, setDraft] = useDraft<Limits>('limits')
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
      <div className="banks">
        <button className="primary" disabled={!draft}>
          저장
        </button>
        {draft && <Discard onClick={() => setDraft(null)} />}
      </div>
    </form>
  )
}

function Contact() {
  const saved = useStore((s) => s.shared.contact)
  const [draft, setDraft] = useDraft<{ text: string }>('contact')
  return (
    <form
      className="card"
      onSubmit={async (e) => {
        e.preventDefault()
        if ((await tryCall(api.saveContact(draft!.text).then(() => true))) !== true) return
        setDraft(null)
        toast('저장했습니다.')
      }}
    >
      <h3>관리자 연락처</h3>
      <p className="dim">
        문제 해결 안내로 안 될 때 봉사자가 연락할 곳입니다. 안내의 끝에 관리자와 봉사자에게만
        보입니다. 신고자, 원격 지원, AI에는 보내지 않고 설정 백업에도 넣지 않습니다.
      </p>
      <p>
        <label>
          이름과 번호{' '}
          <input
            value={draft?.text ?? saved}
            maxLength={CONTACT_MAX}
            placeholder="예: 김집사 010-0000-0000"
            onChange={(e) => setDraft({ text: e.target.value })}
          />
        </label>
      </p>
      <div className="banks">
        <button className="primary" disabled={!draft}>
          저장
        </button>
        {draft && <Discard onClick={() => setDraft(null)} />}
      </div>
    </form>
  )
}

/** 파일로 바꾸면 무엇이 몇 개가 되는지. 파일에 없는 것은 그대로 둔다 */
function inFile(json: string) {
  try {
    const { strips, slots, presets, church } = JSON.parse(json)
    const count = (what: string, list: unknown) =>
      `${what} ${Array.isArray(list) ? `${list.length}개로 바뀜` : '그대로'}`
    return `\n${[count('채널 맵', strips), count('시간표', slots), count('프리셋', presets), `장비와 증상 사전 ${church ? '바뀜' : '그대로'}`].join(' · ')}`
  } catch {
    return '' // 깨진 파일은 서버가 이유를 알려 준다
  }
}

function Backup() {
  const local = useStore((s) => s.me?.local)
  const demo = useStore((s) => !!s.shared.demo)
  return (
    <section className="card">
      <h3>설정 백업</h3>
      <p className="dim">
        채널 맵, 한도, 예배 시간표, 프리셋, 우리 교회 장비와 증상을 파일 하나로 저장하고 다시
        불러옵니다. 불러오기는 방송실 PC에서만 됩니다.
      </p>
      <button
        onClick={async () => {
          if (demo && !(await ask('데모 자료입니다. 실제 채널 맵·시간표·프리셋이 아닙니다.')))
            return
          const json = await tryCall(api.exportAll())
          if (json) download(demo ? '소리지기_데모_설정' : '소리지기_설정', json)
        }}
      >
        내보내기
      </button>
      {local && (
        <label className="file">
          가져오기
          <input
            type="file"
            accept=".json"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              e.target.value = ''
              if (!file) return
              const json = await file.text()
              if (!(await ask(`지금 설정을 파일에 든 내용으로 바꿉니다.${inFile(json)}`))) return
              await api.importAll(json).then(
                () => toast('가져왔습니다.'),
                (err: Error) => toast(err.message),
              )
            }}
          />
        </label>
      )}
    </section>
  )
}

/** 교회 PC 의 기록을 개발하는 컴퓨터로 옮길 때 */
function LogExport() {
  if (!useStore((s) => s.me?.local)) return null
  return (
    <section className="card">
      <h3>문제 기록</h3>
      <p className="dim">
        오류, 믹서 끊김, AI 질문과 답, 바꾼 내용을 이 컴퓨터에 90일 동안 적어 둡니다. 저절로 밖으로
        보내지는 않습니다. 고칠 것이 있으면 파일로 저장해 개발자에게 주세요. 채널 이름과 대화가 들어
        있으니 공개된 곳에는 올리지 마세요. API 키와 PIN은 들어가지 않습니다. 지금 믹서 값과 레벨도
        담기니, 원격 지원이 안 열리면 문제가 있는 동안 저장해 주세요.
      </p>
      <button
        onClick={async () => {
          const json = await tryCall(api.exportLog())
          if (json) download('소리지기_기록', json)
        }}
      >
        파일로 저장
      </button>
    </section>
  )
}

/** 예배 때의 상태를 나중에 되살리려고 늘 적는 상세 기록 */
function Recording() {
  const now = useStore((s) => s.shared.record)
  const admin = useStore((s) => s.me?.role === 'admin')
  const on = now !== 'off'
  return (
    <section className="card">
      <h3>로그 수집</h3>
      <p className="dim">
        켜져 있는 동안 믹서 값, 소리 크기, 누른 버튼, AI 대화를 모두 이 컴퓨터에 적어 둡니다. 나중에
        그때의 상태를 되살려 문제를 찾는 데 씁니다. 90일이 지나거나 2GB를 넘으면 오래된 날부터
        지웁니다. 소리는 녹음하지 않고, API 키와 PIN은 적지 않습니다. 같은 컴퓨터의 이음길과 빛길도
        함께 켜지고 꺼집니다.
      </p>
      <p className={now === 'fail' ? 'warn' : ''}>
        지금: {RECORDING[now]}
        {now === 'fail' && '. 디스크에 빈 자리가 있는지 확인해 주세요.'}
      </p>
      {admin && (
        <button
          aria-pressed={on}
          onClick={async () => {
            if ((await tryCall(api.setRecording(!on).then(() => true))) === true)
              toast('몇 초 뒤에 바뀝니다.')
          }}
        >
          {on ? '로그 수집 끄기' : '로그 수집 켜기'}
        </button>
      )}
    </section>
  )
}

/** 처음 도입할 때나 구경시킬 때: 값과 레벨은 보이지만 아무도 믹서를 바꾸지 못한다 */
function ViewOnly() {
  const on = useStore((s) => s.shared.viewOnly)
  return (
    <section className="card">
      <h3>보기만</h3>
      <p className="dim">
        켜면 이 프로그램과 원격 기기에서 믹서를 바꿀 수 없습니다(급한 뮤트도 안 됨). 처음 믹서에
        붙여 볼 때 쓰세요. 믹서 본체와 X32-Edit는 그대로 됩니다.
      </p>
      <button aria-pressed={on} onClick={() => tryCall(api.setViewOnly(!on))}>
        {on ? '보기만 켜짐 — 누르면 풀기' : '보기만 켜기'}
      </button>
    </section>
  )
}

export function Settings({ connect }: { connect: React.ReactNode }) {
  return (
    <div className="page two">
      <div>
        <AiSetup />
        <ChurchForm />
        <LimitsForm />
      </div>
      <div>
        <Support />
        <About />
        <ViewOnly />
        <Schedule />
        <Contact />
        <Remote />
        <Backup />
        <LogExport />
        <Recording />
        {connect}
      </div>
    </div>
  )
}

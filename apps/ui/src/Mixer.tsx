import { useState } from 'react'
import { hzText } from '../../../packages/shared/labels.ts'
import { guessKind, headamp, headampOf, mutedBy, two } from '../../../packages/shared/mixer.ts'
import { Meter, Slider, Toggle, ValueText } from './controls.tsx'
import { responseDb, type Band } from './eq.ts'
import { change, useStore, useValue } from './store.ts'

const ids = (kind: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    kind === 'dca' ? `dca/${from + i}` : `${kind}/${two(from + i)}`,
  )
const BANKS: Record<string, string[]> = {
  '채널 1–16': ids('ch', 1, 16),
  '채널 17–32': ids('ch', 17, 32),
  '버스(모니터·효과)': ids('bus', 1, 16),
  매트릭스: ids('mtx', 1, 6),
  'DCA(묶음)': ids('dca', 1, 8),
}

/** 작은 화면에서는 채널 32개 대신 쓰임새로 묶어 본다. 종류는 채널 맵에서, 없으면 이름으로 짐작 */
const GROUPS: Record<string, (kind: string) => boolean> = {
  설교: (k) => k === '설교' || k === '사회',
  보컬: (k) => k === '보컬' || k === '코러스',
  악기: (k) => !!k && !['설교', '사회', '보컬', '코러스', '방송 송출'].includes(k),
  방송: (k) => k === '방송 송출',
}
const useGroups = () => {
  const found = useStore((s) =>
    [...ids('ch', 1, 32), ...ids('bus', 1, 16), ...ids('mtx', 1, 6)]
      .flatMap((id) => {
        const saved = s.shared.strips.find((x) => x.id === id)?.kind
        const isCh = id.startsWith('ch')
        const kind = saved || (isCh ? guessKind(String(s.values[`/${id}/config/name`] ?? '')) : '')
        const group = Object.keys(GROUPS).find((g) => GROUPS[g](kind))
        return group && (isCh || group === '방송') ? [`${group}:${id}`] : []
      })
      .join(),
  )
  const out: Record<string, string[]> = {}
  for (const g of Object.keys(GROUPS)) {
    const list = found
      .split(',')
      .flatMap((x) => (x.startsWith(`${g}:`) ? [x.slice(g.length + 1)] : []))
    if (list.length) out[g] = list
  }
  return out
}
const isSmall = () => matchMedia('(max-width: 1000px)').matches

/** 채널 맵에 적은 이름이 있으면 그것을, 없으면 믹서 이름을 쓴다 */
export const useName = (id: string) =>
  useStore(
    (s) =>
      s.shared.strips.find((x) => x.id === id)?.name ||
      (s.values[`/${id}/config/name`] as string) ||
      '',
  )

function Strip({ id, picked, onPick }: { id: string; picked: boolean; onPick: () => void }) {
  const name = useName(id)
  const color = useValue(`/${id}/config/color`)
  const guarded = useStore((s) => s.shared.strips.some((x) => x.id === id && x.protected))
  const why = useStore((s) =>
    id.startsWith('ch') ? mutedBy(s.values, Number(id.slice(3))).join(', ') : '',
  )
  const mix = id.startsWith('dca') ? `/${id}` : `/${id}/mix`
  const kind = id.split('/')[0]
  const isMain = kind === 'main'
  return (
    <section className={`strip ${picked ? 'picked' : ''}`}>
      <button className={`scribble c-${color}`} onClick={onPick} aria-pressed={picked} title={name}>
        <small>{isMain ? '메인' : Number(id.split('/')[1])}</small>
        <span>{name || (isMain ? 'LR' : '–')}</span>
      </button>
      <Toggle address={`${mix}/on`} on="소리 남" off="뮤트" bad={false} />
      <div className="fader">
        <Slider address={`${mix}/fader`} scale="fader" vertical />
        {isMain ? (
          <>
            <Meter group="main" index={0} />
            <Meter group="main" index={1} />
          </>
        ) : (
          kind !== 'dca' && (
            <Meter group={kind as 'ch' | 'bus' | 'mtx'} index={Number(id.split('/')[1]) - 1} />
          )
        )}
      </div>
      <ValueText address={`${mix}/fader`} />
      <small className="note" title={why}>
        {guarded && '🔒'}
        {why && why !== '채널 뮤트' && '묶음에서 꺼짐'}
      </small>
    </section>
  )
}

function EqGraph({ id, bands }: { id: string; bands: number }) {
  const on = useValue(`/${id}/eq/on`)
  // 값이 바뀔 때만 다시 그리도록 곡선을 글자 하나로 만들어 비교한다
  const path = useStore((s) => {
    const list = Array.from({ length: bands }, (_, i): Band => {
      const at = `/${id}/eq/${i + 1}`
      const n = (k: string) => s.values[`${at}/${k}`] as number
      return { type: String(s.values[`${at}/type`]), f: n('f'), g: n('g'), q: n('q') }
    })
    if (list.some((b) => b.f === undefined)) return ''
    return Array.from({ length: 101 }, (_, i) => {
      const f = 20 * 1000 ** (i / 100)
      const db = list.reduce((sum, b) => sum + responseDb(b, f), 0)
      return `${i ? 'L' : 'M'}${i * 4} ${(80 - Math.max(-20, Math.min(20, db)) * 4).toFixed(1)}`
    }).join('')
  })
  return (
    <svg
      className={`eq ${on ? '' : 'off'}`}
      viewBox="0 0 400 160"
      role="img"
      aria-label="EQ 곡선: 왼쪽이 저음, 오른쪽이 고음"
    >
      {[100, 1000, 10000].map((f) => {
        const at = (Math.log10(f / 20) / 3) * 400
        return (
          <g key={f}>
            <line x1={at} x2={at} y1={0} y2={160} />
            <text x={at + 3} y={156}>
              {hzText(f)}
            </text>
          </g>
        )
      })}
      <line x1={0} x2={400} y1={80} y2={80} />
      <path d={path} />
    </svg>
  )
}

const EQ_TYPES = {
  LCut: '저음 자르기',
  LShv: '저음 전체',
  PEQ: '봉우리',
  VEQ: '부드러운 봉우리',
  HShv: '고음 전체',
  HCut: '고음 자르기',
}

function EqBand({ at, n }: { at: string; n: number }) {
  const type = useValue(`${at}/type`) as string | undefined
  return (
    <tr>
      <th>{n}</th>
      <td>
        <select
          value={type ?? ''}
          aria-label={`EQ ${n}번 모양`}
          onChange={(e) => change([{ address: `${at}/type`, value: e.target.value }])}
        >
          {type && !(type in EQ_TYPES) && <option>{type}</option>}
          {Object.entries(EQ_TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </td>
      {(['f', 'g', 'q'] as const).map((k) => (
        <td key={k}>
          <Slider address={`${at}/${k}`} scale={k} />
          <ValueText address={`${at}/${k}`} />
        </td>
      ))}
    </tr>
  )
}

function Eq({ id, bands }: { id: string; bands: number }) {
  return (
    <section className="card">
      <h3>
        음색 조절(EQ) <Toggle address={`/${id}/eq/on`} on="켜짐" off="꺼짐" />
      </h3>
      <EqGraph id={id} bands={bands} />
      <table>
        <thead>
          <tr>
            <th />
            <th>모양</th>
            <th>주파수</th>
            <th>세기</th>
            <th>폭(Q)</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: bands }, (_, i) => (
            <EqBand key={i} at={`/${id}/eq/${i + 1}`} n={i + 1} />
          ))}
        </tbody>
      </table>
    </section>
  )
}

function Row({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="row">
      <span>{text}</span>
      {children}
    </div>
  )
}

function Input({ id }: { id: string }) {
  const ch = Number(id.slice(3))
  const h = useStore((s) => headampOf(s.values, ch))
  const gate = useValue(`/${id}/gate/on`)
  const dyn = useValue(`/${id}/dyn/on`)
  const why = useStore((s) => mutedBy(s.values, ch).join(', '))
  return (
    <section className="card">
      <h3>입력</h3>
      {why && <p className="warn">소리가 꺼진 이유: {why}</p>}
      {h === undefined ? (
        <p className="dim">마이크 입력이 물려 있지 않은 채널입니다.</p>
      ) : (
        <>
          <Row text="입력 게인">
            <Slider address={`${headamp(h)}/gain`} scale="gain" />
            <ValueText address={`${headamp(h)}/gain`} />
          </Row>
          <Row text="마이크 전원(팬텀)">
            <Toggle address={`${headamp(h)}/phantom`} on="켜짐" off="꺼짐" />
          </Row>
        </>
      )}
      <Row text="디지털 게인(트림)">
        <Slider address={`/${id}/preamp/trim`} scale="trim" />
        <ValueText address={`/${id}/preamp/trim`} />
      </Row>
      <Row text="저음 잘라내기(하이패스)">
        <Toggle address={`/${id}/preamp/hpon`} on="켜짐" off="꺼짐" />
        <Slider address={`/${id}/preamp/hpf`} scale="hpf" />
        <ValueText address={`/${id}/preamp/hpf`} />
      </Row>
      <p className="dim">
        잡음 막기(게이트) {gate ? '켜짐' : '꺼짐'} · 소리 눌러 주기(컴프레서){' '}
        {dyn ? '켜짐' : '꺼짐'}
      </p>
    </section>
  )
}

function Send({ id, bus }: { id: string; bus: string }) {
  const name = useName(`bus/${bus}`)
  const at = `/${id}/mix/${bus}`
  return (
    <Row text={`${Number(bus)} ${name}`}>
      <Toggle address={`${at}/on`} on="켜짐" off="꺼짐" />
      <Slider address={`${at}/level`} scale="send" />
      <ValueText address={`${at}/level`} />
    </Row>
  )
}

function Detail({ id }: { id: string }) {
  const name = useName(id)
  const [kind, n] = id.split('/')
  if (kind === 'main' || kind === 'dca') return null
  return (
    <div className="detail">
      <h2>
        {{ ch: '채널', bus: '버스', mtx: '매트릭스' }[kind]} {Number(n)} {name}
      </h2>
      {kind === 'ch' && <Input id={id} />}
      <Eq id={id} bands={kind === 'ch' ? 4 : 6} />
      {kind === 'ch' && (
        <section className="card">
          <h3>버스로 보내는 양(모니터·효과)</h3>
          {ids('bus', 1, 16).map((b) => (
            <Send key={b} id={id} bus={b.slice(4)} />
          ))}
        </section>
      )}
    </div>
  )
}

function MuteGroups() {
  return (
    <section className="mutegroups">
      <span>뮤트 그룹</span>
      {[1, 2, 3, 4, 5, 6].map((g) => (
        <Toggle key={g} address={`/config/mute/${g}`} on={`${g} 뮤트`} off={`${g}`} bad />
      ))}
    </section>
  )
}

export function Mixer() {
  const banks = { ...useGroups(), ...BANKS }
  const [chosen, setBank] = useState('')
  const first = isSmall() ? Object.keys(banks)[0] : Object.keys(BANKS)[0]
  // 묶음은 채널 맵을 고치면 없어질 수 있다
  const bank = chosen in banks ? chosen : first
  const [picked, setPicked] = useState('ch/01')
  return (
    <div className="mixer">
      <div className="banks">
        {Object.keys(banks).map((b) => (
          <button key={b} aria-pressed={b === bank} onClick={() => setBank(b)}>
            {b}
          </button>
        ))}
        <MuteGroups />
      </div>
      <div className="strips">
        {banks[bank].map((id) => (
          <Strip key={id} id={id} picked={id === picked} onPick={() => setPicked(id)} />
        ))}
        <Strip id="main/st" picked={false} onPick={() => {}} />
      </div>
      <Detail key={picked} id={picked} />
    </div>
  )
}

import { useState } from 'react'
import { hzText } from '../../../packages/shared/labels.ts'
import {
  guessKind,
  headamp,
  headampOf,
  membersOf,
  mutedBy,
  two,
} from '../../../packages/shared/mixer.ts'
import { EQ_STARTS, eqStart } from '../../../packages/shared/soundcheck.ts'
import { Meter, SCALES, Slider, Toggle, ValueText } from './controls.tsx'
import { responseDb, type Band } from './eq.ts'
import { ask, change, toast, useStore, useValue } from './store.ts'

const ids = (kind: string, from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) =>
    kind === 'dca' ? `dca/${from + i}` : `${kind}/${two(from + i)}`,
  )
const BANKS: Record<string, string[]> = {
  '채널 1–8': ids('ch', 1, 8),
  '채널 9–16': ids('ch', 9, 16),
  '채널 17–24': ids('ch', 17, 24),
  '채널 25–32': ids('ch', 25, 32),
  '버스 1–8': ids('bus', 1, 8),
  '버스 9–16': ids('bus', 9, 16),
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
/** style.css 의 휴대폰 배치와 같은 조건 */
const isPhone = () => matchMedia('(max-width: 700px), (max-height: 500px)').matches

/** 채널 맵에 적은 이름이 있으면 그것을, 없으면 믹서 이름을 쓴다 */
export const useName = (id: string) =>
  useStore(
    (s) =>
      s.shared.strips.find((x) => x.id === id)?.name ||
      (s.values[`/${id}/config/name`] as string) ||
      '',
  )

/** 페이더 옆 눈금(dB) */
const TICKS = [10, 5, 0, -5, -10, -20, -30, -40, -60]
function Ticks() {
  return (
    <div className="ticks" aria-hidden>
      {TICKS.map((db) => (
        <span key={db} style={{ '--at': SCALES.fader.toOsc(db) } as React.CSSProperties}>
          {db}
        </span>
      ))}
      <span style={{ '--at': 0 } as React.CSSProperties}>-∞</span>
    </div>
  )
}

/** bus 가 있으면 페이더와 버튼이 그 버스로 보내는 양을 조절한다(Sends on Faders) */
function Strip(p: {
  id: string
  bus?: string
  main?: boolean
  picked?: boolean
  onPick?: () => void
}) {
  const { id, bus, onPick } = p
  const name = useName(id)
  const color = useValue(`/${id}/config/color`)
  const guarded = useStore((s) => s.shared.strips.some((x) => x.id === id && x.protected))
  const why = useStore((s) =>
    id.startsWith('ch') ? mutedBy(s.values, Number(id.slice(3))).join(', ') : '',
  )
  /** 채널이 아니라 묶음이 껐으면 어느 묶음인지 */
  const by = why
    .split(', ')
    .filter((w) => w && w !== '채널 뮤트')
    .map((w) => w.replace(' 뮤트', ''))
  const mix = id.startsWith('dca') ? `/${id}` : `/${id}/mix`
  const fader = bus ? `${mix}/${bus}/level` : `${mix}/fader`
  const kind = id.split('/')[0]
  const isMain = kind === 'main'
  const off = useValue(`${mix}/on`) === false
  return (
    <section
      className={`strip c-${color} ${p.picked ? 'picked' : ''} ${p.main ? 'main-strip' : ''} ${off || why ? 'silenced' : ''}`}
    >
      <button
        className="scribble"
        disabled={!onPick}
        onClick={onPick}
        title={onPick ? `${name} 상세 열기` : name}
      >
        <small>{isMain ? '메인' : Number(id.split('/')[1])}</small>
        <span>{name || (isMain ? 'LR' : '–')}</span>
      </button>
      {/* 팬이 없는 줄도 자리를 비워 두어 페이더 높이를 맞춘다 */}
      {!bus && (
        <div className="pan">
          {(kind === 'ch' || kind === 'bus') && (
            <>
              <Slider address={`${mix}/pan`} scale="pan" className="panner" />
              <ValueText address={`${mix}/pan`} />
            </>
          )}
        </div>
      )}
      <div className="fader">
        <Ticks />
        <Slider key={fader} address={fader} scale={bus ? 'send' : 'fader'} vertical />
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
      <ValueText address={fader} />
      <small className="note" title={why}>
        {guarded && '🔒'}
        {by.length > 0 && `${by[0]}${by.length > 1 ? ` 외 ${by.length - 1}` : ''}에서 꺼짐`}
      </small>
      {bus ? (
        <Toggle address={`${mix}/${bus}/on`} on="보냄" off="안 보냄" bad={false} />
      ) : (
        <Toggle address={`${mix}/on`} on="소리 남" off="뮤트" bad={false} mute={!!why} />
      )}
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
  const points = useStore((s) =>
    Array.from({ length: bands }, (_, i) => s.values[`/${id}/eq/${i + 1}/f`] ?? '').join(),
  )
  const xOf = (f: number) => (Math.log10(f / 20) / 3) * 400
  return (
    <svg
      className={`eq ${on ? '' : 'off'}`}
      viewBox="0 0 400 160"
      role="img"
      aria-label="EQ 곡선: 왼쪽이 저음, 오른쪽이 고음"
    >
      {[100, 1000, 10000].map((f) => {
        const at = xOf(f)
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
      {points.split(',').map(
        (f, i) =>
          f && (
            <g key={i} className={`band b${i + 1}`}>
              <line x1={xOf(Number(f))} x2={xOf(Number(f))} y1={0} y2={160} />
              <text x={xOf(Number(f)) + 3} y={11 + (i % 2) * 11}>
                {i + 1}
              </text>
            </g>
          ),
      )}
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
      <th className={`band b${n}`}>{n}</th>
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

/** 악기별 EQ 시작점. 네 칸을 모두 바꾸므로 먼저 묻는다 */
function EqStart({ id }: { id: string }) {
  const mixerName = useName(id)
  const saved = useStore((s) => s.shared.strips.find((x) => x.id === id)?.kind)
  const max = useStore((s) => s.shared.limits.eqGain[s.shared.service ? 1 : 0])
  const values = useStore((s) => s.values)
  const [chosen, setChosen] = useState('')
  const guess = saved || guessKind(mixerName)
  const kind = chosen || (guess in EQ_STARTS ? guess : '')
  const put = async () => {
    const { items, short } = eqStart(values, id, kind, max)
    const cut = EQ_STARTS[kind].hpf ? '와 저음 잘라내기' : ''
    if (
      !(await ask(
        `지금 EQ 네 칸${cut}를 “${kind}” 시작점으로 바꿉니다. 되돌리기로 돌아올 수 있습니다.`,
      ))
    )
      return
    if ((await change(items)) && short)
      toast(`한 번에 ${max} dB까지만 움직여 아직 덜 바뀌었습니다. 잠시 뒤 한 번 더 눌러 주세요.`)
  }
  return (
    <div className="banks">
      <label>
        시작점{' '}
        <select value={kind} onChange={(e) => setChosen(e.target.value)}>
          <option value="">고르기</option>
          {Object.keys(EQ_STARTS).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      <button disabled={!kind} onClick={put}>
        넣기
      </button>
    </div>
  )
}

function Eq({ id, bands }: { id: string; bands: number }) {
  return (
    <section className="card">
      <h3>
        음색 조절(EQ) <Toggle address={`/${id}/eq/on`} on="켜짐" off="꺼짐" />
      </h3>
      {id.startsWith('ch') && <EqStart key={id} id={id} />}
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
      <Row text="좌우 위치(팬)">
        <button onClick={() => change([{ address: `/${id}/mix/pan`, value: 0 }])}>가운데로</button>
        <Slider address={`/${id}/mix/pan`} scale="pan" />
        <ValueText address={`/${id}/mix/pan`} />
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

const SECTIONS = { input: '입력', eq: '음색(EQ)', sends: '버스로 보내기' }
type Section = keyof typeof SECTIONS

function Detail({ id }: { id: string }) {
  const isCh = id.startsWith('ch')
  const [chosen, setSection] = useState<Section>('input')
  const section = isCh ? chosen : 'eq'
  return (
    <div className="detail">
      <div className="sections">
        {(Object.keys(SECTIONS) as Section[])
          .filter((s) => isCh || s === 'eq')
          .map((s) => (
            <button key={s} aria-pressed={s === section} onClick={() => setSection(s)}>
              {SECTIONS[s]}
            </button>
          ))}
      </div>
      {section === 'input' && <Input id={id} />}
      {section === 'eq' && <Eq id={id} bands={isCh ? 4 : 6} />}
      {section === 'sends' && (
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

/** 누르면 누구 소리가 꺼지는지. 좁은 줄이라 한 사람 이름과 나머지 수만 적는다 */
function MuteGroup({ g }: { g: number }) {
  const who = useStore((s) => {
    const list = membersOf(s.values, 'mute', g)
    const name = s.shared.strips.find((x) => x.id === list[0])?.name
    return list.length
      ? `${name || s.values[`/${list[0]}/config/name`] || `채널 ${Number(list[0].slice(3))}`}\n${list.length - 1}`
      : ''
  })
  const [first, more] = who.split('\n')
  return (
    <Toggle address={`/config/mute/${g}`} on={`${g} 뮤트`} off={`${g}`} bad>
      <small className="who">
        <span>{first || '없음'}</span>
        {Number(more) > 0 && ` 외 ${more}`}
      </small>
    </Toggle>
  )
}

export function MuteGroups() {
  return (
    <section className="mutegroups">
      <span>뮤트 그룹</span>
      {[1, 2, 3, 4, 5, 6].map((g) => (
        <MuteGroup key={g} g={g} />
      ))}
    </section>
  )
}

/** 8개씩 묶은 레벨 막대. 누르면 그 묶음을 본다 */
function Overview(p: {
  banks: Record<string, string[]>
  bank?: string
  onBank: (name: string) => void
}) {
  return (
    <div className="overview">
      {Object.entries(p.banks).map(([name, list]) => (
        <button key={name} aria-pressed={name === p.bank} onClick={() => p.onBank(name)}>
          <div className="minis">
            {list.map((id) => {
              const [kind, n] = id.split('/')
              // DCA 는 소리가 지나가지 않아 레벨이 없다
              return (
                kind !== 'dca' && (
                  <Meter key={id} group={kind as 'ch' | 'bus' | 'mtx'} index={Number(n) - 1} />
                )
              )
            })}
          </div>
          <span>{name}</span>
        </button>
      ))}
    </div>
  )
}

/** 무엇을 보고 있는지. 믹서와 상세 탭이 함께 쓴다 */
export type View = {
  bank: string
  picked: string
  /** 페이더로 보내는 양을 조절할 버스(01–16). 비면 첫 모니터 버스 */
  bus: string
  sending: boolean
}
type ViewProps = { view: View; setView: (v: View) => void }

function BusOption({ bus }: { bus: string }) {
  const name = useName(`bus/${bus}`)
  return (
    <option value={bus}>
      버스 {Number(bus)} {name}
    </option>
  )
}

export function Mixer({ view, setView, onDetail }: ViewProps & { onDetail: () => void }) {
  const all = { ...useGroups(), ...BANKS }
  const monitor = useStore((s) => s.shared.strips.find((x) => x.kind === '모니터')?.id.slice(4))
  const bus = view.sending ? view.bus || monitor || '01' : undefined
  // 보내는 양은 채널에만 있다
  const banks = bus
    ? Object.fromEntries(Object.entries(all).filter(([, list]) => list[0].startsWith('ch')))
    : all
  const first = isPhone() ? Object.keys(banks)[0] : Object.keys(BANKS)[0]
  // 신고자에게는 상세 탭이 없다
  const canOpen = useStore((s) => s.me?.role !== 'reporter')
  // 묶음은 채널 맵을 고치면 없어질 수 있다
  const bank = view.bank in banks ? view.bank : first
  return (
    <div className="mixer">
      <div>
        <Overview banks={banks} bank={bank} onBank={(b) => setView({ ...view, bank: b })} />
        {bus && (
          <div className="sending-bar">
            <label>
              보내는 곳{' '}
              <select value={bus} onChange={(e) => setView({ ...view, bus: e.target.value })}>
                {ids('bus', 1, 16).map((b) => (
                  <BusOption key={b} bus={b.slice(4)} />
                ))}
              </select>
            </label>
            <button onClick={() => setView({ ...view, sending: false })}>끝내기</button>
          </div>
        )}
      </div>
      <div className={`strips ${bus ? 'sending' : ''}`}>
        {banks[bank].map((id) => (
          <Strip
            key={id}
            id={id}
            bus={bus}
            picked={id === view.picked}
            onPick={
              id.startsWith('dca') || !canOpen
                ? undefined
                : () => {
                    setView({ ...view, bank, picked: id })
                    onDetail()
                  }
            }
          />
        ))}
        <Strip key={bus} id={bus ? `bus/${bus}` : 'main/st'} main />
      </div>
    </div>
  )
}

export function DetailPage({ view, setView }: ViewProps) {
  const { 'DCA(묶음)': _, ...fixed } = BANKS
  const banks: Record<string, string[]> = { ...useGroups(), ...fixed }
  const { picked } = view
  const bank = banks[view.bank]?.includes(picked)
    ? view.bank
    : Object.keys(fixed).find((b) => fixed[b].includes(picked))!
  const list = banks[bank]
  const at = list.indexOf(picked)
  const go = (n: number) => setView({ ...view, bank, picked: list[n] })
  return (
    <div className="mixer">
      <Overview
        banks={banks}
        bank={bank}
        onBank={(b) => setView({ ...view, bank: b, picked: banks[b][at] ?? banks[b][0] })}
      />
      <div className="with-side">
        <div className="side">
          <Strip key={picked} id={picked} />
          <div className="step">
            <button aria-label="앞 채널" disabled={at === 0} onClick={() => go(at - 1)}>
              ◀
            </button>
            <button
              aria-label="다음 채널"
              disabled={at === list.length - 1}
              onClick={() => go(at + 1)}
            >
              ▶
            </button>
          </div>
        </div>
        <Detail id={picked} />
      </div>
    </div>
  )
}

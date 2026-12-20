// AI 없이 하는 진단. 빠른 버튼의 증상을 미터와 믹서 값으로 살펴 안내나 제안 카드를 만든다.
// 카드는 AI 제안과 똑같이 안전 규칙을 거치고, 사람이 눌러야 적용된다.
import { stripName } from '../../../../packages/shared/labels.ts'
import {
  headamp,
  headampOf,
  mutedBy,
  two,
  type Limits,
  type Place,
  type ProposalOption,
  type Symptom,
  type Value,
} from '../../../../packages/shared/mixer.ts'
import { kindOf, QUIET_DB } from '../engine/rules.ts'
import symptoms from './symptoms.json' with { type: 'json' }
import { dcasOf, makeOption, naming, usedStrips, type Context, type Draft } from './tools.ts'

export type Target = { id: string; label: string }
export type Diagnosis = { text: string; options?: ProposalOption[]; targets?: Target[] }

const SINGERS = ['보컬', '코러스']
const MICS = ['설교', '사회', ...SINGERS]
const BAND = '킥,스네어,탐,심벌,베이스,일렉 기타,어쿠스틱 기타,건반,악기,재생 음원'.split(',')
const DRUMS = ['킥', '스네어', '탐', '심벌']
const LOW_DB = -10
const TOP_DB = 10
const OPTIONS = 3
const ITEMS = 4
const IDLE_MS = 30_000
const RECENT_MS = 10 * 60_000

export async function diagnose(
  c: Context,
  limits: Limits,
  symptom: Symptom,
  place: Place | '',
  target = '',
): Promise<Diagnosis> {
  if (!c.connected)
    return { text: '믹서와 연결되어 있지 않습니다. 믹서 전원과 랜선을 확인해 주세요.' }
  const { values, analysis } = c
  const mode = c.engine.service ? 1 : 0
  /** 바라는 폭과 한도 가운데 작은 쪽 */
  const by = (kind: keyof Limits, want: number) => Math.min(want, limits[kind][mode])
  const num = (address: string) => Number(values[address] ?? 0)
  const name = (id: string) => stripName(values, id)
  const raise = (from: number, db: number) => Math.min(Math.max(from, QUIET_DB) + db, TOP_DB)
  const meter = (id: string, ms = 10_000) => analysis.summary(id.replace('/0', '/'), ms)
  const fader = (id: string) => `/${id}${id.startsWith('dca') ? '' : '/mix'}/fader`

  const used = usedStrips(c.real, c.strips, false)
  const channels = used.filter((s) => s.id.startsWith('ch'))
  const number = (id: string) => Number(id.split('/')[1])
  const active = (id: string) => !mutedBy(values, number(id)).length && !meter(id)?.noSignal
  /** 페이더를 지난 뒤의 크기 어림 */
  const loudness = (id: string) => (meter(id)?.average ?? QUIET_DB) + num(fader(id))
  const playing = (kinds: string[]) =>
    channels
      .filter((s) => kinds.includes(s.kind) && active(s.id))
      .toSorted((a, b) => loudness(b.id) - loudness(a.id))

  /** 안전 규칙을 통과한 카드만 남기고, 하나도 없으면 그 이유를 적는다 */
  async function answer(text: string, drafts: Draft[]): Promise<Diagnosis> {
    const options: ProposalOption[] = []
    const refused = new Set<string>()
    for (const d of drafts) {
      const r = await makeOption(c, d)
      if ('refused' in r) refused.add(r.refused)
      else if (options.length < OPTIONS) options.push(r)
    }
    return options.length
      ? { text, options }
      : { text: [text, ...refused].filter(Boolean).join('\n') }
  }
  const cause = `흔한 원인: ${symptoms.find((s) => s.id === symptom)?.cause}.`

  function pickChannel(): Diagnosis {
    const ids = channels.length
      ? channels.map((s) => s.id)
      : Array.from({ length: 32 }, (_, i) => `ch/${two(i + 1)}`)
    const shown = naming(c.real, c.strips, false)
    return {
      text: '어느 소리인가요?',
      targets: ids.map((id) => ({ id, label: stripName(shown, id) })),
    }
  }

  /** 무대 사람이 듣는 소리는 모니터로 보내는 양으로 맞춘다 */
  async function monitor(ch: string, bus: string | undefined, up: boolean): Promise<Diagnosis> {
    const list = used.filter((s) => s.kind === '모니터')
    if (!list.length)
      return {
        text: '어느 버스가 무대 모니터인지 정해져 있지 않습니다. 관리자가 채널 맵의 버스에서 쓰임새를 “모니터”로 골라 주면 진단할 수 있습니다.',
      }
    const to = list.length === 1 ? list[0] : list.find((s) => s.id === bus)
    if (!to) {
      const shown = naming(c.real, c.strips, false)
      return {
        text: '누가 듣는 모니터인가요?',
        targets: list.map((s) => ({
          id: `${ch} ${s.id}`,
          label: `${stripName(shown, s.id)}${s.place && ` (${s.place})`}`,
        })),
      }
    }
    const at = `/${ch}/mix/${to.id.slice(4)}`
    const now = num(`${at}/level`)
    const off = values[`${at}/on`] === false
    if (!up && (off || now <= QUIET_DB))
      return {
        text: '이 모니터로는 거의 보내지 않고 있습니다. 무대의 다른 스피커나 악기 소리인지 확인해 주세요.',
      }
    const dead = values[`/${to.id}/mix/on`] === false
    return answer(dead ? `${name(to.id)}: 모니터 자체가 꺼져 있습니다. 먼저 켜야 들립니다.` : '', [
      {
        title: `${name(ch)} → ${name(to.id)}: 보내는 양 ${up ? '올리기' : '줄이기'}`,
        reason: up
          ? '무대에서 듣는 소리는 모니터로 보내는 양(센드)으로 정해집니다.'
          : '예배당 소리는 그대로 두고 이 모니터에서만 줄입니다.',
        effect: `이 모니터를 듣는 사람에게만 조금 ${up ? '크게' : '작게'} 들립니다.`,
        items: [
          ...(up && off ? [{ address: `${at}/on`, value: true }] : []),
          {
            address: `${at}/level`,
            value: up ? raise(now, by('send', 3)) : now - by('send', 3),
          },
        ],
      },
    ])
  }

  async function quiet(ch: string): Promise<Diagnosis> {
    const n = number(ch)
    const why = mutedBy(values, n)
    const silent = meter(ch)?.noSignal
    const check = silent
      ? `${name(ch)}: 믹서로 들어오는 소리가 없습니다. ① 마이크 전원과 배터리 ② 케이블과 수신기 ③ 지금 말하거나 연주하는 중인지 차례로 확인해 주세요.`
      : ''
    if (why.length) {
      const items = why.map((w): { address: string; value: Value } => {
        const n = w.match(/\d/)?.[0]
        if (w.startsWith('DCA')) return { address: `/dca/${n}/on`, value: true }
        if (w.startsWith('뮤트 그룹')) return { address: `/config/mute/${n}`, value: false }
        return { address: `/${ch}/mix/on`, value: true }
      })
      return answer(`${name(ch)}: 소리가 꺼져 있습니다(${why.join(', ')}).\n${check}`.trim(), [
        {
          title: `${name(ch)} 소리 켜기`,
          reason: `${why.join(', ')} 때문에 들리지 않습니다.`,
          effect: 'DCA나 뮤트 그룹을 켜면 같이 묶인 다른 채널도 함께 켜집니다.',
          items: items.slice(0, ITEMS),
        },
      ])
    }
    if (silent) return { text: check }
    if (values[`/${ch}/mix/st`] === false)
      return {
        text: `${name(ch)}: 메인으로 보내기가 꺼져 있습니다. 믹서에서 이 채널의 메인(LR) 할당을 켜 주세요.`,
      }
    const now = num(fader(ch))
    const low = dcasOf(c, ch).filter((d) => num(fader(d)) < LOW_DB)
    const peak = meter(ch)?.peak ?? 0
    const h = headampOf(values, n)
    const gain = h === undefined ? `/${ch}/preamp/trim` : `${headamp(h)}/gain`
    const drafts: Draft[] = [
      ...low.map((d) => ({
        title: `${name(d)} 올리기`,
        reason: '이 채널이 묶인 DCA 페이더가 내려가 있습니다.',
        effect: '같이 묶인 채널도 함께 커집니다.',
        items: [{ address: fader(d), value: raise(num(fader(d)), by('group', 4)) }],
      })),
      {
        title: `${name(ch)} 페이더 올리기`,
        reason: now < LOW_DB ? '채널 페이더가 내려가 있습니다.' : '소리는 들어오고 있습니다.',
        effect: '이 소리만 조금 커집니다.',
        items: [{ address: fader(ch), value: raise(now, by('fader', now < LOW_DB ? 6 : 2)) }],
      },
    ]
    if (peak < -35)
      drafts.unshift({
        title: `${name(ch)} 입력 게인 올리기`,
        reason: '마이크에서 들어오는 소리 자체가 작습니다.',
        effect: '소리가 조금 커집니다. 모니터와 방송에서도 함께 커집니다.',
        items: [{ address: gain, value: num(gain) + by('gain', 3) }],
      })
    return answer(
      [
        num('/main/st/mix/fader') < -20 &&
          '메인 페이더가 많이 내려가 있습니다. 전체가 작게 들리면 관리자가 메인을 올려야 합니다.',
        place === '뒤' &&
          '앞에서는 잘 들리고 뒤에서만 작다면 스피커 소리가 닿지 않는 것입니다. 키우면 앞만 시끄러워지니 스피커 방향을 먼저 봐 주세요.',
      ]
        .filter(Boolean)
        .join('\n'),
      drafts,
    )
  }

  async function loud(ch: string): Promise<Diagnosis> {
    const now = num(fader(ch))
    const drum = DRUMS.includes(channels.find((s) => s.id === ch)?.kind ?? '')
    const raw = drum ? '드럼은 생소리가 커서 믹서로 줄이는 데 한계가 있습니다.' : ''
    if (now <= QUIET_DB || mutedBy(values, number(ch)).length)
      return {
        text: `${name(ch)}: 이미 거의 나가지 않고 있습니다. 악기나 앰프에서 바로 나는 소리이거나 다른 채널일 수 있습니다.`,
      }
    return answer(raw, [
      {
        title: `${name(ch)} 페이더 내리기`,
        reason: '이 소리만 줄입니다.',
        effect: '이 소리만 조금 작아집니다.',
        items: [{ address: fader(ch), value: now - by('fader', 3) }],
      },
      ...dcasOf(c, ch)
        .filter((d) => num(fader(d)) > QUIET_DB)
        .map((d) => ({
          title: `${name(d)} 전체 내리기`,
          reason: '이 채널이 묶인 DCA를 함께 줄입니다.',
          effect: '묶인 채널들의 균형은 그대로 두고 전체가 작아집니다.',
          items: [{ address: fader(d), value: num(fader(d)) - by('group', 2) }],
        })),
    ])
  }

  async function feedback(): Promise<Diagnosis> {
    const heard = analysis.feedback().toSorted((a, b) => b.db - a.db)[0]
    const drafts: Draft[] = []
    // 조금 전에 올리거나 켠 것이 가장 흔한 원인
    const raised = c.engine
      .history(20)
      .filter(
        (e) =>
          !e.undone && e.result === 'ok' && e.source !== 'restore' && Date.now() - e.at < RECENT_MS,
      )
      .flatMap((e) => e.items)
      .find(({ address, before, after }) => {
        const kind = kindOf(address)!
        if (kind === 'on') return after === true && values[address] === true
        return (
          ['fader', 'group', 'send', 'gain'].includes(kind) &&
          after > before &&
          num(address) > Number(before) + 0.5
        )
      })
    if (raised) {
      const { address, before } = raised
      const kind = kindOf(address) as 'on' | keyof Limits
      drafts.push({
        title: '조금 전에 키운 것 다시 줄이기',
        reason: '최근에 올리거나 켠 소리가 하울링의 가장 흔한 원인입니다.',
        effect: '바꾸기 전 쪽으로 돌아갑니다.',
        items: [
          {
            address,
            value: kind === 'on' ? false : Math.max(Number(before), num(address) - by(kind, 6)),
          },
        ],
      })
    }
    const mic =
      channels.find((s) => raised?.address.startsWith(`/${s.id}/`) && MICS.includes(s.kind))?.id ??
      playing(MICS)[0]?.id
    if (mic && raised?.address !== fader(mic))
      drafts.push({
        title: `${name(mic)} 페이더 내리기`,
        reason: '지금 가장 의심되는 마이크입니다.',
        effect: '이 마이크 소리가 조금 작아지고 삐 소리가 줄어듭니다.',
        items: [{ address: fader(mic), value: num(fader(mic)) - by('fader', 3) }],
      })
    if (mic && heard) {
      const eq = `/${mic}/eq`
      const bands = [3, 2, 4, 1]
      const free = (b: number) =>
        values[`${eq}/${b}/type`] === 'PEQ' && Math.abs(num(`${eq}/${b}/g`)) < 0.5
      const band = bands.find(free)
      const off = values[`${eq}/on`] === false
      // 꺼진 EQ 를 켜면 남아 있던 다른 설정까지 들리므로, 모두 비어 있을 때만 켠다
      if (band && (!off || bands.every((b) => Math.abs(num(`${eq}/${b}/g`)) < 0.5)))
        drafts.push({
          title: `${name(mic)}: ${heard.hz} Hz만 좁게 줄이기`,
          reason: `${heard.hz} Hz 근처가 계속 울리고 있습니다.`,
          effect: '목소리는 거의 그대로이고 울리는 음만 작아집니다.',
          items: [
            { address: `${eq}/${band}/f`, value: heard.hz },
            { address: `${eq}/${band}/q`, value: 8 },
            { address: `${eq}/${band}/g`, value: -by('eqGain', 3) },
            ...(off ? [{ address: `${eq}/on`, value: true }] : []),
          ],
        })
    }
    // 켜진 마이크가 많을수록 쉽게 울린다. 말하지 않는 동안일 수도 있어 카드로 만들지 않고 알려만 준다
    const idle = channels.filter(
      (s) =>
        MICS.includes(s.kind) &&
        !mutedBy(values, number(s.id)).length &&
        num(fader(s.id)) > QUIET_DB &&
        meter(s.id, IDLE_MS)?.noSignal,
    )
    return answer(
      [
        heard
          ? `${heard.hz} Hz 근처에서 삐 소리(하울링)가 의심됩니다.`
          : '지금은 삐 소리가 잡히지 않습니다. 또 나면 바로 다시 눌러 주세요.',
        idle.length > 0 &&
          `켜져 있지만 소리가 없는 마이크: ${idle.map((s) => name(s.id)).join(', ')}. 안 쓰는 것이면 먼저 꺼 주세요.`,
        '심하면 그 마이크 페이더부터 내리고, 마이크가 스피커나 모니터를 향하지 않게 해 주세요.',
      ]
        .filter(Boolean)
        .join('\n'),
      drafts,
    )
  }

  async function buried(): Promise<Diagnosis> {
    const singers = channels.filter((s) => SINGERS.includes(s.kind))
    if (!singers.length)
      return {
        text: '어느 채널이 보컬인지 알 수 없습니다. 관리자가 채널 맵에서 종류를 “보컬”로 골라 주면 진단할 수 있습니다.',
      }
    const off = singers.filter((s) => mutedBy(values, number(s.id)).length)
    // DCA 하나가 여러 명을 끄는 일이 많아 꺼진 이유끼리 모은다
    const reasons = new Map<string, string[]>()
    for (const { id } of off) {
      const why = mutedBy(values, number(id)).join(', ')
      reasons.set(why, [...(reasons.get(why) ?? []), name(id)])
    }
    const list = [...reasons].map(([why, who]) => `${why}: ${who.join(', ')}`).join('\n')
    const note = list && `꺼져 있는 보컬\n${list}`
    const voices = playing(SINGERS).slice(0, ITEMS)
    if (!voices.length) {
      const silent = '소리가 들어오지 않습니다. 마이크 전원과 배터리를 확인해 주세요.'
      if (!off.length) return { text: `보컬 마이크에서 ${silent}` }
      const all = off.length === singers.length
      return {
        text: [
          `${all ? '보컬이 모두' : '보컬 일부가'} 꺼져 있습니다. 뮤트를 먼저 풀고, 그래도 묻히면 다시 눌러 주세요.`,
          list,
          !all && `켜져 있는 보컬에서는 ${silent}`,
        ]
          .filter(Boolean)
          .join('\n'),
      }
    }
    const band = playing(BAND)
    // 반주만 묶인 DCA 가 있으면 채널을 하나씩 건드리지 않는다
    const groups = [1, 2, 3, 4, 5, 6, 7, 8]
      .map((d) => `dca/${d}`)
      .filter((d) => {
        const members = channels.filter((s) => dcasOf(c, s.id).includes(d) && active(s.id))
        return members.length > 0 && members.every((s) => BAND.includes(s.kind))
      })
    const lower = (groups.length ? groups : band.map((s) => s.id))
      .filter((id) => num(fader(id)) > QUIET_DB)
      .slice(0, ITEMS)
    return answer(note, [
      ...(lower.length
        ? [
            {
              title: '반주 조금 내리기',
              reason: '보컬을 올리는 것보다 반주를 내리는 쪽이 하울링 걱정이 적습니다.',
              effect: '전체가 조금 작아지고 보컬이 앞으로 나옵니다.',
              items: lower.map((id) => ({
                address: fader(id),
                value: num(fader(id)) - by(groups.length ? 'group' : 'fader', 2),
              })),
            },
          ]
        : []),
      {
        title: '보컬 조금 올리기',
        reason: '반주는 그대로 두고 보컬만 키웁니다.',
        effect: '보컬이 조금 또렷해집니다. 삐 소리가 나면 바로 되돌려 주세요.',
        items: voices.map((s) => ({
          address: fader(s.id),
          value: raise(num(fader(s.id)), by('fader', 2)),
        })),
      },
    ])
  }

  async function clip(): Promise<Diagnosis> {
    const bad = Array.from({ length: 32 }, (_, i) => `ch/${two(i + 1)}`).filter(
      (id) => meter(id, 30_000)?.clips,
    )
    if (!bad.length)
      return {
        text: meter('main/1', 30_000)?.clips
          ? '메인 출력이 너무 커서 찌그러집니다. 관리자가 메인 페이더를 내려 주세요.'
          : `최근 30초 동안 입력이 찌그러진 채널은 없습니다. 무선 송신기의 입력 감도나 배터리, 스피커와 앰프를 확인해 주세요.\n${cause}`,
      }
    const options: ProposalOption[] = []
    let why = ''
    for (const id of bad.slice(0, OPTIONS)) {
      const h = headampOf(values, number(id))
      const gain = h === undefined ? `/${id}/preamp/trim` : `${headamp(h)}/gain`
      const db = Math.min(by('gain', 3), by('fader', 3))
      const less = { address: gain, value: num(gain) - db }
      const now = num(fader(id))
      const draft = {
        title: `${name(id)} 입력 게인 내리기`,
        reason: '들어오는 소리가 너무 커서 찌그러집니다. 페이더를 내려서는 고쳐지지 않습니다.',
      }
      let r = await makeOption(c, {
        ...draft,
        effect: '찌그러짐이 줄고 예배당에서 들리는 크기는 거의 그대로입니다.',
        items: [less, ...(now > QUIET_DB ? [{ address: fader(id), value: raise(now, db) }] : [])],
      })
      // 메인이 이미 크면 페이더는 올릴 수 없으니 게인만 내린다
      if ('refused' in r)
        r = await makeOption(c, {
          ...draft,
          effect: '찌그러짐이 줄고 소리가 조금 작아집니다.',
          items: [less],
        })
      if ('refused' in r) why ||= r.refused
      else options.push(r)
    }
    const text = `찌그러지는 채널: ${bad.map(name).join(', ')}`
    return options.length ? { text, options } : { text: `${text}\n${why}` }
  }

  async function broadcast(): Promise<Diagnosis> {
    const out = used.filter((s) => s.kind === '방송 송출')
    if (!out.length)
      return {
        text: '방송으로 나가는 버스가 정해져 있지 않습니다. 관리자가 채널 맵의 버스에서 쓰임새를 “방송 송출”로 골라 주면 진단할 수 있습니다. 우선 방송 PC(OBS)의 입력 레벨을 확인해 주세요.',
      }
    // 스테레오로 짝지은 왼쪽·오른쪽은 한 카드로 묶는다
    const groups: string[][] = []
    for (const { id } of out) {
      const left = `bus/${two(number(id) - 1)}`
      const last = groups.at(-1)
      if (
        id.startsWith('bus') &&
        last?.[0] === left &&
        values[`/config/buslink/${number(id) - 1}-${number(id)}`] === true
      )
        last.push(id)
      else groups.push([id])
    }
    const SAYS = {
      off: '꺼져 있습니다.',
      silent: '나가는 소리가 없습니다. 이 버스로 보내는 채널들의 센드와 뮤트를 확인해 주세요.',
      loud: '너무 큽니다.',
      low: '작습니다.',
      fine: '믹서에서는 알맞은 크기입니다. 방송 PC(OBS)의 입력 레벨과 음소거를 먼저 확인해 주세요.',
    }
    const stateOf = (id: string): keyof typeof SAYS => {
      const level = meter(id)
      if (values[`/${id}/mix/on`] === false) return 'off'
      if (level?.noSignal && num(fader(id)) > QUIET_DB) return 'silent'
      if (level?.clips || (level?.peak ?? -20) > -3) return 'loud'
      return (level?.average ?? -20) < -35 ? 'low' : 'fine'
    }
    const lines: string[] = []
    const drafts: Draft[] = []
    for (const ids of groups) {
      const states = ids.map(stateOf)
      const all = ids.length > 1 ? `방송 전체(버스 ${ids.map(number).join('·')})` : name(ids[0])
      if (states.every((s) => s === states[0])) lines.push(`${all}: ${SAYS[states[0]]}`)
      else ids.forEach((id, i) => lines.push(`${name(id)}: ${SAYS[states[i]]}`))
      if (states.includes('off')) {
        drafts.push({
          title: `${all} 켜기`,
          reason: '방송으로 나가는 소리가 꺼져 있습니다.',
          effect: '방송에 소리가 다시 나갑니다.',
          items: ids.map((id) => ({ address: `/${id}/mix/on`, value: true })),
        })
        continue
      }
      const heard = states.filter((s) => s !== 'silent')
      if (!heard.length) continue
      const move = (up: boolean) =>
        drafts.push({
          title: `${all} ${up ? '올리기' : '내리기'}`,
          reason: up ? '방송 소리가 작을 때 고릅니다.' : '방송 소리가 클 때 고릅니다.',
          effect: `예배당 소리는 그대로이고 방송만 조금 ${up ? '커집니다' : '작아집니다'}.`,
          items: ids.map((id) => {
            const now = num(fader(id))
            return {
              address: fader(id),
              value: up ? raise(now, by('group', 2)) : now - by('group', 2),
            }
          }),
        })
      if (!heard.includes('loud') && symptom !== 'loud') move(true)
      if (!heard.every((s) => s === 'low') && symptom !== 'quiet') move(false)
    }
    return answer(lines.join('\n'), drafts)
  }

  if (symptom === 'feedback') return feedback()
  if (symptom === 'buried') return buried()
  if (symptom === 'clip') return clip()
  if (symptom === 'broadcast' || place === '방송') return broadcast()
  if (symptom === 'quiet' && place !== '무대' && values['/main/st/mix/on'] === false)
    return {
      text: '메인 소리가 꺼져 있어 예배당 전체에 소리가 나지 않습니다. 관리자가 메인을 켜야 합니다.',
    }
  const [ch, bus] = target.split(' ')
  if (!/^ch\/(0[1-9]|[12]\d|3[0-2])$/.test(ch)) return pickChannel()
  if (place === '무대') return monitor(ch, bus, symptom === 'quiet')
  return symptom === 'quiet' ? quiet(ch) : loud(ch)
}

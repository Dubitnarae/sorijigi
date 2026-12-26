import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { slotNext, slotText } from '../packages/shared/mixer.ts'
import type { StripInfo, Values } from '../packages/shared/mixer.ts'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { baseIn, precheck } from '../apps/desktop/src/state/precheck.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let client: X32Client
const ready = () => vi.waitFor(() => expect(client.status.phase).toBe('ready'), { timeout: 4000 })
beforeEach(async () => {
  sim = await startSim(0)
  client = new X32Client('127.0.0.1', sim.port)
  await ready()
})
afterEach(() => {
  client.close()
  sim.close()
})
const strip = (id: string, name: string, kind: string): StripInfo => ({
  id,
  name,
  kind,
  grp: '',
  place: '',
  protected: false,
  memo: '',
})
const values = (change: Values = {}): Values => ({
  ...Object.fromEntries(client.values),
  ...change,
})
const texts = (v: Values, strips: StripInfo[] = [], base?: Values) =>
  precheck(v, strips, base).map((f) => `${f.bad ? '!' : '-'} ${f.text}`)

test('이상이 없으면 아무것도 없다', () => {
  expect(texts(values(), [], baseIn(values()))).toEqual([])
})

test('메인, 뮤트 그룹, DCA 가 꺼진 것을 묶인 채널과 함께 알린다', () => {
  const found = texts(
    values({
      '/main/st/mix/on': false,
      '/config/mute/2': true,
      '/ch/04/grp/mute': 2,
      '/dca/7/on': false,
      '/ch/01/grp/dca': 64,
      '/dca/1/on': false, // 묶인 것이 없으면 알리지 않는다
    }),
  )
  expect(found).toHaveLength(3)
  expect(found[0]).toMatch(/메인 소리가 꺼져.*본체/)
  expect(found[1]).toMatch(/뮤트 그룹 2.*끄고 있습니다.*보컬 1.*눌러/)
  expect(found[2]).toMatch(/DCA 7 설교: 뮤트.*채널 1 설교.*눌러/)
})

test('마이크 전원(팬텀)이 기준과 다르면 알리고, 옛 기준에 없으면 견주지 않는다', () => {
  const base = baseIn(values({ '/headamp/000/phantom': true, '/headamp/001/phantom': false }))
  const now = values({ '/headamp/000/phantom': false, '/headamp/001/phantom': true })
  expect(texts(now, [], base)).toEqual([
    expect.stringMatching(/^! 채널 1 설교 .*팬텀.*켜져 있었는데 꺼졌습니다/),
    expect.stringMatching(/^! 채널 2 사회 .*팬텀.*꺼져 있었는데 켜졌습니다/),
  ])
  const old = Object.fromEntries(Object.entries(base).filter(([a]) => !a.endsWith('phantom')))
  expect(texts(now, [], old)).toEqual([])
})

test('방송과 모니터 버스만 보고, 다른 버스와 테라스 매트릭스는 보지 않는다', () => {
  const off = { '/bus/11/mix/on': false, '/bus/01/mix/fader': -90, '/mtx/03/mix/on': false }
  const strips = [
    strip('bus/11', '방송', '방송 송출'),
    strip('bus/01', '목회자', '모니터'),
    strip('mtx/03', '테라스', '스피커'),
  ]
  expect(texts(values(off), strips)).toEqual([
    '! 버스 1 목회자(모니터): 페이더가 맨 아래에 있습니다.',
    '! 버스 11 방송(방송 송출): 꺼져 있습니다.',
  ])
})

test('기준보다 6 dB 넘게 달라진 게인만 알린다', () => {
  const base = baseIn(values())
  const now = values({ '/headamp/000/gain': 31, '/headamp/001/gain': 30, '/ch/03/preamp/trim': -7 })
  const found = texts(now, [], base)
  expect(found).toHaveLength(2)
  expect(found[0]).toMatch(/채널 1 설교 입력 게인: 기준보다 6.0 dB 높습니다/)
  expect(found[1]).toMatch(/채널 3 .*7.0 dB 낮습니다/)
  expect(texts(now)).toEqual([])
})

test('기준에서 켜고 끈 것이 달라지면 알리고, 이미 알린 것과 기준에서도 꺼져 있던 것은 빼놓는다', () => {
  const base = baseIn(
    values({
      '/ch/02/mix/on': false,
      '/ch/06/mix/on': false,
      '/config/mute/3': true,
      '/ch/07/grp/mute': 4,
    }),
  )
  const now = values({
    '/ch/01/mix/on': false,
    '/ch/06/mix/on': false,
    '/ch/07/grp/mute': 4,
    '/main/st/mix/on': false,
  })
  const found = texts(now, [], base)
  expect(found).toHaveLength(5)
  expect(found[0]).toContain('메인 소리가 꺼져')
  expect(found[1]).toMatch(/^! 기준에서는 켜져 있었는데 꺼진 것: 채널 1 설교$/)
  expect(found[2]).toMatch(/^! 기준에서는 꺼져 있었는데 켜진 것: 채널 2 [^,]*$/)
  expect(found[3]).toMatch(/^! 뮤트 그룹 3: .*풀려/)
  // 기준에서도 꺼져 있던 6번만 참고로 남는다
  expect(found[4]).toMatch(/^- 채널 뮤트: 채널 6 [^,]*$/)
})

test('기준보다 6 dB 넘게 움직인 페이더를 알리되, 거의 안 들리는 곳에서 움직인 것은 뺀다', () => {
  const base = baseIn(values({ '/ch/05/mix/fader': -90, '/ch/06/mix/on': false }))
  const now = values({
    '/ch/01/mix/fader': -90,
    '/ch/03/mix/fader': 7,
    '/ch/04/mix/fader': -5,
    '/ch/05/mix/fader': -40,
    '/ch/06/mix/on': false,
    '/ch/06/mix/fader': -20,
    '/main/st/mix/fader': -7,
  })
  expect(texts(now, [], base)).toEqual([
    '! 기준보다 페이더가 낮은 것: 메인(0 → -7 dB), 채널 1 설교(0 → -∞ dB)',
    expect.stringMatching(/^! 기준보다 페이더가 높은 것: 채널 3 [^,]*\(0 → \+7 dB\)$/),
    expect.stringMatching(/^- 채널 뮤트: 채널 6/),
  ])
})

test('모니터와 방송으로 보내는 양을 기준과 견주고, 짝지은 버스는 한 줄로 묶는다', () => {
  const strips = [
    strip('bus/01', '목회자', '모니터'),
    strip('bus/11', '방송', '방송 송출'),
    strip('bus/12', '방송', '방송 송출'),
    strip('bus/07', '싱어 묶음', '기타'),
  ]
  const sends = (level: number, buses = ['01', '07', '11', '12']) =>
    Object.fromEntries(
      buses.flatMap((b) => [
        [`/ch/01/mix/${b}/level`, level],
        [`/ch/01/mix/${b}/on`, true],
      ]),
    )
  const link = { '/config/buslink/11-12': true }
  const base = baseIn(values({ ...link, ...sends(-5) }))
  expect(texts(values({ ...link, ...sends(-5) }), strips, base)).toEqual([])
  expect(texts(values({ ...link, ...sends(-15) }), strips, base)).toEqual([
    '! 버스 1 목회자(모니터): 보내는 양이 기준과 다릅니다. 채널 1 설교(-5 → -15 dB)',
    '! 버스 11·12(방송 송출): 보내는 양이 기준과 다릅니다. 채널 1 설교(-5 → -15 dB)',
  ])
  // 보내기를 끈 것도 소리가 안 가는 것으로 본다
  const cut = values({ ...link, ...sends(-5), '/ch/01/mix/01/on': false })
  expect(texts(cut, strips, base)).toEqual([
    '! 버스 1 목회자(모니터): 보내는 양이 기준과 다릅니다. 채널 1 설교(-5 → -∞ dB)',
  ])
})

test('게인만 든 옛 기준으로는 게인만 견준다', () => {
  const gains = Object.fromEntries(
    Object.entries(baseIn(values())).filter(([a]) => /gain$|trim$/.test(a)),
  )
  const now = values({ '/headamp/000/gain': 40, '/ch/03/mix/fader': -20 })
  expect(texts(now, [], gains)).toEqual([expect.stringContaining('입력 게인')])
})

test('채널 뮤트는 참고로만 알리고, 종류가 기타인 토크백은 뺀다', () => {
  const v = values({ '/ch/01/mix/on': false, '/ch/02/mix/on': false, '/ch/05/mix/fader': -90 })
  expect(texts(v, [strip('ch/02', '토크백', '기타')])).toEqual([
    '- 채널 뮤트: 채널 1 설교',
    '- 페이더가 맨 아래인 채널: 채널 5 보컬 2',
  ])
})

test('씬 이름을 읽어도 전체를 다시 읽지 않고, 씬을 부르면 다시 읽는다', async () => {
  const phases: string[] = []
  client.on('status', (s) => phases.push(s.phase))
  expect(await Promise.all([client.scene(), client.scene()])).toEqual([
    '00 가상 믹서',
    '00 가상 믹서',
  ])
  expect(phases).toEqual([])
  sim.load([['/ch/01/mix/fader', -20]])
  await vi.waitFor(() => expect(phases).toContain('syncing'))
  await ready()
  expect(client.values.get('/ch/01/mix/fader')).toBeCloseTo(-20, 1)
  expect(sim.writes).toEqual([])
})

test('믹서가 씬을 알려 주지 않으면 빈 글', async () => {
  sim.drop = (address) => address.startsWith('/-show')
  expect(await client.scene()).toBe('')
})

test('지금 하고 있거나 오늘 다음에 있을 예배를 고른다', () => {
  const slots = [
    { day: 0, start: '11:00', end: '12:30', name: '2부' },
    { day: 0, start: '09:00', end: '10:30', name: '1부' },
    { day: 3, start: '19:30', end: '21:00', name: '' },
  ]
  // 2026-12-27 은 주일
  const at = (h: number, m: number, day = 27) =>
    slotNext(slots, new Date(2026, 11, day, h, m))?.name
  expect(at(8, 0)).toBe('1부')
  expect(at(10, 29)).toBe('1부')
  expect(at(10, 30)).toBe('2부')
  expect(at(12, 30)).toBeUndefined()
  expect(at(8, 0, 28)).toBeUndefined()
  expect(slots.map(slotText)).toEqual(['2부(일 11:00)', '1부(일 09:00)', '예배(수 19:30)'])
})

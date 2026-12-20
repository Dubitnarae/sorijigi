import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { StripInfo, Values } from '../packages/shared/mixer.ts'
import { X32Client } from '../apps/desktop/src/mixer/client.ts'
import { gainsIn, precheck } from '../apps/desktop/src/state/precheck.ts'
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
  expect(texts(values(), [], gainsIn(values()))).toEqual([])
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
  expect(found[0]).toContain('메인 소리가 꺼져')
  expect(found[1]).toMatch(/뮤트 그룹 2.*보컬 1/)
  expect(found[2]).toMatch(/DCA 7 설교: 뮤트.*채널 1 설교/)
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
  const base = gainsIn(values())
  const now = values({ '/headamp/000/gain': 31, '/headamp/001/gain': 30, '/ch/03/preamp/trim': -7 })
  const found = texts(now, [], base)
  expect(found).toHaveLength(2)
  expect(found[0]).toMatch(/채널 1 설교 입력 게인: 기준보다 6.0 dB 높습니다/)
  expect(found[1]).toMatch(/채널 3 .*7.0 dB 낮습니다/)
  expect(texts(now)).toEqual([])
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

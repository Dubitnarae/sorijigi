// Phase 6: 예배 모드, 프리셋, AI 없는 진단, 배우기 설명, 변경 요약. AI 키는 넣지 않는다.
import { once } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { lessons } from '../packages/shared/learn.ts'
import type {
  Chat,
  ChatItem,
  Place,
  Report,
  ServerMessage,
  Shared,
  StripInfo,
  Symptom,
} from '../packages/shared/mixer.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import type { ChangeEngine } from '../apps/desktop/src/engine/engine.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { ServiceMode, slotKey } from '../apps/desktop/src/state/service.ts'
import { startSim, type Scene, type Sim } from '../tools/x32-sim/sim.ts'

const VOCAL = '/ch/04/mix/fader'
let sim: Sim
let db: Db
let server: Awaited<ReturnType<typeof startServer>>

async function join(url: string, pin?: string) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = {
    chats: 0,
    chat: {} as Chat,
    shared: {} as Shared,
    reports: [] as Report[],
    ready: false,
  }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'chat') Object.assign(seen, { chat: m.chat, chats: seen.chats + 1 })
    if (m.t === 'shared') seen.shared = m.shared
    if (m.t === 'reports') seen.reports = m.reports
    if ((m.t === 'state' || m.t === 'delta') && m.status) seen.ready = m.status.phase === 'ready'
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: any; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  if (pin) expect((await call('login', '기기', pin)).error).toBeUndefined()
  return { seen, call }
}
let pc: Awaited<ReturnType<typeof join>>
const boot = async () => {
  server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    aiURL: 'http://127.0.0.1:1', // 인터넷이 끊긴 것과 같다
  })
  pc = await join(server.url)
  await vi.waitFor(() => expect(pc.seen.ready).toBe(true), { timeout: 4000 })
}
const volunteer = async () => {
  await pc.call('savePin', 'volunteer', '2468')
  expect((await pc.call('setRemote', true)).error).toBeUndefined()
  return join(server.remoteURL()!, '2468')
}
const strip = (id: string, patch: Partial<StripInfo>) =>
  pc.call('saveStrip', {
    id,
    name: '',
    kind: '',
    grp: '',
    place: '',
    protected: false,
    memo: '',
    ...patch,
  })
/** 장면을 틀고 미터가 쌓일 때까지 기다린다 */
const play = async (scene: Scene, ms = 300) => {
  sim.scene = scene
  await new Promise((r) => setTimeout(r, ms))
}
const press = async (symptom: Symptom, place: Place | '' = '', target = ''): Promise<ChatItem> => {
  expect((await pc.call('diagnose', { symptom, place }, target)).error).toBeUndefined()
  return pc.seen.chat.items.at(-1)!
}
const options = (i: ChatItem) =>
  i.proposal?.options.map((o) => o.items.map((x) => [x.address, x.to])) ?? []
const near = (v: number) => expect.closeTo(v, 0)

beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  await boot()
})
afterEach(() => {
  server.close()
  sim.close()
  db.close()
})

test('인터넷과 AI 없이: 누르면 카드가 뜨고, 승인해야 바뀌고, 되돌릴 수 있다', async () => {
  await play('buried')
  const item = await press('buried')
  expect(item).toMatchObject({ role: 'ai', proposal: { status: 'open' } })
  expect(options(item)[1]).toContainEqual([VOCAL, near(2)])
  expect(sim.writes).toEqual([])
  expect((await pc.call('applyProposal', item.id, 1, false)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(2, 1)
  const { log } = pc.seen.chat.items.at(-1)!.proposal!
  expect((await pc.call('undo', log)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(0, 1)
  expect((await pc.call('change', [{ address: VOCAL, value: 3 }])).value.ok).toBe(true)
  // 글로 묻는 AI 만 안 된다
  expect((await pc.call('ask', '안녕', false)).error).toContain('모델')
})

test('한 번 더: 되돌리지 않고 같은 소리를 다시 진단하며, 한도에 걸리면 할 일을 알린다', async () => {
  await play('normal')
  const first = await press('quiet', '', 'ch/04')
  expect(first.rule).toMatchObject({ target: 'ch/04' })
  expect((await pc.call('applyProposal', first.id, 0, false)).value.ok).toBe(true)
  const once = sim.get(VOCAL) as number
  expect(once).toBeGreaterThan(0)
  // 화면의 「조금 나아졌어요, 한 번 더」가 부르는 것과 같다
  const { quick, target } = first.rule!
  let next = await press(quick.symptom, quick.place, target)
  expect((await pc.call('saveOutcome', first.id, 'more')).error).toBeUndefined()
  expect(pc.seen.chat.items.find((i) => i.id === first.id)!.proposal!.outcome).toBe('more')
  expect(sim.get(VOCAL)).toBeCloseTo(once, 1)
  expect(next.proposal).toBeDefined()
  for (let n = 0; n < 5 && next.proposal; n++) {
    expect((await pc.call('applyProposal', next.id, 0, false)).value.ok).toBe(true)
    next = await press(quick.symptom, quick.place, target)
  }
  expect(sim.get(VOCAL)).toBeGreaterThan(once)
  expect(next.proposal).toBeUndefined()
  expect(next.text).toMatch(/30초쯤 뒤에.*믹서 본체에서/s)
})

test('대화가 한꺼번에 여러 번 바뀌어도 화면에는 한 번만, 답보다 먼저 보낸다', async () => {
  await new Promise((r) => setTimeout(r, 100))
  const before = pc.seen.chats
  expect((await press('buried')).role).not.toBe('user')
  expect(pc.seen.chats).toBe(before + 1)
})

test('보컬이 묻혀요: 꺼져 있으면 마이크 전원보다 꺼진 이유를 먼저 알린다', async () => {
  for (const n of [3, 4, 5]) sim.set(`/ch/0${n}/grp/dca`, 0b10000)
  sim.set('/ch/06/mix/on', false)
  sim.set('/dca/5/on', false)
  await play('normal')
  const item = await press('buried')
  expect(item.text).toMatch(/^보컬이 모두 꺼져 있습니다/)
  expect(item.text).toContain('DCA 5 뮤트: 채널 3 인도자, 채널 4 보컬 1, 채널 5 보컬 2')
  expect(item.text).toContain('채널 뮤트: 채널 6 보컬 3')
  expect(item.text).not.toContain('배터리')
  // 켜져 있는데 소리가 없는 보컬이 섞여 있으면 그것도 뒤에 알린다
  await strip('ch/20', { name: '새신자', kind: '보컬' })
  const some = (await press('buried')).text
  expect(some).toMatch(/^보컬 일부가 꺼져 있습니다[^]*배터리/)
  // 하나라도 들리면 카드를 주고 꺼진 이유는 함께 적는다
  sim.set('/ch/06/mix/on', true)
  await play('normal', 100)
  const card = await press('buried')
  expect(card.proposal).toBeTruthy()
  expect(card.text).toContain('DCA 5 뮤트')
})

test('잘 안 들려요: 채널을 되묻고, 꺼짐·내려감·무신호를 구분한다', async () => {
  const asked = await press('quiet', '뒤')
  expect(asked.rule!.targets).toContainEqual({ id: 'ch/04', label: '채널 4 보컬 1' })
  expect(asked.proposal).toBeUndefined()

  sim.set('/ch/04/grp/dca', 0b100)
  sim.set('/ch/04/grp/mute', 0b10)
  sim.set('/ch/04/mix/on', false)
  sim.set('/dca/3/on', false)
  sim.set('/config/mute/2', true)
  await play('dead')
  const off = await press('quiet', '뒤', 'ch/04')
  expect(off.proposal!.options[0].effect).toContain('뮤트를 풀면')
  expect(options(off)[0]).toEqual([
    ['/ch/04/mix/on', true],
    ['/dca/3/on', true],
    ['/config/mute/2', false],
  ])
  expect(off.proposal!.options[0].caution).toBe(true)

  sim.set('/ch/05/mix/fader', -90)
  await play('dead', 100)
  expect(options(await press('quiet', '', 'ch/05'))[0]).toEqual([['/ch/05/mix/fader', near(-24)]])

  // 앞 장면의 소리가 남지 않게 새로 연결한다
  await pc.call('connect', '127.0.0.1')
  await vi.waitFor(() => expect(pc.seen.ready).toBe(true), { timeout: 4000 })
  await play('dead')
  const dead = await press('quiet', '', 'ch/01')
  expect(dead.text).toContain('배터리')
  expect(dead.proposal).toBeUndefined()

  sim.set('/main/st/mix/on', false)
  await play('dead', 100)
  expect((await press('quiet')).text).toContain('관리자가 메인')
  expect(sim.writes).toEqual([])
})

test('너무 커요: 채널이나 DCA 를 내리고, 이미 내려가 있으면 다른 원인을 알린다', async () => {
  sim.set('/ch/07/grp/dca', 1)
  await play('normal')
  const item = await press('loud', '앞', 'ch/07')
  expect(options(item)).toEqual([[['/ch/07/mix/fader', near(-3)]], [['/dca/1/fader', near(-2)]]])
  expect(item.text).toContain('생소리')
  sim.set('/ch/07/mix/fader', -60)
  await play('normal', 100)
  expect((await press('loud', '', 'ch/07')).text).toContain('이미')
})

test('무대: 누구의 모니터인지 묻고 그 센드만 바꾼다', async () => {
  expect((await press('quiet', '무대', 'ch/04')).text).toContain('채널 맵')
  await strip('bus/01', { name: '인도자', kind: '모니터' })
  await strip('bus/02', { name: '드럼', kind: '모니터' })
  sim.set('/ch/04/mix/02/level', -10)
  await play('normal')
  const asked = await press('quiet', '무대', 'ch/04')
  expect(asked.rule!.targets!.map((t) => t.id)).toEqual(['ch/04 bus/01', 'ch/04 bus/02'])
  const item = await press('quiet', '무대', 'ch/04 bus/02')
  expect(options(item)).toEqual([[['/ch/04/mix/02/level', near(-7)]]])
  expect(item.proposal!.options[0].caution).toBe(true)
})

test('찌그러져요: 게인을 내리고 페이더로 크기를 맞춘다', async () => {
  expect((await press('clip')).proposal).toBeUndefined()
  await play('clip', 600)
  const item = await press('clip')
  expect(item.text).toContain('킥')
  expect(options(item)[0]).toEqual([
    ['/headamp/006/gain', near(22)],
    ['/ch/07/mix/fader', near(3)],
  ])
  // 찌그러지는 동안에는 사람도 그 입력을 더 올릴 수 없고, 다른 채널은 된다
  const gain = async (n: string) => {
    const address = `/headamp/${n}/gain`
    return pc.call('change', [{ address, value: Number(sim.get(address)) + 1 }])
  }
  expect((await gain('006')).value.text).toContain('찌그러지고')
  expect((await gain('002')).value.ok).toBe(true)
})

test('하울링: 조금 전에 올린 것을 먼저 내리고, 울리는 주파수만 깎는 카드도 준다', async () => {
  await pc.call('change', [{ address: VOCAL, value: 4 }])
  await play('feedback', 1700)
  const item = await press('feedback')
  expect(item.text).toMatch(/2\d\d\d Hz/)
  const [back, eq] = options(item)
  expect(back).toEqual([[VOCAL, near(0)]])
  expect(eq.map(([a]) => a)).toEqual(['/ch/04/eq/3/f', '/ch/04/eq/3/q', '/ch/04/eq/3/g'])
  expect(eq[2][1]).toBeCloseTo(-3, 0)
  // 예배 중에는 EQ 주파수를 바꾸는 카드가 안전 규칙에 걸려 빠진다
  await pc.call('setService', true)
  expect(JSON.stringify(options(await press('feedback')))).not.toContain('/eq/')
})

test('하울링: 조금 전에 푼 뮤트 그룹은 글로 알리고 그 안의 마이크를 먼저 의심한다', async () => {
  for (const c of ['04', '05']) sim.set(`/ch/${c}/grp/mute`, 0)
  sim.set('/ch/05/grp/mute', 1 << 1)
  sim.set('/ch/05/mix/fader', -5) // 그룹이 아니면 더 큰 채널 4 가 먼저다
  sim.set('/config/mute/2', true)
  await play('feedback', 1700)
  await pc.call('change', [{ address: '/config/mute/2', value: false }], true)
  const item = await press('feedback')
  expect(item.text).toMatch(/뮤트 그룹 2에서 다시 소리 나는 것: .*보컬 2/)
  const cards = options(item).flat()
  expect(cards.map(([a]) => a)).not.toContain('/config/mute/2')
  expect(cards[0][0]).toBe('/ch/05/mix/fader')
})

test('하울링: 켜져 있는데 소리가 없는 마이크를 알려 주고, 꺼진 것은 빼며, 뒤쪽 문제는 스피커를 먼저 보게 한다', async () => {
  // 앞 장면의 소리가 남지 않게 새로 연결한다
  sim.scene = 'dead'
  await pc.call('connect', '127.0.0.1')
  await vi.waitFor(() => expect(pc.seen.ready).toBe(true), { timeout: 4000 })
  await play('dead')
  expect((await press('feedback')).text).toMatch(/소리가 없는 마이크: .*설교/)
  expect((await press('quiet', '뒤', 'ch/04')).text).toContain('스피커 방향')
  expect((await press('quiet', '앞', 'ch/04')).text).not.toContain('스피커 방향')
  sim.set('/ch/01/mix/on', false)
  await play('dead', 100)
  expect((await press('feedback')).text).not.toContain('소리가 없는 마이크')
})

test('방송: 송출 버스가 없으면 알려 주고, 있으면 크기를 본다', async () => {
  expect((await press('broadcast')).text).toContain('채널 맵')
  await strip('bus/16', { name: '유튜브', kind: '방송 송출' })
  await play('normal')
  expect(options(await press('quiet', '방송'))).toEqual([[['/bus/16/mix/fader', near(2)]]])
  expect(options(await press('broadcast'))).toHaveLength(2)
  sim.set('/bus/16/mix/on', false)
  await play('normal', 100)
  expect(options(await press('broadcast'))).toEqual([[['/bus/16/mix/on', true]]])
})

test('방송: 스테레오로 짝지은 버스는 한 카드로 같이 움직이고 같이 되돌린다', async () => {
  await strip('bus/11', { kind: '방송 송출' })
  await strip('bus/12', { kind: '방송 송출' })
  await play('normal')
  // 짝짓지 않았으면 따로따로
  expect(options(await press('quiet', '방송'))).toHaveLength(2)

  sim.set('/config/buslink/11-12', true)
  await play('normal', 100)
  const pair = (v: number) => [
    ['/bus/11/mix/fader', near(v)],
    ['/bus/12/mix/fader', near(v)],
  ]
  const item = await press('broadcast')
  expect(item.proposal!.options.map((o) => o.title)).toEqual([
    '방송 전체(버스 11·12) 올리기',
    '방송 전체(버스 11·12) 내리기',
  ])
  expect(options(item)).toEqual([pair(2), pair(-2)])
  expect((await pc.call('applyProposal', item.id, 1, false)).value.ok).toBe(true)
  for (const n of [11, 12]) expect(sim.get(`/bus/${n}/mix/fader`)).toBeCloseTo(-2, 1)
  const { log } = pc.seen.chat.items.at(-1)!.proposal!
  expect((await pc.call('undo', log)).value).toMatchObject({ ok: true })
  for (const n of [11, 12]) expect(sim.get(`/bus/${n}/mix/fader`)).toBeCloseTo(0, 1)

  for (const n of [11, 12]) sim.set(`/bus/${n}/mix/on`, false)
  await play('normal', 100)
  expect(options(await press('broadcast'))).toEqual([
    [
      ['/bus/11/mix/on', true],
      ['/bus/12/mix/on', true],
    ],
  ])
})

test('무대 하울링: 누구 모니터인지 묻고 페이더 대신 보내는 양을 줄인다', async () => {
  await strip('bus/01', { name: '인도자', kind: '모니터' })
  await strip('bus/02', { name: '드럼', kind: '모니터' })
  sim.set('/ch/04/mix/02/level', -5)
  await play('feedback', 1700)
  const asked = await press('feedback', '무대')
  expect(asked.text).toContain('모니터로 보내는 양부터')
  expect(asked.rule!.targets!.map((t) => t.id)).toEqual(['bus/01', 'bus/02'])
  expect(JSON.stringify(options(asked))).not.toContain('fader')
  const item = await press('feedback', '무대', 'bus/02')
  expect(options(item)[0]).toEqual([['/ch/04/mix/02/level', near(-8)]])
  expect(item.rule!.targets).toBeUndefined()
  expect((await press('feedback', '무대', 'bus/01')).text).toContain('거의 보내지 않고')
  // 방금 올린 것은 묻기 전에 먼저 준다
  await pc.call('change', [{ address: VOCAL, value: 4 }])
  const back = await press('feedback', '무대')
  expect(options(back)[0]).toEqual([[VOCAL, near(0)]])
  expect(back.rule!.targets).toHaveLength(2)
})

test('무대에서 안 들려요: 마이크나 모니터가 꺼져 있으면 올리기 대신 그것을 켜게 한다', async () => {
  await strip('bus/01', { name: '인도자', kind: '모니터' })
  sim.set('/ch/04/mix/on', false)
  sim.set('/bus/01/mix/on', false)
  await play('normal')
  const muted = await press('quiet', '무대', 'ch/04')
  expect(muted.text).toContain('채널 뮤트')
  expect(options(muted)).toEqual([[['/ch/04/mix/on', true]]])
  sim.set('/ch/04/mix/on', true)
  await play('normal', 100)
  expect(options(await press('quiet', '무대', 'ch/04'))).toEqual([[['/bus/01/mix/on', true]]])
})

test('방송: 꺼졌거나 방송으로 안 보내는 마이크를 이름으로 알리고, 찌그러지면 방송을 본다', async () => {
  await strip('bus/16', { name: '유튜브', kind: '방송 송출' })
  for (const ch of ['01', '02', '03', '04', '05', '06']) sim.set(`/ch/${ch}/mix/16/level`, 0)
  sim.set('/ch/01/mix/16/on', false)
  sim.set('/ch/02/mix/on', false)
  await play('normal')
  const { text } = await press('quiet', '방송')
  expect(text).toMatch(/방송으로 거의 보내지 않는 마이크: 채널 1 설교\./)
  expect(text).toMatch(/꺼져 있는 마이크: 채널 2 사회\./)
  const clip = await press('clip', '방송')
  expect(clip.text).toContain('알맞은 크기')
  expect(JSON.stringify(clip.proposal?.options.map((o) => o.title) ?? [])).not.toContain('올리기')
})

test('전체가 다 그래요: 메인을 보고 할 일을 알리며, 예배 중에는 믹서 본체를 가리킨다', async () => {
  await play('normal')
  const ids = (await press('loud')).rule!.targets!.map((t) => t.id)
  expect(ids.slice(0, 3)).toEqual(['all', 'unsure', 'ch/01'])
  const all = await press('loud', '', 'all')
  expect(all.proposal).toBeUndefined()
  expect(all.text).toContain('관리자')
  sim.set('/main/st/mix/fader', -30)
  await play('normal', 100)
  expect((await press('quiet', '', 'all')).text).toMatch(/메인 페이더가 .*-30/)
  // 모르겠으면 몇 개로 좁혀 준다
  sim.set('/ch/08/mix/fader', 6)
  await play('normal', 100)
  const few = (await press('loud', '', 'unsure')).rule!.targets!
  expect(few[0].id).toBe('ch/08')
  expect(few).toHaveLength(6)
  sim.set('/ch/09/mix/on', false)
  await play('normal', 100)
  expect((await press('quiet', '', 'unsure')).rule!.targets![0].id).toBe('ch/09')

  await pc.call('setService', true)
  expect((await press('quiet', '', 'all')).text).toContain('믹서 본체')
  sim.set('/main/st/mix/on', false)
  await play('normal', 100)
  const off = (await press('quiet')).text
  expect(off).toContain('믹서 본체')
  expect(off).not.toContain('관리자가 메인을 켜야')
})

test('뮤트 그룹을 풀 때는 누구 소리가 켜지는지 채널 맵 이름으로 묻고, 켤 때는 묻지 않는다', async () => {
  await strip('ch/04', { name: '김집사' })
  sim.set('/ch/04/grp/mute', 1)
  await play('normal', 100)
  const at = '/config/mute/1'
  expect((await pc.call('change', [{ address: at, value: true }])).value.ok).toBe(true)
  expect((await pc.call('change', [{ address: at, value: false }])).value).toMatchObject({
    need: 'confirm',
    text: expect.stringContaining('김집사'),
  })
})

test('보호한 채널이 묶인 DCA 와 뮤트 그룹도 카드로 만들지 않되, 사람은 끌 수 있다', async () => {
  await strip('ch/01', { protected: true })
  sim.set('/ch/01/grp/dca', 0b1000000)
  await play('normal')
  const loud = await press('loud', '', 'ch/01')
  expect(loud.proposal).toBeUndefined()
  expect(loud.text).not.toContain('AI')
  const at = '/dca/7/on'
  expect((await pc.call('change', [{ address: at, value: false }])).value.ok).toBe(true)
  await play('normal', 100)
  const off = await press('quiet', '', 'ch/01')
  expect(off.proposal).toBeUndefined()
  expect(off.text).toMatch(/DCA 7.*뮤트를 눌러/)
})

test('짝지은 버스는 보호와 30초 한도도 함께 본다', async () => {
  const helper = await volunteer()
  sim.set('/config/buslink/11-12', true)
  await play('normal', 100)
  const put = (n: number, value: number) =>
    pc.call('change', [{ address: `/bus/${n}/mix/fader`, value }])
  expect((await put(11, 4)).value.ok).toBe(true)
  expect((await put(12, 6)).value.ok).toBe(true)
  expect((await put(11, 9)).value.text).toContain('30초')
  await strip('bus/11', { protected: true })
  await new Promise((r) => setTimeout(r, 2100)) // 「조작 중」이 풀릴 때까지
  const r = await helper.call('change', [{ address: '/bus/12/mix/fader', value: -5 }])
  expect(r.value.text).toContain('관리자만')
})

test('보내는 양을 바꾸는 카드는 버스의 쓰임에 맞게 묻는다', async () => {
  await strip('bus/01', { name: '인도자', kind: '모니터', place: '무대 왼쪽' })
  await play('normal')
  sim.set('/ch/04/mix/01/level', -10)
  await play('normal', 100)
  const item = await press('quiet', '무대', 'ch/04')
  const r = await pc.call('applyProposal', item.id, 0, false)
  expect(r.value.text).toMatch(/인도자.*무대 왼쪽/)
})

test('보호한 채널은 카드로 만들지 않고 이유를 알리며, 이상한 요청은 거절한다', async () => {
  await strip('ch/04', { protected: true })
  await play('normal')
  const item = await press('loud', '', 'ch/04')
  expect(item.proposal).toBeUndefined()
  expect(item.text).toContain('보호')
  expect(item.text).not.toContain('AI')
  sim.set(VOCAL, -40)
  await play('normal', 100)
  expect((await press('quiet', '', 'ch/04')).text).toMatch(/페이더가 .*내려가[^]*관리자/)
  expect((await pc.call('diagnose', { symptom: 'constructor', place: '' })).error).toBeTruthy()
  expect((await pc.call('diagnose', null)).error).toBeTruthy()
  // 없는 채널이면 다시 고르게 한다
  expect((await press('loud', '', 'ch/99')).rule!.targets).toBeTruthy()
})

test('예배 모드: 한도가 줄고 메인이 잠기며, 봉사자는 켤 수만 있다', async () => {
  const helper = await volunteer()
  expect((await helper.call('setService', true)).error).toBeUndefined()
  await vi.waitFor(() => expect(pc.seen.shared.service).toBe(true))
  expect((await helper.call('setService', false)).error).toContain('관리자')
  expect((await pc.call('snapshots')).value[0].reason).toBe('예배 모드를 켤 때')
  expect((await pc.call('change', [{ address: VOCAL, value: 5 }])).value.text).toContain('3 dB')
  const main = [{ address: '/main/st/mix/fader', value: -1 }]
  expect((await pc.call('change', main, true)).value.text).toContain('예배 모드')
  // 앱을 다시 켜도 이어진다
  server.close()
  await boot()
  expect(pc.seen.shared.service).toBe(true)
  await pc.call('setService', false)
  expect((await pc.call('change', main, true)).value.ok).toBe(true)
})

test('시간표: 시작과 끝에만 바꾸고, 중간에 끈 것은 존중한다', () => {
  const slots = [
    { day: 0, start: '09:00', end: '10:30', name: '1부' },
    { day: 0, start: '10:30', end: '12:30', name: '2부' },
  ]
  const at = (time: string, day = 20) => new Date(`2026-12-${day}T${time}:00`)
  expect(slotKey(slots, at('08:59'))).toBe('')
  expect(slotKey(slots, at('10:00', 21))).toBe('')
  const calls: [boolean, number][] = []
  const engine = { service: false, takeSnapshot: vi.fn() } as unknown as ChangeEngine
  const make = () =>
    new ServiceMode({
      db,
      engine,
      slots: () => slots,
      onChange: (on, since) => calls.push([on, since]),
    })
  let mode = make()
  mode.tick(at('08:00'))
  expect(calls).toEqual([])
  mode.tick(at('09:00'))
  expect(engine.service).toBe(true)
  mode.set(false)
  mode.tick(at('09:30'))
  expect(engine.service).toBe(false)
  // 이어진 예배는 앞 예배를 마치고 새로 시작한다
  mode.set(true, at('09:40').getTime())
  calls.length = 0
  mode.tick(at('10:30'))
  expect(calls).toEqual([
    [false, at('09:40').getTime()],
    [true, at('10:30').getTime()],
  ])
  // 예배 중에 앱이 꺼졌다가 끝난 뒤에 켜져도 꺼진다
  engine.service = false
  mode = make()
  expect(engine.service).toBe(true)
  mode.tick(at('13:00'))
  expect(engine.service).toBe(false)
  // 손으로 켠 것은 시간표와 관계없이 켜져 있다
  mode.set(true)
  mode.tick(at('13:01'))
  expect(engine.service).toBe(true)
})

test('예배 모드: 끝나기 5분 전에 알려 15분씩 늦출 수 있고, 켜고 잊은 것은 6시간 뒤 끈다', () => {
  const slots = [
    { day: 0, start: '09:00', end: '10:30', name: '1부' },
    { day: 0, start: '11:00', end: '12:30', name: '2부' },
  ]
  const at = (time: string) => new Date(`2026-12-20T${time}:00`)
  const calls: [boolean, number][] = []
  const engine = { service: false, takeSnapshot: vi.fn() } as unknown as ChangeEngine
  const onChange = (on: boolean, since: number) => void calls.push([on, since])
  const mode = new ServiceMode({ db, engine, slots: () => slots, onChange })
  expect(() => mode.extend(at('08:00'))).toThrow('꺼져')
  mode.tick(at('09:00'))
  expect(mode.ending(at('10:24'))).toBe(false)
  expect(mode.ending(at('10:25'))).toBe(true)
  mode.extend(at('10:26'))
  expect(mode.ending(at('10:27'))).toBe(false)
  mode.tick(at('10:31'))
  expect(engine.service).toBe(true)
  // 늦춘 뒤에도 또 늦출 수 있고, 다음 예배가 시작되면 새로 시작한다
  expect(mode.ending(at('10:41'))).toBe(true)
  mode.extend(at('10:41'))
  mode.tick(at('10:59'))
  expect(engine.service).toBe(true)
  mode.tick(at('11:00'))
  expect(calls.at(-1)).toEqual([true, at('11:00').getTime()])
  mode.tick(at('12:30'))
  expect(engine.service).toBe(false)
  expect(mode.ending(at('12:30'))).toBe(false)

  mode.set(true, at('13:00').getTime())
  mode.tick(at('18:59'))
  expect(engine.service).toBe(true)
  expect(mode.ending(at('18:59'))).toBe(true)
  mode.tick(at('19:00'))
  expect(engine.service).toBe(false)

  // 예배 조금 전에 손으로 켠 것은 이어서 보고, 아침부터 켜져 있던 것은 끝내고 새로 시작한다
  for (const [from, starts] of [
    ['08:30', 1],
    ['05:30', 2],
  ] as const) {
    calls.length = 0
    mode.set(true, at(from).getTime())
    mode.tick(at('09:00'))
    expect(
      calls.filter(([on]) => on),
      from,
    ).toHaveLength(starts)
    mode.set(false)
    mode.tick(at('10:30'))
  }
})

test('저장하지 못해도 예배 모드는 켜지고, 저장은 다음에 다시 한다', () => {
  const slots = [{ day: 0, start: '09:00', end: '10:30', name: '1부' }]
  const at = (time: string) => new Date(`2026-12-20T${time}:00`)
  let full = true
  const flaky = {
    ...db,
    setSetting(key: string, value: string) {
      if (full) throw new Error('database or disk is full')
      db.setSetting(key, value)
    },
  }
  const engine = { service: false, takeSnapshot: vi.fn() } as unknown as ChangeEngine
  const mode = new ServiceMode({ db: flaky, engine, slots: () => slots, onChange: () => {} })
  mode.tick(at('09:00'))
  expect(engine.service).toBe(true)
  mode.set(false)
  expect(engine.service).toBe(false)
  mode.set(true)
  full = false
  mode.tick(at('09:01'))
  expect(JSON.parse(db.getSetting('service')!)).toMatchObject({
    on: true,
    slot: expect.stringContaining('09:00'),
  })
})

test('시간표 저장: 잘못된 칸은 거절하고, 지금이 예배 시간이면 바로 켠다', async () => {
  const day = new Date().getDay()
  for (const bad of [
    { day: 7, start: '09:00', end: '10:00' },
    { day, start: '9시', end: '10:00' },
    { day, start: '23:00', end: '01:00' },
  ])
    expect((await pc.call('saveSlots', [bad])).error).toBeTruthy()
  await pc.call('saveSlots', [{ day, start: '00:00', end: '23:59', name: '온종일' }])
  expect(pc.seen.shared).toMatchObject({ service: true, slots: [{ name: '온종일' }] })
})

test('프리셋: 범위만 담고, 차이를 보여 준 뒤 되돌린다. 예배 중에는 막는다', async () => {
  const EQ = '/ch/04/eq/1/g'
  const SEND = '/ch/04/mix/03/level'
  sim.set(SEND, -10)
  await play('normal', 100)
  expect((await pc.call('savePreset', '주일 2부', 'mix')).error).toBeUndefined()
  expect((await pc.call('savePreset', '  ', 'mix')).error).toBeTruthy()
  expect((await pc.call('savePreset', 'x', '없음')).error).toBeTruthy()
  sim.set(VOCAL, -20)
  sim.set(EQ, 6)
  sim.set(SEND, -30)
  sim.set('/headamp/000/phantom', false)
  await play('normal', 100)
  const [{ id }] = (await pc.call('presets')).value
  expect((await pc.call('presetDiff', id)).value).toEqual([
    { address: VOCAL, from: near(-20), to: near(0) },
  ])
  await pc.call('setService', true)
  expect((await pc.call('loadPreset', id)).error).toContain('예배 모드')
  expect(sim.writes).toEqual([])
  await pc.call('setService', false)
  // 목록을 본 뒤 달라졌으면 바꾸지 않고 다시 보게 한다
  const seen = (await pc.call('presetDiff', id)).value
  sim.set('/ch/05/mix/on', false)
  await play('normal', 100)
  expect((await pc.call('loadPreset', id, seen)).value).toMatchObject({
    ok: false,
    text: expect.stringContaining('다시'),
  })
  expect(sim.writes).toEqual([])
  sim.set('/ch/05/mix/on', true)
  sim.set(VOCAL, -20.02) // 화면에서 같아 보이면 달라진 것이 아니다
  await play('normal', 100)
  expect((await pc.call('loadPreset', id, seen)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(0, 1)
  expect(sim.get(EQ)).toBeCloseTo(6, 1)
  expect(sim.get('/headamp/000/phantom')).toBe(false)
  expect((await pc.call('history')).value[0].reason).toBe('프리셋: 주일 2부')

  const helper = await volunteer()
  expect((await helper.call('savePreset', 'x', 'all')).error).toContain('관리자')
  expect((await helper.call('deletePreset', id)).error).toContain('관리자')
  expect((await helper.call('presetDiff', id)).error).toBeUndefined()

  // 백업 파일로 옮길 수 있고, 잘못된 내용은 받지 않는다
  await pc.call('savePreset', '전체', 'all')
  const file = (await pc.call('exportAll')).value
  const bad = JSON.parse(file)
  bad.presets[0].data['/headamp/000/phantom'] = true
  expect((await pc.call('importAll', JSON.stringify(bad))).error).toContain('프리셋')
  await pc.call('deletePreset', id)
  expect((await pc.call('presets')).value).toHaveLength(1)
  expect((await pc.call('importAll', file)).error).toBeUndefined()
  expect((await pc.call('presets')).value).toHaveLength(2)
  // 옛 백업에는 프리셋이 없다. 그때는 지금 것을 둔다
  const { presets: _, slots: __, ...old } = JSON.parse(file)
  await pc.call('importAll', JSON.stringify(old))
  expect((await pc.call('presets')).value).toHaveLength(2)
})

test('예배가 끝나면 남은 변화만 모아 요약을 남긴다', async () => {
  expect((await pc.call('handover')).value).toBeNull()
  // 바꾼 것이 없으면 빈 요약으로 지난 것을 덮지 않는다
  expect((await pc.call('makeHandover', false)).error).toContain('바꾼 것이 없습니다')
  expect((await pc.call('handover')).value).toBeNull()
  await pc.call('change', [{ address: '/ch/01/mix/fader', value: 1 }])
  await new Promise((r) => setTimeout(r, 5))
  await pc.call('setService', true)
  await pc.call('change', [{ address: VOCAL, value: 2 }])
  const r = await pc.call('change', [{ address: '/ch/05/mix/fader', value: -5 }])
  await pc.call('undo', r.value.entry.id)
  await pc.call('setService', false)
  const { text } = (await pc.call('handover')).value
  expect(text).toContain('채널 4 보컬 1 페이더: 0 dB → +2 dB')
  expect(text).toContain('되돌린 것 1번')
  // 되돌린 것과 예배 전에 바꾼 것은 달라진 것으로 세지 않는다
  expect(text).not.toMatch(/채널 5|채널 1 /)
  expect((await pc.call('makeHandover', false)).value.text).toContain('채널 1 설교 페이더')
  // AI 로 다듬다 실패해도 모아 둔 글은 남는다
  expect((await pc.call('makeHandover', true)).error).toContain('모델')
  expect((await pc.call('handover')).value.text).toContain('채널 4')
})

test('빠른 버튼으로 온 신고는 바로 진단할 수 있다', async () => {
  await pc.call('report', '무시되는 글', { symptom: 'loud', place: '뒤' })
  await pc.call('report', '에어컨 소리', { symptom: '없음', place: '' })
  expect(pc.seen.reports).toMatchObject([
    { text: '뒤에서 들었을 때: 너무 커요', quick: { symptom: 'loud', place: '뒤' } },
    { text: '에어컨 소리' },
  ])
  expect(pc.seen.reports[1].quick).toBeUndefined()
})

test('배우기: 카드가 만지는 모든 항목에 설명이 있다', () => {
  const titles = (a: string) => lessons([a]).map((l) => l.title)
  expect(titles('/headamp/000/gain')).toEqual(['입력 게인'])
  expect(titles('/ch/04/eq/on')).toEqual(['음색 조절(EQ)'])
  expect(titles('/ch/04/preamp/hpon')[0]).toContain('저음')
  expect(titles('/ch/04/mix/03/level')[0]).toContain('센드')
  expect(titles('/dca/1/on')[0]).toContain('DCA')
  expect(titles('/config/mute/1')[0]).toContain('뮤트')
  expect(lessons(['/ch/04/mix/fader', '/bus/16/mix/fader'])).toHaveLength(1)
})

test('씬: 봉사자는 정해 둔 씬만 부르고, 예배마다 정하는 것은 관리자만 한다', async () => {
  const helper = await volunteer()
  await pc.call('saveSlots', [
    { day: 0, start: '09:00', end: '10:00', name: '1부', scene: 1 },
    { day: 0, start: '11:00', end: '12:00', name: '2부', scene: 500 },
  ])
  // 믹서에 없는 번호는 버린다
  await vi.waitFor(() =>
    expect(helper.seen.shared.slots.map((s) => s.scene)).toEqual([1, undefined]),
  )
  expect((await helper.call('setSlotScene', '0 11:00', 2)).error).toContain('관리자')
  expect((await pc.call('setSlotScene', '0 13:00', 2)).error).toContain('없는 예배')
  expect((await helper.call('scenes')).value).toContainEqual({ n: 2, name: 'SUNDAY 2' })
  const load = (n: number) => ({ do: 'load', n, name: `SUNDAY ${n}` })
  expect((await helper.call('runScene', load(2), true)).value).toMatchObject({ need: 'no' })
  expect((await helper.call('runScene', load(1), true)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(-5, 1)
  expect((await helper.call('runScene', { do: 'erase', n: 1 })).error).toBeTruthy()
  await pc.call('setSlotScene', '0 09:00', null)
  expect(pc.seen.shared.slots[0]).not.toHaveProperty('scene')
}, 15_000)

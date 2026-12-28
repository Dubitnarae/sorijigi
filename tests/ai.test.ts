import { once } from 'node:events'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type {
  AiSettings,
  Chat,
  ChatItem,
  Provider,
  ServerMessage,
  Shared,
} from '../packages/shared/mixer.ts'
import { explain } from '../apps/desktop/src/ai/providers.ts'
import { TOOLS } from '../apps/desktop/src/ai/tools.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'
import { startFakeAi, type Say } from './fake-ai.ts'

const VOCAL = '/ch/04/mix/fader'
const card = (changes: unknown, more: object[] = [], title = '보컬 1번 올리기'): Say => ({
  text: '보컬이 반주보다 작습니다.',
  calls: [
    {
      name: 'propose_changes',
      input: {
        options: [{ title, reason: '작아서', effect: '또렷해집니다', changes }, ...more],
      },
    },
  ],
})
const up2 = [{ address: VOCAL, value: '2' }]

let sim: Sim
let db: Db
let ai: Awaited<ReturnType<typeof startFakeAi>>
let server: Awaited<ReturnType<typeof startServer>>
let brain: (turn: number, seen: any) => Say
let chat: Chat
let shared: Shared
let call: (name: string, ...args: unknown[]) => Promise<{ value?: any; error?: string }>
let ready = false

const boot = async () => {
  server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    find: async () => [],
    secret: {
      seal: (t) => [...t].toReversed().join(''),
      open: (t) => [...t].toReversed().join(''),
    },
    aiURL: ai.url,
    recheckMs: 50,
  })
  const ws = new WebSocket(server.url.replace('http', 'ws'), { origin: server.url })
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ready = false
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'chat') chat = m.chat
    if (m.t === 'shared') shared = m.shared
    if ((m.t === 'state' || m.t === 'delta') && m.status) ready = m.status.phase === 'ready'
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  call = (name, ...args) =>
    new Promise((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  await vi.waitFor(() => expect(ready).toBe(true), { timeout: 4000 })
}
const settings = (provider: Provider): AiSettings => ({
  fast: { provider, model: `${provider}-x`, price: [10, 50] },
  precise: null,
  backups: [],
  monthlyLimit: 10,
  hideNames: false,
  note: '',
})
const use = async (provider: Provider = 'claude', patch: Partial<AiSettings> = {}) => {
  expect((await call('saveAiKey', provider, 'sk-test')).error).toBeUndefined()
  expect((await call('saveAi', { ...settings(provider), ...patch })).error).toBeUndefined()
}
/** 묻고 답이 끝날 때까지 기다린 뒤 마지막 글 */
const ask = async (text = '보컬이 묻혀요'): Promise<ChatItem> => {
  const before = chat.items.at(-1)?.id ?? 0
  const r = await call('ask', text, false)
  if (r.error) throw new Error(r.error)
  await vi.waitFor(
    () => {
      expect(chat.busy).toBe(false)
      expect(chat.items.at(-1)!.id).toBeGreaterThan(before + 1)
    },
    { timeout: 4000 },
  )
  return chat.items.at(-1)!
}
const last = () => chat.items.at(-1)!

beforeEach(async () => {
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  brain = () => card(up2)
  ai = await startFakeAi((turn, seen) => brain(turn, seen))
  await boot()
})
afterEach(() => {
  server.close()
  ai.close()
  sim.close()
  db.close()
})

const all: Provider[] = ['claude', 'openai', 'gemini']
test.each(all)(
  '%s: 도구로 살펴보고 카드를 만들며, 누르기 전에는 믹서에 아무것도 쓰지 않는다',
  async (provider) => {
    brain = (turn) =>
      turn === 1
        ? {
            calls: [
              { name: 'get_channels', input: { find: ['보컬'] } },
              { name: 'get_spectrum_summary', input: {} },
            ],
          }
        : card(up2)
    await use(provider)
    const item = await ask()
    expect(item.proposal).toMatchObject({ status: 'open' })
    expect(item.proposal!.options[0]).toMatchObject({ caution: false, canHalve: true })
    expect(ai.requests[0].key).toContain('sk-test')
    expect(ai.requests[1].results).toHaveLength(2)
    expect(ai.requests[1].results[0]).toContain(VOCAL)
    expect(sim.writes).toEqual([])

    expect((await call('applyProposal', item.id, 0, false)).value.ok).toBe(true)
    expect(sim.get(VOCAL)).toBeCloseTo(2, 1)
    expect(new Set(sim.writes)).toEqual(new Set([VOCAL]))
    expect(last().proposal).toMatchObject({ status: 'applied', chosen: 0, by: '방송실 PC' })
    // 같은 카드를 다시 누르면 막힌다
    expect((await call('applyProposal', item.id, 0, false)).error).toContain('이미')
    expect((await call('history')).value[0]).toMatchObject({ source: 'proposal' })
    // 요금: 두 번 불러 (1000 × 10 + 100 × 50) / 100만 씩
    expect(chat.spent).toBeCloseTo(0.03, 5)
  },
)

test.each(all)('%s: 모델 목록·연결 시험·거절·오류', async (provider) => {
  await use(provider)
  expect((await call('aiModels', provider)).value).toEqual([
    { claude: 'claude-x', openai: 'gpt-x', gemini: 'gemini-x' }[provider],
  ])
  brain = () => ({ text: '됩니다' })
  expect((await call('testAi', settings(provider).fast)).value).toBeGreaterThanOrEqual(0)
  brain = () => ({ refuse: true })
  expect(await ask()).toMatchObject({ role: 'note', text: expect.stringContaining('답하지 않았') })
  brain = () => ({ status: 401 })
  expect((await ask()).text).toContain('API 키가 맞지')
  expect((await call('testAi', settings(provider).fast)).error).toContain('API 키가 맞지')
})

test('분당 한도를 잔액 문제로 잘못 안내하지 않는다', () => {
  const quota = 'You exceeded your current quota, please check your plan and billing details.'
  expect(explain({ status: 429, message: quota })).toContain('사용 한도')
  expect(explain({ status: 400, message: 'Your credit balance is too low' })).toContain('잔액')
})

test('키는 잠가서 저장하고 화면과 내보내기에 내주지 않는다', async () => {
  await use()
  expect(db.getSetting('aiKey.claude')).toBe('tset-ks')
  expect(shared.aiKeys).toEqual(['claude'])
  expect(JSON.stringify(shared) + (await call('exportAll')).value).not.toMatch(/sk-test|tset-ks/)
  expect((await call('saveAiKey', 'claude', '한글 키')).error).toBeTruthy()
  await call('saveAiKey', 'claude', '')
  expect(shared.aiKeys).toEqual([])
  expect((await ask()).text).toContain('API 키를 넣어')
})

test('절반만 적용하고, 되돌린 결과를 알려 주면 다음 질문에 들어간다', async () => {
  await use()
  const { id } = await ask()
  await call('applyProposal', id, 0, true)
  expect(sim.get(VOCAL)).toBeCloseTo(1, 1)
  const { log } = last().proposal!
  expect((await call('undo', log)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(0, 1)
  await call('saveOutcome', id, 'same')
  brain = () => ({ text: '다른 방법을 볼게요.' })
  await ask('그대로예요')
  const sent = JSON.stringify(ai.requests.at(-1)!.body.messages)
  expect(sent).toContain('절반만 적용함, 그대로라고 함')
})

test('안전 규칙에 걸리면 이유를 AI에게 돌려주고, 고친 카드만 띄운다', async () => {
  const bad: [unknown, string][] = [
    [[{ address: VOCAL, value: '9' }], '6 dB'],
    [[{ address: '/main/st/mix/fader', value: '-2' }], 'AI 제안'],
    [[{ address: '/headamp/000/phantom', value: 'false' }], 'AI 제안'],
    [[{ address: '/config/routing/IN/1-8', value: 'A1-8' }], '바꿀 수 없는'],
    [[{ address: '/ch/20/mix/fader', value: '2' }], '들어오는 소리가 없는'],
    [
      ['mix/fader', 'preamp/trim', 'eq/1/g', 'eq/2/g', 'eq/3/g'].map((leaf) => ({
        address: `/ch/04/${leaf}`,
        value: '-1',
      })),
      '4가지',
    ],
    [[{ address: VOCAL, value: '0' }], '이미 그 값'],
    ['엉뚱한 글', 'changes'],
  ]
  brain = (turn) => (turn <= bad.length ? card(bad[turn - 1][0]) : card(up2))
  await use()
  // 무신호는 미터가 있어야 안다
  await new Promise((r) => setTimeout(r, 300))
  // 한 질문에 8번까지만 오가므로 두 번에 나눠 묻는다
  expect((await ask()).text).toContain('정리하지 못했')
  const item = await ask()
  expect(item.proposal!.options[0].items[0]).toMatchObject({
    address: VOCAL,
    to: expect.closeTo(2, 1),
  })
  const replies = ai.requests.flatMap((r) => r.results)
  bad.slice(0, 7).forEach(([, why], i) => expect(replies[i], why).toContain(why))
  expect(sim.writes).toEqual([])
})

test('올려도 들리지 않는 제안은 돌려보내고, 들릴 만큼 올리거나 내리는 것은 된다', async () => {
  const send = '/ch/04/mix/16/level'
  brain = (turn) => card([{ address: send, value: turn === 1 ? '-87' : '-27' }])
  await use()
  expect((await ask()).proposal!.options[0].items[0]).toMatchObject({
    address: send,
    to: expect.closeTo(-27, 0),
  })
  expect(JSON.stringify(ai.requests.flatMap((r) => r.results))).toContain('거의 들리지 않습니다')
  sim.set(VOCAL, -28)
  await new Promise((r) => setTimeout(r, 100))
  brain = () => card([{ address: VOCAL, value: '-32' }], [], '보컬 1번 내리기')
  expect((await ask()).proposal!.options[0].items[0].to).toBeCloseTo(-32, 0)
})

test('거의 내려가 있던 페이더를 겨우 들릴까 말까 한 값으로 올리면 정할 값을 알려 돌려보낸다', async () => {
  sim.set(VOCAL, -60)
  sim.set('/ch/05/mix/fader', -31)
  await use()
  brain = (turn) => card([{ address: VOCAL, value: turn === 1 ? '-29.98' : '-24' }])
  await vi.waitFor(async () =>
    expect((await ask()).proposal!.options[0].items[0]).toMatchObject({
      from: expect.closeTo(-60, 0),
      to: expect.closeTo(-24, 0),
    }),
  )
  expect(JSON.stringify(ai.requests.at(-1)!.results)).toContain('-24 dB로 정하세요')
  // 원래 그 근처였으면 조금만 올려도 된다
  brain = () => card([{ address: '/ch/05/mix/fader', value: '-29' }])
  expect((await ask()).proposal!.options[0].items[0].to).toBeCloseTo(-29, 0)
})

test('적은 말과 반대로 움직이거나, 쓰는 음색 칸을 멀리 옮기는 제안은 돌려보낸다', async () => {
  sim.set(VOCAL, -4)
  sim.set('/ch/04/eq/2/g', -6)
  sim.set('/ch/04/eq/2/f', 1000)
  await new Promise((r) => setTimeout(r, 100))
  const refused: string[] = []
  const tries: [string, unknown][] = [
    ['보컬 2 dB 내리기', [{ address: VOCAL, value: '-2' }]],
    ['날카로운 소리 줄이기', [{ address: '/ch/04/eq/2/f', value: '3000' }]],
    ['날카로운 소리 줄이기', [{ address: '/ch/04/eq/2/type', value: 'HShv' }]],
    ['날카로운 소리 줄이기', [{ address: '/ch/04/eq/2/f', value: '1100' }]],
  ]
  brain = (turn, seen) => {
    if (turn > 1) refused.push(seen.results[0])
    const [title, changes] = tries[turn - 1]
    const options = [{ title, reason: '이유', effect: '효과', changes }]
    return { calls: [{ name: 'propose_changes', input: { options } }] }
  }
  await use()
  const item = await ask()
  expect(refused).toHaveLength(3)
  expect(refused[0]).toMatch(/내리.*커집니다/)
  expect(refused[1]).toContain('빈 칸')
  expect(refused[2]).toContain('빈 칸')
  expect(item.proposal!.options[0].items[0]).toMatchObject({ address: '/ch/04/eq/2/f' })
})

test('게이트·압축·메인 보내기를 참고로 알려 주고, 6시간 지난 대화는 보내지 않는다', async () => {
  sim.set('/ch/01/gate/on', true)
  sim.set('/ch/01/mix/st', false)
  await new Promise((r) => setTimeout(r, 100))
  brain = (turn) =>
    turn === 1
      ? { calls: [{ name: 'get_channels', input: { find: ['ch/01'] } }] }
      : { text: '봤습니다.' }
  await use()
  await ask('설교 말끝이 잘려요')
  expect(ai.requests[1].results[0]).toContain('"/ch/01/gate/on":true')
  expect(JSON.stringify(ai.requests[0])).toContain('메인 보내기 꺼짐')

  brain = () => ({ text: '네.' })
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 7 * 3600_000)
  await ask('오늘 첫 질문')
  vi.restoreAllMocks()
  const sent = JSON.stringify(ai.requests.at(-1)!.body.messages)
  expect(sent).toContain('오늘 첫 질문')
  expect(sent).not.toContain('말끝이')
})

test('짝지은 버스는 한쪽만 말해도 두 쪽을 같은 값으로 카드에 넣고 같이 되돌린다', async () => {
  const [left, right] = ['/bus/11/mix/fader', '/bus/12/mix/fader']
  const items = async () =>
    (await ask()).proposal!.options[0].items.map((i) => [i.address, Math.round(+i.to)])
  await use()
  brain = () => card([{ address: right, value: '2' }])
  expect(await items()).toEqual([[right, 2]])
  sim.set('/config/buslink/11-12', true)
  await new Promise((r) => setTimeout(r, 100))
  expect(await items()).toEqual([
    [right, 2],
    [left, 2],
  ])
  // 서로 다른 값을 적었으면 먼저 적은 쪽을 따른다
  brain = () =>
    card([
      { address: left, value: '1' },
      { address: right, value: '2' },
    ])
  expect(await items()).toEqual([
    [left, 1],
    [right, 1],
  ])
  const { id } = last()
  expect((await call('applyProposal', id, 0, false)).value.ok).toBe(true)
  for (const a of [left, right]) expect(sim.get(a)).toBeCloseTo(1, 1)
  expect((await call('undo', last().proposal!.log)).value.ok).toBe(true)
  for (const a of [left, right]) expect(sim.get(a)).toBeCloseTo(0, 1)
})

test('어느 DCA에 무엇이 묶였는지 알려 주고, 사람에게 DCA를 묻는 되묻기는 돌려보낸다', async () => {
  sim.set('/ch/07/grp/dca', 1)
  await use()
  brain = (turn) =>
    turn === 1
      ? {
          calls: [
            {
              name: 'ask_user_choice',
              input: { question: '드럼은 DCA 몇 번인가요?', choices: ['DCA 1', 'DCA 2'] },
            },
          ],
        }
      : card(up2)
  expect((await ask('드럼 소리 줄여 줘')).proposal).toBeDefined()
  expect(JSON.stringify(ai.requests[0].body.messages)).toContain('묶인 것 ch/07')
  expect(JSON.stringify(ai.requests[1].results)).toContain('DCA가 무엇인지 모릅니다')
})

test('카드가 뜬 뒤 같은 값이 바뀌면 만료되고, 다른 값이 바뀌면 그대로다', async () => {
  await use()
  const { id } = await ask()
  sim.set('/ch/05/mix/fader', -5)
  await new Promise((r) => setTimeout(r, 100))
  expect(last().proposal!.status).toBe('open')
  sim.set(VOCAL, -5)
  await vi.waitFor(() => expect(last().proposal!.status).toBe('expired'))
  expect((await call('applyProposal', id, 0, false)).error).toContain('그사이')
  expect(sim.writes).toEqual([])
})

test('주의 제안은 한 번 더 묻고, 거절하면 적용할 수 없다', async () => {
  brain = () => card([{ address: '/ch/04/mix/03/level', value: '-18' }])
  sim.set('/ch/04/mix/03/level', -20)
  await use()
  const { id, proposal } = await ask()
  expect(proposal!.options[0].caution).toBe(true)
  expect((await call('applyProposal', id, 0, false)).value).toMatchObject({ need: 'confirm' })
  expect(last().proposal!.status).toBe('open')
  expect(sim.writes).toEqual([])
  await call('rejectProposal', id)
  expect(last().proposal!.status).toBe('rejected')
  expect((await call('applyProposal', id, 0, false, true)).error).toBeTruthy()
  expect(sim.writes).toEqual([])
})

test('되묻기 버튼, 그리고 앱을 다시 켜면 대화는 남고 열린 카드는 만료된다', async () => {
  brain = () => ({
    calls: [{ name: 'ask_user_choice', input: { question: '어디서요?', choices: ['앞', '뒤'] } }],
  })
  await use()
  expect(await ask()).toMatchObject({ text: '어디서요?', choices: ['앞', '뒤'] })
  brain = () => card(up2)
  const { id } = await ask('뒤')
  server.close()
  await boot()
  expect(chat.items).toHaveLength(4)
  expect(last().proposal!.status).toBe('expired')
  await call('newChat')
  expect(chat.items).toEqual([])
  // 지운 대화의 번호를 다시 쓰지 않는다
  expect((await ask()).id).toBeGreaterThan(id)
})

test('월 한도를 넘으면 부르지 않고, 실패하면 다른 모델을 권한다', async () => {
  const other = {
    provider: 'gemini' as const,
    model: 'gemini-x',
    price: [1, 1] as [number, number],
  }
  await use('claude', { precise: other })
  brain = () => ({ status: 400 })
  expect((await ask('묻혀요')).retry).toEqual({ text: '묻혀요', precise: true })
  await call('saveAi', { ...settings('claude'), monthlyLimit: 0 })
  const before = ai.requests.length
  expect((await ask()).text).toContain('한도')
  expect(ai.requests.length).toBe(before)
})

const FREE: [number, number] = [0, 0]
test('한도에 걸리면 다음 모델이 답하고, 걸린 모델은 잠시 쉰다', async () => {
  const lite = { provider: 'gemini' as const, model: 'lite', price: FREE }
  const flash = { ...lite, model: 'flash' }
  await use('gemini', { fast: lite, backups: [flash], monthlyLimit: 0 })
  const asked = () => ai.requests.map((r) => r.path.match(/(lite|flash)/)![0])
  brain = (_, seen) => (seen.path.includes('lite') ? { status: 429 } : card(up2))
  const item = await ask()
  expect(item).toMatchObject({ model: 'flash', proposal: { status: 'open' } })
  expect(asked()).toEqual(['lite', 'flash'])
  // 쉬는 동안에는 바로 다음 모델로 간다
  await ask()
  expect(asked()).toEqual(['lite', 'flash', 'flash'])
  // 모두 안 되면 이유와 함께 빠른 버튼을 알려 준다
  brain = () => ({ status: 503 })
  expect((await ask()).text).toContain('빠른 버튼')
  // 모두 쉬고 있으면 그래도 처음부터 물어본다. 되면 다시 쓴다
  ai.requests.length = 0
  brain = () => ({ text: '네' })
  expect(await ask()).toMatchObject({ model: 'lite', text: '네' })
  expect(asked()).toEqual(['lite'])
  expect(chat.spent).toBe(0)
})

test('예비 모델이 있으면 재시도 없이 바로 넘어가고, 같은 대화를 보내며, 실제로 실패한 이유를 알린다', async () => {
  const quick = settings('claude').fast!
  const lite = { provider: 'gemini' as const, model: 'lite', price: FREE }
  const paths = () => ai.requests.map((r) => (r.path.includes('lite') ? 'lite' : r.path))
  const reset = () => call('saveAi', { ...settings('claude'), backups: [lite] })
  await use('gemini')
  await use('claude', { backups: [lite] })
  // 첫 모델이 답하지 못하는 사이에 누른 빠른 버튼이 질문 뒤에 끼지 않는다
  brain = (_, seen) => {
    if (seen.path.includes('lite')) return { text: '네' }
    void call('diagnose', { symptom: 'buried', place: '' })
    return { status: 503 }
  }
  await call('ask', '보컬이 묻혀요', false)
  await vi.waitFor(() => expect(chat.busy).toBe(false), { timeout: 4000 })
  expect(paths()).toEqual(['/v1/messages', 'lite'])
  const sent = ai.requests[1].body.contents.at(-1)
  expect(sent.role).toBe('user')
  expect(sent.parts[0].text).toMatch(/^보컬이 묻혀요\n\[지금 상태\]/)
  // 빠른 모델은 30초만 기다린다
  expect(ai.requests[0].seconds).toBe(30)

  // 빈 답은 막은 것이 아니므로 다음 모델에 묻는다
  await reset()
  brain = (_, seen) => (seen.path.includes('lite') ? { text: '네' } : {})
  expect(await ask()).toMatchObject({ role: 'ai', model: 'lite' })

  // 예비 모델의 키가 없으면 빼고, 그 때문에 엉뚱한 안내가 나오지 않는다
  await call('saveAiKey', 'gemini', '')
  brain = () => ({ status: 401 })
  for (const _ of [1, 2]) expect((await ask()).text).toContain('API 키가 맞지')
  // 한도 때문에 건너뛴 것보다 쉬고 있는 모델의 이유가 먼저다
  await call('saveAiKey', 'gemini', 'sk-test')
  const paid = { ...lite, price: [1, 1] as [number, number] }
  await call('saveAi', { ...settings('gemini'), fast: lite, backups: [quick, paid] })
  brain = () => ({ status: 503 })
  await ask()
  ai.requests.length = 0
  expect((await ask()).text).toContain('서버가 바쁩니다')
})

test('한 칸만 정했으면 어느 쪽으로 물어도 그 모델이 답하고, 같은 모델을 다시 권하지 않는다', async () => {
  const { fast } = settings('claude')
  await use('claude', { fast: null, precise: fast })
  brain = () => ({ text: '네' })
  expect(await ask()).toMatchObject({ role: 'ai', text: '네' })
  expect(ai.requests[0].seconds).toBe(60)
  brain = () => ({ status: 400 })
  expect((await ask()).retry).toBeUndefined()
})

test('Gemini 의 빈 답은 거절이 아니고, 막은 것만 거절로 알린다', async () => {
  await use('gemini')
  brain = () => ({})
  expect((await ask()).text).toContain('빈 답')
  brain = () => ({ refuse: true })
  expect((await ask()).text).toContain('답하지 않았')
})

test('꺼진 것을 올리는 제안은 돌려보내고, 함께 켜면 카드가 된다', async () => {
  await use()
  sim.set('/ch/04/mix/on', false)
  sim.set('/ch/05/eq/on', false)
  sim.set('/ch/05/preamp/hpon', false)
  sim.set('/ch/05/mix/01/on', false)
  sim.set('/ch/05/mix/01/level', -10)
  sim.set('/dca/2/on', false)
  await new Promise((r) => setTimeout(r, 200))
  const bad: [object, string][] = [
    [{ address: VOCAL, value: '2' }, '채널 뮤트'],
    [{ address: '/ch/05/eq/2/g', value: '-2' }, 'EQ'],
    [{ address: '/ch/05/preamp/hpf', value: '110' }, '저음 잘라내기'],
    [{ address: '/ch/05/mix/01/level', value: '-8' }, '보내기가 꺼져'],
    [{ address: '/dca/2/fader', value: '2' }, '꺼져 있어'],
  ]
  const on = [
    { address: '/ch/04/mix/on', value: 'true' },
    { address: VOCAL, value: '2' },
  ]
  const start = ai.requests.length
  brain = (turn) => {
    const o = bad[turn - 1 - start]
    return o ? card([o[0]], [], '소리 맞추기') : card(on)
  }
  expect((await ask()).proposal!.options[0].items).toHaveLength(2)
  const replies = ai.requests.flatMap((r) => r.results)
  bad.forEach(([, why], i) => expect(replies[i], why).toContain(why))
  // 꺼진 채로 내리는 것은 켤 때를 위한 준비라 막지 않는다
  brain = () => card([{ address: VOCAL, value: '-3' }], [], '내리기')
  expect((await ask()).proposal).toBeDefined()
})

test('한 채널에 겹쳐 올리는 제안은 합으로 막고, 서로 상쇄하면 통과한다', async () => {
  await use()
  const gain = '/headamp/003/gain'
  const now = Number(sim.get(gain))
  const both = (g: number, f: number) => [
    { address: gain, value: String(now + g) },
    { address: VOCAL, value: String(f) },
  ]
  brain = (turn) => card(turn === 1 ? both(3, 5) : both(-3, 3), [], '크기 맞추기')
  expect((await ask()).proposal!.options[0].items).toHaveLength(2)
  expect(ai.requests[1].results[0]).toContain('모두 더해 8 dB')
  // 내려가 있던 페이더가 들리는 데까지 올라오는 폭은 세지 않는다
  sim.set(VOCAL, -60)
  await new Promise((r) => setTimeout(r, 200))
  brain = () => card(both(2, -27), [], '올리기')
  expect((await ask()).proposal).toBeDefined()
})

test('번호뿐인 버스·뮤트 그룹으로 되묻지 않게 하되, 이름을 숨기면 막지 않는다', async () => {
  const pick = (choices: string[]): Say => ({
    calls: [{ name: 'ask_user_choice', input: { question: '누구 모니터인가요?', choices } }],
  })
  await use()
  brain = (turn) =>
    turn === 1 ? pick(['버스 3', '뮤트 그룹 2']) : pick(['무대 왼쪽 싱어(버스 3)', '드럼'])
  expect((await ask()).choices).toEqual(['무대 왼쪽 싱어(버스 3)', '드럼'])
  expect(ai.requests[1].results[0]).toContain('번호를 모릅니다')
  await use('claude', { hideNames: true })
  brain = () => pick(['버스 3', '버스 4'])
  expect((await ask()).choices).toEqual(['버스 3', '버스 4'])
})

test('답을 막거나 사람이 멈추면 다음 모델로 넘기지 않고, 유료 한도가 차면 무료로 넘어간다', async () => {
  const free = { provider: 'gemini' as const, model: 'gemini-x', price: FREE }
  await use('gemini')
  await use('claude', { backups: [free] })
  brain = () => ({ refuse: true })
  expect((await ask()).text).toContain('답하지 않았')
  expect(ai.requests).toHaveLength(1)
  brain = () => ({ hang: true })
  await call('ask', '하나', false)
  await vi.waitFor(() => expect(ai.requests).toHaveLength(2))
  await call('stopAi')
  await vi.waitFor(() => expect(chat.busy).toBe(false))
  expect(ai.requests).toHaveLength(2)
  brain = () => ({ text: '네' })
  await call('saveAi', { ...settings('claude'), backups: [free], monthlyLimit: 0 })
  expect((await ask()).model).toBe('gemini-x')
  const many = Array(4).fill(free)
  expect((await call('saveAi', { ...settings('claude'), backups: many })).error).toContain('3개')
})

test('무료 모델에도 이름을 보내고, 숨기기를 켜면 앞선 답과 빠른 버튼 글에 든 이름도 지운다', async () => {
  const strip = {
    id: 'ch/04',
    kind: '보컬',
    grp: '',
    place: '철수자리',
    memo: '',
    protected: false,
  }
  await call('saveStrip', { ...strip, name: '김철수' })
  brain = () => ({ text: '채널 4 김철수가 작습니다.' })
  await use()
  await ask('보컬이 작아요')
  expect(JSON.stringify(ai.requests)).toContain('김철수')
  await call('diagnose', { symptom: 'quiet', place: '' }, 'ch/04')
  await vi.waitFor(() => expect(last().rule).toBeTruthy())
  ai.requests.length = 0
  await use('gemini', {
    fast: { provider: 'gemini', model: 'gemini-x', price: FREE },
    note: '울림',
  })
  await ask('아직 작아요')
  expect(JSON.stringify(ai.requests[0].body)).toMatch(
    /김철수[^]*우리 교회 메모|우리 교회 메모[^]*김철수/,
  )
  ai.requests.length = 0
  await use('gemini', {
    fast: { provider: 'gemini', model: 'gemini-x', price: FREE },
    note: '울림',
    hideNames: true,
  })
  await ask('아직 작아요')
  const sent = JSON.stringify(ai.requests.map((r) => r.body))
  expect(sent).toContain('채널 4')
  expect(sent).toContain('ch/04 | 보컬')
  expect(sent).not.toMatch(/김철수|철수자리|우리 교회 메모/)
})

test('이름을 숨길 때 질문 속 이름은 똑같이 적혀 있으면 번호로 바꾸고, 여러 곳이면 모두 적는다', async () => {
  const strip = { kind: '', grp: '', place: '', memo: '', protected: false }
  const map = [
    { id: 'ch/05', name: '싱어 3', kind: '보컬' },
    { id: 'ch/08', name: '인도자', kind: '보컬' },
    { id: 'ch/19', name: '인도자', kind: '보컬' },
    { id: 'ch/20', name: '설교' },
    { id: 'ch/21', name: '3' },
    { id: 'bus/02', name: '', place: '인도자', kind: '모니터' },
  ]
  for (const s of map) await call('saveStrip', { ...strip, ...s })
  await use('claude', { hideNames: true })
  brain = () => ({ text: '네' })
  const sent = async (text: string) => {
    await ask(text)
    return JSON.stringify(ai.requests.at(-1)!.body.messages)
  }
  expect(await sent('싱어 3이 안 들려요. 인도자 모니터도 작대요')).toContain(
    '싱어 3(채널 5)이 안 들려요. 인도자 모니터(버스 2)도 작대요',
  )
  expect(await sent('싱어 3번이 커요')).toContain('싱어 3번(채널 5)이 커요')
  expect(JSON.stringify(ai.requests.at(-1)!.body)).toContain('짐작하지 말고 번호로 되묻는다')
  // 다른 낱말의 앞부분, 숫자뿐인 이름은 그대로
  expect(await sent('인도자가 작고 설교자는 3 dB 커요. 싱어 34는요?')).toContain(
    '인도자(채널 3 또는 채널 8 또는 채널 19 또는 버스 2 또는 DCA 6)가 작고 설교자는 3 dB 커요. 싱어 34는요?',
  )
  // 화면의 대화에는 쓴 그대로 남는다
  expect(chat.items.some((i) => i.text.includes('싱어 3이 안 들려요'))).toBe(true)
  await use('claude')
  expect(await sent('싱어 3이 안 들려요')).toContain('싱어 3이 안 들려요')
  expect(JSON.stringify(ai.requests.at(-1)!.body)).not.toContain('짐작하지 말고 번호로 되묻는다')
})

test('한 번에 하나만 묻고, 멈출 수 있다', async () => {
  brain = () => ({ hang: true })
  await use()
  await call('ask', '하나', false)
  expect((await call('ask', '둘', false)).error).toContain('답하는 중')
  expect((await call('newChat')).error).toBeTruthy()
  await vi.waitFor(() => expect(ai.requests).toHaveLength(1))
  await call('stopAi')
  await vi.waitFor(() => expect(chat.busy).toBe(false))
  expect(last().text).toContain('멈췄')
  expect((await call('ask', '', false)).error).toBeTruthy()
})

test('이름 숨기기를 켜면 믹서·채널 맵 이름과 바꾼 사람이 나가지 않는다', async () => {
  const strip = { id: 'ch/04', kind: '보컬', grp: '싱어', place: '철수자리', protected: false }
  await call('saveStrip', { ...strip, name: '김철수', memo: '영희메모' })
  await call('change', [{ address: VOCAL, value: 1 }])
  const tools = [
    { name: 'get_channels', input: { find: ['ch/04', '보컬'] } },
    { name: 'get_recent_changes', input: {} },
    ...card([{ address: VOCAL, value: '30' }]).calls!,
  ]
  brain = (turn) => (turn % 2 ? { calls: tools } : { text: '네' })
  await use('claude', { note: '울림이 큰 예배당' })
  await ask('소리가 작아요')
  const before = JSON.stringify(ai.requests.map((r) => r.body))
  for (const name of ['김철수', '철수자리', '영희메모', '방송실 PC', '스네어', '울림이 큰 예배당'])
    expect(before).toContain(name)

  await call('newChat')
  ai.requests.length = 0
  await call('saveAi', { ...settings('claude'), hideNames: true, note: '울림이 큰 예배당' })
  await ask('소리가 작아요')
  const after = JSON.stringify(
    ai.requests.map((r) => [r.body.system.split('## 증상 사전')[0], r.body.messages]),
  )
  for (const name of ['김철수', '철수자리', '영희메모', '방송실 PC', '울림이 큰 예배당'])
    expect(after).not.toContain(name)
  expect(after).toContain('싱어')
  expect(ai.requests[1].results[2]).toContain('6 dB')
})

test('변경 요약을 AI 가 다시 쓰되, 모아 둔 사실은 남기고 이름 숨기기를 지킨다', async () => {
  const strip = { id: 'ch/04', kind: '보컬', grp: '', place: '', memo: '', protected: false }
  await call('saveStrip', { ...strip, name: '김철수' })
  await call('change', [{ address: VOCAL, value: 1 }])
  await call('makeHandover', false)
  await use()
  await call('saveAi', { ...settings('claude'), hideNames: true })
  brain = () => ({ text: '보컬을 조금 올렸습니다.' })
  const { value } = await call('makeHandover', true)
  expect(value).toMatchObject({ ai: '보컬을 조금 올렸습니다.' })
  expect(value.text).toContain('김철수')
  const sent = JSON.stringify(ai.requests.at(-1)!.body)
  expect(sent).toContain('채널 4 페이더')
  expect(sent).not.toContain('김철수')
  brain = () => ({ status: 500 })
  expect((await call('makeHandover', true)).error).toContain('서버가 바쁩니다')
  expect((await call('handover')).value.ai).toBe('보컬을 조금 올렸습니다.')
})

test('적용하고 조금 뒤 소리를 다시 재서 카드에 적고, 되돌렸으면 적지 않는다', async () => {
  await use()
  // 미터가 쌓여야 잴 수 있다
  await new Promise((r) => setTimeout(r, 200))
  const { id } = await ask()
  await call('applyProposal', id, 0, false)
  await vi.waitFor(() => expect(last().proposal!.check?.text).toContain('메인'))
  brain = () => ({ text: '네' })
  await ask('어때요?')
  expect(JSON.stringify(ai.requests.at(-1)!.body.messages)).toContain('다시 재 보니')
  brain = () => card([{ address: VOCAL, value: '0' }], [], '보컬 1번 내리기')
  const again = await ask()
  await call('applyProposal', again.id, 0, false)
  await call('undo', last().proposal!.log)
  await new Promise((r) => setTimeout(r, 200))
  expect(last().proposal!.check).toBeUndefined()
})

test('알려 준 결과는 새 대화와 재시작 뒤에도 AI 가 보고, 숨기면 이름 없이 간다', async () => {
  const strip = { id: 'ch/04', kind: '보컬', grp: '', place: '', memo: '', protected: false }
  await call('saveStrip', { ...strip, name: '김철수' })
  await use()
  brain = () => card(up2, [], '김철수 올리기')
  const { id } = await ask('김철수가 안 들려요')
  await call('applyProposal', id, 0, true)
  await call('saveOutcome', id, 'more')
  await call('saveOutcome', id, 'better')
  await call('newChat')
  server.close()
  await boot()
  brain = () => ({ text: '네' })
  await ask('다시 안 들려요')
  const past = () => ai.requests.at(-1)!.body
  // 절반만 적용한 값과 마지막에 알려 준 결과 하나만
  expect(past().system).toMatch(
    /김철수가 안 들려요.*김철수 올리기 \(\/ch\/04\/mix\/fader 0 → 1\): 좋아졌/,
  )
  expect(past().system).not.toContain('모자란다고')
  await use('claude', { hideNames: true })
  await ask('또 안 들려요')
  const sent = JSON.stringify(past())
  expect(sent).toContain('좋아졌다고 함')
  expect(sent).toContain('채널 4가 안 들려요')
  expect(sent).not.toContain('김철수')
})

test('장비와 증상 사전은 이름을 숨겨도 가되 채널 이름은 번호로 바뀐다', async () => {
  const strip = { id: 'ch/04', kind: '보컬', grp: '', place: '', memo: '', protected: false }
  await call('saveStrip', { ...strip, name: '김철수' })
  const church = {
    gear: '메인은 앰프가 따로 있음. 김철수는 무선',
    symptoms: [{ say: '유아실이 조용해요', todo: '벽의 손잡이 확인' }],
  }
  expect((await call('saveChurch', church)).error).toBeUndefined()
  expect(shared.church).toEqual(church)
  const wrong = { ...church, symptoms: [{ say: '증상만', todo: ' ' }] }
  expect((await call('saveChurch', wrong)).error).toContain('모두 적어')
  expect((await call('saveChurch', { gear: 1, symptoms: null })).error).toBeTruthy()
  expect(shared.church).toEqual(church)
  await use('claude', { hideNames: true })
  brain = () => ({ text: '네' })
  await ask('안녕하세요')
  const sent = JSON.stringify(ai.requests.at(-1)!.body)
  expect(sent).toContain('앰프가 따로 있음. 채널 4는 무선')
  expect(sent).toContain('유아실이 조용해요 → 벽의 손잡이 확인')
})

test('꽂힌 구멍·끼운 장치·마이크 전원·게이트 기준을 알려 준다', async () => {
  sim.set('/ch/17/config/name', '무선')
  sim.set('/ch/17/insert/on', true)
  sim.set('/ch/17/insert/sel', 'FX7L')
  sim.set('/ch/17/gate/on', true)
  sim.set('/ch/17/gate/thr', -60)
  sim.set('/bus/03/config/name', '무대')
  await new Promise((r) => setTimeout(r, 200))
  brain = (turn) =>
    turn === 1
      ? { calls: [{ name: 'get_channels', input: { find: ['ch/17'] } }] }
      : { text: '봤습니다.' }
  await use()
  await ask('말끝이 잘려요')
  const state = JSON.stringify(ai.requests[0].body.messages)
  expect(state).toMatch(/ch\/17 \| 무선 \| 무대 박스\(AES50 A\) 입력 1 \| 끼운 장치 FX7L/)
  expect(state).toMatch(/ch\/01 \| 설교 \| 본체 입력 1 \| 마이크 전원\(48V\) 켜짐/)
  expect(state).toMatch(/bus\/03 \| 무대 \| 출력 3/)
  expect(state).toContain('출력 7·출력 8')
  expect(ai.requests[1].results[0]).toContain('"/ch/17/gate/thr":-60')
})

test('기다리는 동안 무엇을 하는지 알리고, 끝나면 지운다', async () => {
  const free = { provider: 'gemini' as const, model: 'gemini-x', price: FREE }
  await use('gemini')
  await use('claude', { backups: [free] })
  brain = (turn) =>
    turn === 1
      ? { calls: [{ name: 'get_channels', input: { find: ['보컬'] } }] }
      : turn === 2
        ? { status: 503 }
        : { hang: true }
  await call('ask', '하나', false)
  await vi.waitFor(() => expect(chat.step).toContain('다른 AI 모델(gemini-x)'))
  await call('stopAi')
  await vi.waitFor(() => expect(chat.busy).toBe(false))
  expect(chat.step).toBeUndefined()
  brain = (turn) =>
    turn === 4 ? { calls: [{ name: 'get_channels', input: { find: ['보컬'] } }] } : { hang: true }
  await call('saveAi', settings('claude'))
  await call('ask', '둘', false)
  await vi.waitFor(() => expect(chat.step).toContain('채널 설정'))
  await call('stopAi')
})

test('AI 도구에는 읽기와 제안만 있다', () => {
  expect(TOOLS.map((t) => t.name).filter((n) => !n.startsWith('get_'))).toEqual([
    'ask_user_choice',
    'propose_changes',
    'propose_copy',
    'propose_scene',
  ])
})

const pick = (n: number, more: object): Say => ({
  calls: [
    {
      name: 'propose_changes',
      input: { options: [{ title: `카드 ${n}`, reason: '이유', effect: '효과', ...more }] },
    },
  ],
})
/** 카드 하나를 만들게 하고, 돌려보낸 이유나 카드를 돌려준다 */
const tryCard = async (changes: object[]) => {
  let first = true
  brain = () => {
    if (!first) return { text: '그만' }
    first = false
    return pick(1, { changes })
  }
  const item = await ask('해 줘')
  return { card: item.proposal, why: String(ai.requests.at(-1)!.results[0] ?? '') }
}
const say = (address: string, value: string | number | boolean) => ({
  address,
  value: String(value),
})

test('게이트와 컴프레서를 켜는 카드를 적용하고 되돌린다', async () => {
  await use()
  const gate = [
    say('/ch/01/gate/on', true),
    say('/ch/01/gate/thr', -50),
    say('/ch/01/gate/range', 15),
  ]
  // 말소리(-20쯤)에 바싹 붙거나 한도를 넘는 기준은 돌려보낸다
  expect((await tryCard([gate[0], say('/ch/01/gate/thr', -30)])).why).toContain('-40 dB')
  sim.scene = 'buried' // 3–6번이 -38
  await new Promise((r) => setTimeout(r, 300))
  // 켜지 않고 기준만 바꾸면 소용없다
  expect((await tryCard([say('/ch/01/dyn/thr', -20)])).why).toContain('컴프레서가 꺼져')
  // 많이 누르는 것은 나눠서 한다
  const squash = [
    say('/ch/01/dyn/on', true),
    say('/ch/01/dyn/thr', -40),
    say('/ch/01/dyn/ratio', 5),
  ]
  expect((await tryCard(squash)).why).toContain('6 dB까지')

  const { card } = await tryCard(gate)
  expect(card!.options[0]).toMatchObject({ caution: false, canHalve: true })
  expect((await call('applyProposal', last().id, 0, false)).value.ok).toBe(true)
  expect(sim.get('/ch/01/gate/on')).toBe(true)
  expect(sim.get('/ch/01/gate/range')).toBeCloseTo(15)
  expect((await call('undo', last().proposal!.log)).value.ok).toBe(true)
  expect(sim.get('/ch/01/gate/on')).toBe(false)

  const soft = [
    say('/ch/01/dyn/on', true),
    say('/ch/01/dyn/thr', -25),
    say('/ch/01/dyn/ratio', 2.6),
  ]
  expect((await tryCard(soft)).card).toBeTruthy()
  expect((await call('applyProposal', last().id, 0, false)).value.ok).toBe(true)
  expect(sim.get('/ch/01/dyn/ratio')).toBe(2.5) // 정해진 비율만 있다
}, 15000)

test('여러 채널을 한 카드로 바꾸고, 예배 모드에서는 막는다', async () => {
  await use()
  const cuts = [9, 10, 11, 12, 13, 14, 15, 16].map((n) =>
    say(`/ch/${String(n).padStart(2, '0')}/preamp/hpon`, true),
  )
  const { card } = await tryCard(cuts)
  expect(card!.options[0].items).toHaveLength(8)
  expect((await call('applyProposal', last().id, 0, false)).value.ok).toBe(true)
  expect(sim.get('/ch/16/preamp/hpon')).toBe(true)

  // 모니터에 보컬들을 조금씩: 채널마다 지금 값이 다르다
  for (const n of [3, 4, 5, 6]) sim.set(`/ch/0${n}/mix/01/level`, -10 - n)
  for (const n of [3, 4, 5, 6, 7]) sim.set(`/ch/0${n}/mix/01/on`, true)
  await new Promise((r) => setTimeout(r, 200))
  const sends = await tryCard([3, 4, 5, 6].map((n) => say(`/ch/0${n}/mix/01/level`, -8 - n)))
  expect(sends.card!.options[0].caution).toBe(true)
  const asked = (await call('applyProposal', last().id, 0, false)).value
  expect(asked).toMatchObject({ ok: false, need: 'confirm' })
  expect(asked.text).toContain('3개 더')

  const faders = [3, 4, 5, 6, 12].map((n) => say(`/ch/${String(n).padStart(2, '0')}/mix/fader`, 6))
  expect((await tryCard(faders)).why).toContain('여러 개를 함께')
  const kinds = ['mix/fader', 'preamp/trim', 'eq/1/g', 'eq/2/g', 'eq/3/g'].map((l) =>
    say(`/ch/04/${l}`, -1),
  )
  expect((await tryCard(kinds)).why).toContain('4가지')
  await call('setService', true)
  expect((await tryCard(cuts)).why).toContain('예배 모드')
}, 15000)

test('다른 채널의 음색·게이트·컴프레서를 베끼고, 게인과 페이더는 그대로 둔다', async () => {
  sim.set('/ch/04/eq/1/g', -9) // 한 번에 바꿀 수 있는 폭보다 크다
  sim.set('/ch/04/dyn/on', true)
  sim.set('/ch/04/dyn/det', 'RMS')
  sim.set('/ch/04/dyn/thr', -30)
  sim.set('/ch/04/preamp/hpf', 180)
  sim.set('/ch/04/mix/fader', -20)
  await new Promise((r) => setTimeout(r, 200))
  await use()
  const copy = (input: object): Say => ({
    calls: [
      {
        name: 'propose_copy',
        input: {
          from: 'ch/04',
          to: ['ch/05', 'ch/06'],
          parts: ['eq', 'lowcut', 'gate', 'comp'],
          title: '베끼기',
          reason: '같은 마이크',
          effect: '비슷해집니다',
          ...input,
        },
      },
    ],
  })
  brain = () => copy({})
  const { proposal } = await ask('5, 6번을 4번이랑 똑같이')
  expect(proposal!.options[0]).toMatchObject({ copy: true, caution: true, canHalve: false })
  expect(sim.writes).toEqual([])
  expect((await call('applyProposal', last().id, 0, false)).value.need).toBe('confirm')
  expect((await call('applyProposal', last().id, 0, false, true)).value.ok).toBe(true)
  for (const at of ['/ch/05', '/ch/06']) {
    expect(sim.get(`${at}/eq/1/g`)).toBeCloseTo(-9)
    expect(sim.get(`${at}/dyn/det`)).toBe('RMS')
    expect(sim.get(`${at}/preamp/hpf`)).toBeCloseTo(180, -1)
    expect(sim.get(`${at}/mix/fader`)).toBeCloseTo(0, 1)
  }
  expect((await call('undo', last().proposal!.log)).value.ok).toBe(true)
  expect(sim.get('/ch/05/dyn/det')).toBe('PEAK')

  for (const [input, why] of [
    [{ to: ['ch/04'] }, 'from 과 다른'],
    [{ to: ['bus/01'] }, 'from 과 다른'],
    [{ parts: ['gain'] }, 'parts'],
  ] as const) {
    let first = true
    brain = () => (first ? ((first = false), copy(input)) : { text: '그만' })
    await ask('베껴 줘')
    expect(ai.requests.at(-1)!.results[0]).toContain(why)
  }
}, 15000)

test('믹서에 적힌 이름과 색을 바꾸고, 이름을 가리면 그 이름을 보내지 않는다', async () => {
  await use()
  expect((await tryCard([say('/ch/04/config/name', '한글이름')])).why).toContain('영문')
  const { card } = await tryCard([say('/ch/04/config/name', '1'), say('/ch/04/config/color', 'RD')])
  expect(card!.options[0].items[0]).toMatchObject({ from: '보컬 1', to: '1' })
  expect((await call('applyProposal', last().id, 0, false)).value.ok).toBe(true)
  expect(sim.get('/ch/04/config/name')).toBe('1')
  expect(sim.get('/ch/04/config/color')).toBe('RD')
  await call('saveOutcome', last().id, 'better')

  await use('claude', { hideNames: true })
  sim.set('/ch/05/config/name', 'HONGGIL')
  await new Promise((r) => setTimeout(r, 200))
  await tryCard([say('/ch/05/config/name', 'SECRET')])
  expect(last().proposal!.options[0].items[0]).toMatchObject({ from: 'HONGGIL', to: 'SECRET' })
  await call('applyProposal', last().id, 0, false)
  await call('newChat')
  brain = (() => {
    let first = true
    return () => {
      if (!first) return { text: '네' }
      first = false
      return {
        calls: [
          { name: 'get_recent_changes', input: {} },
          { name: 'get_channels', input: { find: ['ch/05'] } },
        ],
      }
    }
  })()
  await ask('방금 뭐 바꿨어요?')
  const sent = JSON.stringify(ai.requests.at(-1)!.body)
  expect(sent).toContain('믹서에 적힌 이름')
  for (const name of ['SECRET', '보컬 1 →', 'HONGGIL']) expect(sent).not.toContain(name)
}, 15000)

/** 도구 하나를 부르게 하고, 카드나 돌려준 글을 돌려준다 */
const useTool = async (name: string, input: object) => {
  let first = true
  brain = () => {
    if (!first) return { text: '그만' }
    first = false
    return { calls: [{ name, input }] }
  }
  const item = await ask('씬')
  return { item, why: String(ai.requests.at(-1)!.results[0] ?? '') }
}

test('씬을 부르는 카드는 확인하고 눌러야 되고, 예배 모드에서는 만들지도 적용하지도 못한다', async () => {
  await use()
  await call('saveSlots', [{ day: 0, start: '11:00', end: '12:30', name: '2부' }])
  expect((await call('setSlotScene', '0 11:00', 2)).error).toBeUndefined()
  expect(shared.slots[0].scene).toBe(2)
  const seen = (await useTool('get_scenes', {})).why
  expect(JSON.parse(seen)).toMatchObject({
    scenes: expect.arrayContaining([{ n: 2, name: 'SUNDAY 2' }]),
    services: [{ service: '2부(일 11:00)', scene: 2 }],
  })

  const load = { action: 'load', scene: 2, reason: '예배 준비' }
  expect((await useTool('propose_scene', { ...load, scene: 40 })).why).toContain('씬이 없습니다')
  const { item } = await useTool('propose_scene', load)
  expect(item.proposal!.options[0]).toMatchObject({
    title: '씬 02 SUNDAY 2 부르기',
    items: [],
    caution: true,
  })
  expect((await call('applyProposal', item.id, 0, false)).value).toMatchObject({ need: 'confirm' })
  await call('setService', true)
  expect((await call('applyProposal', item.id, 0, false, true)).value).toMatchObject({ need: 'no' })
  expect((await useTool('propose_scene', load)).why).toContain('예배 모드')
  await call('setService', false)
  expect(sim.writes).toEqual([])

  expect((await call('applyProposal', item.id, 0, false, true)).value.ok).toBe(true)
  expect(sim.get(VOCAL)).toBeCloseTo(-10, 1)
  const card = chat.items.find((i) => i.id === item.id)!.proposal!
  expect(card).toMatchObject({ status: 'applied' })
  expect(card.log).toBeUndefined()
}, 15_000)

test('AI 는 씬을 빈 칸에만 저장하고, 이름을 가리면 씬 이름도 보내지 않는다', async () => {
  await use('claude', { hideNames: true })
  await call('saveSlots', [{ day: 0, start: '11:00', end: '12:30', name: '홍길동 집회', scene: 1 }])
  expect(
    (await useTool('propose_scene', { action: 'save', name: '부활절', reason: 'x' })).why,
  ).toContain('영문')
  const { item } = await useTool('propose_scene', { action: 'save', name: 'EASTER', reason: 'x' })
  expect(item.proposal!.options[0]).toMatchObject({ scene: { do: 'save', n: 3 }, caution: false })
  expect((await call('applyProposal', item.id, 0, false)).value.ok).toBe(true)
  expect(sim.writes).toEqual(['/save'])
  sim.sceneName(1, 'GILDONG')
  expect((await useTool('get_scenes', {})).why).toContain('"scene":1')
  expect((await useTool('get_recent_changes', {})).why).toContain('씬 03 저장')
  const sent = JSON.stringify(ai.requests.slice(-4).map((r) => r.body))
  expect(sent).toContain('[제안 카드: 씬 03 저장')
  expect(sent).not.toMatch(/GILDONG|홍길동|SUNDAY/)
}, 15_000)

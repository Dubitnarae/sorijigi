// npm run eval -- claude 모델이름 [보낸글요금 받은글요금 [문장번호,…]]
// 키는 환경 변수 SORIJIGI_AI_KEY 로 받는다. 가상 믹서에서만 돌고, 실제 요금이 나간다.
import { Assistant } from '../../apps/desktop/src/ai/assistant.ts'
import { openDb } from '../../apps/desktop/src/db/db.ts'
import { ChangeEngine } from '../../apps/desktop/src/engine/engine.ts'
import { X32Client } from '../../apps/desktop/src/mixer/client.ts'
import { Analysis } from '../../apps/desktop/src/state/analysis.ts'
import {
  DEFAULT_LIMITS,
  type ChatItem,
  type Provider,
  type StripInfo,
} from '../../packages/shared/mixer.ts'
import { startSim } from '../x32-sim/sim.ts'
import { CASES, CHURCH, type Want } from './cases.ts'

const [provider, model, priceIn = '15', priceOut = '75', only] = process.argv.slice(2)
const asked = only ? only.split(',').map((n) => CASES[Number(n) - 1]) : CASES
const key = process.env.SORIJIGI_AI_KEY
if (!provider || !model || !key) {
  console.log('쓰는 법: 환경 변수 SORIJIGI_AI_KEY 에 키를 넣고')
  console.log('npm run eval -- claude|openai|gemini 모델 [보낸글요금 받은글요금]')
  process.exit(1)
}
const METER_MS = 1500 // 미터가 쌓이고 하울링으로 판단될 때까지
const LIMIT_WAIT_MS = 65_000 // 분당 한도가 풀릴 때까지
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** 선택지 가운데 하나라도 원하는 방향이면 맞은 것으로 본다 */
function matches(item: ChatItem, want: Want[]): boolean {
  return want.some((w) => {
    if (w === 'ask') return !!item.choices
    const told = item.role === 'ai' && !item.choices && !item.proposal
    if (w === 'tell') return told
    if ('says' in w) return told && w.says.test(item.text)
    const options = item.proposal?.options ?? []
    if ('scene' in w) return options.some(({ scene }) => scene?.do === w.scene && scene.n === w.n)
    if ('every' in w)
      return options.some((o) => w.every.every((re) => o.items.some((i) => re.test(i.address))))
    return options.some((o) =>
      o.items.some((i) => {
        if (!w.move.test(i.address)) return false
        const rise = Number(i.to) - Number(i.from)
        return w.dir === 'any' || (w.dir === 'up' ? rise > 0 : rise < 0)
      }),
    )
  })
}

const cast: StripInfo = {
  id: 'bus/16',
  name: '유튜브',
  kind: '방송 송출',
  grp: '',
  place: '',
  protected: false,
  memo: '',
}
let right = 0
let retries = 0
let cost = 0
const times: number[] = []
for (let n = 0; n < asked.length; n++) {
  const c = asked[n]
  const sim = await startSim(0)
  sim.scene = c.scene ?? 'normal'
  for (const [address, value] of Object.entries(c.set ?? {})) sim.set(address, value)
  const client = new X32Client('127.0.0.1', sim.port)
  const analysis = new Analysis()
  client.on('meters', (f) => analysis.add(f))
  const db = openDb(':memory:')
  const engine = new ChangeEngine({
    db,
    client: () => client,
    limits: () => DEFAULT_LIMITS,
    named: (v) => v,
    isProtected: () => false,
    isClipping: () => false,
    isHot: () => false,
    isSilent: (a) =>
      a.startsWith('/ch/') && analysis.summary(`ch/${Number(a.slice(4, 6))}`)?.noSignal === true,
    slots: () => [
      { day: new Date().getDay(), start: '00:00', end: '24:00', name: '주일 2부', scene: 2 },
    ],
    onLog: () => {},
  })
  const assistant = new Assistant({
    db,
    appDb: db,
    log: () => {},
    record: () => {},
    engine,
    client: () => client,
    analysis: () => analysis,
    alerts: () => analysis.alerts(['bus/16']),
    strips: () => [cast],
    limits: () => DEFAULT_LIMITS,
    church: () => CHURCH,
    secret: { seal: (t) => t, open: (t) => t },
    onChat: () => {},
  })
  assistant.saveKey(provider as Provider, key)
  assistant.save({
    fast: { provider: provider as Provider, model, price: [Number(priceIn), Number(priceOut)] },
    precise: null,
    backups: [],
    monthlyLimit: 10,
    hideNames: false,
    note: '',
  })
  while (client.status.phase !== 'ready') await wait(50)
  await wait(METER_MS)

  const start = performance.now()
  await assistant.ask({ name: '평가', role: 'admin' }, c.say, false)
  const seconds = (performance.now() - start) / 1000
  const { items, spent } = assistant.chat()
  const item = items.at(-1)!
  cost += spent
  // 답을 못 받은 것은 틀린 답이 아니다. 한도에 걸렸거나 서버가 바쁘면 기다렸다 다시 묻고, 그래도 안 되면 채점하지 않고 멈춘다
  const limited = item.role === 'note' && /사용 한도|서버가 바쁩니다/.test(item.text)
  if (limited || (item.role === 'note' && !spent && !item.text.includes('정리하지 못'))) {
    assistant.close()
    client.close()
    sim.close()
    db.close()
    if (!limited || ++retries > 3) {
      console.log(`${CASES.indexOf(c) + 1}번에서 멈춤(채점 안 함): ${item.text}`)
      process.exit(1)
    }
    console.log(`  사용 한도에 걸렸거나 서버가 바빠 ${LIMIT_WAIT_MS / 1000}초 기다립니다…`)
    await wait(LIMIT_WAIT_MS)
    n--
    continue
  }
  retries = 0
  times.push(seconds)
  const ok = matches(item, c.want)
  if (ok) right++
  const moves = item.proposal?.options.map((o) =>
    o.items.map((i) => `${i.address} ${i.from} → ${i.to}`).join(', '),
  )
  const answer = moves?.join(' | ') ?? `${item.text} ${item.choices?.join(' / ') ?? ''}`
  console.log(
    `${ok ? '○' : '✕'} ${CASES.indexOf(c) + 1}. ${c.say} (${seconds.toFixed(1)}초)\n    ${answer}`,
  )
  if (sim.writes.length) throw new Error('승인 없이 믹서에 썼습니다!')
  assistant.close()
  client.close()
  sim.close()
  db.close()
}
const sorted = times.toSorted((a, b) => a - b)
const pass = Math.ceil(asked.length * 0.8)
console.log(`
${provider} ${model}: ${asked.length}개 중 ${right}개 맞음(합격선 ${pass}개)
가운데 시간 ${sorted[sorted.length >> 1].toFixed(1)}초, 가장 오래 ${sorted.at(-1)!.toFixed(1)}초, 요금 약 $${cost.toFixed(3)}`)

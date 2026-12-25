// 이음 창구: 이음길만 붙을 수 있고, 정해 둔 동작만 되며, 믹서 값을 바꾸는 길이 없다.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { IeumStatus } from '../packages/shared/ieum.ts'
import { CHECK_ITEMS, CHECKLIST } from '../packages/shared/learn.ts'
import { startApp } from '../apps/desktop/src/app.ts'
import { openDb, type Db } from '../apps/desktop/src/db/db.ts'
import { startSim, type Sim } from '../tools/x32-sim/sim.ts'

let sim: Sim
let db: Db
let folder: string
let app: Awaited<ReturnType<typeof startApp>>
const lines: [string, unknown][] = []
const open = () =>
  startApp({
    db,
    uiDir: '.',
    port: 0,
    mixerPort: sim.port,
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    log: { add: (kind, data) => void lines.push([kind, data]), read: () => [] },
    version: '9.9.9',
    ieum: { folder, exe: 'C:\\앱\\소리지기.exe' },
  })
beforeEach(async () => {
  lines.length = 0
  sim = await startSim(0)
  db = openDb(':memory:')
  db.setSetting('mixerIp', '127.0.0.1')
  folder = join(mkdtempSync(join(tmpdir(), 'sorijigi-ieum-')), 'ieum', 'links')
  app = await open()
  closers.set('app', () => app.close())
  closers.set('sim', () => sim.close())
  closers.set('db', () => db.close())
})
/** 시험에서 먼저 닫은 것은 다시 닫지 않는다 */
const closers = new Map<string, () => void>()
const shut = (name: string) => {
  closers.get(name)?.()
  closers.delete(name)
}
afterEach(() => {
  for (const name of ['app', 'sim', 'db']) shut(name)
})

const card = () => JSON.parse(readFileSync(join(folder, 'sorijigi.json'), 'utf8'))
const ask = (path: string, init: RequestInit = {}, token = card().token) =>
  fetch(`${card().url}/ieum/v1/${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...init.headers },
  })
const status = async (): Promise<IeumStatus> => (await ask('status')).json()
const ADMIN = { name: '방송실 PC', role: 'admin', how: 'button' }
const HELPER = { name: '봉사자A', role: 'volunteer', how: 'button' }
const run = async (action: unknown, by: unknown = ADMIN) =>
  (await ask('run', { method: 'POST', body: JSON.stringify({ action, params: {}, by }) })).json()
const ready = () => vi.waitFor(async () => expect((await status()).level).toBe('ok'), 5000)

test('켜면 카드를 남기고, 끄면 주소와 열쇠를 지우되 실행 파일은 남긴다', () => {
  const on = card()
  expect(on).toMatchObject({ ieum: 1, id: 'sorijigi', name: '소리지기', version: '9.9.9' })
  expect(on.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  expect(on.ui).toBe(`${app.url}/`)
  expect(on.token.length).toBeGreaterThan(40)
  expect(on.pid).toBe(process.pid)
  shut('app')
  expect(card()).toMatchObject({ url: '', token: '', pid: 0, exe: 'C:\\앱\\소리지기.exe' })
  expect(readdirSync(folder)).toEqual(['sorijigi.json'])
  expect(JSON.stringify(lines)).not.toContain(on.token)
})

test('열쇠가 없거나, 웹페이지가 보냈거나, 다른 이름의 주소면 받지 않는다', async () => {
  for (const token of ['', 'x', `${card().token}x`, card().token.toUpperCase()])
    expect((await ask('status', {}, token)).status).toBe(401)
  expect((await ask('status', { headers: { origin: app.url } })).status).toBe(403)
  const { port } = new URL(card().url)
  const headers = { host: `evil.test:${port}`, authorization: `Bearer ${card().token}` }
  const [res] = await once(
    request({ port, host: '127.0.0.1', path: '/ieum/v1/status', headers }).end(),
    'response',
  )
  expect(res.statusCode).toBe(403)
  expect((await ask('settings')).status).toBe(404)
  expect((await ask('journal?from=x&to=1')).status).toBe(400)
  expect((await ask('run', { method: 'POST', body: '깨진 글' })).status).toBe(400)
  expect((await ask('run', { method: 'POST', body: 'x'.repeat(70_000) })).status).toBe(413)
})

test('상태와 동작 세 가지만 내주고, 다른 이름은 믹서에 아무것도 쓰지 않는다', async () => {
  await ready()
  const s = await status()
  expect(s).toMatchObject({ headline: '예배 모드 꺼짐', detail: '믹서 연결됨', alerts: [] })
  expect(s.actions.map((a) => a.id)).toEqual(['service.on', 'service.off', 'precheck'])
  for (const name of ['change', 'undo', 'restore', 'loadPreset', 'constructor', '', null, 7])
    expect(await run(name)).toMatchObject({ ok: false, need: 'no' })
  expect(await run('service.on', { name: 'x', role: '없음', how: 'button' })).toMatchObject({
    ok: false,
  })
  expect(await run('service.on', { ...HELPER, role: 'viewer' })).toMatchObject({ ok: false })
  expect((await run('precheck')).ok).toBe(true)
  expect(sim.writes).toEqual([])
})

test('예배 모드는 봉사자도 켜지만, 끄는 것은 관리자와 시간표만 한다', async () => {
  await ready()
  expect(await run('service.on', HELPER)).toEqual({ ok: true, text: '예배 모드를 켰습니다.' })
  expect(app.inService()).toBe(true)
  expect(await run('service.on', HELPER)).toMatchObject({ ok: true, already: true })
  expect((await status()).headline).toBe('예배 모드')
  for (const how of ['button', 'ask'])
    expect(await run('service.off', { ...HELPER, how })).toMatchObject({ ok: false, need: 'no' })
  expect(app.inService()).toBe(true)
  expect((await run('service.off', { ...HELPER, how: 'auto' })).ok).toBe(true)
  expect(await run('service.off')).toMatchObject({ ok: true, already: true })
  expect(lines).toContainEqual([
    'ieum',
    { action: 'service.on', who: '이음길 · 봉사자A', how: 'button' },
  ])
})

test('예배 모드에서 믹서가 끊기면 위험, 아니면 주의로 알린다', async () => {
  await ready()
  shut('sim')
  await vi.waitFor(async () => expect((await status()).level).toBe('warn'), 15_000)
  expect(await run('precheck')).toMatchObject({ ok: false, need: 'no' })
  await run('service.on')
  const s = await status()
  expect(s).toMatchObject({ level: 'bad', alerts: [{ id: 'mixer', level: 'bad' }] })
  // 이어지는 동안 생긴 때가 바뀌지 않는다
  expect((await status()).alerts[0].at).toBe(s.alerts[0].at)
}, 20_000)

test('점검은 걸린 것을 글로, 기록은 바꾼 것이 있을 때만 이름을 빼고 준다', async () => {
  await ready()
  sim.set('/main/st/mix/on', false)
  await vi.waitFor(async () => {
    const r = await run('precheck')
    expect(r.ok).toBe(true)
    expect(r.text).toMatch(/^살펴볼 것 \d+개\n「메인 소리가 꺼져/)
  })
  const all = `journal?from=0&to=${Date.now() + 1000}`
  expect(await (await ask(all)).json()).toEqual([])
  const item = { address: '/ch/01/mix/fader', label: '', before: 0, after: -5 }
  db.sql
    .prepare(
      "INSERT INTO change_log (at, who, source, reason, items, result) VALUES (?, 'x', 'manual', '', ?, 'ok')",
    )
    .run(Date.now(), JSON.stringify([item]))
  const [row] = await (await ask(all)).json()
  expect(row).toMatchObject({ ok: true })
  expect(row.text).toContain('바꾼 횟수 1번')
  // 가상 믹서의 1번 채널 이름
  expect(row.text).not.toContain('설교:')
})

test('그날의 체크와 적은 글은 방송 전에 했어도 변경 요약 앞에 한 줄로 준다', async () => {
  await ready()
  const save = (day: string, more: object = {}) =>
    db.setSetting('checks', JSON.stringify({ day, items: {}, ...more }))
  const from = Date.parse('2026-12-31T23:00')
  const to = Date.parse('2027-01-01T00:30')
  const texts = async (path = `journal?from=${from}&to=${to}`) =>
    ((await (await ask(path)).json()) as { text: string }[]).map((f) => f.text)
  const items = { 'wl-battery': { who: '봉사자A', at: 1 }, 'power-amp': { who: '봉사자A', at: 1 } }
  const line = `${CHECKLIST.title} 2/${CHECK_ITEMS.length}`
  // 앞 버전이 저장한 것에는 적은 글이 없다
  save('2026-12-31', { items })
  expect(await texts()).toEqual([line])
  save('2027-01-01', { items, note: '무선\n「2번」 끊김', next: '건전지 2개' })
  const all = `${line} · 특이사항 「무선 '2번' 끊김」 · 다음 사람에게 「건전지 2개」`
  expect(await texts()).toEqual([all])
  db.sql
    .prepare(
      "INSERT INTO change_log (at, who, source, reason, items, result) VALUES (?, 'x', 'manual', '', '[]', 'ok')",
    )
    .run(from + 1)
  const both = await texts()
  expect(both).toHaveLength(1)
  expect(both[0].startsWith(`${all}\n`)).toBe(true)
  expect(both[0]).toContain('바꾼 횟수 1번')
  // 하나도 체크하지 않았으면 적은 글만
  save('2027-01-01', { next: '건전지 2개' })
  expect((await texts())[0].startsWith('다음 사람에게 「건전지 2개」\n')).toBe(true)
  for (const day of ['2026-12-30', '2027-01-02']) {
    save(day, { items, note: '다른 날' })
    expect((await texts())[0]).not.toContain('다른 날')
  }
})

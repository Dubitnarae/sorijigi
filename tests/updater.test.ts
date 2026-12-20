import { EventEmitter, once } from 'node:events'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import type { ServerMessage, UpdateState } from '../packages/shared/mixer.ts'
import { openDb } from '../apps/desktop/src/db/db.ts'
import { startServer } from '../apps/desktop/src/server/server.ts'
import { createUpdater, notesText } from '../apps/desktop/src/updater.ts'

/** electron-updater 흉내 */
class Fake extends EventEmitter {
  autoDownload = true
  available = true
  finish!: (ok: boolean) => void
  downloads = 0
  async checkForUpdates() {
    return {
      isUpdateAvailable: this.available,
      updateInfo: { version: '9.0.0', releaseNotes: '<ul><li>가 &amp; 나</li></ul>' },
    } as never
  }
  downloadUpdate() {
    this.downloads++
    return new Promise<string[]>((done, fail) => {
      this.finish = (ok) => (ok ? done([]) : fail(new Error('끊김')))
    })
  }
}

const closers: (() => void)[] = []
afterEach(() => {
  for (const c of closers.splice(0).toReversed()) c()
})

async function start(fake?: Fake) {
  const db = openDb(':memory:')
  closers.push(() => db.close())
  const server = await startServer({
    db,
    uiDir: '.',
    port: 0,
    remotePort: 0,
    remoteHost: '127.0.0.1',
    find: async () => [],
    secret: { seal: (t) => t, open: (t) => t },
    updater: fake && createUpdater(fake as never),
  })
  closers.push(() => server.close())
  return server
}
async function open(url: string) {
  const ws = new WebSocket(url.replace('http', 'ws'), { origin: url })
  const seen = { update: undefined as UpdateState | null | undefined }
  const waiting = new Map<number, (m: { value?: unknown; error?: string }) => void>()
  let id = 0
  ws.on('message', (raw) => {
    const m: ServerMessage = JSON.parse(String(raw))
    if (m.t === 'update') seen.update = m.update
    if (m.t === 'reply') waiting.get(m.id)?.(m)
  })
  await once(ws, 'open')
  const call = (name: string, ...args: unknown[]) =>
    new Promise<{ value?: unknown; error?: string }>((done) => {
      waiting.set(++id, done)
      ws.send(JSON.stringify({ id, name, args }))
    })
  return { seen, call }
}

test('새 버전은 누를 때만 받고, 진행률과 끝을 알린다', async () => {
  const fake = new Fake()
  const { call, seen } = await open((await start(fake)).url)
  expect((await call('checkUpdate')).value).toBe(true)
  await vi.waitFor(() => expect(seen.update).toMatchObject({ version: '9.0.0', stage: 'found' }))
  expect(seen.update!.notes).toBe('- 가 & 나')
  expect([fake.autoDownload, fake.downloads]).toEqual([false, 0])

  const done = call('downloadUpdate')
  await vi.waitFor(() => expect(seen.update?.stage).toBe('loading'))
  fake.emit('download-progress', { percent: 41.6 })
  await vi.waitFor(() => expect(seen.update?.percent).toBe(42))
  await call('downloadUpdate') // 두 번 눌러도 한 번만 받는다
  fake.finish(true)
  expect((await done).error).toBeUndefined()
  await vi.waitFor(() => expect(seen.update?.stage).toBe('ready'))
  expect(fake.downloads).toBe(1)
})

test('받다가 끊기면 이유를 알리고 다시 받을 수 있다', async () => {
  const fake = new Fake()
  const { call, seen } = await open((await start(fake)).url)
  await call('checkUpdate')
  const done = call('downloadUpdate')
  await vi.waitFor(() => expect(seen.update?.stage).toBe('loading'))
  fake.emit('error', new Error('끊김'))
  fake.finish(false)
  expect((await done).error).toContain('받지 못했습니다')
  await vi.waitFor(() => expect(seen.update?.stage).toBe('found'))
})

test('예배 모드에서는 받지 않는다', async () => {
  const fake = new Fake()
  const server = await start(fake)
  const { call } = await open(server.url)
  await call('checkUpdate')
  expect(server.inService()).toBe(false)
  await call('setService', true)
  expect(server.inService()).toBe(true)
  expect((await call('downloadUpdate')).error).toContain('예배 모드')
  expect(fake.downloads).toBe(0)
})

test('원격 기기에서는 받을 수 없다', async () => {
  const fake = new Fake()
  const server = await start(fake)
  const pc = await open(server.url)
  await pc.call('savePin', 'admin', '135790')
  await pc.call('setRemote', true)
  const tablet = await open(server.remoteURL()!)
  await tablet.call('login', '태블릿', '135790')
  expect((await tablet.call('checkUpdate')).error).toContain('방송실 PC')
  expect((await tablet.call('downloadUpdate')).error).toContain('방송실 PC')
})

test('새 버전이 없거나 개발 중이면', async () => {
  const fake = new Fake()
  fake.available = false
  expect((await (await open((await start(fake)).url)).call('checkUpdate')).value).toBe(false)
  expect((await (await open((await start()).url)).call('checkUpdate')).error).toContain('설치한')
  expect(notesText(null)).toBe('')
})

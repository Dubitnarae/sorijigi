// 그날을 그대로 되살리기 위한 상세 기록.
// 이 파일은 이음길·소리지기·빛길에 똑같이 들어 있다. 고치면 세 곳을 함께 고친다(규격은 이음길 docs/MODULES.md).
//
// 저장 폴더\날짜\시-분-초.소수.jsonl.gz, 1분마다 하나. 한 줄에 JSON 하나이고 t 는 0.1초로 내린 시각(ms).
//   첫 줄  {t, full: {app, version, run, format, why, by?}, s: {이름: 값}}  그때의 전체 상태
//   변화   {t, s: {이름: 값}, x?: [없어진 이름]}
//   일     {t, e: 종류, d?: 내용}
//   끝 줄  {t, end: 'next' | 'off' | 'quit', by?}  갑자기 꺼졌으면 없다
// 묶음마다 전체 상태로 시작하므로 파일 하나가 깨져도 그 1분만 잃는다.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { constants, gunzipSync, gzip, gzipSync } from 'node:zlib'

const CHUNK_MS = 60_000
const SWITCH_MS = 2000
const CHUNK_MAX = 8 << 20
const KEEP_DAYS = 90
const KEEP_BYTES = 2 * 1024 ** 3
const SWITCH_FILE = 'log-collect.json'
const DAY = /^\d{4}-\d\d-\d\d$/
// 부르는 쪽이 빼는 것이 먼저이고, 이것은 빠뜨렸을 때를 위한 그물이다. 글자 값만 가린다(AI 토큰 수 같은 숫자는 남게)
const SECRET = /^pin|pin$|password|passwd|token|secret|api_?key|stream_?key|remotecode|accesscode/i

const pack = promisify(gzip)
const mask = (key: string, value: unknown) =>
  typeof value === 'string' && SECRET.test(key) ? '…' : value
const encode = (key: string, value: unknown) =>
  value && typeof value === 'object'
    ? JSON.stringify(value, mask)
    : JSON.stringify(mask(key.slice(key.lastIndexOf('/') + 1), value))
const slotOf = (ms: number) => Math.floor(ms / 100) * 100

/** 그 시각에 시작한 묶음의 파일 이름. 이름 순서가 시각 순서다 */
function nameOf(t: number) {
  const d = new Date(t)
  const time = d.toLocaleTimeString('sv').replaceAll(':', '-')
  return join(
    d.toLocaleDateString('sv'),
    `${time}.${Math.floor(d.getMilliseconds() / 100)}.jsonl.gz`,
  )
}

export type Switch = { on: boolean; by?: string }

const parseSwitch = (text: string): Switch => {
  try {
    const { on, by } = JSON.parse(text)
    return { on: on !== false, by: typeof by === 'string' ? by.slice(0, 40) : undefined }
  } catch {
    return { on: true }
  }
}
/** 세 프로그램이 함께 쓰는 켜고 끄기. folder 는 %APPDATA%\ieum. 파일이 없거나 깨졌으면 켜짐 */
export function readSwitch(folder: string): Switch {
  try {
    return parseSwitch(readFileSync(join(folder, SWITCH_FILE), 'utf8'))
  } catch {
    return { on: true }
  }
}
/** 쓰지 못하면 오류를 던진다. 바꿀 권한이 있는지는 부르는 쪽이 먼저 본다 */
export async function writeSwitch(folder: string, on: boolean, by: string) {
  await mkdir(folder, { recursive: true })
  const file = join(folder, SWITCH_FILE)
  // 다른 프로그램이 읽는 중에 반쪽 글이 보이지 않게 다 쓴 뒤 바꾼다
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify({ on, by, at: Date.now() }))
  await rename(tmp, file)
}

export type Recorder = {
  /** 지금 값. 바뀐 것만 적힌다. undefined 는 없어진 것. 꺼져 있어도 부른다(다시 켤 때 전체 상태가 맞게) */
  set: (values: Record<string, unknown>) => void
  /** 일어난 일(누른 버튼, 명령, 답, 오류). 순서대로 전부 적힌다 */
  add: (kind: string, data?: unknown) => void
  /** 화면에 보일 상태. error 는 마지막 저장이 실패한 까닭 */
  state: () => { on: boolean; error: string }
  /** 스위치 확인과 1분 저장. 1초마다 저절로 불린다 */
  tick: () => Promise<void>
  /** 끌 때. 기다릴 수 없는 자리(will-quit)에서도 되게 바로 쓴다 */
  close: () => void
}
export const NO_RECORD: Recorder = {
  set: () => {},
  add: () => {},
  state: () => ({ on: false, error: '' }),
  tick: async () => {},
  close: () => {},
}

export function openRecord(o: {
  /** 이 프로그램 기록 폴더의 logs\detail */
  folder: string
  /** 스위치 파일이 있는 폴더(%APPDATA%\ieum) */
  shared: string
  app: string
  version: string
  /** 저장이나 기록이 안 될 때. 프로그램은 계속 돈다 */
  fail: (err: unknown) => void
  /** 켜지거나 꺼졌을 때. 기본 로그에 남긴다 */
  switched?: (now: Switch) => void
  now?: () => number
}): Recorder {
  const now = o.now ?? Date.now
  const run = now()
  const state = new Map<string, string>()
  const pending = new Map<string, string | undefined>()
  const unsaved = new Map<string, string>()
  let pendingAt = 0
  let lines: string[] = []
  let size = 0
  let startedAt = 0
  let on = readSwitch(o.shared).on
  let error = ''
  let checkedAt = run
  let pruned = ''
  let closed = false
  let saving = Promise.resolve()

  const failed = (err: unknown) => {
    error = err instanceof Error ? err.message : String(err)
    o.fail(err)
  }
  const push = (line: string) => {
    if (!on) return
    lines.push(line)
    size += line.length
  }

  function flush() {
    const changed: string[] = []
    const gone: string[] = []
    for (const [key, text] of pending) {
      if (state.get(key) === text) continue
      if (text === undefined) {
        state.delete(key)
        gone.push(key)
      } else {
        state.set(key, text)
        changed.push(`${JSON.stringify(key)}:${text}`)
      }
    }
    pending.clear()
    if (!changed.length && !gone.length) return
    const x = gone.length ? `,"x":${JSON.stringify(gone)}` : ''
    push(`{"t":${pendingAt},"s":{${changed.join()}}${x}}`)
  }
  /** 앞 0.1초의 변화를 먼저 적어 순서를 지킨다 */
  function slot() {
    const t = slotOf(now())
    if (t !== pendingAt) {
      flush()
      pendingAt = t
    }
    return t
  }
  function begin(why: string, by?: string) {
    startedAt = slot()
    flush()
    const { app, version } = o
    const head = JSON.stringify({ app, version, run, format: 1, why, by })
    const all = Array.from(state, ([key, text]) => `${JSON.stringify(key)}:${text}`)
    lines = []
    size = 0
    push(`{"t":${startedAt},"full":${head},"s":{${all.join()}}}`)
    size = 0 // 전체 상태가 커도 그것만으로 묶음을 끊지 않게 변화만 센다
  }
  function end(why: string, by?: string) {
    const t = slot()
    flush()
    push(JSON.stringify({ t, end: why, by }))
    unsaved.set(join(o.folder, nameOf(startedAt)), `${lines.join('\n')}\n`)
  }

  async function save() {
    for (const [file, text] of unsaved) {
      try {
        const data = await pack(text)
        await mkdir(dirname(file), { recursive: true })
        await writeFile(`${file}.tmp`, data)
        await rename(`${file}.tmp`, file)
        error = ''
      } catch (err) {
        error = err instanceof Error ? err.message : String(err)
        // 백신이 잠깐 잡은 것이면 다음 번에 된다. 계속 안 되면 메모리가 차지 않게 오래된 1분부터 버린다
        if (unsaved.size <= 3) return
        o.fail(err)
      }
      unsaved.delete(file)
    }
    const today = new Date(now()).toLocaleDateString('sv')
    if (pruned === today) return
    pruned = today
    await prune(o.folder, today).catch(failed)
  }

  const guard = (work: () => void) => {
    if (closed) return
    // 기록을 못 남긴다고 송출·믹서·조명이 멈추면 안 된다
    try {
      work()
    } catch (err) {
      failed(err)
    }
  }

  async function tick() {
    if (closed) return
    const at = now()
    if (Math.abs(at - checkedAt) >= SWITCH_MS) {
      checkedAt = at
      const text = await readFile(join(o.shared, SWITCH_FILE), 'utf8').catch((err) =>
        // 잠깐 잡혀 있어 못 읽은 것이면 지금 상태를 그대로 둔다
        err.code === 'ENOENT' ? '' : undefined,
      )
      if (closed) return
      const next = text === undefined ? { on } : parseSwitch(text)
      if (next.on !== on)
        guard(() => {
          if (on) end('off', next.by)
          on = next.on
          if (on) begin('on', next.by)
          o.switched?.(next)
        })
    }
    // 시계가 뒤로 맞춰져도 저장이 멈추지 않게 차이의 크기로 본다
    if (on && (Math.abs(now() - startedAt) >= CHUNK_MS || size > CHUNK_MAX))
      guard(() => {
        end('next')
        begin('next')
      })
    saving = saving.then(save)
    await saving
  }

  guard(() => begin('start'))
  const timer = setInterval(() => void tick().catch(failed), 1000)
  timer.unref()

  return {
    set: (values) =>
      guard(() => {
        slot()
        for (const key in values) pending.set(key, encode(key, values[key]))
      }),
    add: (kind, data) => guard(() => push(JSON.stringify({ t: slot(), e: kind, d: data }, mask))),
    state: () => ({ on, error }),
    tick,
    close() {
      guard(() => {
        if (on) end('quit')
      })
      closed = true
      clearInterval(timer)
      // 쓰던 중인 묶음도 같은 이름에 같은 내용으로 다시 써서, 바로 꺼져도 남게 한다
      for (const [file, text] of unsaved) {
        try {
          mkdirSync(dirname(file), { recursive: true })
          writeFileSync(file, gzipSync(text))
        } catch (err) {
          failed(err)
        }
      }
    },
  }
}

/** 90일이 지난 날과, 합계 2GB 를 넘으면 오래된 날부터 지운다. 오늘 것은 지우지 않는다 */
export async function prune(folder: string, today: string, max = KEEP_BYTES) {
  const oldest = new Date(`${today}T00:00`)
  oldest.setDate(oldest.getDate() - KEEP_DAYS)
  const days = (await readdir(folder).catch(() => [] as string[])).filter((d) => DAY.test(d))
  let total = 0
  for (const day of days.sort().reverse()) {
    for (const f of await readdir(join(folder, day)))
      total += (await stat(join(folder, day, f))).size
    const old = day < oldest.toLocaleDateString('sv') || total > max
    if (old && day < today) await rm(join(folder, day), { recursive: true })
  }
}

export type Line = {
  t: number
  s?: Record<string, unknown>
  x?: string[]
  e?: string
  d?: unknown
  full?: { app: string; version: string; run: number; format: number; why: string; by?: string }
  end?: string
  by?: string
}

/** from~to 에 걸친 묶음 파일, 오래된 것부터. to 를 안 주면 끝까지 */
export function chunks(folder: string, from = 0, to = Infinity): string[] {
  let days: string[]
  try {
    days = readdirSync(folder).filter((d) => DAY.test(d))
  } catch {
    return []
  }
  const all = days.sort().flatMap((day) =>
    readdirSync(join(folder, day))
      .filter((f) => f.endsWith('.gz'))
      .sort()
      .map((f) => join(day, f)),
  )
  const last = to === Infinity ? all.length : all.filter((f) => f <= nameOf(to)).length
  // from 보다 먼저 시작한 묶음 하나가 from 에 걸쳐 있을 수 있다
  const first = all.filter((f) => f <= nameOf(from)).length
  return all.slice(Math.max(0, first - 1), last).map((f) => join(folder, f))
}

/** 묶음 하나의 줄. 쓰다 만 파일은 읽히는 데까지, 깨진 파일은 빈 목록 */
export function readChunk(file: string): Line[] {
  let text: string
  try {
    text = gunzipSync(readFileSync(file), { finishFlush: constants.Z_SYNC_FLUSH }).toString()
  } catch {
    return []
  }
  return text.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line) as Line]
    } catch {
      return []
    }
  })
}

/** 그 시각의 전체 상태. 기록이 없는 때(꺼짐, 갑자기 꺼진 뒤)면 undefined */
export function stateAt(folder: string, at: number): Record<string, unknown> | undefined {
  const file = chunks(folder, at, at)[0]
  const rows = file ? readChunk(file) : []
  if (!rows.length || rows[rows.length - 1].t < slotOf(at)) return
  const state: Record<string, unknown> = {}
  for (const { t, s, x } of rows) {
    if (t > at) break
    Object.assign(state, s)
    for (const key of x ?? []) delete state[key]
  }
  return state
}

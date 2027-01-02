// 이음 창구: 이음길(방송실 통합 관제)이 상태를 읽고 정해 둔 동작만 부르는 문. 이 PC 안에서만 열린다.
// 믹서 값을 바꾸는 동작은 내주지 않는다. 창구가 고장 나도 소리지기는 그대로 돈다.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { join } from 'node:path'
import {
  IEUM,
  type IeumBy,
  type IeumResult,
  type IeumStatus,
} from '../../../../packages/shared/ieum.ts'

const ID = 'sorijigi'
const BODY = 64 * 1024
const ROLES: IeumBy['role'][] = ['admin', 'volunteer', 'viewer']
const HOWS: IeumBy['how'][] = ['button', 'ask', 'auto']

export type IeumPlace = {
  /** 연결 카드를 두는 폴더 */
  folder: string
  /** 이음길이 [켜기]로 실행할 파일. 설치한 프로그램이 아니면 빈 글 */
  exe: string
}
type Options = IeumPlace & {
  version: string
  /** 이음길 안에서 열 화면 */
  ui: string
  status: () => IeumStatus
  run: (action: string, by: IeumBy) => Promise<IeumResult>
  journal: (from: number, to: number) => { at: number; text: string; ok: boolean }[]
  fail: (e: unknown) => void
  /** 상세 기록 */
  record: (kind: 'ieum', data: unknown) => void
}

const no = (text: string): IeumResult => ({ ok: false, need: 'no', text })

function byOf(raw: unknown): IeumBy | undefined {
  const { name, role, how } = (raw ?? {}) as Partial<IeumBy>
  if (typeof name !== 'string' || !ROLES.includes(role!) || !HOWS.includes(how!)) return
  return { name: name.replace(/\p{C}/gu, '').slice(0, 40), role: role!, how: how! }
}

export async function openIeum(o: Options) {
  const token = randomBytes(32).toString('base64url')
  const right = Buffer.from(`Bearer ${token}`)
  const allowed = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers.authorization ?? '')
    return given.length === right.length && timingSafeEqual(given, right)
  }

  async function runBody(req: IncomingMessage, heard: (body: unknown) => void) {
    const parts: Buffer[] = []
    let size = 0
    for await (const part of req) {
      parts.push(part)
      if ((size += part.length) > BODY) return
    }
    const body = JSON.parse(Buffer.concat(parts).toString('utf8')) ?? {}
    heard(body)
    const { action, by: rawBy } = body
    const by = byOf(rawBy)
    const found = o.status().actions.find((a) => a.id === action)
    if (!found || !by) return no('모르는 동작입니다.')
    if (by.role === 'viewer') return no('보기만 할 수 있는 역할입니다.')
    if (by.how === 'auto' && !found.auto) return no('사람이 눌러야 하는 동작입니다.')
    if (found.blocked) return no(found.blocked)
    return o.run(found.id, by).catch((e: Error) => no(e.message))
  }
  async function answer(req: IncomingMessage, res: ServerResponse) {
    let asked: unknown
    const reply = (code: number, body: unknown) => {
      // 상태는 ieum/status 로 바뀔 때만 적는다
      if (code !== 200 || !req.url?.endsWith('/status'))
        o.record('ieum', { what: `${req.method} ${req.url}`.slice(0, 200), asked, code, body })
      res
        .writeHead(code, {
          'content-type': 'application/json; charset=utf-8',
          // 다 읽지 않은 긴 글이 이어서 오지 않게
          ...(code === 413 && { connection: 'close' }),
        })
        .end(JSON.stringify(body))
    }
    // 브라우저의 웹페이지가 보낸 것과, 남의 이름 주소가 이 PC 를 가리키게 꾸민 것은 받지 않는다
    if (req.headers.origin !== undefined || req.headers.host !== host)
      return reply(403, { error: '이음길만 쓰는 창구입니다.' })
    if (!allowed(req)) return reply(401, { error: '열쇠가 맞지 않습니다.' })
    try {
      const { pathname, searchParams: q } = new URL(req.url!, 'http://x')
      const what = `${req.method} ${pathname}`
      if (what === 'GET /ieum/v1/status') return reply(200, o.status())
      if (what === 'GET /ieum/v1/journal') {
        const [from, to] = [Number(q.get('from')), Number(q.get('to'))]
        if (!Number.isFinite(from) || !Number.isFinite(to))
          return reply(400, { error: '시각이 잘못되었습니다.' })
        return reply(200, o.journal(from, to))
      }
      if (what !== 'POST /ieum/v1/run') return reply(404, { error: '없는 주소입니다.' })
      const result = await runBody(req, (body) => (asked = body))
      if (result) reply(200, result)
      else reply(413, { error: '너무 깁니다.' })
    } catch (e) {
      reply(400, { error: (e as Error).message })
    }
  }

  const http = createServer((req, res) => void answer(req, res))
  http.on('error', o.fail)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const host = `127.0.0.1:${(http.address() as { port: number }).port}`

  /** 읽는 중에 반쪽 파일이 보이지 않게 다른 이름으로 쓴 뒤 바꾼다 */
  function card(on: boolean) {
    const { version, ui, exe } = o
    const live = on ? { url: `http://${host}`, token, ui } : { url: '', token: '' }
    const pid = on ? process.pid : 0
    const at = Date.now()
    const body = { ieum: IEUM, id: ID, name: '소리지기', version, ...live, exe, pid, at }
    try {
      mkdirSync(o.folder, { recursive: true })
      const file = join(o.folder, `${ID}.json`)
      writeFileSync(`${file}.tmp`, JSON.stringify(body))
      renameSync(`${file}.tmp`, file)
    } catch (e) {
      o.fail(e)
    }
  }
  card(true)

  return {
    close() {
      // 지우지 않는다. 이음길이 exe 로 [켜기] 버튼을 만든다
      card(false)
      http.close()
      http.closeAllConnections()
    },
  }
}

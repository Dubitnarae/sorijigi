// 나중에 버그를 찾고 기능을 고칠 때 볼 기록. 날짜마다 파일 하나, 한 줄에 JSON 하나.
// API 키·PIN·접속 열쇠는 적지 않는다.
import { appendFileSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const KEEP_DAYS = 90
// shortcut: 하루 5 MB 를 넘으면 그날은 더 적지 않는다. 정상인데 넘는 날이 있으면 늘린다
const DAY_MAX = 5 << 20
const day = (d: Date) => d.toLocaleDateString('sv')

export type Log = {
  add: (kind: string, data?: Record<string, unknown>) => void
  /** 남아 있는 기록 전부, 오래된 것부터 */
  read: () => string[]
}
export const NO_LOG: Log = { add: () => {}, read: () => [] }

export function openLog(dir: string): Log {
  const files = () =>
    readdirSync(dir)
      .filter((f) => /^\d{4}-\d\d-\d\d\.log$/.test(f))
      .toSorted()
  // 기록을 못 남긴다고 프로그램이 멈추면 안 된다
  try {
    mkdirSync(dir, { recursive: true })
    const oldest = new Date()
    oldest.setDate(oldest.getDate() - KEEP_DAYS)
    for (const f of files()) if (f < day(oldest)) rmSync(join(dir, f))
  } catch (e) {
    console.error('기록 폴더', e)
  }
  return {
    add(kind, data) {
      const now = new Date()
      const file = join(dir, `${day(now)}.log`)
      try {
        if ((statSync(file, { throwIfNoEntry: false })?.size ?? 0) > DAY_MAX) return
        const at = now.toLocaleString('sv')
        appendFileSync(file, `${JSON.stringify({ at, kind, ...data })}\n`)
      } catch (e) {
        console.error('기록', e)
      }
    },
    read: () =>
      files().flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)),
  }
}

/** 오류 글에 API 키처럼 긴 글자가 섞여 있으면 지운다 */
export const scrub = (text: unknown) =>
  String(text)
    .slice(0, 2000)
    .replace(/[\w*-]{24,}/g, '…')

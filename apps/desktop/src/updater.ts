// 새 버전은 사람이 고른 때에만 받고, 프로그램을 끌 때 설치한다. 켤 때마다 있는지만 확인한다.
import type { AppUpdater } from 'electron-updater'
import type { UpdateState } from '../../../packages/shared/mixer.ts'

/** GitHub 릴리스 설명(HTML)을 평범한 글로 바꾼다 */
export function notesText(notes: unknown): string {
  return (typeof notes === 'string' ? notes : '')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<br\s*\/?>|<\/(p|li|h\d|div)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('\n')
}

export type Updater = ReturnType<typeof createUpdater>

export function createUpdater(
  u: Pick<AppUpdater, 'autoDownload' | 'on' | 'checkForUpdates' | 'downloadUpdate'>,
) {
  let state: UpdateState | null = null
  let tell = () => {}
  const set = (next: UpdateState | null) => {
    state = next
    tell()
  }
  u.autoDownload = false
  u.on('download-progress', (p) => {
    if (state?.stage === 'loading') set({ ...state, percent: Math.round(p.percent) })
  })
  // 실패는 아래 함수들이 알린다. 듣는 곳이 없으면 앱이 죽는다
  u.on('error', (e) => console.error('업데이트', e.message))

  return {
    state: () => state,
    onChange(f: () => void) {
      tell = f
    },
    /** 새 버전이 있으면 true */
    async check(): Promise<boolean> {
      if (state && state.stage !== 'found') return true
      const r = await u.checkForUpdates().catch(() => {
        throw new Error('새 버전을 확인하지 못했습니다. 인터넷 연결을 확인해 주세요.')
      })
      set(
        r?.isUpdateAvailable
          ? {
              version: r.updateInfo.version,
              notes: notesText(r.updateInfo.releaseNotes),
              stage: 'found',
              percent: 0,
            }
          : null,
      )
      return !!state
    },
    async download() {
      if (state?.stage !== 'found') return
      const found = state
      set({ ...found, stage: 'loading' })
      try {
        await u.downloadUpdate()
        set({ ...found, stage: 'ready' })
      } catch {
        set(found)
        throw new Error('새 버전을 받지 못했습니다. 인터넷 연결을 확인하고 다시 눌러 주세요.')
      }
    },
  }
}

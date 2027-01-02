import { release } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, powerSaveBlocker, safeStorage, shell } from 'electron'
import electronUpdater from 'electron-updater'
import { askBeforeClose } from './close.ts'
import { backup, openSafe } from './db/db.ts'
import { startApp } from './app.ts'
import { openLog, scrub } from './log.ts'
import { openRecord, writeSwitch } from './record.ts'
import { tunnelWith } from './server/support.ts'
import { logTo } from './state/recording.ts'
import { createUpdater } from './updater.ts'

const PORT = 8932
const BACKUP_AFTER_MS = 60_000
const HOUR_MS = 3_600_000
const POWER_MS = 10_000
const RELOAD_MS = 60_000
const FAIL_MS = 60_000

app.setAppUserModelId('com.dubitnarae.sorijigi')
// 두 번 켜면 두 프로그램이 같은 믹서를 다루게 되므로 하나만 허용한다
if (!app.requestSingleInstanceLock()) app.quit()
else {
  let win: BrowserWindow | undefined
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  const logs = join(app.getPath('userData'), 'logs')
  // 이음길·빛길과 함께 쓰는 폴더
  const shared = join(app.getPath('appData'), 'ieum')
  const basic = openLog(logs)
  let failedAt = -Infinity
  const record = openRecord({
    folder: join(logs, 'detail'),
    shared,
    app: '소리지기',
    version: app.getVersion(),
    fail(e) {
      // 디스크가 찬 동안 같은 오류가 기본 로그의 하루 몫을 다 쓰지 않게 한다
      if (performance.now() - failedAt < FAIL_MS) return
      failedAt = performance.now()
      basic.add('record-fail', { error: scrub(e) })
    },
    switched: (now) => basic.add('record', now),
  })
  // will-quit 에서 서버와 DB 를 닫은 뒤라 마지막 일까지 남는다
  app.on('quit', () => record.close())
  const log = logTo(basic, record)
  const trouble = (kind: string, e: unknown) =>
    log.add(kind, { error: scrub((e as Error)?.stack ?? e) })
  // 적기만 하고, 죽을지 말지는 원래대로 둔다
  process.on('uncaughtExceptionMonitor', (e) => trouble('crash', e))
  process.on('unhandledRejection', (e) => trouble('crash', e))
  app.whenReady().then(async () => {
    log.add('start', { version: app.getVersion(), windows: release() })
    try {
      const dev = process.env.ELECTRON_RENDERER_URL
      const file = join(app.getPath('userData'), 'sorijigi.db')
      const { db, from } = openSafe(file)
      if (from !== undefined) log.add('db-broken', { from })
      const { autoUpdater } = electronUpdater
      const updater = app.isPackaged ? createUpdater(autoUpdater) : undefined
      autoUpdater.on('error', (e) => trouble('update-fail', e))
      const options = {
        db,
        log,
        record,
        switchRecord: (on: boolean, by: string) => writeSwitch(shared, on, by),
        uiDir: join(import.meta.dirname, '../renderer'),
        port: PORT,
        devOrigin: dev && new URL(dev).origin,
        updater,
        version: app.getVersion(),
        // 이음길(방송실 통합 관제)이 이 폴더를 보고 붙는다
        ieum: {
          folder: join(shared, 'links'),
          exe: app.isPackaged ? process.execPath : '',
        },
        openTunnel: tunnelWith(
          join(app.isPackaged ? process.resourcesPath : 'vendor', 'cloudflared.exe'),
        ),
        // Windows 로그인 계정으로 잠그므로 DB 파일만 가져가서는 키를 읽을 수 없다
        secret: {
          seal: (text: string) => safeStorage.encryptString(text).toString('base64'),
          open: (sealed: string) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
        },
      }
      const server = await startApp(options, (e) => {
        dialog.showErrorBox(
          '데모 모드를 바꾸지 못했습니다',
          `소리지기를 끄고 다시 켜 주세요. ${String(e)}`,
        )
      })
      // 예배 중에 껐다 켤 때 설치를 기다리게 하지 않는다
      app.on('before-quit', () => {
        autoUpdater.autoInstallOnAppQuit = !server.inService()
      })
      app.on('will-quit', () => {
        log.add('quit')
        server.close()
        db.close()
      })
      win = new BrowserWindow({
        width: 1280,
        height: 800,
        title: '소리지기',
        backgroundColor: '#14161a',
        autoHideMenuBar: true,
        webPreferences: { sandbox: true },
      })
      let reloaded = -Infinity
      win.webContents.on('render-process-gone', (_e, d) => {
        log.add('window-gone', { ...d })
        // 봉사자가 빈 창을 보지 않게 다시 연다. 열자마자 또 죽으면 되풀이하지 않는다
        if (d.reason === 'clean-exit' || performance.now() - reloaded < RELOAD_MS) return
        reloaded = performance.now()
        win?.webContents.reload()
      })
      win.on('unresponsive', () => log.add('window-stuck'))
      // 켜 둔 채 Windows 를 끄면 quit 가 오지 않는다
      win.on('session-end', () => record.close())
      const page = dev ?? server.url
      const guide = new URL('/guide.html', page).href
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://') || url === guide) void shell.openExternal(url)
        return { action: 'deny' }
      })
      askBeforeClose(
        win,
        () => {
          const n = server.devices()
          if (!server.inService() && !n) return ''
          const now = server.inService()
            ? '예배 모드입니다'
            : `태블릿·휴대폰 ${n}대가 쓰는 중입니다`
          return `${now}. 소리지기를 끄면 태블릿·휴대폰도 모두 끊깁니다. 믹서 소리는 그대로 나옵니다.`
        },
        async (message) => {
          const buttons = ['계속 쓰기', '끄기']
          const r = await dialog.showMessageBox(win!, {
            type: 'warning',
            title: '소리지기',
            message,
            buttons,
            cancelId: 0,
            noLink: true,
          })
          return r.response === 1
        },
      )
      void win.loadURL(page)
      if (from !== undefined)
        void dialog.showMessageBox(win, {
          type: 'warning',
          title: '소리지기',
          message: from
            ? `저장 파일이 상해서 ${from}에 남긴 사본으로 열었습니다. 그 뒤에 바꾼 설정과 기록은 없습니다.`
            : '저장 파일이 상했고 남긴 사본도 없어 처음 상태로 열었습니다. 설정에서 백업 파일을 가져오거나 다시 정해 주세요.',
          detail: '상한 파일은 지우지 않고 이름만 바꿔 두었습니다. 믹서는 그대로입니다.',
        })
      const save = () => {
        try {
          backup(db, file)
        } catch (e) {
          trouble('backup-fail', e)
        }
      }
      // 켜지는 것을 늦추지 않게 나중에, 며칠씩 켜 두어도 날마다 남긴다
      const first = setTimeout(save, BACKUP_AFTER_MS)
      const daily = setInterval(save, HOUR_MS)
      // 태블릿으로만 쓰는 동안 PC 가 잠들면 모두 끊긴다. 화면은 꺼져도 된다
      let awake: number | undefined
      const power = setInterval(() => {
        const need = server.inService() || server.remoteOn()
        if (need) awake ??= powerSaveBlocker.start('prevent-app-suspension')
        else if (awake !== undefined) awake = void powerSaveBlocker.stop(awake)
      }, POWER_MS)
      app.on('will-quit', () => {
        clearTimeout(first)
        clearInterval(daily)
        clearInterval(power)
      })
      // 인터넷이 없어도 쓰는 데 지장이 없으므로 조용히 넘어간다
      updater?.check().catch(() => {})
    } catch (e) {
      trouble('start-fail', e)
      const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
      dialog.showErrorBox(
        '소리지기를 열지 못했습니다',
        busy ? `다른 프로그램이 ${PORT}번 포트를 쓰고 있습니다.` : String(e),
      )
      app.quit()
    }
  })
}

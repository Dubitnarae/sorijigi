import { release } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron'
import electronUpdater from 'electron-updater'
import { openDb } from './db/db.ts'
import { startApp } from './app.ts'
import { openLog, scrub } from './log.ts'
import { tunnelWith } from './server/support.ts'
import { createUpdater } from './updater.ts'

const PORT = 8932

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
  const log = openLog(join(app.getPath('userData'), 'logs'))
  const trouble = (kind: string, e: unknown) =>
    log.add(kind, { error: scrub((e as Error)?.stack ?? e) })
  // 적기만 하고, 죽을지 말지는 원래대로 둔다
  process.on('uncaughtExceptionMonitor', (e) => trouble('crash', e))
  process.on('unhandledRejection', (e) => trouble('crash', e))
  app.whenReady().then(async () => {
    log.add('start', { version: app.getVersion(), windows: release() })
    try {
      const dev = process.env.ELECTRON_RENDERER_URL
      const db = openDb(join(app.getPath('userData'), 'sorijigi.db'))
      const { autoUpdater } = electronUpdater
      const updater = app.isPackaged ? createUpdater(autoUpdater) : undefined
      autoUpdater.on('error', (e) => trouble('update-fail', e))
      const options = {
        db,
        log,
        uiDir: join(import.meta.dirname, '../renderer'),
        port: PORT,
        devOrigin: dev && new URL(dev).origin,
        updater,
        version: app.getVersion(),
        // 이음길(방송실 통합 관제)이 이 폴더를 보고 붙는다
        ieum: {
          folder: join(app.getPath('appData'), 'ieum', 'links'),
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
      win.webContents.on('render-process-gone', (_e, d) => log.add('window-gone', { ...d }))
      win.on('unresponsive', () => log.add('window-stuck'))
      const page = dev ?? server.url
      const guide = new URL('/guide.html', page).href
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://') || url === guide) void shell.openExternal(url)
        return { action: 'deny' }
      })
      void win.loadURL(page)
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

import { join } from 'node:path'
import { app, BrowserWindow, dialog, safeStorage, shell } from 'electron'
import { openDb } from './db/db.ts'
import { startServer } from './server/server.ts'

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
  app.whenReady().then(async () => {
    try {
      const dev = process.env.ELECTRON_RENDERER_URL
      const db = openDb(join(app.getPath('userData'), 'sorijigi.db'))
      const server = await startServer({
        db,
        uiDir: join(import.meta.dirname, '../renderer'),
        port: PORT,
        devOrigin: dev && new URL(dev).origin,
        // Windows 로그인 계정으로 잠그므로 DB 파일만 가져가서는 키를 읽을 수 없다
        secret: {
          seal: (text) => safeStorage.encryptString(text).toString('base64'),
          open: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
        },
      })
      app.on('will-quit', () => {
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
      win.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) void shell.openExternal(url)
        return { action: 'deny' }
      })
      void win.loadURL(dev ?? server.url)
    } catch (e) {
      const busy = (e as NodeJS.ErrnoException).code === 'EADDRINUSE'
      dialog.showErrorBox(
        '소리지기를 열지 못했습니다',
        busy ? `다른 프로그램이 ${PORT}번 포트를 쓰고 있습니다.` : String(e),
      )
      app.quit()
    }
  })
}

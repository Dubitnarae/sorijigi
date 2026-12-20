import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    title: '소리지기',
    backgroundColor: '#14161a',
    autoHideMenuBar: true,
    webPreferences: { sandbox: true },
  })
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(import.meta.dirname, '../renderer/index.html'))
}

app.setAppUserModelId('com.dubitnarae.sorijigi')
app.on('window-all-closed', () => app.quit())
app.whenReady().then(createWindow)

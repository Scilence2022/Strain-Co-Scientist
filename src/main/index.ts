import { app, BrowserWindow, dialog, nativeImage, nativeTheme, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ENGINE_EVENT_CHANNEL, type EngineEvent } from '@shared/ipc'
import { nativeThemeSource } from '@shared/domain'
import { Engine } from './engine/Engine'
import { registerIpc } from './ipc'
import { createBeforeQuitHandler } from './util/quit'
import { chooseProfileDirectory, requestedProfile } from './util/profile'

let mainWindow: BrowserWindow | null = null
let engine: Engine | null = null
const rendererUrl = new URL(process.env['ELECTRON_RENDERER_URL'] ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href).href

function resolveAppIconPath(): string | undefined {
  const candidates = [
    join(app.getAppPath(), 'build/icon.png'),
    join(__dirname, '../../build/icon.png'),
    join(process.resourcesPath, 'icon.png')
  ]
  return candidates.find((candidate) => existsSync(candidate))
}

function createWindow(): void {
  const iconPath = resolveAppIconPath()
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    backgroundColor: '#11161d',
    ...(iconPath ? { icon: iconPath } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault())
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url)
      if (['https:', 'http:'].includes(target.protocol) && !target.username && !target.password) {
        void shell.openExternal(target.href).catch(console.error)
      }
    } catch { /* Invalid external link. */ }
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function emitEngineEvent(event: EngineEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ENGINE_EVENT_CHANNEL, event)
}

function startPrimaryInstance(): void {
  app.on('second-instance', () => {
    if (!engine) return
    if (!mainWindow) {
      createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  void app.whenReady().then(() => {
    if (process.platform === 'darwin' && app.dock) {
      const iconPath = resolveAppIconPath()
      if (iconPath) {
        const image = nativeImage.createFromPath(iconPath)
        if (!image.isEmpty()) app.dock.setIcon(image)
      }
    }
    engine = new Engine(emitEngineEvent)
    nativeTheme.themeSource = nativeThemeSource(engine.getSettings().ui.theme)
    registerIpc(engine, (event) => {
      return event.sender === mainWindow?.webContents &&
        event.senderFrame === event.sender.mainFrame &&
        event.senderFrame?.url === rendererUrl
    })
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  app.on('before-quit', createBeforeQuitHandler(
    () => engine?.shutdown(),
    () => {
      engine = null
      app.quit()
    },
    (err) => {
      dialog.showErrorBox('Could not save application data', `The application remains open so you can retry quitting.\n\n${String(err)}`)
    }
  ))
}

function configureProfile(): boolean {
  try {
    const defaultUserData = app.getPath('userData')
    const profile = chooseProfileDirectory(app.getPath('appData'), defaultUserData, requestedProfile(process.argv))
    if (profile !== defaultUserData) {
      // Electron and the single-instance lock must use the same profile as
      // the application store. Do this before ready and before acquiring it.
      app.setPath('userData', profile)
      app.setPath('sessionData', profile)
    }
    return true
  } catch (error) {
    dialog.showErrorBox('Cannot open application data', String(error))
    return false
  }
}

if (configureProfile() && app.requestSingleInstanceLock()) startPrimaryInstance()
else app.quit()

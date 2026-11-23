import { app, BrowserWindow, Menu, dialog, screen, session, systemPreferences, type MenuItemConstructorOptions } from 'electron'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { registerIpc, closeCurrentNotebookSync } from './ipc'
import { recentWritesPending, whenRecentWritten } from './recent'
import { registerScheme, registerProtocolHandler } from './protocol'
import { chooseSettingsFolder, decideFirstRun, earlierSettings, firstRunQuestion, readInstallRecord, setAsideEarlierSettings, writeInstallRecord } from './settingsFolder'
import { changeViewSetting, loadViewSettings, viewSettings, viewSettingsWritesPending, whenViewSettingsWritten } from './viewSettings'
import { appWindow } from './windows'
import { openLink } from './links'
import type { ViewSettings } from '../shared/types'

registerScheme()

// Windows groups taskbar buttons and Start menu shortcuts by this id; it matches appId in
// electron-builder.yml so the installed shortcut and the running window share one button.
if (process.platform === 'win32') app.setAppUserModelId('app.pagebinder.desktop')

// The installed app and the development build keep separate settings folders, so nothing from
// development ever shows in an installed copy. See settingsFolder.ts.
{
  const folder = chooseSettingsFolder({
    packaged: app.isPackaged,
    explicitDir: process.argv.some((a) => a.startsWith('--user-data-dir')),
    appData: app.getPath('appData'),
    sharedDir: app.getPath('userData')
  })
  if (folder) app.setPath('userData', folder)
}

/**
 * This installation's ID, so a new installation can be told from a restart. On Windows the installer
 * writes the time of installation beside the app (build/installer.nsh); on macOS, copying the app
 * into Applications makes a new bundle with a new creation time.
 */
function installationId(): string {
  try {
    const written = join(process.resourcesPath, 'install-id.txt')
    if (existsSync(written)) return `installer:${readFileSync(written, 'utf8').trim()}`
    const target = process.platform === 'darwin' ? resolve(process.execPath, '../../..') : process.execPath
    const st = statSync(target)
    return `${process.platform}:${Math.round(st.birthtimeMs || st.ctimeMs)}`
  } catch {
    return 'unknown'
  }
}

/**
 * On the first start of every installation (a reinstall or an update) that finds settings left by
 * an earlier one, the user chooses: keep them, or start fresh (they move to a backup folder). Test seams: PAGEBINDER_TEST_PACKAGED=1 runs this outside an installed copy, and
 * PAGEBINDER_TEST_SETTINGS_CHOICE=keep|fresh answers the question.
 */
async function confirmSettings(): Promise<void> {
  if (!app.isPackaged && process.env['PAGEBINDER_TEST_PACKAGED'] !== '1') return
  const dir = app.getPath('userData')
  const version = app.getVersion()
  const id = installationId()
  const earlier = earlierSettings(dir)
  const decision = decideFirstRun(readInstallRecord(dir), earlier, id)
  if (decision === 'nothing') return
  if (decision === 'ask' && earlier) {
    const q = firstRunQuestion(earlier, dir)
    const preset = process.env['PAGEBINDER_TEST_SETTINGS_CHOICE']
    const choice = preset
      ? preset === 'fresh'
        ? 1
        : 0
      : dialog.showMessageBoxSync({ type: 'question', title: 'PageBinder', message: q.message, detail: q.detail, buttons: q.buttons, defaultId: 0, cancelId: 0, noLink: true })
    if (choice === 1) {
      setAsideEarlierSettings(dir)
      await session.defaultSession.clearStorageData({ storages: ['localstorage'] })
    }
  }
  writeInstallRecord(dir, version, id)
}

/** Icons are generated from resources/logo-artwork.jpg by scripts/make-icons.cjs. */
const ICON = join(__dirname, '../../resources/icon.png')
const DOCK_ICON = join(__dirname, '../../resources/icon-mac.png')

const isDev = !!process.env['ELECTRON_RENDERER_URL']

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'PageBinder',
    icon: ICON,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true
    }
  })
  win.once('ready-to-show', () => win.show())
  // In full screen Electron hides the menu bar on Windows and Linux, and Windows shows no title bar,
  // so the page offers its own way out (FullScreenBar.tsx) and must hear when full screen starts and
  // ends. The state is sent as a literal: on Windows isFullScreen() is still false inside
  // 'enter-full-screen'.
  const tellFullScreen = (on: boolean): void => {
    if (!win.webContents.isDestroyed()) win.webContents.send('window:fullScreen', on)
  }
  win.on('enter-full-screen', () => tellFullScreen(true))
  win.on('leave-full-screen', () => tellFullScreen(false))
  // Test seam: automated runs (PAGEBINDER_OPEN) keep their window on the second display so the
  // main one stays free; PAGEBINDER_TEST_DISPLAY=1 or 2 overrides.
  const testDisplay = process.env['PAGEBINDER_TEST_DISPLAY'] ?? (process.env['PAGEBINDER_OPEN'] ? '2' : '')
  if (testDisplay === '2') {
    const displays = screen.getAllDisplays()
    const primary = screen.getPrimaryDisplay()
    const second = displays.find((d) => d.id !== primary.id)
    if (second) {
      const { x, y, width, height } = second.workArea
      const bounds = { x: x + Math.max(0, Math.floor((width - 1280) / 2)), y: y + Math.max(0, Math.floor((height - 860) / 2)), width: Math.min(1280, width), height: Math.min(860, height) }
      win.setBounds(bounds)
      // Windows rescales a window that moves to a display with another scale factor (from 150% to
      // 125% it shrank 1280x860 to 1068x718, and clicks the tests aim near the bottom missed the
      // window), so the size is set again once the window is on the second display.
      win.setBounds(bounds)
    }
  }
  // Links in a text box open only through link:open (Ctrl+click or Open link); Chromium opens none of
  // them by itself, not even on Ctrl+click. Anything else that asks for a window gets none, and a web
  // address goes to the default browser (through the same test seam, see links.ts).
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) void openLink(url)
    return { action: 'deny' }
  })
  // Windows underlines misspelled words with its own spelling checker, which the page cannot ask
  // about a word. The page lets a right-click on text through, and the browser reports the word under
  // it and Windows' suggestions here; they go to the page's own menu (see spelling.ts). Electron shows
  // no menu of its own.
  if (process.platform === 'win32') {
    win.webContents.on('context-menu', (_e, params) => {
      if (params.isEditable) win.webContents.send('spell:misspelling', { word: params.misspelledWord, suggestions: params.dictionarySuggestions })
    })
  }
  if (isDev) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']!)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

function send(channel: string): void {
  BrowserWindow.getFocusedWindow()?.webContents.send(channel)
}

/**
 * Change a View setting kept on this computer: remember it, keep its menu checkbox (id = the
 * setting's name) in step, and tell every window. A checkbox's click handler calls this with
 * `item.checked`, which Electron has already flipped. Nothing here needs a focused window, which a
 * menu click does not always have.
 */
function setViewSetting(key: keyof ViewSettings, value: boolean): void {
  void changeViewSetting(key, value)
  const item = Menu.getApplicationMenu()?.getMenuItemById(key)
  if (item) item.checked = value
  const settings = viewSettings()
  for (const win of BrowserWindow.getAllWindows()) if (!win.webContents.isDestroyed()) win.webContents.send('view:changed', settings)
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin'
  // macOS slips its own "Enter Full Screen" item into any menu called View; this default turns that off
  // so the menu keeps only the app's Toggle Full Screen item.
  if (isMac) systemPreferences.setUserDefault('NSFullScreenMenuItemEverywhere', 'boolean', false)
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: 'About PageBinder', click: () => send('menu:about') },
              { type: 'separator' as const },
              { role: 'services' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const }
            ]
          }
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Notebook…', accelerator: 'CmdOrCtrl+Shift+N', click: () => send('menu:newNotebook') },
        { label: 'Open Notebook…', accelerator: 'CmdOrCtrl+O', click: () => send('menu:openNotebook') },
        { type: 'separator' },
        { label: 'New Page', accelerator: 'CmdOrCtrl+N', click: () => send('menu:newPage') },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => send('menu:save') },
        { type: 'separator' },
        { label: 'Page Setup…', accelerator: 'CmdOrCtrl+Shift+P', click: () => send('menu:pageSetup') },
        { label: 'Print Preview', accelerator: 'CmdOrCtrl+Alt+P', click: () => send('menu:printPreview') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => send('menu:print') },
        { label: 'Export Notebook…', accelerator: 'CmdOrCtrl+Shift+E', click: () => send('menu:export') },
        { type: 'separator' },
        { label: 'Page History…', accelerator: 'CmdOrCtrl+Shift+H', click: () => send('menu:history') },
        { label: 'Recycled Pages…', click: () => send('menu:recycle') },
        { label: 'Verify Notebook…', click: () => send('menu:verify') },
        { label: 'Notebook Properties…', click: () => send('menu:properties') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', registerAccelerator: false, click: () => send('menu:undo') },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', registerAccelerator: false, click: () => send('menu:redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Delete Selected Object', accelerator: 'CmdOrCtrl+Shift+Backspace', click: () => send('menu:deleteObject') }
      ]
    },
    {
      label: 'Insert',
      submenu: [
        { label: 'Text Box', accelerator: 'CmdOrCtrl+Shift+X', click: () => send('menu:insertTextBox') },
        { label: 'Picture…', accelerator: 'CmdOrCtrl+Shift+I', click: () => send('menu:insertImage') },
        { label: 'File Attachment…', accelerator: 'CmdOrCtrl+Shift+A', click: () => send('menu:insertFile') },
        { label: 'Table', accelerator: 'CmdOrCtrl+Shift+T', click: () => send('menu:insertTable') },
        { type: 'separator' },
        // Adds a link to the highlighted text or at the caret, or edits the link the caret is in, as
        // Ctrl+K does in Microsoft Office. Sent to the window on screen even when none has focus.
        { id: 'insertLink', label: 'Link…', accelerator: 'CmdOrCtrl+K', click: () => appWindow()?.webContents.send('menu:insertLink') }
      ]
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Page Border', accelerator: 'CmdOrCtrl+Shift+B', click: () => send('menu:togglePageBorder') },
        { label: 'Toggle Grid', accelerator: 'CmdOrCtrl+Shift+G', click: () => send('menu:toggleGrid') },
        { type: 'separator' },
        // Kept for this computer, not with the page like the border and grid above.
        { id: 'alignPageLeft', label: 'Align Page Left', type: 'checkbox', checked: viewSettings().alignPageLeft, click: (item) => setViewSetting('alignPageLeft', item.checked) },
        { id: 'groupsInPageList', label: 'Show Groups in Page List', type: 'checkbox', checked: viewSettings().groupsInPageList, click: (item) => setViewSetting('groupsInPageList', item.checked) },
        { type: 'separator' },
        {
          id: 'toggleFullScreen',
          label: 'Toggle Full Screen',
          accelerator: isMac ? 'Ctrl+Cmd+F' : 'F11',
          click: () => {
            const win = appWindow()
            win?.setFullScreen(!win.isFullScreen())
          }
        },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: () => send('menu:zoomIn') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => send('menu:zoomOut') },
        { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: () => send('menu:zoomReset') },
        { type: 'separator' },
        { role: 'toggleDevTools' }
      ]
    },
    { role: 'windowMenu' },
    {
      label: 'Help',
      submenu: [
        { label: 'About PageBinder', click: () => send('menu:about') },
        { label: 'Getting Started', click: () => send('menu:doc:getting-started') },
        { label: 'Program Description', click: () => send('menu:doc:description') },
        { label: 'Keyboard Shortcuts', click: () => send('menu:doc:shortcuts') },
        { label: 'Page History and Verify Notebook', click: () => send('menu:doc:history-verify') },
        { label: 'Recovery Guide', click: () => send('menu:doc:recovery') },
        { label: 'Dependencies and Licences', click: () => send('menu:doc:dependencies') },
        { label: 'Uninstalling', click: () => send('menu:doc:uninstall') }
      ]
    }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

app.whenReady().then(async () => {
  // The packaged app takes its Dock icon from the bundle; during development it is set here.
  if (process.platform === 'darwin' && existsSync(DOCK_ICON)) app.dock?.setIcon(DOCK_ICON)
  // Before any window: settings from an earlier installation are kept or set aside first.
  try {
    await confirmSettings()
  } catch {
    /* the app works without its settings files; never block startup on them */
  }
  // After the settings are kept or set aside, and before the menu, whose checkboxes show them.
  loadViewSettings(app.getPath('userData'))
  registerIpc()
  registerProtocolHandler()
  buildMenu()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  // Closing the last window releases the notebook so another window or
  // instance can open it, even on macOS where the app keeps running.
  closeCurrentNotebookSync()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', (e) => {
  // The page last opened, and a View setting just changed, are written in the background; let that
  // finish, so the next start reopens that page and keeps the setting even when PageBinder is quit
  // straight after.
  if (recentWritesPending() || viewSettingsWritesPending()) {
    e.preventDefault()
    void Promise.all([whenRecentWritten(), whenViewSettingsWritten()]).finally(() => app.quit())
    return
  }
  closeCurrentNotebookSync()
})

process.on('SIGINT', () => {
  closeCurrentNotebookSync()
  app.quit()
})
process.on('SIGTERM', () => {
  closeCurrentNotebookSync()
  app.quit()
})

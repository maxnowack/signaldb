import path from 'path'
import { app, BrowserWindow, ipcMain, MessageChannelMain } from 'electron'
import { createElectronHost } from '@signaldb/electron/main'
import createFilesystemAdapter from '@signaldb/fs'

createElectronHost({
  ipcMain,
  MessageChannelMain,
  storage: name => createFilesystemAdapter(path.join(app.getPath('userData'), 'signaldb', name)),
})

/**
 * Opens a window with the todo app.
 * @returns A promise resolving once the window has loaded.
 */
async function createWindow() {
  const win = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

void app.whenReady().then(createWindow)

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

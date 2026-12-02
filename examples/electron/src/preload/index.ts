import { ipcRenderer } from 'electron'
import { setupElectronPreload } from '@signaldb/electron/preload'

setupElectronPreload(ipcRenderer)

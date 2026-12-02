import { Collection } from '@signaldb/core'
import maverickjsReactivityAdapter from '@signaldb/maverickjs'
import { createElectronDataAdapter } from '@signaldb/electron/renderer'

const Todos = new Collection<{ id: string, text: string, completed: boolean }>(
  'todos',
  createElectronDataAdapter(),
  { reactivity: maverickjsReactivityAdapter },
)

export default Todos

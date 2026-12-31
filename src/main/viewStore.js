import { randomUUID } from 'node:crypto'
import Store from 'electron-store'
import { createViewRepository } from '../shared/viewNotes.js'

const store = new Store({ name: 'view-notes' })
export const views = createViewRepository({
  read: () => store.get('data'),
  write: (value) => store.set('data', value),
  newId: randomUUID
})

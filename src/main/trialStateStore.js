import Store from 'electron-store'
import { randomUUID } from 'node:crypto'
import { createTrialState } from '../shared/trialState.js'

const store = new Store({ name: 'trial-checkpoints' })
export const trialState = createTrialState({
  read: () => store.get('data'),
  write: (value) => store.set('data', value),
  makeId: randomUUID
})

import Store from 'electron-store'
import { randomUUID, createHash } from 'node:crypto'
import { createTrialState } from '../shared/trialState.js'

const store = new Store({ name: 'trial-checkpoints' })
export function accountState(origin, id) {
  const key =
    'pro-' +
    createHash('sha256')
      .update(JSON.stringify([origin, id]))
      .digest('hex')
  return createTrialState({
    read: () => store.get(key),
    write: (value) => store.set(key, value),
    makeId: randomUUID
  })
}
export const trialState = createTrialState({
  read: () => store.get('data'),
  write: (value) => store.set('data', value),
  makeId: randomUUID
})

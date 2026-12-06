import { TYPERT_REMOTE } from './remote.js'
export const TYPERT = {
  package: 'dsh-subscription-quota', face: 'host', schemas: [],
  get invocations() { return TYPERT_REMOTE.descriptors },
  model: { services: [], events: [], objects: [] },
}

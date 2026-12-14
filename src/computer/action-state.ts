import { createHash } from 'node:crypto'

// Historical desktop diagnostics used a durable unresolved marker file. The
// reference engine keeps uncertainty in the single tool receipt instead; this
// helper remains only for hashing call identifiers in local journals.
export function actionKey(key: string) {
  return createHash('sha256').update(key).digest('hex')
}

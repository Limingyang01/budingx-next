import { createHash } from 'node:crypto'

export function actionKey(key: string) {
  return createHash('sha256').update(key).digest('hex')
}

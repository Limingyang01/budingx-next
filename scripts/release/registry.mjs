import { setTimeout as pause } from 'node:timers/promises'

export async function waitForRegistryVersion(
  read,
  version,
  {
    attempts = 61,
    intervalMs = 10000,
    maxWaitMs = 600000,
    now = () => performance.now(),
    tag,
    integrity,
    sleep = pause,
    onPending = () => {}
  } = {}
) {
  if (
    !Number.isSafeInteger(attempts) ||
    attempts < 1 ||
    !Number.isFinite(intervalMs) ||
    intervalMs < 0 || !Number.isFinite(maxWaitMs) || maxWaitMs <= 0
  )
    throw new Error('Invalid registry polling limits')
  const deadline = now() + maxWaitMs
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const metadata = await read()
      if (metadata?.version === version) {
        if (integrity && metadata.dist?.integrity && metadata.dist.integrity !== integrity) {
          throw new Error('Registry integrity differs from the uploaded tarball; inspect the receipt before continuing.')
        }
        if ((!integrity || metadata.dist?.integrity === integrity) &&
            (!tag || metadata['dist-tags']?.[tag] === version)) return metadata
      }
      throw Object.assign(new Error('Version or release metadata has not propagated'), {
        code: 'EREGISTRYPENDING'
      })
    } catch (error) {
      const details = `${error.code || ''} ${error.err || ''}`
      if (
        !/\b(E404|ETARGET|ENOVERSIONS|EREGISTRYPENDING|EAI_AGAIN|ECONNRESET|ETIMEDOUT|E502|E503)\b/.test(
          details
        )
      )
        throw error
      const remainingMs = deadline - now()
      if (attempt === attempts || remainingMs <= 0)
        throw new Error(
          'Upload was accepted but the full registry receipt is not publicly visible yet; do not publish again. Inspect the saved receipt and npm processing status.',
          { cause: error }
        )
      onPending(attempt, attempts)
      await sleep(Math.min(intervalMs, remainingMs))
    }
  }
}

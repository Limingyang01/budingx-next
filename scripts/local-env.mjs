import { existsSync } from 'node:fs'
import { loadEnvFile } from 'node:process'
import { ConfigStore } from '../src/tui/dist/storage/config-store.js'

const local = '.env.e2e.local'
if (existsSync(local)) {
  const stored = new ConfigStore().load()
  if (stored.defaultModelId && stored.models.some(profile => profile.id === stored.defaultModelId)) {
    for (const name of ['BUDINGX_MODEL', 'BUDINGX_BASE_URL', 'BUDINGX_API_KEY']) process.env[name] ??= ''
  }
  loadEnvFile(local)
}

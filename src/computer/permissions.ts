import type { ComputerApplication } from './application-inventory.js'
import type { ProvisionEvent, ProvisionPhase, ProvisionState } from './provisioning.js'

export type ComputerWindowGrant = 'observe' | 'input'

export type ComputerPermissionWindow = {
  id: string
  hwnd: string
  app: string
  path: string
  enabled: boolean
  title: string
  foreground: boolean
  minimized?: boolean
  observe: boolean
  input: boolean
}

export type ComputerPermissionsPanelController = {
  readonly platformLabel?: string
  readonly capabilitySummary?: string
  readonly platformSupported: boolean
  readonly enabled: boolean
  readonly revision?: number
  readonly hasApplications?: boolean
  mentionsApplication?(text: string): boolean
  grantedApplications?(): ComputerApplication[]
  onRevoke?(listener: () => void): () => void
  setEnabled(enabled: boolean): Promise<void>
  list(scope?: 'granted'): Promise<{
    applications: ComputerApplication[]
    windows: ComputerPermissionWindow[]
  }>
  addLocalApp?(path: string): Promise<void>
  setAppEnabled(path: string, enabled: boolean, signal?: AbortSignal): Promise<void>
  canAuthorize?(path: string): boolean
  isAppEnabled(path: string): boolean
  /** Legacy internal fixture API; the product panel uses the persistent application switch. */
  setGrant(windowId: string, permission: ComputerWindowGrant, allowed: boolean): Promise<void>
  /** 0.13.3：运行时供给面。enabled 保持意图语义；执行能力门控见 windows-mcp.supported。 */
  readonly provisioningState: ProvisionState
  readonly provisioningPhase?: ProvisionPhase
  readonly provisioningError?: string
  subscribeProvisioning(listener: (event: ProvisionEvent) => void): () => void
  startProvisioning(): void
}

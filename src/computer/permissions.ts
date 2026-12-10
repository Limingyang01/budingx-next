export type ComputerWindowGrant = 'observe' | 'input'

export type ComputerPermissionWindow = {
  id: string
  hwnd: string
  app: string
  title: string
  foreground: boolean
  minimized?: boolean
  observe: boolean
  input: boolean
}

export type ComputerPermissionsPanelController = {
  readonly platformSupported: boolean
  readonly enabled: boolean
  setEnabled(enabled: boolean): Promise<void>
  list(): Promise<{
    applications: { id: string; name: string }[]
    windows: ComputerPermissionWindow[]
  }>
  setGrant(windowId: string, permission: ComputerWindowGrant, allowed: boolean): Promise<void>
}

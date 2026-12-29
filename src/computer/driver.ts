export type FixtureWindow = { hwnd: string; pid: number }

export type Rectangle = { left: number; top: number; width: number; height: number }
export type DesktopBounds = Rectangle

export type DesktopWindow = FixtureWindow & {
  /** Native owner of a top-level popup, when known to belong to the same process. */
  ownerHwnd?: string | null
  mainWindow?: boolean
  preferredWindow?: boolean
  onScreen?: boolean
  windowRole?: 'window' | 'sheet' | 'dialog'
  focusSource?: 'axWindow' | 'axElement'
  focusedSearch?: boolean
  filePicker?: boolean
  processStartedAt: string
  app: string
  path: string
  title: string
  bounds: Rectangle
  foreground: boolean
  minimized?: boolean
  desktopLayout?: string
}

export type WindowsTargetIdentity = Pick<DesktopWindow, 'hwnd' | 'pid' | 'processStartedAt'>

export type DesktopElement = {
  label: string
  name: string
  controlType: string
  automationId: string
  bounds: Rectangle
  isEnabled: boolean
  isPassword: boolean
  focused?: boolean
  patterns: string[]
  value?: string
}

export type DesktopSnapshot = { window: DesktopWindow; generation: number; elements: DesktopElement[] }

export type DesktopPoint = { x: number; y: number } | { label: string; generation: number }

export type DesktopAction =
  | { kind: 'click'; at: DesktopPoint; button?: 'left' | 'right'; count?: 1 | 2 }
  | { kind: 'type'; text: string; at?: DesktopPoint; submit?: boolean }
  | { kind: 'key'; keys: string }
  | { kind: 'scroll'; at: DesktopPoint; direction: 'up' | 'down' | 'left' | 'right'; amount?: number }
  | { kind: 'drag'; from: DesktopPoint; to: DesktopPoint }
  | { kind: 'activate' }

export type Display = {
  id: string
  bounds: Rectangle
  workArea: Rectangle
  primary: boolean
  dpi: number
  scale: number
}

export type Screenshot = {
  frameId: string
  bounds: Rectangle
  desktopLayout?: string
  width: number
  height: number
  mediaType: 'image/png'
  data: string
}

export type DesktopScreenshot = Screenshot

export type StopReceipt = {
  generation: number
  cancelled: number
  released: number
  stoppedAt: string
}

export interface ComputerDriver {
  overlay?: typeof import('./overlay.js').createComputerOverlay
  prepare?(): Promise<void>
  displays(): Promise<Display[]>
  windows(): Promise<DesktopWindow[]>
  inspectWindow?(target: DesktopWindow): Promise<DesktopWindow | undefined>
  /** Bool-only protection probe; never returns password values or a UIA tree. */
  hasProtectedContent?(target: DesktopWindow): Promise<boolean>
  screenshot(target: DesktopWindow, maxEdge?: number): Promise<Screenshot>
  snapshot(target: DesktopWindow, maxNodes?: number): Promise<DesktopSnapshot>
  armQuickScroll?(target: DesktopWindow, signal: AbortSignal): Promise<void>
  quickScroll?(target: DesktopWindow, direction: 'up' | 'down', signal: AbortSignal): Promise<void>
  perform(target: DesktopWindow, action: DesktopAction): Promise<void>
  launch(app: string): Promise<void>
  stop(): Promise<StopReceipt>
  close(): Promise<void>
}

export type FixtureWindow = { hwnd: string; pid: number }

export type Rectangle = { left: number; top: number; width: number; height: number }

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
  width: number
  height: number
  mediaType: 'image/png'
  data: string
}

export type StopReceipt = {
  generation: number
  cancelled: number
  released: number
  stoppedAt: string
}

export interface ComputerDriver {
  displays(): Promise<Display[]>
  screenshot(target: FixtureWindow, maxEdge?: number): Promise<Screenshot>
  stop(): Promise<StopReceipt>
  close(): Promise<void>
}

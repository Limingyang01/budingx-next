import { COMPUTER_ERROR, ComputerError } from '../errors.js'

type WindowInfo = { windowId: string; bounds: { width: number; height: number } }
type Target = { appHandle: string; windowId: string; normalized?: boolean }
type Point = Target & { x: number; y: number }
type Drag = Target & { fromX: number; fromY: number; toX: number; toY: number }

interface Frame {
  width: number
  height: number
  image?: { width: number; height: number }
}

export class CuaCoordinates {
  private readonly applications = new Map<string, Map<string, Frame>>()

  observe(appHandle: string, windows: readonly WindowInfo[], windowId?: string): void {
    const previous = this.applications.get(appHandle)
    const current = new Map<string, Frame>(windowId === undefined ? [] : previous)
    if (windowId !== undefined && !windows.some(window => window.windowId === windowId)) current.delete(windowId)
    for (const window of windows) {
      const { width, height } = window.bounds
      const old = previous?.get(window.windowId)
      current.set(window.windowId, old?.width === width && old.height === height ? old : { width, height })
    }
    this.applications.set(appHandle, current)
  }

  screenshot(
    appHandle: string, windowId: string, bounds: { width: number; height: number }, image: { width: number; height: number },
  ): void {
    let frames = this.applications.get(appHandle)
    if (!frames) {
      frames = new Map()
      this.applications.set(appHandle, frames)
    }
    frames.set(windowId, { width: bounds.width, height: bounds.height, image: { width: image.width, height: image.height } })
  }

  parameters(request: { params: Point }): Point
  parameters(request: { params: Drag }): Drag
  parameters(request: { params: Point | Drag }) {
    const params = request.params
    const native = { ...params }
    const frame = this.applications.get(params.appHandle)?.get(params.windowId)
    if (!frame || frame.width <= 0 || frame.height <= 0) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    const normalized = params.normalized === true
    if (!normalized && !frame.image) throw new ComputerError(COMPUTER_ERROR.STALE_ELEMENT)
    const convert = (value: number, axis: 'width' | 'height'): number => {
      const pixels = frame.image?.[axis] ?? frame[axis]
      if (normalized) return Math.min(value / 1000 * frame[axis], Math.max(0, frame[axis] - 1))
      if (value >= pixels) throw new ComputerError(COMPUTER_ERROR.INVALID_INPUT, '坐标超出最新截图')
      return value * frame[axis] / pixels
    }
    delete native.normalized
    if ('x' in native) {
      native.x = convert(native.x, 'width')
      native.y = convert(native.y, 'height')
    } else {
      native.fromX = convert(native.fromX, 'width')
      native.fromY = convert(native.fromY, 'height')
      native.toX = convert(native.toX, 'width')
      native.toY = convert(native.toY, 'height')
    }
    return native
  }
}

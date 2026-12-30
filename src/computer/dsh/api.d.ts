export type CuaOperation = { method: string; params: Record<string, unknown> }

export type CuaWindow = {
  readonly windowId: string
  getAccessibilityTree(options?: { showDiff?: boolean }): Promise<string>
  click(target: string | [number, number], options?: { clickCount: 1 | 2 }): Promise<{ dispatched: boolean }>
  setValue(elementId: string, value: string): Promise<{ dispatched: boolean }>
  invoke(elementId: string): Promise<{ dispatched: boolean }>
  typeText(text: string): Promise<{ dispatched: boolean }>
  pressKey(key: string): Promise<{ dispatched: boolean }>
  scroll(options: { x: number; y: number; deltaLinesX: number; deltaLinesY: number }): Promise<{ dispatched: boolean }>
}

export function createCuaApi(dispatch: (operation: CuaOperation) => Promise<unknown>): {
  getApp(selector: string): Promise<{ getWindow(windowId: string): Promise<CuaWindow> }>
}

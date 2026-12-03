export class BrowserError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message)
    this.name = 'BrowserError'
  }
}
export const FULL_AUTO_REQUIRED = '该命令只有全自动模式才能使用'

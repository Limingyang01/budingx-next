import { COMPUTER_ERROR, ComputerError } from './errors.js'
import type { ComputerDriver } from './driver.js'
import { WindowsComputerDriver } from './windows-driver.js'

// T2 internal host. Product tool registration and app authorization arrive in T5.
export class ComputerHost {
  private active?: { owner: string; driver: ComputerDriver }

  forOwner(owner: string): ComputerDriver {
    if (this.active && this.active.owner !== owner) throw new ComputerError(COMPUTER_ERROR.BUSY)
    this.active ??= { owner, driver: new WindowsComputerDriver() }
    return this.active.driver
  }

  async close(owner: string): Promise<void> {
    const active = this.active
    if (!active || active.owner !== owner) return
    await active.driver.close()
    if (this.active === active) this.active = undefined
  }
}

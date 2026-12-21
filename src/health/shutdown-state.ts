import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';

/**
 * "Are we closing?" Set as soon as shutdown starts (SIGTERM), before the
 * connections close, so /health/ready says 503 at once and the load
 * balancer stops sending new shoppers (Phase 11, Steps 1 and 4).
 */
@Injectable()
export class ShutdownState implements BeforeApplicationShutdown {
  private closing = false;

  get isShuttingDown(): boolean {
    return this.closing;
  }

  beforeApplicationShutdown(): void {
    this.closing = true;
  }
}

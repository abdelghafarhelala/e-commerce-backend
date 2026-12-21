import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';

/**
 * "Are we closing?" /health/ready answers 503 as soon as this is true, so
 * the load balancer stops sending new shoppers (Phase 11, Steps 1 and 4).
 * gracefulShutdown() sets it FIRST, before anything starts closing.
 */
@Injectable()
export class ShutdownState implements BeforeApplicationShutdown {
  private closing = false;

  get isShuttingDown(): boolean {
    return this.closing;
  }

  begin(): void {
    this.closing = true;
  }

  /** In case the app is closed another way (a test, a script). */
  beforeApplicationShutdown(): void {
    this.begin();
  }
}

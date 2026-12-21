import type { INestApplicationContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ShutdownState } from './health/shutdown-state';
import { gracefulShutdown } from './shutdown';

/** A tiny stand-in for the app: settings, the "closing" flag, and close(). */
function fakeApp(close: () => Promise<void>) {
  const state = new ShutdownState();
  const settings: Record<string, number> = {
    SHUTDOWN_DRAIN_MS: 5000,
    SHUTDOWN_TIMEOUT_MS: 25_000,
  };
  const calls: string[] = [];
  const app = {
    get: (token: unknown) =>
      token === ConfigService ? { get: (key: string) => settings[key] } : state,
    close: () => {
      calls.push(state.isShuttingDown ? 'close (not ready)' : 'close (READY!)');
      return close();
    },
  } as unknown as INestApplicationContext;
  return { app, state, calls };
}

describe('gracefulShutdown', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('says "not ready" at once, waits the drain delay, then closes', async () => {
    const { app, state, calls } = fakeApp(() => Promise.resolve());
    const exit = jest.fn();
    const done = gracefulShutdown(app, { exit });

    expect(state.isShuttingDown).toBe(true);
    await jest.advanceTimersByTimeAsync(4999);
    expect(calls).toEqual([]); // still draining
    await jest.advanceTimersByTimeAsync(1);
    await done;
    expect(calls).toEqual(['close (not ready)']);
    expect(exit).not.toHaveBeenCalled();
  });

  it('a close that never ends (a stuck job) exits with 1 at the deadline', async () => {
    const { app } = fakeApp(() => new Promise<void>(() => undefined));
    const exit = jest.fn();
    void gracefulShutdown(app, { exit });

    await jest.advanceTimersByTimeAsync(24_999);
    expect(exit).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(exit).toHaveBeenCalledWith(1);
  });
});

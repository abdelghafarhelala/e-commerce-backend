import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Phase 10, Step 0: every script that starts Jest uses the same Node flags.
 *
 * Before this test, `npm test` had `--experimental-vm-modules` (one unit test
 * imports files at run time and needs it), but `test:cov`, `test:watch` and
 * `test:debug` didn't: under them that test always failed, and nobody
 * noticed, because nobody ran them.
 */
const FLAG = '--experimental-vm-modules';

const scripts = (
  JSON.parse(
    readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8'),
  ) as { scripts: Record<string, string> }
).scripts;

/** Scripts that start Jest (directly, or through node). */
const jestScripts = Object.entries(scripts).filter(([, command]) =>
  /\bjest\b/.test(command),
);

describe('test scripts', () => {
  it('there are several (the check below is not empty)', () => {
    expect(jestScripts.length).toBeGreaterThanOrEqual(5);
  });

  it.each(jestScripts)('%s passes --experimental-vm-modules', (_, command) => {
    expect(command).toContain(FLAG);
  });

  it('test:cov:all exists (unit + e2e coverage, one report)', () => {
    expect(scripts['test:cov:all']).toBeDefined();
  });
});

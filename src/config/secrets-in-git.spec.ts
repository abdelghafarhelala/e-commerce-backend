import { execFileSync } from 'node:child_process';

/**
 * Phase 8, Step 8.2: no secrets file is ever committed. `.gitignore` already
 * ignores `.env`, but `git add -f` (or a new name like `.env.staging`) gets
 * past it. Only the example, with fake values, belongs in git.
 */
describe('secrets stay out of git', () => {
  it('no tracked file is named .env* except .env.example', () => {
    const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
    expect(tracked.length).toBeGreaterThan(50);
    const envFiles = tracked.filter((path) => /(^|\/)\.env(\..*)?$/.test(path));
    expect(envFiles).toEqual(['.env.example']);
  });
});

// Phase 10, Step 3: hunt flaky tests. Runs the whole e2e suite N times
// (default 5) and lists every test that failed in ANY run, with how often.
// A test that fails once in five, with no code change, is flaky: fix it or
// explain it. Usage: npm run test:e2e:repeat [-- <runs>]
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runs = Number(process.argv[2] ?? 5);
const dir = mkdtempSync(join(tmpdir(), 'e2e-repeat-'));
const failures = new Map(); // test name -> runs it failed in
const times = [];

for (let run = 1; run <= runs; run++) {
  const out = join(dir, `run-${run}.json`);
  const started = Date.now();
  spawnSync('npm', ['run', '-s', 'test:e2e', '--', '--json', `--outputFile=${out}`], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const seconds = Math.round((Date.now() - started) / 1000);
  times.push(seconds);
  let report;
  try {
    report = JSON.parse(readFileSync(out, 'utf8'));
  } catch {
    console.log(`run ${run}: no report (the run crashed)`);
    failures.set('(the whole run crashed)', [...(failures.get('(the whole run crashed)') ?? []), run]);
    continue;
  }
  for (const file of report.testResults) {
    const failed = file.assertionResults.filter((a) => a.status === 'failed');
    // A file that failed to start (no assertions) counts as one failure.
    if (file.status === 'failed' && failed.length === 0) {
      const name = `${file.name.split('/test/').pop()} (did not start)`;
      failures.set(name, [...(failures.get(name) ?? []), run]);
    }
    for (const a of failed) {
      const name = `${file.name.split('/test/').pop()} › ${a.fullName}`;
      failures.set(name, [...(failures.get(name) ?? []), run]);
    }
  }
  console.log(
    `run ${run}/${runs}: ${report.numPassedTests} passed, ${report.numFailedTests} failed, ${seconds} s`,
  );
}

console.log(`\ntimes: ${times.join(' s, ')} s`);
if (failures.size === 0) {
  console.log(`no flaky test: every test passed in all ${runs} runs`);
} else {
  console.log('\nfailed at least once:');
  for (const [name, inRuns] of failures) {
    console.log(`  ${inRuns.length}/${runs}  ${name}  (runs ${inRuns.join(', ')})`);
  }
  process.exitCode = 1;
}

import { spawn } from 'node:child_process';
import process from 'node:process';

const modes = [
  ['Profiles and clean install', 'tests/e2e/profiles.mjs'],
  ['Scanner and execution', 'tests/e2e/scanner.mjs'],
  ['Kula application access', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_KULA'],
  ['SmartRecruiters screening access', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_SMARTRECRUITERS'],
  ['Local AI', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_AI_ANSWERS'],
  ['Tailored resume upload', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_TAILORED_RESUME'],
  ['Lever PDF answer recovery', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_LEVER_RESUME_RECOVERY'],
  ['GridUnity complete résumé', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_GRIDUNITY'],
  ['GridUnity partial incident', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_GRIDUNITY', 'partial'],
  ['Saved answers', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_SAVED_ANSWERS'],
  ['Documents and attachment', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_DOCUMENTS'],
  ['Application tracker', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_TRACKING'],
  ['Universal dropdowns', 'tests/e2e/scanner.mjs', 'APPLYPILOT_TEST_DROPDOWNS'],
];

async function run(mode) {
  const [label, runner, setting, value = '1'] = mode;
  const settings = { ...process.env };
  // Optional live, development, benchmark, and upgrade modes are run separately.
  for (const name of Object.keys(settings)) {
    if (name.startsWith('APPLYPILOT_TEST_') && name !== 'APPLYPILOT_TEST_CHROME') delete settings[name];
  }
  if (setting) settings[setting] = value;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [runner], { env: settings, stdio: 'inherit' });
    child.once('error', (error) => {
      process.stderr.write(`${label}: ${error.message}\n`);
      resolve({ label, passed: false });
    });
    child.once('exit', (code) => resolve({ label, passed: code === 0 }));
  });
}

for (const mode of modes) {
  const result = await run(mode);
  process.stdout.write(`${result.label}: ${result.passed ? 'passed' : 'failed'}\n`);
  if (!result.passed) {
    // Keep running the independent suites so the release report covers all failures.
    process.exitCode = 1;
  }
}

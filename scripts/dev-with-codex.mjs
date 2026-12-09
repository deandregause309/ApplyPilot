import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import process from 'node:process';
import { startCodexBridge } from './codex-bridge.mjs';

const extensionId = process.argv[2];
if (!/^[a-p]{32}$/.test(extensionId ?? '')) {
  process.stderr.write('Run npm run dev:codex -- <extension ID shown in ApplyPilot AI settings>.\n');
  process.exit(1);
}

const { server, token } = startCodexBridge({ extensionId });
server.once('error', (error) => {
  process.stderr.write(`Could not start the ApplyPilot bridge (${error.code}).\n`);
  process.exitCode = 1;
});
server.once('listening', () => {
  process.stdout.write(`ApplyPilot Codex bridge pairing token: ${token}\n`);
  const dev = spawn(process.execPath, [resolve('node_modules/wxt/bin/wxt.mjs'), '-b', 'chrome'], { stdio: 'inherit', shell: false });
  const stop = () => { if (dev.exitCode === null) dev.kill(); server.close(); };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, stop);
  dev.once('error', () => { process.exitCode = 1; stop(); });
  dev.once('exit', (code) => { process.exitCode = code ?? 0; server.close(); });
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import process from 'node:process';
import { unzipSync, strFromU8 } from 'fflate';

const output = resolve('.output');
const project = JSON.parse(await readFile('package.json', 'utf8'));
const unpacked = resolve(output, 'chrome-mv3');
const zipPath = resolve(output, `applypilot-${project.version}-chrome.zip`);
const archive = unzipSync(await readFile(zipPath));
const manifest = JSON.parse(strFromU8(archive['manifest.json']));
const diskManifest = JSON.parse(await readFile(resolve(unpacked, 'manifest.json'), 'utf8'));
assert.deepEqual(manifest, diskManifest, 'ZIP and unpacked manifests differ');
assert.equal(manifest.version, project.version);
assert.equal(manifest.version_name, 'V' + project.version);
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.minimum_chrome_version, '116');
assert.equal(manifest.name, 'ApplyPilot');
assert.ok(manifest.description.length > 0 && manifest.description.length <= 132);
assert.deepEqual([...manifest.permissions].sort(), ['activeTab', 'alarms', 'notifications', 'offscreen', 'scripting', 'sidePanel', 'storage']);
assert.deepEqual([...manifest.host_permissions].sort(), ['http://127.0.0.1/*', 'http://localhost/*']);
assert.deepEqual([...manifest.optional_host_permissions].sort(), ['http://*/*', 'https://*/*']);
assert.equal(manifest.externally_connectable, undefined);
assert.equal(manifest.web_accessible_resources, undefined);
assert.ok(!/https?:|unsafe-eval/i.test(manifest.content_security_policy?.extension_pages ?? ''));
assert.equal(manifest.content_scripts.length, 1);
assert.deepEqual([...manifest.content_scripts[0].matches].sort(), [
  'https://boards.greenhouse.io/*', 'https://careers.kula.ai/*', 'https://job-boards.eu.greenhouse.io/*',
  'https://job-boards.greenhouse.io/*', 'https://jobs.ashbyhq.com/*', 'https://jobs.eu.lever.co/*', 'https://jobs.lever.co/*',
  'https://jobs.smartrecruiters.com/oneclick-ui/*',
]);
assert.equal(manifest.content_scripts[0].all_frames, undefined);
assert.equal(manifest.content_scripts[0].world, undefined);
const required = [manifest.background.service_worker, manifest.side_panel.default_path, ...Object.values(manifest.icons),
  ...manifest.content_scripts[0].js, 'resume-parser.html', 'pdf/pdf.worker.min.mjs', 'pdf/LICENSE'];
for (const path of required) assert.ok(archive[path]?.length, `Missing production file ${path}`);
const html = strFromU8(archive[manifest.side_panel.default_path]);
for (const match of html.matchAll(/<script[^>]+src="([^"]+)"/gi)) {
  const asset = match[1].replace(/^\//, '');
  assert.ok(archive[asset]?.length, `Panel script is missing or remote: ${match[1]}`);
}
for (const [path, bytes] of Object.entries(archive)) {
  assert.match(path, /^(?:manifest\.json|background\.js|sidepanel\.html|resume-parser\.html|(?:assets|chunks|content-scripts|icon|pdf)\/[^\\]+)$/);
  assert.ok(!/(?:^|\/)(?:\.\.|node_modules|tests?|fixtures?|chrome-profile)(?:\/|$)|\.(?:map|pem|docx|pdf)$/i.test(path), `Unexpected file ${path}`);
  if (path.endsWith('.js') && !path.startsWith('pdf/')) {
    const body = strFromU8(bytes);
    assert.doesNotMatch(body, /applypilot\/(?:mock|test)-answer|https?:\/\/(?:127\.0\.0\.1|localhost):3000|\/__applypilot\//);
  }
}
const icon = archive[manifest.icons['128']];
const png = new DataView(icon.buffer, icon.byteOffset, icon.byteLength);
assert.equal(png.getUint32(0), 0x89504e47);
assert.equal(png.getUint32(16), 128);
assert.equal(png.getUint32(20), 128);
process.stdout.write(`Verified ${basename(zipPath)}, ${Object.keys(archive).length} files, Chrome MV3 ${manifest.version}.\n`);

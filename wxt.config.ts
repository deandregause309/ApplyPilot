import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';
import { createChromeDevRunner } from './scripts/chrome-dev-runner';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ollamaOrigins } from './models/ai';
import packageJson from './package.json' with { type: 'json' };

const devHost = '127.0.0.1';
const devPort = 3000;

export default defineConfig({
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  dev: {
    server: { host: devHost, port: devPort, origin: `http://${devHost}:${devPort}`, strictPort: true },
  },
  hooks: {
    'build:publicAssets': async (_, files) => {
      const pdf = resolve('node_modules/pdfjs-dist');
      files.push({ absoluteSrc: resolve(pdf, 'legacy/build/pdf.worker.min.mjs'), relativeDest: 'pdf/pdf.worker.min.mjs' });
      files.push({ absoluteSrc: resolve(pdf, 'LICENSE'), relativeDest: 'pdf/LICENSE' });
      for (const directory of ['cmaps', 'standard_fonts']) {
        for (const name of await readdir(resolve(pdf, directory))) {
          files.push({ absoluteSrc: resolve(pdf, directory, name), relativeDest: `pdf/${directory}/${name}` });
        }
      }
    },
    'server:created': (wxt) => {
      if (wxt.config.browser === 'chrome' && !wxt.config.webExt.config.disabled) {
        wxt.runner = createChromeDevRunner(wxt);
      }
    },
  },
  manifest: {
    name: 'ApplyPilot',
    version: packageJson.version,
    version_name: `V${packageJson.version}`,
    description: 'A local workspace for job applications.',
    minimum_chrome_version: '116',
    permissions: ['storage', 'activeTab', 'scripting', 'alarms', 'notifications', 'offscreen'],
    host_permissions: ollamaOrigins,
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    action: { default_title: 'Open ApplyPilot' },
  },
  vite: () => ({ plugins: [tailwindcss()] }),
});

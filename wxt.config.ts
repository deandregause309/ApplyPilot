import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';
import { createChromeDevRunner } from './scripts/chrome-dev-runner';

const devHost = '127.0.0.1';
const devPort = 3000;

export default defineConfig({
  manifestVersion: 3,
  modules: ['@wxt-dev/module-react'],
  dev: {
    server: { host: devHost, port: devPort, origin: `http://${devHost}:${devPort}`, strictPort: true },
  },
  hooks: {
    'server:created': (wxt) => {
      if (wxt.config.browser === 'chrome' && !wxt.config.webExt.config.disabled) {
        wxt.runner = createChromeDevRunner(wxt);
      }
    },
  },
  manifest: {
    name: 'ApplyPilot',
    description: 'A local workspace for job applications.',
    minimum_chrome_version: '114',
    permissions: ['storage', 'activeTab', 'scripting'],
    action: { default_title: 'Open ApplyPilot' },
  },
  vite: () => ({ plugins: [tailwindcss()] }),
});

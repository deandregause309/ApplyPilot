# ApplyPilot

ApplyPilot is a local-first Chrome extension for job applications. The current release provides a side panel with Autofill, Profiles, Resumes, History, and Settings. It can verify communication with supported job boards and save the default panel section on this device.

## Setup

- Install Node.js 22.12+ on the 22.x release line, Node.js 24, or Node.js 26 or later.
- Install Google Chrome 114 or later.
- Run `npm ci` from the repository root.

## Development

```sh
npm run dev
```

WXT starts the development server at `http://127.0.0.1:3000`, writes `.output/chrome-mv3-dev`, and opens Chrome with ApplyPilot installed in a temporary profile. Automatic loading requires Chrome 126 or later. Click the ApplyPilot toolbar icon to open the side panel. Keep the dev server running for hot reloading.

If port 3000 is already in use, stop the earlier development server before starting a new one. After switching builds or restarting with an older extension still loaded, click **Reload** on the extension's card and reopen the side panel. For a standalone build that runs without a local server, use the production instructions below.

```sh
npm run compile   # Strict TypeScript check
npm run lint      # ESLint
npm test          # Vitest unit tests
```

## Build and install

1. Run `npm run build` to generate the production extension in `.output/chrome-mv3`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `.output/chrome-mv3`.
4. Open ApplyPilot from the Extensions menu or the pinned toolbar icon.

Run `npm run zip` if you need a packaged build. WXT writes the ZIP file to `.output`.

## Connection and permissions

The connection indicator checks the active tab in the panel's Chrome window. It updates when you switch tabs or navigate. You can also select **Check again**. To try both states, switch between a supported job board and an unrelated site. Reload supported tabs that were open before installation or an extension reload.

The production manifest requests `sidePanel` and `storage`. Its top-frame content scripts match HTTPS pages on these hosts only.

- Greenhouse — `boards.greenhouse.io`, `job-boards.greenhouse.io`, `job-boards.eu.greenhouse.io`
- Lever — `jobs.lever.co`, `jobs.eu.lever.co`
- Ashby — `jobs.ashbyhq.com`

Chrome internal pages, custom job board domains, and embedded forms are outside this scope. WXT adds development-only permissions for hot reloading.

## Architecture

- `entrypoints/sidepanel/` contains the React and Tailwind UI, settings, and live tab status.
- `entrypoints/background.ts` is the Manifest V3 service worker. It configures the toolbar action, restricts local storage to trusted extension contexts, and routes page checks to the active tab.
- `entrypoints/content.ts` answers a typed ping in supported top-level pages. It does not inspect or modify forms.
- `lib/messaging/` defines and validates messages at runtime. `lib/storage/` manages preferences in `chrome.storage.local`.
- `tests/` covers message validation, connection routing, and preference storage.

Profile and resume management, application history, form detection, autofill, AI, and backend APIs are outside this release. A connected status means the content script answered the connection check.

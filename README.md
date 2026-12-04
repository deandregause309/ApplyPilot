# ApplyPilot

ApplyPilot is a local-first Chrome extension for job applications. The side panel manages applicant profiles and saved answers, scans application forms, and fills selected fields after you review the proposed answers.

## Setup

- Install Node.js 22.12+ on the 22.x release line, Node.js 24, or Node.js 26 or later.
- Install Google Chrome 114 or later.
- Run `npm ci` from the repository root.

## Development

```sh
npm run dev
```

WXT starts the development server at `http://127.0.0.1:3000`, writes `.output/chrome-mv3-dev`, and opens Chrome with ApplyPilot installed. Automatic loading requires Chrome 126 or later. Click the ApplyPilot toolbar icon to open the side panel. Keep the dev server running for hot reloading. The isolated `.wxt/chrome-profile` directory keeps development extension data between launches. Export test profiles before clearing that directory or running `wxt clean`.

If port 3000 is already in use, stop the earlier development server before starting a new one. After switching builds or restarting with an older extension still loaded, click **Reload** on the extension's card and reopen the side panel. For a standalone build that runs without a local server, use the production instructions below.

```sh
npm run compile   # Strict TypeScript check
npm run lint      # ESLint
npm test          # Vitest unit tests
```

Run `npm run build`, then `npm run test:browser` and `npm run test:scanner` to exercise the built extension in disposable Chrome profiles. Both tests require Chrome 126 or later. The scanner suite checks that analysis leaves fields unchanged and exercises explicitly authorized autofill, cancellation, verification, and undo. It intercepts fixture requests locally and reports scan and execution timings. The ATS-style fixtures are simulations.

Set `APPLYPILOT_TEST_REAL_CLIPBOARD=1` when running `npm run test:scanner` to verify Chrome's native clipboard write. This copies synthetic scan JSON to the clipboard. The default test checks the export payload without writing to the clipboard.

## Build and install

1. Run `npm run build` to generate the production extension in `.output/chrome-mv3`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `.output/chrome-mv3`.
4. Open ApplyPilot from the Extensions menu or the pinned toolbar icon.

Run `npm run zip` if you need a packaged build. WXT writes the ZIP file to `.output`.

## Applicant profiles

Open **Profiles** and choose **New profile**. Only the profile name is required. Expand a section to add applicant details, reorder work records, add skills, or create searchable saved answers. **Save profile** persists the changes. The first profile becomes active automatically. To switch profiles, use **Set active** in the profile list or the **Active profile** selector in **Autofill**.

**Export JSON** downloads all profiles and the active selection. The file contains personal information and should be kept private. **Import JSON** validates the file before showing **Merge profiles** and **Replace all**. Merge keeps existing profiles and creates separate copies for conflicting IDs. Replace requires confirmation and uses the active selection from the file. Leave passwords, government ID numbers, and identification documents out of profile text and saved answers.

Completeness is based on contact, professional, work, education, skills, and job preference fields. It excludes eligibility answers, home addresses, and salary expectations. Unanswered eligibility questions stay **Not specified**.

## Connection and permissions

The connection indicator checks the active tab in the panel's Chrome window. It updates when you switch tabs or navigate. You can also select **Check again**. To try both states, switch between a supported job board and an unrelated site. Reload supported tabs that were open before installation or an extension reload.

The production manifest requests `sidePanel`, `storage`, `activeTab`, and `scripting`. Its automatically installed top-frame content script matches these HTTPS hosts.

- Greenhouse — `boards.greenhouse.io`, `job-boards.greenhouse.io`, `job-boards.eu.greenhouse.io`
- Lever — `jobs.lever.co`, `jobs.eu.lever.co`
- Ashby — `jobs.ashbyhq.com`

For other HTTP or HTTPS pages, use Chrome 116 or later, click the ApplyPilot toolbar icon on the current tab, then choose **Scan Page**. The toolbar action grants temporary access through [activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) and opens the side panel. ApplyPilot uses the grant to install its scanner on demand. Chrome restricts access to internal pages, cross-origin frames, and closed shadow roots. WXT adds development-only permissions for hot reloading.

## Scan application forms

1. Open ApplyPilot on an application page and select **Autofill → Scan Page**. You can also scan when the application detector is uncertain.
2. Search or filter fields by label, required status, visibility, or control type. Expand **Field metadata** to inspect the source, frame, constraints, and locators.
3. Choose **Highlight field** to scroll to a visible field and show a temporary outline. **Remove highlight** clears the outline immediately.
4. Enable **Scan automatically on this page** to refresh results after relevant changes. It is off by default and pauses rescan work while the page is hidden. **Clear Results** clears the snapshot. If monitoring is enabled, a later DOM change can produce another scan.
5. Select **Copy Scan JSON** for a structural debugging export. It excludes site-authored labels, URLs, selectors, option text, and value and selection information.

The scanner works with native and ARIA form controls. It reads options present in the DOM and marks unavailable options as unresolved. Scanning leaves page controls, form values, and file contents untouched. Results stay on the device.

Field metadata includes the normalized label, label source, HTML tag, input type, visibility, section, and scoped locator candidates. Field confidence uses scores of 1, 0.75, or 0.5 to describe the strength of the structural evidence. It is independent of applicant profile data.

## Analyze and review proposed answers

1. Create or select a profile that contains contact information. Add work and education records to try repeated sections.
2. Open **Autofill** on an application page. Select **Scan Page**, then **Analyze Application**.
3. Search or filter by resolution status, semantic category, or confidence. Expand **Classification details** to see the evidence, alternative candidates, and profile property when available.
4. Open **Edit proposal** to change the classification, choose a work or education record, or enter a proposed answer. Review and confirm sensitive or uncertain proposals. You can also reject or skip a field.
5. Use **Save mapping for this site** to remember an eligible classification correction. **Settings → Classification** lets you edit or remove mappings and control automatic analysis, confidence threshold, fuzzy matching, mapping reuse, and preservation of populated fields.
6. Switch profiles or rescan to see the old proposals clear. Analyze again to preview answers for the new profile or scan.

The preview uses a plan scoped to the tab, document, scan, and profile revision. Proposed answers stay in memory in the side panel until you start an approved fill. Saved site mappings contain normalized field identity, scope, and the selected semantic field, with timestamps and usage metadata. The classification diagnostics projection contains counts, timings, semantic IDs, and statuses. The scan JSON export contains sanitized scanner metadata.

The rules are English-first. Format requirements that cannot be determined, unavailable dropdown choices, and uncertain work or education record bindings can require review. File controls are identified for inspection, and uploads remain unavailable. For company-specific saved answers, use an explicitly scoped category such as `company:Example; job:Engineer`. An explicit alternate wording can be saved as a keyword beginning with `alias:`. Fuzzy and contextual saved-answer matches require review.

## Fill, verify, and undo

1. Scan the application and choose **Analyze Application** with an active profile. Confirm any sensitive eligibility proposals you want included. Handle consent, legal declarations, and protected fields directly on the page.
2. Use **Include in autofill** or **Select all ready fields** to choose the batch. To replace an existing value, enable **Review replacing the existing value** on that field and confirm the new proposal. Optional text, number, and date fields also offer **Propose clearing this field**. Changes made on the website since the scan are preserved when the plan had no overwrite approval.
3. Choose **Autofill application**. Watch the progress and use **Stop Autofill** to cancel. A cancellation leaves completed changes in place.
4. Review autofill results and newly discovered questions. Use **Retry failed fields** when the current plan contains eligible failed fields, or use **Rescan application** to rebuild the plan. Newly discovered questions require another explicit batch.
5. Use **Undo Autofill** to restore supported fields in the current document. Undo checks for newer edits and can be partial. Snapshots are temporary and cleared on navigation or when another batch starts. Website requests, autosaves, and other effects may persist. Review and submit the application yourself.

**Settings → Autofill execution** controls retry limits, operation and verification timeouts, post-fill scans, optional highlighting, and the detail level for copied reports. **Copy execution report** exports statuses and timings without field labels, applicant answers, previous values, or URLs.

The extension uses native value setters and standard browser events for text, numeric, date, native choice, and simple editable controls. Accessible custom dropdowns need a verifiable option in an associated list, such as a listbox linked by `aria-controls`. Complex editors, cross-origin frames, and controls that reject synthetic browser events require manual entry. Generic custom dropdown undo is unavailable.

## Architecture

- `entrypoints/sidepanel/` mounts the React and Tailwind UI and handles navigation, settings, and live tab status. `components/profiles/` contains the profile editor, and `components/autofill/` contains scan controls, results, filters, and field inspection.
- `entrypoints/background.ts` configures the toolbar action, restricts local storage to trusted contexts, and routes requests to the active tab. The side panel discards responses from previous tabs or navigations.
- `entrypoints/content.ts` owns an in-memory scan session. `core/scanner/` handles DOM traversal, field grouping, metadata extraction, and scoped locators. `core/detection/` contains the application and ATS heuristics. Mutation monitoring and temporary highlighting live in `core/monitoring/` and `core/highlighting/`.
- `lib/messaging/` defines and validates page-connection and scanner messages. Results contain metadata and generated identifiers. Live DOM references remain in the content script, and profile data stays in trusted extension contexts.
- `models/` defines shared profile, field, scan, and platform types. `lib/profiles/` contains profile validation, completeness scoring, and the repository. The Chrome adapter in `lib/storage/` keeps profiles and active selection in a single versioned `chrome.storage.local` record.
- The repository serializes profile writes across panels with Web Locks. Panels refresh through `chrome.storage.onChanged`. A stale editor cannot overwrite a newer version, and corrupt storage is kept intact. Version 0 collections are read as version 1 and written in the current format on the next successful change.
- `core/classification/` indexes normalized aliases and ranks field candidates using attributes, labels, context, phrases, and minor spelling matches. Exact site mappings can be reused for matching fingerprints, platform, origin, and control type. A strong conflict reduces the score and requires review. Classification scores describe rule strength. Answer validity, option confidence, and applicant approval are tracked independently.
- The side panel reuses base classifications while editing proposals for the same scan. Typed profile accessors and record bindings feed the resolver. Format and option matchers validate the proposed operations listed in the serializable plan. `lib/classification/` stores preferences and approved mappings in a separate versioned record using Web Locks and storage change events.
- `lib/execution/` coordinates sequential operations in the trusted side panel. The worker validates the active tab and profile revision. The content script checks the document, scan, approved field and frame identifiers, and structural identity captured at scan time. It receives only per-operation values and holds undo snapshots in memory.
- `core/execution/` contains the preflight, scoped element resolver, extensible control handlers, result verification, retry rules, and temporary undo logic. The scanner retains live references in the content script, and structural changes can trigger a follow-up scan for review.
- `tests/unit/` covers scanner behavior, messaging, preferences, and profile storage. `tests/e2e/` exercises the built side panel in Chrome with local fixtures in `tests/fixtures/scanner/`.

The classification test suite reports accuracy, high-confidence precision, unresolved rate, incorrect mapping rate, and timings on a labeled fixture. It uses 220 curated English label, type, and context combinations. Latency benchmarks use synthetic scan metadata for 20, 100, 300, and 500 fields. These fixtures do not measure accuracy on live application sites.

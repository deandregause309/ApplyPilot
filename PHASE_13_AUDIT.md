# Phase 13 initial repository audit

Baseline: ApplyPilot 0.1.0, WXT Manifest V3, existing working tree through Phase 12. Findings below were recorded before stabilization changes. The browser baseline uses the existing synthetic Chrome fixtures with the Phase 12 production bundle.

## Findings

| Priority | Baseline finding | Reproduction or evidence |
| --- | --- | --- |
| P0 | No critical data disclosure or destructive migration found in the inspected paths | The worker checks extension sender and tab context. Autofill and file attachment require the existing review and authorization path. |
| P1 | The job-description snapshot preference can be bypassed by first record creation in the side panel | The panel supplies a snapshot-bearing job and the repository spreads the complete job into a new record before checking the preference. **Save job** and **Mark as applied** use the same create path. |
| P1 | Automatic tracking starts before the applicant opts in to saving browsing-derived job history | A fresh install defaults to discovery and confirmation enabled. The hosted ATS content script can start recording as soon as a profile exists. Make the two behaviors explicit choices in Settings and preserve choices already written to storage. |
| P1 | Autofill and document attachment can accept ordinary HTTP application origins | Both panel preflight and execution routing accept HTTP. A public insecure page can read inserted applicant data. Restrict scanning and execution to HTTPS and explicit loopback development origins. |
| P1 | Chrome 114–115 cannot use the toolbar's programmatic side-panel opening path | The fallback panel toggle does not grant generic page access. Set the product minimum to Chrome 116, where the existing toolbar gesture can both grant access and open the panel. [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) |
| P2 | Tracking competes with scanning and wakes the worker unnecessarily | A second observer checks the whole document on routine mutations and each refreshed scan sends job context again, even when unchanged. Reminder checks read all application records, including job descriptions, once a minute. |
| P2 | The initial panel bundle includes full History views | The retained production build has a 508,886-byte side-panel JavaScript chunk. PDF parsing is already lazy and its separate chunk is 500,229 bytes. |
| P2 | Application database failures and reminder failures lack recovery signals | IndexedDB opening lacks blocked-upgrade handling for history. Reminder API errors are retried silently. |
| P2 | Release verification is fragmented | Chrome fixture modes are selected through environment variables. Packaging has no artifact assertions. Store listing, privacy policy, security disclosure, release checklist, and migration procedure need release documentation. |
| P3 | Application and document views hold larger snapshots in memory when opened | History paginates rendered records. Applicant documents and job history could gain more specialized read projections if measured workloads warrant it. |

## Phase coverage at baseline

| Area | Implementation and verification surface | Limits to verify or document |
| --- | --- | --- |
| 1–2 Foundation and profiles | WXT dev runner, worker registration, typed scan and execution routing, side-panel navigation, profile validation/repository, profile Chrome regression | Compare unpacked production and development. Check upgrade using the same extension identity. |
| 3–5 Scanner, classification and execution | Bounded traversal, semantic labels, field protection, scoped execution with live verification and Undo. Unit benchmarks and Chrome fixtures cover native, React and iframe controls. | Cross-origin frames, ambiguous controls, and changed undo targets can require manual work. |
| 6–8 ATS adapters and textarea | Greenhouse and Lever adapters, generic Ashby, controlled multiline fixtures and constraint checks | Public postings vary. Use read-only live checks and synthetic submission fixtures. |
| 9 Assisted generation | Local prompt and JSON review, explicit ChatGPT handoff, tab/profile/context binding, session storage and legacy mock-draft cleanup | A controlled JSON response exercises integration. A real ChatGPT response requires an account and user handoff. |
| 10–11 Documents and saved answers | PDF/DOCX/TXT parsing, IndexedDB binaries, checksummed attachment, versioned saved answers and contextual reuse | OCR, protected PDFs, unsupported upload widgets, and server-side attachment reversal have limits. |
| 12 History | Separate applications database, scoped discovery, submission evidence, reminders, timeline, filters and export | Check disabled preferences, concurrent tabs, reload, analytics cohort semantics, and storage migration. |

The production permissions at baseline are storage, sidePanel, activeTab, scripting, alarms, and notifications, with six narrowly scoped HTTPS content-script matches. The full dependency audit and production-only audit both returned zero known vulnerabilities. The one source reference to mock answer providers is a migration that deletes retired draft entries.

Browser compatibility review resolved the provisional Alarms API concern. Chrome documents the promise form of `chrome.alarms.create()` from Chrome 111. The Chrome 148 note applies to the newer `browser.*` namespace. WXT's Chrome build uses the Chrome namespace. [Chrome Alarms API](https://developer.chrome.com/docs/extensions/reference/api/alarms)

## Stabilization changes

- The history repository now applies the snapshot preference before its first write. Clean profiles start with passive discovery and confirmation off. Existing explicit preferences are read as stored.
- The panel and worker reject autofill writes and attachment transfers on public HTTP origins. The scanner reports that HTTPS is required instead of attempting to initialize its secure-context APIs. HTTPS and explicit loopback development origins remain supported.
- The index-only IndexedDB upgrade adds reminder time and last-activity indexes. It leaves rows, histories, and references in place. History reports storage errors and offers retry. Export data before reinstalling or clearing storage.
- Background discovery stops observing routine mutations once it finds an application. Confirmation observation is armed for a pending attempt and expires. Tab and document scope checks still apply. The worker returns policy metadata to the content script and retains applicant IDs in trusted storage.
- Preparation events are serialized per applicant and posting. Starting AI preparation or autofill can establish the record when discovery is enabled, so first-write timing does not depend on a preceding background discovery message. Batch approval updates are grouped, and reopening a panel reconciles approved drafts with history. Subsequent execution summaries reuse the record.
- The scanner indexes explicit labels and direct headings per scan. If specialized adapter detection throws, the configured generic fallback can still scan the form. Unit coverage retains field-failure isolation and tests the adapter failure path.
- History loads on demand. PDF parsing streams page text to a bounded accumulation buffer and releases the reader. DOCX limits the two required ZIP parts and TXT processing avoids allocating an array of every character.
- The release workflow adds a browser suite aggregator and an artifact check for permissions, content-script hosts, manifest, icons, local scripts, PDF worker, and excluded development or test artifacts.
- The manifest minimum is Chrome 116 for the supported toolbar flow. The development runner and automation harness still require Chrome 126 for their unpacked-extension loader.

## Performance measurements

One sequential before/after run on Windows using headless Chrome 158.0.8127.108. Each build used a fresh browser profile and the same intercepted fixtures. The scanner ran three warm-ups and eleven measured scans per fixture. Times come from the scanner duration field. Serialized sizes are UTF-8 JSON sizes of the interactive scan result.

| Measure | Phase 12 | Phase 13 |
| --- | ---: | ---: |
| Standard scan median | 2.6 ms | 2.6 ms |
| Standard scan range | 2.3–4.8 ms | 2.3–3.8 ms |
| Large scan median, 300 controls and 1,500 layout wrappers | 203.3 ms | 134.9 ms |
| Large scan range | 177.0–230.3 ms | 112.7–156.2 ms |
| Standard serialized median | 21,433 bytes | 21,433 bytes |
| Large serialized median | 285,286 bytes | 285,286 bytes |
| Initial side-panel JavaScript chunk, uncompressed | 508,886 bytes | 473,722 bytes |
| Large fixture page-target JS heap after 11 scans and forced collection | 3,032,188 bytes | 3,052,004 bytes |

The large-fixture median fell by 33.6%. The initial side-panel chunk is 35,164 bytes smaller. History loads a separate chunk on demand. The heap sample showed no page-heap reduction. It does not measure Chrome process memory, PDF worker memory, or very long sessions. The interactive scan payload sizes remained stable. Background observation sends fewer repeat payloads by design, and this run did not count messages or separately time every subsystem.

To reproduce, set `APPLYPILOT_TEST_BENCHMARK=1` and run `npm run test:scanner`. Also set `APPLYPILOT_TEST_BENCHMARK_BUILD` to an unpacked previous build for comparison. Run the two measurements sequentially.

## Remaining limitations and distribution gates

- Public ATS forms and upload widgets vary. Ashby relies on generic scanning. The extension can leave unclear submission states unconfirmed. Live employer submission and server-side file removal were outside the read-only checks.
- AI import runs used controlled structured responses. A signed-in ChatGPT transfer and real model response remain an owner smoke test. ApplyPilot's runtime contains only the user-assisted provider.
- The dependency audit reported zero known vulnerabilities for the full tree and the production subset. There are no deprecated lockfile entries. PDF.js remains the largest lazy chunk and still triggers the bundle-size warning.
- A single Chrome 158 test environment does not establish historical Chrome compatibility, extended memory behavior, a comprehensive assistive-technology audit, or every employer layout. History filters still load local records for the open panel.
- The owner must confirm the publisher identity, support and privacy channels, public privacy policy, dashboard disclosures, and screenshot assets. These items and the version decision are tracked in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

## Verification and handoff

- TypeScript compilation, lint, 146 unit tests, production build, WXT ZIP generation, and package inspection passed. The verified archive has 201 files with a Manifest V3 manifest, Chrome 116 minimum, and version 0.1.0.
- The final `npm run test:e2e` run passed all five clean-profile suites with the development server stopped. It covered profiles and installation, the scanner and execution, ChatGPT-assisted review and saved answers, document parsing and attachment, and the application tracker including HTTP rejection.
- `npm run dev` started the local server, automatically launched Chrome with ApplyPilot loaded, and reloaded the extension in response to source changes.
- Native production Chrome exercised five panel widths from 320 to 600 pixels, live fixture DOM verification, Undo, and recovery after a controlled missing content reply. The optional CDP extension reload scenario could not restore toolbar action registration in this environment. Browser restart and an in-place build upgrade passed separately.
- The profile browser test exercised Tab navigation to the next section, Space to activate it, and Escape to dismiss a confirmation dialog. This was a focused keyboard check.
- The isolated Phase 12 → Phase 13 upgrade preserved stored applications and events, the active profile, and explicit tracking preferences while creating the expected indexes.
- Read-only Chrome checks recorded public applications on Greenhouse, Lever, and Ashby. Headlands Technologies LLC, ShyftLabs, and Kobalt Labs were successfully recorded in the final scanner check. Some alternate postings timed out. Successful submission detection was exercised only against controlled fixtures.

Production output is `.output/chrome-mv3` and `.output/applypilot-0.1.0-chrome.zip`. See [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md) for the remaining owner gates and [USER_GUIDE.md](USER_GUIDE.md) for manual browser checks.

**Release assessment** RELEASE_CANDIDATE. Keep the pre-1.0 version for the remaining compatibility and publisher checks.

### Files

Added this audit, [CHANGELOG.md](CHANGELOG.md), [USER_GUIDE.md](USER_GUIDE.md), [PRIVACY_POLICY.md](PRIVACY_POLICY.md), [SECURITY.md](SECURITY.md), [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md), and the browser suite and artifact scripts in `scripts/`.

Updated `README.md`, `package.json`, and `wxt.config.ts`. Implementation changes cover `core/scanner/LabelExtractor.ts`, `core/ats/AdapterRegistry.ts`, `core/documents/`, `core/applications/status.ts`, `lib/applications/`, `lib/storage/applications.ts`, scan and execution contracts and routing in `lib/messaging/`, the content and side-panel entry points, and the Autofill, AI review, and History components. Added focused cases to the application, ATS, messaging, scanner, and Chrome test suites. Phase 13 removed no files.

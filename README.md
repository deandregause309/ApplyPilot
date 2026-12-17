# ApplyPilot v0.1.2

ApplyPilot is a local-first Chrome extension for job applications. The side panel manages applicant profiles and saved answers, scans application forms, and fills selected fields after you review the proposed answers.

The extension uses WXT, React, TypeScript, Tailwind CSS, Chrome Manifest V3, Chrome Storage, and IndexedDB. Greenhouse and Lever have specialized support. Ashby uses generic scanning. See the [user guide](USER_GUIDE.md) for workflows and limitations, and the [release checklist](RELEASE_CHECKLIST.md) for the current candidate and publisher requirements.

## Setup

- Install Node.js 22.12+ on the 22.x release line, Node.js 24, or Node.js 26 or later.
- Install Google Chrome 116 or later. The toolbar uses `sidePanel.open()` to open the panel with temporary tab access. [Chrome Side Panel API](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)
- Run `npm ci` from the repository root.

## Development

```sh
npm run dev
```

WXT starts the development server at `http://127.0.0.1:3000`, writes `.output/chrome-mv3-dev`, and opens Chrome with ApplyPilot installed. The launcher reloads that unpacked extension by ID and waits for a fresh background worker, since Chrome can retain a previous worker for the same unpacked path. Automatic loading requires Chrome 126 or later. Click the ApplyPilot toolbar icon to open the side panel. Keep the dev server running for hot reloading. The isolated `.wxt/chrome-profile` directory keeps development extension data between launches. Export test profiles before clearing that directory or running `wxt clean`.

If port 3000 is already in use, stop the earlier development server before starting a new one. After switching builds or restarting with an older extension still loaded, click **Reload** on the extension's card and reopen the side panel. For a standalone build that runs without a local server, use the production instructions below.

```sh
npm run compile   # Strict TypeScript check
npm run lint      # ESLint
npm test          # Vitest unit tests
```

Run `npm run build`, then `npm run test:e2e` to exercise the profile, scanner, AI, document, and tracker flows in disposable Chrome profiles. Use `npm run test:browser` or `npm run test:scanner` for the individual profile or scanner harness. The harness requires Chrome 126 or later. It intercepts fixture requests locally and reports scan and execution timings. The ATS fixtures and imported AI responses are simulated.

Set `APPLYPILOT_TEST_REAL_CLIPBOARD=1` when running `npm run test:scanner` to verify Chrome's native clipboard write. This copies synthetic scan JSON to the clipboard. The default test checks the export payload without writing to the clipboard.

## Build and install

1. Run `npm run build` to generate the production extension in `.output/chrome-mv3`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select `.output/chrome-mv3`.
4. Open ApplyPilot from the Extensions menu or the pinned toolbar icon.

Run `npm run zip` to create `.output/applypilot-0.1.2-chrome.zip`, then `npm run test:package` to verify its contents and manifest. Production builds run independently of the development server. The version remains pre-1.0 while final release gates are open.

## Local resumes and cover letters

1. Run `npm run dev` and open ApplyPilot from the Chrome toolbar. Create or select a synthetic applicant in **Profiles**, then open **Resumes**.
2. Choose the profile and document category. Pick or drop PDF, DOCX, and UTF-8 TXT files. Expand **Preview and edit document** to review the text and detected sections, or save a text correction. **Download original** returns the original file bytes.
3. Choose active attachments in **Resumes** or in **Advanced diagnostics** when attachment autofill is enabled. The first file in each category becomes active for that profile. A document can be reassigned to another profile through **Save details**.
4. Open **Autofill** and choose **Upload Tailored Resume** below the applicant selector. Browse or drop a PDF, DOCX, or UTF-8 TXT file. ApplyPilot extracts the text locally, activates it for the job, and restores it when the same applicant returns to that job.
5. **Advanced resume options** lets you explicitly choose a library resume or the active master for this job. The direct upload takes priority. ApplyPilot waits for readable resume text before generating experience answers. Replace or remove the application upload from Autofill. Removing the association leaves the original in **Resumes**.
6. Replacing a resume invalidates earlier AI context and cancels affected requests. Use **Advanced Diagnostics → Regenerate AI answers** to refresh eligible previous fills with the new resume. The existing Undo checks protect values entered or edited on the website.

Website uploads are identified from the scanned resume control. The content script passes the selected file's bounded bytes to an extension-only offscreen page for the existing local parsers. Extracted text and its revision live in Chrome session storage, scoped to the tab, application and applicant. The extension discards the bytes after parsing and keeps the permanent library separate. The **offscreen** permission supplies the DOM and PDF worker without exposing the parser to websites. Cross-origin frames and uploads that no longer expose a browser File may require local selection. Image-only PDFs require a text-layer copy.
7. To attach documents, enable the categories under **Settings → Documents**. Open a test application with compatible attachment controls and click **Autofill**. The confirmation lists the files and destination. Check the website’s result and the execution report. Test **Undo Autofill** while the local file selection is still available.

Original binaries, extraction metadata, text corrections, and active selections are stored in IndexedDB. Each document record and its binary are saved and deleted together. There is one active selection per profile and category. Identical files in the same profile and category are rejected by checksum. File limits and AI and attachment permissions are stored as local preferences. Document context and attachment start disabled, and existing attachments are protected by default.

PDF.js extracts text locally using a bundled worker and local font and character maps. PDF extraction retains the original when text is unavailable, including image-only and password-protected files. DOCX extraction uses fflate to read bounded Word XML entries and extracts plain paragraph text. TXT extraction expects UTF-8. Preview uses plain text for all three formats. Section detection and reading order are best-effort, especially for multi-column PDFs. The AI preview shows a warning when the configured document context limit shortens an excerpt.

The unified autofill engine supports accessible native file inputs and clearly associated hidden native inputs such as supported Greenhouse upload groups. Before transferring bytes, the content script checks the approved field and the worker binds the reply to Chrome’s document ID. The worker checks the active applicant and selected document, then sends a size-bounded Base64 payload only to that document. The content handler checks the checksum, assigns the file through the native setter with DataTransfer, dispatches input and change events, and verifies name, size, and MIME type.

**File selected** means Chrome retained the selected file. An explicit, file-specific website indicator can report pending or confirmed upload. Custom widgets without a supported native input, ambiguous document labels, and identity documents require manual attachment. Undo clears a local selection added to an empty input. Uploads already accepted by the site and prior files that were explicitly replaced require website review.

An abbreviated, synthetic excerpt from a prompt with document context follows.

```json
{
  "requestId": "fixture-request",
  "applicant": {
    "documentContext": {
      "sections": [
        { "document": "Resume", "section": "Projects", "text": "Built a Unicode test fixture." }
      ]
    }
  },
  "job": { "title": "Test Engineer", "platform": "greenhouse" },
  "questions": [
    { "questionId": "fixture-q1", "question": "Describe a project.", "constraints": { "maxwords": "25" } }
  ]
}
```

In PowerShell, set `$env:APPLYPILOT_TEST_DOCUMENTS='1'` and run `npm run build` followed by `npm run test:scanner` for disposable Chrome verification. Add `$env:APPLYPILOT_TEST_DEV_BUILD='1'` with `npm run dev` running to test the development build. The test uses synthetic files and intercepted ATS fixtures.

`APPLYPILOT_TEST_LIVE_DOCUMENTS=1` runs a separate read-only scan against public Greenhouse, Lever, and Ashby postings. This mode records attachment presence and leaves the file inputs untouched.

## Applicant profiles

Open **Profiles** and choose **New profile**. Only the profile name is required. Expand a section to add applicant details, reorder work records, add skills, or create searchable saved answers. **Save profile** persists the changes. The first profile becomes active automatically. To switch profiles, use **Set active** in the profile list or the **Active profile** selector in **Autofill**.

**Export JSON** downloads all profiles and the active selection. The file contains personal information and should be kept private. **Import JSON** validates the file before showing **Merge profiles** and **Replace all**. Merge keeps existing profiles and creates separate copies for conflicting IDs. Replace requires confirmation and uses the active selection from the file. Leave passwords, government ID numbers, and identification documents out of profile text and saved answers.

Completeness is based on contact, professional, work, education, skills, and job preference fields. It excludes eligibility answers, home addresses, and salary expectations. Unanswered eligibility questions stay **Not specified**.

## Connection and permissions

The connection indicator checks the active tab in the panel's Chrome window. It updates when you switch tabs or navigate. Select the connection indicator to check again. To try both states, switch between a supported job board and an unrelated site. Reload supported tabs that were open before installation or an extension reload.

The production manifest requests `sidePanel`, `storage`, `activeTab`, `scripting`, `alarms`, `notifications`, and `offscreen`. Its automatically installed top-frame content script matches these HTTPS hosts.

- Greenhouse — `boards.greenhouse.io`, `job-boards.greenhouse.io`, `job-boards.eu.greenhouse.io`
- Lever — `jobs.lever.co`, `jobs.eu.lever.co`
- Ashby — `jobs.ashbyhq.com`
- Kula — `careers.kula.ai`, using the generic scanner
- SmartRecruiters — `jobs.smartrecruiters.com/oneclick-ui/`, using the generic scanner on its application pages and preliminary questions

Kula can publish questions that end mid-sentence. ApplyPilot flags these fields for manual review. The legal work status and sponsorship question can use a written statement from the applicant profile after review.

For other HTTP or HTTPS pages, click the ApplyPilot toolbar icon on the current tab to grant temporary access and open the panel. On Chrome 133 or later, **Grant Page Access** in the panel requests access to the current site. Accept the request from Chrome’s Extensions menu. ApplyPilot can scan HTTP forms, and autofill writes require HTTPS or a local development origin. If Chrome isolates an embedded application, open its hosted form in its own tab where ApplyPilot can request access. [Chrome activeTab permission](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) · [Chrome site-access requests](https://developer.chrome.com/docs/extensions/reference/api/permissions#method-addHostAccessRequest)

## Scan application forms

1. Open ApplyPilot on an application page. Autofill scans the accessible page and prepares proposals automatically. Select **Rescan** to refresh on demand.
2. Search by label or use the All, Ready, Review, and Manual filters. **More filters** includes required status and control type. Expand **Field metadata** to inspect the source, frame, constraints, and locators.
3. Choose **Highlight field** to scroll to a visible field and show a temporary outline. **Remove highlight** clears the outline immediately.
4. Automatic monitoring refreshes meaningful changes and pauses while the page is hidden. **Advanced diagnostics** includes the monitoring control and **Clear Results**.
5. Select **Copy Scan JSON** for a structural debugging export. It excludes site-authored labels, URLs, selectors, option text, and value and selection information.

The scanner works with native and ARIA form controls. It reads present choices and marks supported dropdowns as deferred when their options load on demand. Scanning leaves page controls, form values, and file contents untouched. Results stay on the device.

Field metadata includes the normalized label, label source, HTML tag, input type, visibility, section, and scoped locator candidates. Field confidence uses scores of 1, 0.75, or 0.5 to describe the strength of the structural evidence. It is independent of applicant profile data.

## Analyze and review proposed answers

1. Create or select a profile that contains contact information. Add work and education records to try repeated sections.
2. Open **Autofill** on an application page and wait for the proposals.
3. Search or filter by resolution status, semantic category, or confidence. Expand **Classification details** to see the evidence, alternative candidates, and profile property when available.
4. Open **Edit proposal** to change the classification, choose a work or education record, or enter a proposed answer. Review and confirm sensitive or uncertain proposals. You can also reject or skip a field.
5. Use **Save mapping for this site** to remember an eligible classification correction. **Settings → Classification** lets you edit or remove mappings and control confidence threshold, fuzzy matching, mapping reuse, and preservation of populated fields.
6. Switch profiles or rescan to refresh the preview. A field review carries forward only while the field, relevant state, and proposed answer still match. **Reanalyze application** is available in **Advanced diagnostics**.

The preview uses a plan scoped to the tab, document, scan, and profile revision. The compact summary counts fields in the application list, including manual uploads. The scan totals in diagnostics also include detected fields that are hidden. Proposed answers stay in memory in the side panel until you start an approved fill. Saved site mappings contain normalized field identity, scope, and the selected semantic field, with timestamps and usage metadata. The classification diagnostics projection contains counts, timings, semantic IDs, and statuses. The scan JSON export contains sanitized scanner metadata.

The rules are English-first. Format requirements that cannot be determined, unavailable dropdown choices, and uncertain work or education record bindings can require review. Use the reuse scope in **Saved Answers** to bind a new answer to an employer, role, or application. Existing company and job tags and explicitly authored `alias:` keywords remain available for review.

## Fill, verify, and undo

1. Open the application with an active profile and review the automatically prepared answers. Confirm any sensitive eligibility proposals you want included. Handle consent, legal declarations, and protected fields directly on the page.
2. Use **Include in autofill** or **Select all ready fields** to choose the batch. To replace an existing value, enable **Review replacing the existing value** on that field and confirm the new proposal. Optional text, number, and date fields also offer **Propose clearing this field**. A new website value invalidates an earlier overwrite approval.
3. Choose **Autofill** at the bottom of the panel. Watch the progress and use **Stop Autofill** to cancel. A cancellation leaves completed changes in place.
4. Review autofill results and newly discovered questions. Use **Retry failed fields** when the current plan contains eligible failed fields, or use **Rescan** to rebuild the plan. Newly discovered questions require another explicit batch.
5. Use **Undo Autofill** to restore supported fields in the current document. Undo checks for newer edits and can be partial. Snapshots are temporary and cleared on navigation or when another batch starts. Website requests, autosaves, and other effects may persist. Review and submit the application yourself.

**Settings → Autofill execution** controls retry limits, operation and verification timeouts, post-fill scans, optional highlighting, and the detail level for copied reports. **Copy execution report** exports statuses and timings without field labels, applicant answers, previous values, or URLs.

The extension uses native value setters and standard browser events for text, numeric, date, native choice, and simple editable controls. Accessible custom dropdowns need a verifiable option in an associated list, such as a listbox linked by `aria-controls`. Complex editors, cross-origin frames, and controls that reject synthetic browser events require manual entry. Generic custom dropdown undo is unavailable.

## Architecture

### Native Chrome side panel and scan revisions

The original interruption occurred in the background worker. Chrome's native side panel sent the execution start request without a browser-provided sender document ID. The worker rejected it before sending the batch to the content script. The coordinator now contributes a random identifier for its own lifetime. The worker uses it only after checking the sender extension and exact side-panel URL, and prefers Chrome's document ID when available. The application tab, document, scan, frame, field, and profile revision checks still apply.

The scanner compares new snapshots with the active revision and retains that revision for equivalent DOM changes. The content script checks the current structure again when starting a batch. A changed form refreshes the plan and requires another Autofill click. Approvals carry forward only for the same field and answer with matching relevant state. Existing field values used for overwrite verification stay in the content script. The panel receives only an opaque revision.

Run the native toolbar regression on a current Chrome version with `APPLYPILOT_TEST_NATIVE_PANEL=1` and `npm run test:scanner`. Add `APPLYPILOT_TEST_DEV_BUILD=1` while `npm run dev` is serving the development build. The test uses a disposable browser profile and a simulated Greenhouse form. It checks automatic preparation, five panel widths, revision handling, real DOM fills, and undo.

Phase 7.1 verification reproduced the interruption in the native side panel, then verified and restored First Name, Last Name, and Email after the fix. The production fixture suite also exercised framework-controlled inputs, deferred Greenhouse dropdown selection, retry, cancellation, undo, same-origin embeds, and frame replacement. The public checks detected and analyzed six Greenhouse applications with 17–35 fields and five Lever applications with 16–41 fields. Public checks were read-only. [Greenhouse hosted example](https://job-boards.greenhouse.io/cloudflare/jobs/8163023) and [Lever European example](https://jobs.eu.lever.co/opencast/36ea8629-5a37-42ae-aaa6-e55030fcf7af/apply).

### Greenhouse integration

The ATS registry resolves a page to an adapter and keeps the universal scanner, planner, and executor as shared entry points. The Greenhouse adapter uses recognized hosted domains, job and embed URL patterns, and applicant contact controls inside an application boundary. It distinguishes board listings, job details, modern and legacy forms, and embedded or custom forms. Direct Greenhouse origins are checked against an exact allowlist. On employer career sites, application form discovery requires a recognized Greenhouse form action or corroborating markup.

Open **Advanced diagnostics** for the detected adapter, layout, and compatibility warnings. Greenhouse mappings are scoped to a recognized job URL. Reapprove mappings saved before job scoping was introduced.

1. Open a Greenhouse job application from the ApplyPilot toolbar and wait for the proposal list.
2. Review any calling code change, location match, education record binding, and eligibility proposal in the field details. Add any missing repeated education or employment sections on the website and scan again.
3. Select **Autofill application**. Check **Application readiness** after filling, and use **Highlight field** to find remaining items. Upload documents and complete consent, legal, and voluntary questions on the website. Submit only after reviewing the entire application.
4. In **Settings → ATS adapters**, enable diagnostics to copy a compatibility report or disable Greenhouse specialization to use the universal scanner and handlers on the next scan.

The adapter handles single-choice Greenhouse comboboxes when the option list and selected value can be tied to the intended control. Location selection requires a unique match for the supplied city and country, including the region when supplied. Calling codes shared by multiple choices require an explicit match. A paired phone field is filled only after the selected calling code matches the stored code. The native text handler preserves phone semantics and verifies the resulting value. Compatible native controls support undo. Custom combobox selections require manual restoration.

Same-origin embedded forms use the scanner's existing frame and document identity checks. If Chrome denies access to a cross-origin embed, open the hosted application in its own tab. The extension requests no additional permissions to reach embedded frames. Readiness describes detectable client-side fields. Document uploads, employer-specific selectors without an associated option list, and ambiguous choices require manual completion.

Run `npm run test:scanner` after a production build for Chrome coverage of the simulated Greenhouse layouts, portal and asynchronous controls, fallback, and frame isolation. Set `APPLYPILOT_TEST_LIVE_GREENHOUSE=1` to include read-only scans of public postings. The live pass reports unavailable postings and leaves page fields untouched.

The December 4, 2026 browser compatibility run found the following public application forms. Closed dropdowns can have no options in the DOM during a read-only scan. Text, telephone, numeric, textarea, checkbox, and combobox fields varied by employer. The unsupported counts below refer to file uploads. The answer review also left employer-specific questions unresolved where the test profile had no applicable answer.

| Application | Layout | Fields | Closed comboboxes with unresolved options | Files |
| --- | --- | ---: | ---: | ---: |
| [Cloudflare](https://job-boards.greenhouse.io/cloudflare/jobs/8163023) | Modern hosted | 17 | 7 | 2 |
| [Climate Cabinet](https://job-boards.greenhouse.io/climatecabinet/jobs/5303960007) | Modern hosted | 18 | 3 | 2 |
| [Axon](https://job-boards.greenhouse.io/axon/jobs/7902827003) | Modern hosted | 35 | 23 | 2 |
| [Study.com](https://job-boards.greenhouse.io/studycontractors/jobs/5247572008) | Modern hosted | 29 | 10 | 1 |
| [Map Project Office](https://job-boards.greenhouse.io/mapprojectoffice/jobs/7372346) | Modern hosted | 18 | 4 | 3 |
| [Anthropic](https://boards.greenhouse.io/embed/job_app?for=anthropic&token=5466480008) | Hosted embed opened directly | 31 | 14 | 2 |

Live testing covered scanning and answer analysis. Local fixtures covered form mutations, including choosing dropdown options, cancelling a pending lookup, and undoing reversible controls. Legacy and inline custom layouts were verified with simulated markup. The embedded browser fixture exercised a readable same-origin application and reported a separate cross-origin frame as inaccessible.

In one matched Chrome fixture run, the generic and Greenhouse modes filled and restored the same three native fields.

| Mode | Detection | Scan | Classification | Execution | Filled | Restored |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Generic | 0.3 ms | 3.1 ms | 1.8 ms | 211 ms | 3/3 | 3/3 |
| Greenhouse | 0.1 ms | 2.7 ms | 1.9 ms | 212 ms | 3/3 | 3/3 |

The matched batches used universal handlers for all six operations and recorded zero verification failures. A separate Greenhouse batch completed all three specialized operations in 1,048 ms total, including one deliberately rejected native operation that was subsequently retried. These measurements are individual local samples.

### Lever integration

The Lever adapter recognizes the exact global and European jobs hosts, UUID posting routes, and application forms with applicant contact controls. It distinguishes board listings, posting details, hosted applications, accessible embedded applications, employer forms with a recognized Lever action, and unrecognized layouts. An ambiguous form boundary prevents specialized execution. Unrecognized layouts use the universal scanner when generic fallback is enabled.

Posting metadata comes from the verified route, matching canonical markup, job posting JSON-LD, and Lever's posting header. The board identifier is stored separately from the company name. Metadata carries its source and confidence, and compatibility exports omit site URLs and applicant data. The adapter reads the existing page DOM and makes no direct requests to Lever services.

Lever-specific labels identify custom questions and group the page's native radio and checkbox choices. Proposals reuse confirmed mappings within the posting scope, explicit applicant profile values, and exact saved questions or explicitly authored aliases. Reapprove Lever mappings saved before posting scoping, since older records lack a posting identity. Store a full legal name in the order an application should receive it, or let ApplyPilot join the existing legal name components. Save cover letter text under the applicable question wording. General comments and cover letter text use their own saved answers.

Both the hosted structured location widget and supported accessible comboboxes require a unique match for the approved location. The hosted handler checks its associated selection state and can restore the previous state in the same widget. Accessible comboboxes without a reliable restore mechanism require manual restoration. Standard inputs and choices continue through the universal handlers.

1. Run `npm run dev`, open a Lever posting in Chrome, and open ApplyPilot from the toolbar. The panel displays available posting metadata and prepares proposals.
2. Review the proposed answers. Leave unknown and sensitive questions for review, and confirm an exact location proposal before selecting **Autofill application**.
3. Check the execution report and readiness summary. Review newly visible or required questions before another batch. Attach required files and complete consent and demographic controls on the site. Submit the application yourself.
4. Enable **Display adapter diagnostics** under **Settings → ATS adapters** to copy a sanitized report. Toggle **Enable Lever adapter** to compare the same page with the universal scanner.

Run `npm run test:scanner` after building the extension for the local Chrome fixtures. Set `APPLYPILOT_TEST_LIVE_LEVER=1` to include read-only scans of public applications. The suite exercises simulated global, European, embedded, framework-controlled, and structured-location forms. Cross-origin or sandboxed frames the scanner cannot access are reported, and the hosted form can be opened in its own tab.

#### Public Chrome scans

Five public applications were detected and analyzed with read-only Chrome scans. The counts below are scan and proposal counts from that run. All uploads, legal controls, and live field values were left for manual handling.

| Application | Layout | Fields | Classified | Unknown proposals | Unsupported proposals |
| --- | --- | ---: | ---: | ---: | ---: |
| [Wealthfront](https://jobs.lever.co/wealthfront/f5a0963a-ca1a-4140-b9e6-dbf6072093fe/apply) | Global hosted | 25 | 13 | 11 | 1 |
| [Mediafly](https://jobs.lever.co/Mediafly/00233828-cc45-49b5-855c-2aba5bc68f37/apply) | Global hosted | 22 | 20 | 1 | 2 |
| [FreedomPay](https://jobs.lever.co/freedompay/353d6dfe-2fda-4d7a-a181-ff554b37e710/apply) | Global hosted | 16 | 11 | 4 | 1 |
| [Brighton Jones](https://jobs.lever.co/brightonjones/5ac0cde9-1365-44a9-8fae-c743004b7480/apply) | Global hosted | 41 | 20 | 21 | 4 |
| [Opencast](https://jobs.eu.lever.co/opencast/36ea8629-5a37-42ae-aaa6-e55030fcf7af/apply) | European hosted | 30 | 17 | 7 | 2 |

The scans found text, email, textarea, native select, radio, checkbox, and file controls. Wealthfront exposed a location combobox whose options load during interaction. FreedomPay and Opencast each had one field with an attribute-based or missing label. No live embedded application was exercised. Execution, verification, retry, undo, and embed isolation were tested on the local fixtures.

#### Local Chrome benchmark

One run measured the same five native fields with the Lever adapter disabled and enabled. Both batches used universal handlers and recorded zero verification failures.

| Mode | Detection | Scan | Classification | Execution | Filled | Restored |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Generic | 0.3 ms | 2.9 ms | 1.7 ms | 418 ms | 5/5 | 5/5 |
| Lever | 0.2 ms | 3.6 ms | 1.6 ms | 403 ms | 5/5 | 5/5 |

The structured location fixture selected and restored its one specialized operation. Execution took 232 ms and verification recorded zero failures. A separate European fixture batch verified six of seven operations in 1,149 ms. The specialized location succeeded, and the fixture deliberately rejected the native email operation, which passed on retry. These are individual local measurements.

### Manual textarea answers

1. Run `npm run dev`, open an application in the Chrome window WXT launches, and select the ApplyPilot toolbar icon. For an unlisted site, opening the panel from the toolbar grants access to the active tab.
2. On **Autofill**, choose **Custom questions** and expand **View question and edit answer**. Enter an answer, check its limits, and select **Approve answer**. **Highlight field** scrolls the associated control into view. Editing the answer removes its approval.
3. Select **Fill this field** for a single question or use the sticky autofill action for the checked proposals. **More filters** offers **Select all ready fields**. Review the result and use **Undo Autofill** to restore the latest batch. ApplyPilot leaves applicant changes made after filling in place.
4. Select **Save answer** to keep an approved manual answer in the active profile. The employer and role scope is selected by default. Choose an unscoped answer only if it can be reused across employers. Matched textarea answers always require review.

Phase 8 reuses the native textarea setter, bubbling input and change events, verified execution, and in-memory undo. The scanner keeps complete authored wording and accessible descriptions. It recognizes native and supported plain multiline editors and extracts native lengths and explicit text limits. A uniquely identified textarea replacement can retain its field ID inside the same form, frame, and document. Drafts use extension session storage and are scoped by tab, application, applicant, and field identity. Saved responses remain in the active profile. Protected questions stay on the website.

`core/classification/ApplicationQuestions.ts` collects eligible textarea questions. `core/ats/JobContext.ts` reads existing metadata, structured JobPosting data, and recognized posting markup. `core/ai/ApplicantContext.ts` projects the selected professional facts and opted-in saved answer references. The current profile describes achievements and projects through its existing professional and work experience narratives.

### Local AI with Ollama

1. Install [Ollama for Windows](https://ollama.com/download/windows). Quit the tray app if it is already running and start a loopback-only server in PowerShell. For origin configuration, copy ApplyPilot's ID from `chrome://extensions` in the Chrome profile you use.

   ```powershell
   $env:OLLAMA_HOST = '127.0.0.1:11434'
   $env:OLLAMA_NO_CLOUD = '1'
   $env:OLLAMA_ORIGINS = 'chrome-extension://YOUR_APPLYPILOT_EXTENSION_ID'
   ollama serve
   ```

   For a tray app or a service, set the same variables in its environment and restart it. The single extension origin allows the development or installed copy identified by that ID. [Ollama local configuration and origins](https://docs.ollama.com/faq)

2. In a second PowerShell window, download the default model and check the local API.

   ```powershell
   ollama pull qwen3.5:9b
   curl.exe http://localhost:11434/api/tags
   ```

   The model download requires internet access. With the model installed, generation runs on the machine. A smaller installed model such as `qwen2.5:1.5b` can be selected on systems with limited memory.

3. Start the extension with `npm run dev`. In ApplyPilot, open **Settings → Local AI** and click **Test Connection**. The default is `qwen3.5:9b` at `http://localhost:11434` with a 120-second request timeout. The timeout can be set from 5 to 240 seconds. **Test Connection** saves the endpoint and timeout and requires the selected model to be installed. An existing `qwen2.5:7b` selection migrates automatically. Other selections and writing preferences are preserved. Qwen3.5 answer generation uses structured output with thinking disabled.
4. Open the application, select a profile, and click **Scan Page**. Use **Upload Tailored Resume** for experience questions, then click **Autofill Application**. Ready profile and saved answers fill first. The worker processes eligible required and optional textareas and writes each grounded answer as soon as it validates. **Advanced Diagnostics** shows missing information and field errors. **Undo Autofill** restores eligible fills. Review and submit on the employer’s page.

For a connection error, check that `/api/tags` returns a model list from the configured endpoint. If it is empty, pull a local model. If the selected model is unavailable, choose one from the installed list. An HTTP 403 can require the exact extension origin shown above. Keep the server bound to loopback and cloud features disabled. For slow generation, increase the timeout or select a smaller installed model.

The side panel and worker share textarea eligibility rules. **Settings → Local AI → Textarea autofill** controls whether optional questions are included. The worker verifies the installed local model, queues one inference globally, and processes each application independently. It checks the application, applicant, resume revision, field limits, and evidence before writing. A final scan verifies the current values, retries safe writes using the stored answer, and gives newly rendered questions one additional pass. Checkpoints in Chrome session storage let the worker resume unfinished questions after a worker restart. [Ollama model discovery](https://docs.ollama.com/api/tags) · [Ollama structured output](https://docs.ollama.com/capabilities/structured-outputs) · [Chrome worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle/)

Ollama receives each full question with its instructions, the job description, sanitized tailored résumé text, and relevant verified facts. Longer résumés use relevant passages within the configured limit. The worker can use supported related experience when a requested fact is unavailable and reports missing details in the diagnostics. Each verified write is available for Undo even when a later question fails.

Generated answers are scoped to the question, applicant profile, application résumé and extracted text, job context, and generation prompt revision. **Regenerate** starts a fresh request for the selected question. **Advanced Diagnostics → Regenerate AI answers** also refreshes previous automatic fills when their Undo records are available. Manual answers retain their own review state.

In **Advanced Diagnostics → Resume Context Diagnostics**, select **Capture detailed Ollama diagnostics** before autofill to inspect request and question IDs, model, context window, résumé and job context, raw response, parsed answer, validation, correction, and textarea result. The diagnostic view labels previous runs and keeps detailed capture in the local browser session. **Preview last Ollama prompt** can include applicant information.

Use the local diagnostic to test generation without opening the application. Supply UTF-8 files and put one question on each line of the questions file. The diagnostic prints model replies and validation results locally.

```powershell
node scripts/diagnose-ollama.mjs applypilot resume.txt job.txt questions.txt "Job title" "Employer"
```

Use `direct` in place of `applypilot` to compare a minimal full-resume prompt with the extension’s generation flow. The optional endpoint defaults to `http://localhost:11434`.

#### Verification

Run `npm run build` and `npm run test:scanner` for Chrome form and undo coverage. To run the synthetic loopback AI integration, set `$env:APPLYPILOT_TEST_AI_ANSWERS = '1'` before running `npm run test:scanner`.

With Ollama running, use these commands to verify real local generation and the Discern browser application. Set `APPLYPILOT_TEST_OLLAMA_MODEL` or `APPLYPILOT_TEST_OLLAMA_ENDPOINT` to test a different installed model or loopback endpoint. The browser test loads the production build directly from `.output/chrome-mv3` in an isolated Chrome profile. Authorize the exact ID for that build in Ollama.

```powershell
$env:APPLYPILOT_TEST_LIVE_OLLAMA = '1'
npm test -- tests/unit/ollama.test.ts
Remove-Item Env:APPLYPILOT_TEST_AI_ANSWERS -ErrorAction SilentlyContinue
$env:APPLYPILOT_TEST_LIVE_DISCERN = '1'
npm run test:scanner
```

Run `npm run test:scanner -- --ollama-real-batch` against the same local model to check required and optional textarea writes, separate limits, applicant-specific draft review, and missing experience handling. Add `--dev-build` with WXT running if the development extension is the one authorized by Ollama.

Run `npm run test:scanner -- --attached-resumes` against the installed local model for synthetic PDF, DOCX and TXT website uploads, resume isolation, replacement, explicit fallback, regeneration and Undo. Run `npm run test:scanner -- --discern-scan` for a read-only check of the public Discern form.

Run `npm run test:scanner -- --tailored-resume` after a production build to verify direct uploads in Chrome against a deterministic local Ollama API fixture.

Run `npm run test:scanner -- --gridunity`, `npm run test:scanner -- --gridunity-partial` and `npm run test:scanner -- --gridunity-missing` to exercise complete, partial and missing incident evidence. The `--gridunity-live` mode uses the public form and synthetic applicant data and stops before submission.

#### Scanner compatibility

The scanner places long job text in the optional top-level `jobContext` property. The `job` property retains the original short metadata keys and length limits so a worker from before Phase 8 can validate results during a development reload. New workers also accept the original Phase 8 layout while an existing content script is being replaced.

**Page connected** confirms that the content script answered a ping. **Application detected** reflects a completed scan. If WXT reloads while a job tab is open, refresh the job page, reopen the native side panel from the toolbar, and use **Scan Page** to check the current build. Development consoles show `[ApplyPilot scanner]` events in the panel, service worker, and content script. They include request and scan IDs, stages, durations, and extension source locations for errors. They omit labels, answers, and page URLs.

#### Name, profile links, and question instructions

ApplyPilot resolves a bare **Name** label when it has a unique match in the application’s contact section. A stored full legal name takes precedence. Otherwise ApplyPilot joins the saved legal first and last names with any middle name and suffix. Explicit preferred-name fields use the saved preferred name.

If a professional-link proposal is invalid, correct the corresponding field in **Profiles**, or edit and approve the proposal for the current page. LinkedIn and GitHub fields check the domain and profile path. Portfolio and personal website fields reject recognized recruiting URLs and the current application link. Validation runs locally from the URL string.

Refresh the application with `npm run dev` running, open ApplyPilot from the toolbar, and check **Name**, **LinkedIn Profile**, and **Location**. Expand a textarea question to review its associated instructions and any explicit sentence limit before approving. Sentence counts use browser language segmentation and can vary for unusual punctuation. Use a local fixture for autofill and undo verification.

### Phase 11 saved answer library

Open **Profiles → Saved Answers** to add and approve a manual answer, review older records, edit or save versions, archive or restore entries, and import or export the current applicant’s library. A library edit requires fresh approval. Each record shows its scope, source, category, review status, usage, and any context warning. The answer-only JSON export includes professional text and scope metadata. Imports must belong to the same profile and start with reuse disabled and approval pending.

In **Autofill**, approve a manual or Ollama-generated answer for the current application, then choose a reuse scope and save it. The default is **Application specific** for answers saved from a form. **Settings → Saved answers** lets you opt into exact reuse, normalized reuse, and automatic saving of approved AI answers. Similar questions always require review.

The library extends the profile repository’s existing Chrome Storage record and Web Lock. Optional per-answer metadata preserves earlier saved text and scopes during upgrade. Separate profile context and record revisions let library edits invalidate saved proposals while preserving unrelated AI drafts. Profile facts and active resume content are fingerprinted locally to check relevance. A knowledge answer without personal claims can remain usable across resume changes. The user’s freshness setting applies to time-sensitive facts.

The matcher uses Unicode NFC and conservative formatting normalization, then ranks review candidates using token overlap and category agreement. Rules flag changes in technology, polarity, qualifications, named entities, dates, and instructions. Scores describe local text relevance. Scope, applicant identity, active resume, approval, field constraints, and existing website values govern eligibility. Matching focuses on supported multiline controls. Legacy short answers and options remain available through explicit field review.

Saved answers use the existing autofill and Undo path. Chrome’s worker rechecks saved text edits, active context, and preferences before dispatch. Usage counts are recorded after verified writes and deduplicated by execution and field identifiers. Undo restores the previous website value. The usage count records the successful write.

For Chrome verification, run `npm run dev` and open the extension from its toolbar icon. Use a synthetic profile and a local fixture to create and approve an answer, enable exact and normalized reuse, and open an application with the same question. Check that a similar question needs approval, an existing website draft is preserved, and a different employer receives no scoped answer. Use **Autofill application**, verify the textarea and usage count, then use **Undo Autofill**. Switch the active applicant or resume and rescan to check isolation and review warnings. Test the prompt preview with and without a selected reference. The scanner suite runs synthetic browser flows with `APPLYPILOT_TEST_AI_ANSWERS=1` or `APPLYPILOT_TEST_DOCUMENTS=1`. The `APPLYPILOT_TEST_LIVE_DOCUMENTS=1` mode reads public ATS forms without filling or submitting them.

### Phase 12 application tracking

**History** shows the local application tracker. Use the date range and filters to find applications, review saved job descriptions, correct statuses, edit notes or tags, add interview rounds, and schedule follow-ups. Use **Add application** for a posting the scanner cannot identify. Automatic discovery and submission confirmation start off on fresh installs. Enable them separately in **Settings → Application tracking**. **Import, export and delete** supports CSV and versioned JSON. Exports omit private notes, meeting details, reminder messages, and job description snapshots unless selected. JSON imports validate the schema and skip existing record IDs or posting/profile pairs. CSV neutralizes spreadsheet formula prefixes. Archive preserves record history and cancels its follow-up. Deletion removes the application, timeline, and reminder.

An application is keyed by applicant profile and posting identity. Greenhouse uses board, region, and posting ID, including identifiable embed URLs. Lever and Ashby use the board and posting UUID. Generic sites use the normalized application URL, retaining parameters and routing fragments that may identify the posting. Company and title similarities can surface a warning. Confirmed duplicate warnings include the existing record and allow the user to proceed or correct a match. Discovery requires an active applicant profile and a detected application form. On other sites, open ApplyPilot from the Chrome toolbar to grant page access.

The tracker reuses scanner job context and ATS metadata. Its version 2 IndexedDB database contains application records, case-specific preparation activity, and a bounded event timeline. The upgrade adds reminder and activity indexes without rewriting records. The unique profile/posting index and read-write transactions serialize concurrent discovery and updates. BroadcastChannel refreshes open panel views. Record snapshots retain document filenames and revisions without keeping copies of binaries. The tracker records selected documents separately from attachments and uses the existing executor’s upload evidence when available. Successful saved answer writes and AI request/import/review summaries keep references and counts. Current saved answer text can be reviewed from its original applicant library while the record exists there.

**Ready to submit** reflects fresh local verification of detected required fields. Employer validation remains authoritative. Automatic submission confirmation requires a recognized form submit event followed by explicit visible success text with no active application fields or visible validation, error, or CAPTCHA indicators. The same document or a same-origin ATS route with the same posting must supply the evidence. An unmatched or failed attempt can remain **Submission unconfirmed** for manual review. The extension leaves the submission action to the user. The worker validates observation messages from the extension’s top-frame content script and checks posting identity and applicant scope. A short-lived attempt binding uses Chrome session storage and survives worker suspension.

Reminders are local Chrome notifications. Date/time input uses the current local zone and stores an absolute instant alongside the selected zone. Chrome checks for due reminders every minute and on startup. If Chrome is closed, missed reminders are checked on restart. Settings control automatic discovery, duplicate warnings, confirmation detection, reminders, future snapshots and timeline events, the default time range, and record retention. Retention uses last activity and skips records with a follow-up. Application history stays local.

The dashboard filters by submission date when available and discovery date otherwise. Conversion rates divide the number of unique submitted applications that reached the relevant status by the number of unique submissions in the date range. Rates display zero when there are no submissions. Interview rounds do not multiply conversions. Activity groups submissions by local day, Monday-start week, and month. Autofill and answer reuse activity uses verified execution data.

For manual Chrome verification, run `npm run dev`, choose a synthetic applicant profile, enable automatic discovery in **Settings**, and open a supported job application. Rescan to check that History still shows one record per posting and profile. Use an intercepted fixture when testing autofill, Undo, or submission. Check **History** for the resulting status and timeline, then add or cancel a reminder, export and reimport JSON, archive and restore the record, and reopen the extension after restarting Chrome. Use `$env:APPLYPILOT_TEST_TRACKING='1'` with `npm run build` and `npm run test:scanner` for the disposable Chrome tracker test. Use `APPLYPILOT_TEST_LIVE_DOCUMENTS=1` to exercise read-only scanning and discovery on public ATS postings.

## Phase 13 stabilization and release

ApplyPilot limits scanning, autofill, and attachments to HTTPS and explicit loopback development origins. Read the [security and permission review](SECURITY.md), [privacy policy draft](PRIVACY_POLICY.md), [changelog](CHANGELOG.md), and [audit and benchmark results](PHASE_13_AUDIT.md) before preparing a release. The [release checklist](RELEASE_CHECKLIST.md) covers Chrome Web Store materials and the steps still open.

### Extension modules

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
- `core/ats/` contains the adapter contract and registry, Greenhouse and Lever detection, field rules, specialized handlers, readiness assessment, and sanitized diagnostics. The settings flow sends adapter preferences through the existing validated scan channel.
- `tests/unit/` covers scanner behavior, messaging, preferences, and profile storage. `tests/e2e/` exercises the built side panel in Chrome with local fixtures in `tests/fixtures/scanner/`.

The classification test suite reports accuracy, high-confidence precision, unresolved rate, incorrect mapping rate, and timings on a labeled fixture. It uses 220 curated English label, type, and context combinations. Latency benchmarks use synthetic scan metadata for 20, 100, 300, and 500 fields. These fixtures do not measure accuracy on live application sites.

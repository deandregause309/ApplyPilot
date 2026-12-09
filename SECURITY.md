# ApplyPilot security notes

## Trust boundaries

- The background worker checks the extension sender and expected side-panel or content-script context. Scan responses correlate with the request and active tab. Execution checks the scoped document, scan, plan, frame, profile, and expiry before side effects.
- The attachment workflow confirms the selected applicant and document before sending a bounded payload to the bound content document. The live control and selected file are verified. Website upload status and local selection are reported separately.
- Autofill requires HTTPS or an explicit loopback development origin. The employer page can read fields after ApplyPilot fills them. Chrome permission checks and application review still apply.
- Job markup and document text are untrusted. Structured HTML used for job text is parsed in a detached template and read as text. Imported data is decoded into constrained schemas and rendered through React text. CSV fields with spreadsheet formula prefixes are escaped.
- PDF.js executes a bundled local worker with WebAssembly disabled and bounded text extraction. DOCX processing reads the two selected package parts and rejects XML declarations for entities and doctypes. The production bundle uses the Manifest V3 extension CSP and local executable assets.
- Job and resume text can contain adversarial instructions. The prompt treats it as untrusted source data, response import matches IDs and constrains values, and review is required for AI answers. The model can still return poor suggestions. It receives no direct extension privileges.
- The optional OpenAI provider uses a fixed HTTPS endpoint, a structured output schema and a bounded worker request. The project key is sent in the Authorization header from the worker, and stays in trusted extension session storage until removed or Chrome closes. Trusted extension contexts, debugging access or control of the browser profile can expose the key. Local browser storage does not provide a server-side secret boundary. [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)
- Diagnostics are local. Scan JSON removes authored labels, applicant values, URLs and selectors. Development logs report pipeline metadata and filtered extension source locations. Production bundles omit the verbose traces.
- The optional Codex bridge binds to a fixed IPv4 loopback address. It requires the paired extension origin and a random bearer token, enforces body and job limits, and passes prompts to the CLI over stdin using fixed arguments. The CLI uses its own documented sign-in. The bridge disables shell, browser, web search and configured connector tools for answer generation.

## Production permission review

| Permission | Purpose and scope |
| --- | --- |
| `storage` | Local settings, profiles and bounded session state. Persistent profile storage is restricted to trusted extension contexts. |
| `sidePanel` | Opens ApplyPilot alongside the application. |
| `activeTab` | Temporary access to the active tab after a toolbar gesture. This avoids blanket hosts for generic scanning. |
| `scripting` | Injects or reconnects the scanner on a permitted page. Registration alone covers the six declared ATS hosts. |
| `alarms` | Restores and checks local follow-up and retention tasks. |
| `notifications` | Displays scheduled follow-ups on the user’s device. |
| HTTPS content-script matches | Top-frame application detection on Greenhouse boards, including the regional board, Lever global and EU, and Ashby. Needed for supported discovery after opt-in. |
| Optional OpenAI API host | User-granted access to `https://api.openai.com/*` for the optional generation provider. |
| Optional loopback host | User-granted access to `http://127.0.0.1/*`. ApplyPilot uses the fixed port `37641` for Codex Local. |

The application workflow uses the listed ATS matches and active-tab access. Downloads use user-initiated local file links.

## Reporting and limitations

The publisher must designate a private reporting channel before distribution. Reports should include the extension version, Chrome version, and steps with synthetic data. Exclude real resumes, credentials, and applicant answers.

The dependency audit covers known registry advisories at the time of checking. Chrome storage is local to that browser profile. ApplyPilot does not add a separate encryption key or protect a browser profile from someone who already controls the device. A website’s labels, validation, upload indicators, and confirmation text can change. See [PRIVACY_POLICY.md](PRIVACY_POLICY.md) for data handling.

# ApplyPilot security notes

## Trust boundaries

- The background worker checks the extension sender and expected side-panel or content-script context. Scan responses correlate with the request and active tab. Execution checks the scoped document, scan, plan, frame, profile, and expiry before side effects.
- The attachment workflow confirms the selected applicant and document before sending a bounded payload to the bound content document. The live control and selected file are verified. Website upload status and local selection are reported separately.
- Autofill requires HTTPS or an explicit loopback development origin. The employer page can read fields after ApplyPilot fills them. Chrome permission checks and application review still apply.
- Job markup and document text are untrusted. Structured HTML used for job text is parsed in a detached template and read as text. Imported data is decoded into constrained schemas and rendered through React text. CSV fields with spreadsheet formula prefixes are escaped.
- PDF.js executes a bundled local worker with WebAssembly disabled and bounded text extraction. DOCX processing reads the two selected package parts and rejects XML declarations for entities and doctypes. The production bundle uses the Manifest V3 extension CSP and local executable assets.
- The Ollama prompt treats employer and resume text as untrusted data. The worker validates the response against question IDs and constraints, and routes applicant claims to review. The model receives no direct extension privileges.
- AI generation requires a loopback HTTP endpoint. The worker omits credentials, disallows redirects, checks that the model is installed and inspects model metadata for remote aliases before sending applicant context. Ollama supports disabling cloud features and authorizing one extension origin. [Ollama local configuration](https://docs.ollama.com/faq)
- Diagnostics are local. Scan JSON removes authored labels, applicant values, URLs and selectors. Development logs report pipeline metadata and filtered extension source locations. Production bundles omit the verbose traces.

## Production permission review

| Permission | Purpose and scope |
| --- | --- |
| `storage` | Local settings, profiles and bounded session state. Persistent profile storage is restricted to trusted extension contexts. |
| `sidePanel` | Opens ApplyPilot alongside the application. |
| `activeTab` | Temporary access to the active tab after a toolbar gesture. This avoids blanket hosts for generic scanning. |
| Optional site access | Chrome can grant access to the current site after the user accepts the panel’s **Grant Page Access** request in Chrome. |
| `scripting` | Injects or reconnects the scanner on a permitted page. The registered match patterns cover the declared ATS pages. |
| `alarms` | Restores and checks local follow-up and retention tasks. |
| `notifications` | Displays scheduled follow-ups on the user’s device. |
| HTTPS content-script matches | Top-frame application detection on Greenhouse boards, including the regional board, Lever global and EU, Ashby, `careers.kula.ai`, and the `/oneclick-ui/` path on `jobs.smartrecruiters.com`. Needed for supported discovery after opt-in. |
| Local AI host permissions | HTTP access to `localhost` and `127.0.0.1` for the Ollama service. |

The application workflow uses the listed ATS matches and active-tab access. Downloads use user-initiated local file links.

## Reporting and limitations

The publisher must designate a private reporting channel before distribution. Reports should include the extension version, Chrome version, and steps with synthetic data. Exclude real resumes, credentials, and applicant answers.

The dependency audit covers known registry advisories at the time of checking. Chrome storage is local to that browser profile. ApplyPilot does not add a separate encryption key or protect a browser profile from someone who already controls the device. A website’s labels, validation, upload indicators, and confirmation text can change. See [PRIVACY_POLICY.md](PRIVACY_POLICY.md) for data handling.

# Changelog

## 0.1.0 · V1 release candidate

### Stabilization

- Made automatic application discovery and submission confirmation opt-in. Explicitly saved settings remain in effect.
- Applied the snapshot preference when creating history records from Autofill and Discovery.
- Restricted scanning, applicant field writes, and document attachment to HTTPS or loopback development pages.
- Aligned the manifest minimum with the supported toolbar flow in Chrome 116.
- Reduced background tracking work after discovery and bounded submission observation to the pending attempt window.
- Serialized preparation history updates scoped to the applicant and posting.
- Added index-only application history schema version 2 for reminder and retention lookups. Existing records, events, and preferences are preserved.
- Loaded History on demand and bounded PDF text accumulation. DOCX extraction rejects duplicate required parts. TXT validation avoids a per-character temporary array.
- Indexed per-scan labels and headings and preserved generic scanning if specialized ATS detection fails.
- Added combined browser regression and production ZIP verification commands. Added store listing materials, a draft privacy policy, developer security notes, and a release checklist.

### Included V1 features

- Local applicant profiles, reusable answers, and PDF, DOCX, and TXT document management.
- User-reviewed form autofill and Undo. Specialized Greenhouse and Lever support with generic scanning on compatible sites including Ashby.
- ChatGPT-assisted prompt and JSON transfer, with answer editing and explicit review.
- Application history, notes, interviews, reminders, analytics, and export.

The build retains the pre-1.0 extension version pending completion of the release gates in [RELEASE_CHECKLIST.md](RELEASE_CHECKLIST.md).

# Changelog

## v0.1.2

- Upload, replace, or remove a tailored PDF, DOCX, or TXT resume directly from Autofill.
- Restore application resume choices by job and applicant. Reuse matching library files by checksum and preserve the master selection.
- Invalidate stale AI context on replacement. Keep existing website values until the applicant explicitly regenerates eligible AI answers.
- Recognize hosted Kula application forms on `careers.kula.ai` through the generic scanner.

## v0.1.1

- Use a website-attached resume as the primary local AI context when enabled. PDF, DOCX, and TXT extraction stays on device.
- Scope tailored resumes to the application and applicant. Support explicit local and master resume fallbacks.
- Flag earlier generated answers when the resume changes and offer explicit regeneration.

## V0.1 (0.1.0)

### Optional textarea autofill

- Added a persistent textarea mode with **All textareas** as the default and **Required only** for the previous scope.
- Ollama processes required questions first in sequential batches capped at five questions. Valid general-knowledge drafts can fill automatically in either mode. Applicant-specific drafts still need review.
- Added pending question counts, separate required and optional AI fill totals, and an opt-in shortcut for extracted resume text. Needs attention focuses on unresolved fields.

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

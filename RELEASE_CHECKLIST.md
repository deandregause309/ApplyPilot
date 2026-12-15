# ApplyPilot V1 release checklist

## Current package

The current package is **v0.1.2**. Build with `npm run build` to produce `.output/chrome-mv3`. Run `npm run zip` to produce `.output/applypilot-0.1.2-chrome.zip`. Run `npm run test:package` to verify the ZIP. Keep the same extension identity when verifying data upgrades. Install the production folder in a disposable browser profile with the development server stopped.

See the [v0.1.2 verification report](V0.1.2_REPORT.md) for the current package’s test results and remaining limitations.

## Engineering gates

- [x] Record the final findings and verification in [PHASE_13_AUDIT.md](PHASE_13_AUDIT.md).
- [x] Run `npm run compile`, `npm run lint`, `npm test`, `npm run build`, `npm run test:e2e`, `npm run zip`, and `npm run test:package` for the candidate.
- [x] Use disposable Chrome profiles to check empty states, focused keyboard navigation, profile export and import, resume extraction, supported attachment, prompt review and controlled JSON import, answer reuse, history, and persistence.
- [x] Upgrade a disposable installation of the prior production build using the same extension path and verify history, profile and settings carry over. Set `APPLYPILOT_TEST_PREVIOUS_BUILD` to an unpacked Phase 12 build and run `npm run test:scanner` to reproduce the migration.
- [ ] Verify the oldest advertised Chrome version or update the minimum to the oldest verified release. The automated installation harness uses Chrome 126 or later.
- [ ] Confirm no unresolved P0 or P1 issue remains. Set version **1.0.0** only after all critical gates pass. Verify package, lockfile, generated manifest, changelog and release notes agree.

## Chrome Web Store listing draft

**Name** ApplyPilot

**Short description** Prepare, fill and track job applications with local profiles, resumes and reusable answers in Chrome’s side panel.

**Detailed description**

ApplyPilot brings application preparation and tracking into Chrome’s side panel. Save applicant profiles and resumes, review suggested answers, and fill supported fields after reviewing them. Specialized support is available for Greenhouse and Lever. Generic scanning can help on compatible application forms including Ashby.

Generate required and optional textarea drafts with an installed local Ollama model and review applicant-specific answers before filling. Save reusable answers, track application statuses and interview rounds, and schedule local follow-up reminders. Application history and documents are stored in your Chrome profile. Use the employer’s form to review and submit each application.

**Single purpose** Help people prepare and track their own job applications.

**Privacy fields** Describe local profile, document, answer and application data. Disclose optional prompt sharing and employer-page autofill and file transfer. Use the permission purposes in [SECURITY.md](SECURITY.md) and reconcile the listing with the posted [privacy policy draft](PRIVACY_POLICY.md). [Official privacy fields guide](https://developer.chrome.com/docs/webstore/cws-dashboard-privacy)

## Publisher gates

- [ ] Confirm publisher identity, support and privacy contacts, effective date, and public policy URL. Publish the reviewed privacy policy and enter its URL in the developer dashboard.
- [ ] Confirm the dashboard data-use declarations and Limited Use disclosure against the final build. [Official program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)
- [ ] Check the 128×128 store icon using `public/icon/128.png`. Capture one to five screenshots at 1280×800 or 640×400. Use synthetic applicant data and show representative Autofill, Resumes, and History screens within the side panel. [Official listing asset requirements](https://developer.chrome.com/docs/webstore/cws-dashboard-listing)
- [ ] Review the ZIP manifest, name, description, icons, and version before upload. Confirm store authorization separately. [Official preparation guide](https://developer.chrome.com/docs/webstore/prepare)

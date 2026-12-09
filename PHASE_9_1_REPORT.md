# Phase 9.1 implementation report

## Root cause and existing architecture

The Phase 9 question collector, ChatGPT prompt handoff, JSON parser, scoped draft storage, answer resolver, and native textarea executor were already connected through the separate AI panel. The sticky Autofill action only passed selected `READY` operations to the executor. Unanswered custom questions were unresolved by design, so Autofill never initiated generation and became disabled when only those questions remained. The AI panel could stage and approve a complete batch, but the user had to return to the separate Autofill action to execute it.

Chrome detected all three supplied questions on the public Alchemi posting and extracted “Tell us something specific to you, not something we already know about us.” for “Why Alchemi?”. The scanner did not require an Alchemi-specific adapter.

## Implemented workflow

| Area | Behavior |
| --- | --- |
| Providers | ChatGPT Assisted is the default. OpenAI API is opt-in with a user-supplied session key and a configurable model that defaults to `gpt-5-mini`. Both providers share request preparation, prompt rules, response validation, and draft mapping. [GPT-5 mini](https://developers.openai.com/api/docs/models/gpt-5-mini) |
| Autofill | The sticky action fills selected ready operations through the existing execution engine, then prepares eligible unanswered questions. An AI-only form can start the batch. The engine retains live scan, scope, and existing-value checks. A stale execution still asks the user to review the refreshed form. |
| ChatGPT Assisted | Review one prompt, copy it through a user gesture, and open the public ChatGPT site. Send the prompt there, then import a complete JSON reply or one fenced JSON block back in ApplyPilot. Application navigation and clipboard transfer stay under the user’s control. |
| OpenAI API | The worker reads the scoped request and session credential, revalidates tab and profile context, and calls the official Responses endpoint. It uses a strict JSON schema with enumerated request and question IDs, a separate instruction channel, and `store: false`. A successful response returns to the same local draft workflow. Authentication, rate limits, quota, refusal, incomplete output, timeout, interruption and cancellation provide recovery feedback. [OpenAI Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create) [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) |
| Question collection | Eligible fields carry stable IDs, full wording, helper text, applicable constraints, and a field revision. Existing answers, ineligible fields, inaccessible frames, and protected questions stay outside the batch. |
| Applicant and job context | The pipeline uses the existing profile narratives, work and education, skills and certifications, enabled resume and cover letter sections, explicitly chosen references or opted-in eligible saved answers, and validated profile portfolio links. Job context comes from the scan. Projects come from documented narratives, resume sections, or facts entered for the request. Language, tone, length and sharing options are configurable. |
| Prompt and parsing | Provider instructions require factual, direct answers, preserve authored limits, treat source material as untrusted data, and request missing facts when necessary. The parser validates the version, request, question IDs, duplicates, omissions and constraints. It stages the valid subset and surfaces issues for the remaining answers. |
| Session and mapping | Browser-session storage retains the request, pending response and drafts across panel reopening and worker suspension. Application, tab, applicant, selected document context and field revisions bind a batch. The parser maps by question ID. Draft writes protect manual text, and background work that loses its context can be retried. |
| Review, execution and tracking | Review, edit, reject, regenerate specific answers, or supply missing facts in the AI panel. Editing clears approval. **Approve and Autofill** uses the existing textarea preflight and executor for the approved AI batch. The engine verifies actual DOM values, records execution with existing application history, and supports Undo for the latest batch. |

## Files changed

| Files | Change |
| --- | --- |
| `core/ai/AnswerGeneration.ts`, `core/ai/ApplicantContext.ts`, `core/ai/GenerationSession.ts` | Shared provider contract and instructions, configurable data projection, saved-reference eligibility, and session states. |
| `core/ai/OpenAI.ts` | Official Responses transport, JSON schema, validated response extraction and provider errors. |
| `models/ai.ts`, `lib/storage/ai.ts`, `lib/messaging/ai-generation.ts`, `entrypoints/background.ts`, `wxt.config.ts` | Provider configuration, trusted session credential, scoped worker routing and cancellation, and the optional OpenAI host permission. |
| `components/classification/AIAnswersPanel.tsx`, `AISettings.tsx`, `AnalysisPanel.tsx`, `TextareaAnswerEditor.tsx`, `use-answer-drafts.ts`, `components/autofill/AutofillActions.tsx`, `ScanInspector.tsx` | Automatic preparation from Autofill, provider settings and status, response review, approval and execution, and preservation of manual drafts. |
| `tests/unit/openai.test.ts`, `tests/e2e/scanner.mjs`, `tests/fixtures/scanner/alchemi-questions.html`, `scripts/verify-package.mjs` | API contract tests, controlled assisted and intercepted API browser coverage, read-only live Alchemi checks, and optional-host package validation. |
| `README.md`, `USER_GUIDE.md`, `PRIVACY_POLICY.md`, `SECURITY.md`, `PHASE_9_1_REPORT.md` | Usage, data handling, credential limitations, and phase findings. |

## Security and privacy

The ChatGPT flow uses the public site and explicit clipboard operations. The OpenAI flow requires an optional Chrome permission for the OpenAI API host. Requests send enabled applicant and job context only when generation is requested. The worker sends the key in the Authorization header. Credentials are held in trusted Chrome session storage and removed through Settings or by closing Chrome. Trusted extension contexts and debugging access can inspect them, so a local extension cannot offer a server-side secret boundary. OpenAI data handling follows the project’s API data controls. [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage) [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)

The extension validates identity and the actual target before changing a form. It uses the existing data-entry operations, and the applicant retains control of submission.

## Verification

| Check | Result |
| --- | --- |
| TypeScript and lint | Passed. |
| Unit tests | 151 passed across 11 files. Covers the Responses envelope, strict request construction, constraints, synthetic errors, cancellation, and the existing import and approval pipeline. |
| Controlled Chrome regressions | All six suites passed. The AI tests verified opening ChatGPT, restoring the request after reopening the panel, importing a batch, editing and reapproving answers, and verified native and React textarea writes. The intercepted API test recovered from a quota error, retried from an AI-only state, verified all textarea values, preserved the blocked LinkedIn URL, and exercised Undo. The scanner, profile, attachment, tracking and dropdown regressions passed. |
| Live Alchemi | Chrome detected the actual Staff Software Engineer, Product posting, captured the helper instruction, and prepared one local batch containing all three questions using a synthetic profile. The employer form remained read-only throughout the check. |
| Development startup | `npm run dev` built the extension and automatically opened Chrome with ApplyPilot loaded. |
| Production build and package | WXT built the production extension and ZIP. The verifier checked all 201 archive files, the Manifest V3 configuration, the six ATS match patterns and the single optional OpenAI host. |

## Manual testing

1. Run `npm run dev` and use the Chrome window WXT opens. Open a controlled application from the ApplyPilot toolbar with a synthetic applicant profile.
2. Click **Autofill application**. Check that ready profile fields fill and the unanswered questions appear in one AI batch.
3. For **ChatGPT Assisted**, review and copy the prompt, send it in ChatGPT, and import the complete response. For **OpenAI API**, configure a restricted project key and model under **Settings → AI answers**. Grant API access, then start Autofill or generation. Remove the key when done if Chrome will stay open.
4. Review the drafts, edit or reject answers as needed, and choose **Approve and Autofill**. Check the actual values and run **Undo Autofill**. For the local automated workflow, run `npm run build` followed by `npm run test:e2e`.

## Known limits

- The live Alchemi check covered form detection and local prompt preparation. Actual writes and undo were tested with controlled browser fixtures.
- The browser API test intercepted the Responses request and returned a synthetic batch. A credentialed OpenAI call and a signed-in ChatGPT model response remain manual checks.
- The application can validate structure, scope, constraints and committed website values. The applicant still reviews factual accuracy, and questions without enough documented context can require additional facts.
- Chrome session data clears on browser restart. Undo applies to the most recent execution batch. A standard fill followed by a separate AI fill produces two execution batches.

# ApplyPilot user guide

## Install and open

Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**. Select the unpacked production folder `.output/chrome-mv3`. Pin ApplyPilot from Chrome’s Extensions menu. Click its toolbar icon while viewing an application to open the side panel and grant temporary page access. Install and build commands are in [README.md](README.md).

## Prepare an application

1. In **Profiles**, create or choose the applicant and enter their details. Export profiles before changing Chrome profiles or uninstalling.
2. In **Resumes**, add a PDF, DOCX, or UTF-8 TXT file for that applicant. Review the extracted text and choose the active document. Document context for prompts and automatic attachment are separate opt-in settings.
3. Open the job application on an HTTPS page. In **Autofill**, review detected fields and available answers. Fill unknown fields and answer sensitive or ambiguous questions on the employer’s page.
4. Use **Autofill application** to fill the selected fields. Confirm any requested document attachments. Open the execution report to see verified results, failures, attachment selection, and website upload evidence.
5. Review the result on the employer’s page. Submit there when ready. **Undo Autofill** can restore supported values while the document and execution are current. Changes you entered after autofill are protected.

Greenhouse and Lever have specialized form support. Ashby uses the generic scanner. Layout changes, inaccessible embedded forms, CAPTCHAs, unsupported controls, and employer validation can require manual steps.

## Use ChatGPT or saved answers

For automatic generation with your local Codex CLI, run `codex login status` in the terminal that will run the bridge. If it is signed out, use `codex login` and choose ChatGPT. Select **Codex Local** in **Settings → AI answers**. Run the `npm run codex:bridge -- <extension ID>` command shown there, paste its pairing token, and select **Connect and check Codex**. If Chrome and the bridge are both stopped, `npm run dev:codex -- <extension ID>` starts both. If the CLI executable is outside your terminal's PATH, set `APPLYPILOT_CODEX_EXECUTABLE` to its full path before starting the bridge. Pairing lasts for the current Chrome session and bridge instance. Stop the bridge with Ctrl+C in its terminal.

On **Autofill application**, Codex Local generates answers in the background and can fill general-knowledge drafts directly. Applicant-specific or unverified claims stay in **AI answers** for review. The draft fills are verified and can be reverted with **Undo Autofill**. The local bridge listens on `127.0.0.1:37641` and is paired to one extension ID. It runs Codex with fixed arguments and structured output, and keeps active jobs in memory to survive extension service-worker restarts. Restarting the bridge or Chrome requires restarting any interrupted requests. Context enabled in AI settings travels to Codex for generation.

Codex Local is the default for an unconfigured installation. ApplyPilot reports a missing bridge or pairing in Autofill and keeps profile autofill available. Existing explicit provider choices are kept. **OpenAI API** uses the same background fill and review policy with a project key, model and access. To use manual transfer, explicitly choose **ChatGPT Assisted** in Settings, copy the prompt, and use **Import AI Response** for the reply. A changed applicant, application or relevant résumé invalidates the request. Changes to individual fields leave the unaffected answers available.

**Selected to fill** counts the fields included in the next autofill. **Required AI drafts** counts eligible required questions still missing drafts. To request a draft for an optional question with Codex Local or OpenAI API, open the field under **Needs attention**, choose **Generate AI answer**, and select **Draft this answer for review**. Add factual details as needed, then review the draft before filling it.

In **Profiles → Saved Answers**, approve reusable answers and choose a scope. Exact and normalized automatic reuse can be enabled in **Settings**. Similar suggestions always require review. Check the original answer and employer scope before reusing it.

## Track applications

Use **Save job** or **Mark as applied** in Autofill, or **Add application** in History. Enable automatic discovery and confirmation independently in **Settings → Application tracking** if you want ApplyPilot to record detected visits and submission evidence. Filter History by applicant, status, company, ATS, resume, follow-up, or date. Open a record to review its timeline, add notes and interviews, correct its status, or schedule a follow-up. Notifications can arrive after Chrome restarts.

Use History’s **Import, export and delete** controls for backup or deletion. CSV is for spreadsheets and JSON can be reimported. Select the private export options only when the recipient should receive those details. Archive preserves history and cancels the active reminder.

## Troubleshooting and accessibility

- If the panel cannot see a form, open ApplyPilot from the toolbar on the correct tab and choose **Rescan**. Refresh the employer page after an extension update.
- If a file or answer becomes unavailable after changing profiles or resumes, reopen the current application and review its suggestions again.
- If a local store cannot be opened, close other ApplyPilot panels and retry. If a profile is unreadable, keep the original Chrome profile and use a known-good export. Avoid clearing extension storage as a first recovery step.
- Use **Tab** and **Shift+Tab** to navigate, **Enter** or **Space** to activate controls, and **Escape** to dismiss confirmation dialogs. Status labels and messages accompany the visual indicators.
- Use Chrome notification settings to allow ApplyPilot reminders. An overdue reminder also appears in History.

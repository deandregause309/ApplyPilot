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

## Use Local AI or saved answers

Install Ollama and download a local model. Follow the [Ollama setup in the README](README.md#local-ai-with-ollama) for the loopback server and Chrome extension origin. Open **Settings → Local AI**, click **Test Connection**, and choose an installed model.

After **Scan Page**, choose **All textareas** to include eligible required and optional questions or **Required only** to limit generation to required questions. The mode defaults to **All textareas** and ApplyPilot remembers your selection. **Autofill Application** fills ready fields first, then sends unanswered questions to local Ollama, starting with required textareas. With automatic draft filling enabled, ApplyPilot fills and verifies validated answers, including applicant-specific answers with supporting sources from the profile or opted-in documents. Questions that need more information appear under **Needs attention**. Use **Autofill results** for required and optional fill counts and **Advanced diagnostics** for resume context and stage failures. **Stop Autofill** cancels a running request and **Undo Autofill** restores supported values.

Open **AI context → Select resume for AI** and choose the tailored file. Selecting the file lets local Ollama use its extracted text for this application. Turn off **Use resume text for AI** to withdraw consent. With no application selection or upload, you can opt in to using the active resume from **Resumes**. ApplyPilot reads PDF, DOCX, and TXT locally. When no job description is available, use **Add job description** to paste the employer’s text. After generation, **Needs attention** lists questions requiring more information. Add verified facts there and run Autofill again for the unanswered fields. Review the final application on the employer’s website before submitting it yourself.

Under **Needs attention**, open **Review partial draft** to read the supported answer and see which facts are missing. Choose **Edit partial draft**, make any changes, then select **Approve answer** and **Fill this field**. You can also add verified facts and generate a new answer for that question. **Regenerate AI answers** requests fresh answers for untouched drafts, including partial drafts.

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

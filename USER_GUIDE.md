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

After **Scan Page**, click **Autofill Application**. ApplyPilot fills ready profile and saved fields first. It then sends eligible unanswered textareas to local Ollama, starting with required questions and continuing to optional ones. It writes and verifies each usable answer before requesting the next one. **Stop Autofill** cancels the remaining work. **Undo Autofill** restores eligible writes from the run.

Choose **Upload Tailored Resume** directly below the applicant selector in **Autofill**. Browse or drop a PDF, DOCX, or UTF-8 TXT file. When it shows **Ready for AI**, its extracted text is available to Ollama. ApplyPilot remembers the file for the current applicant and job. **Advanced resume options** lets you explicitly choose a library resume, choose the master resume for this job, or paste a missing job description.

Use **Replace tailored resume** to update the source for new answers. Values already on the employer’s page stay in place. **Advanced Diagnostics → Regenerate AI answers** refreshes eligible previous AI fills while preserving edits. **Remove tailored resume** removes the application link. Delete the original separately from the **Resumes** library if desired.

**Advanced Diagnostics** shows missing facts and field errors. A useful answer can still fill when it describes related documented work and a specific requested fact is unavailable. **Regenerate** requests a fresh answer for the question. You can supply verified facts under the field’s advanced controls. Review the completed form on the employer’s website before submitting it yourself.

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

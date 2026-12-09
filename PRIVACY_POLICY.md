# ApplyPilot privacy policy draft

This draft describes the pre-1.0 release candidate. Before publication, the extension owner must confirm the publisher name, support and privacy contact, effective date, and public policy URL.

## Data you provide and data from applications

ApplyPilot uses applicant profiles, contact details, work and education history, applicant preferences, resumes and cover letters, extracted and corrected document text, saved answers, and your settings to prepare job applications. It reads the permitted job application’s visible information and form structure to suggest answers. It keeps any generated request and imported answers in Chrome extension session storage while they are relevant to an application session.

Application history can contain job URLs, employer and role details, an optional job description snapshot, applicant references, submission and preparation events, document and answer references, notes, tags, interview details, and reminders. Use **Save job** or enable automatic discovery to store application records. Submission confirmation detection is a separate choice. The dashboard summarizes the history held in your Chrome profile.

## Where data is processed

Profiles, saved answers, and preferences use Chrome extension local storage. Application history and documents use extension IndexedDB. Scan state and undo data use temporary memory in the extension. Follow-up reminders use Chrome alarms and notifications. A notification can display a reminder message or job details on your device.

The extension has no ApplyPilot server or telemetry service. It uses application page access for its job application workflow. It does not request Chrome cookies, browsing history, email access, or blanket access to websites.

## When data leaves the extension

- When you choose to paste a copied prompt into ChatGPT, it can include the applicant facts, job details, questions, and any document or saved-answer context you selected. Review the exact prompt before pasting. Your use of ChatGPT is subject to that service’s terms and privacy practices.
- If you configure the optional OpenAI API provider and request generation, ApplyPilot sends eligible application questions and enabled applicant, document and job context to OpenAI. The request uses `store: false` for response retrieval storage. Other API retention is governed by OpenAI’s data controls. [OpenAI API data controls](https://developers.openai.com/api/docs/guides/your-data)
- If you select Codex Local, ApplyPilot sends the eligible questions and enabled context to a paired bridge on your computer. The bridge passes the prompt to your signed-in Codex CLI, which sends it to OpenAI for generation. The bridge keeps pending jobs and responses in memory for a limited time. The pairing token stays in trusted extension session storage.
- When you approve autofill, values are inserted into the employer’s page. The website can read those values. If you authorize an attachment, the employer or its application platform may upload the selected document when it is inserted. The employer and its providers handle that data under their own policies.
- If you export or copy information, you control where the resulting file or text goes. Exports can contain sensitive data.

## Retention and controls

Data remains in your Chrome profile until you remove it, clear the extension’s storage, uninstall the extension, or apply a History retention setting. Application history retention uses last activity and skips records with a follow-up. Temporary answering sessions can expire on tab close or browser restart.

Export or delete profiles in **Profiles**, original documents in **Resumes**, saved answers through their profile’s library, and applications in **History**. These stores have separate deletion actions. A deleted profile can leave referenced documents or applications in their own stores. Copies held by another service or exported to disk remain subject to that service or file location.

## Permissions and publisher review

ApplyPilot uses storage, sidePanel, activeTab, scripting, alarms, and notifications for the job application workflow. Declared content-script access is limited to the listed Greenhouse, Lever, and Ashby HTTPS hosts. Other application pages require a toolbar gesture. OpenAI API access is a separate optional permission for `https://api.openai.com/*`. The user-provided API key is kept in trusted extension session storage and can be removed from Settings. Permission purposes and safeguards are detailed in [SECURITY.md](SECURITY.md).

Before posting this policy, the publisher should review the Chrome Web Store privacy disclosure, affirm its applicable Limited Use commitments, and confirm that the published listing, dashboard declarations, and support process match the extension. [Chrome Web Store program policies](https://developer.chrome.com/docs/webstore/program-policies/policies)

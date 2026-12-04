# ApplyPilot - Development Instructions

## Project Overview
ApplyPilot is a Chrome extension inspired by Simplify Copilot that helps users complete job applications accurately and efficiently.

## Technology Stack
- WXT
- React
- TypeScript
- Chrome Manifest V3
- Tailwind CSS
- Chrome Storage API
- IndexedDB
- Vitest
- Playwright

## Architecture
- Use modular, maintainable architecture.
- Separate UI, business logic, browser interaction, and storage.
- Use a generic autofill engine with ATS-specific adapters.
- Prefer semantic field recognition over hardcoded selectors.
- Use strict TypeScript.
- Avoid unnecessary dependencies.

## Core Features
- Applicant profile management.
- Multiple applicant profiles and resumes.
- Automatic job application form detection.
- Smart field classification and autofill.
- Resume upload.
- Saved answers.
- AI-powered custom question assistance.
- Application tracking.

## Development Rules
- Inspect existing code before making changes.
- Implement features incrementally.
- Do not modify unrelated functionality.
- Do not use mock implementations in production logic.
- Handle errors and edge cases.
- Write tests for core functionality.
- Run type checking, tests, and builds after changes.
- Document important architectural decisions.

## Security and Privacy
- Never hardcode API keys.
- Use minimal Chrome permissions.
- Keep applicant information local by default.
- Never invent applicant qualifications or eligibility information.
- Require user review before final submission.
- Do not bypass CAPTCHA or website security mechanisms.

## Initial Scope
Build a local-first MVP without a backend.
Prioritize Greenhouse, Lever, and Ashby.
Add Workday and AI integration after the core engine is stable.
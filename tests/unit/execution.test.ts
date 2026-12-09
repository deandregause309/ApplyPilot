import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { createElementResolver } from '../../core/execution/ElementResolver';
import { createExecutionSession } from '../../core/execution/ExecutionSession';
import { approvedOperation, orderOperations, preflight } from '../../core/execution/Preflight';
import { until, wait } from '../../core/execution/Waiting';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { equivalentScan } from '../../core/scanner/ScanRevision';
import { reviewAnswerIdentity } from '../../components/classification/ReviewRevision';
import { executionOwner, executionProtocolVersion, isExecutionCommand, isExecutionRequest } from '../../lib/messaging/execution';
import { defaultAnalysisSettings } from '../../models/classification';
import { defaultExecutionSettings } from '../../models/execution';
import { emptyProfile } from '../../models/profile';

const id = () => crypto.randomUUID();
function fixture(markup = '<label for="first">First name</label><input id="first" name="first">') {
  const { document } = parseHTML('<!doctype html><html><body><h1>Job application</h1><form>' + markup + '</form></body></html>');
  Object.defineProperty(document, 'location', { value: new URL('https://jobs.example.test/apply') });
  Object.defineProperty(document, 'URL', { value: document.location.href });
  const scanner = createFormScanner();
  const scan = scanner.scan(document);
  return { document, scanner, scan };
}

function build(scan: ReturnType<typeof fixture>['scan']['result']) {
  const now = new Date().toISOString();
  const empty = emptyProfile();
  const profile = { ...empty, id: id(), createdAt: now, updatedAt: now,
    personal: { ...empty.personal, legalFirstName: 'Fixture', country: 'United States', stateOrProvince: 'California' } };
  const pageId = id();
  const plan = buildAutofillPlan({ scan, tabId: 4, documentId: pageId, profile, settings: defaultAnalysisSettings, mappings: [] });
  return { plan, profile, pageId };
}

describe('autofill trust boundaries and execution lifecycle', () => {
  it('validates action payloads, correlations, frame identifiers, settings, and overwrite approval', () => {
    const scope = { sessionId: id(), planId: id(), pageId: id(), scanId: id(), origin: 'https://example.test' };
    const ref = { id: id(), fieldId: id(), frameId: 'main', kind: 'SET_TEXT', reviewed: false, overwrite: false };
    const command = { type: 'applypilot/execution-command', owner: id(), requestId: id(), scope,
      protocol: executionProtocolVersion, expiresAt: Date.now() + 5000,
      action: 'begin', approved: [ref], settings: defaultExecutionSettings };
    expect(isExecutionCommand(command)).toBe(true);
    expect(isExecutionCommand({ ...command, protocol: executionProtocolVersion + 1 })).toBe(false);
    expect(isExecutionCommand({ ...command, expiresAt: undefined })).toBe(false);
    expect(isExecutionCommand({ ...command, approved: [ref, ref] })).toBe(false);
    expect(isExecutionCommand({ ...command, settings: { ...defaultExecutionSettings, retries: 3 } })).toBe(false);
    expect(isExecutionCommand({ ...command, scope: { ...scope, origin: 'chrome://extensions' } })).toBe(false);
    const approved = { ...ref, kind: 'SET_TEXT', value: { type: 'text', text: 'Synthetic' }, overwrite: false, reviewed: false };
    expect(isExecutionCommand({ ...command, action: 'step', operation: approved })).toBe(true);
    expect(isExecutionCommand({ ...command, action: 'step', operation: { ...approved, overwrite: true } })).toBe(false);
    expect(isExecutionCommand({ ...command, action: 'step', operation: { ...approved, frameId: 'unknown' } })).toBe(false);
    const request = { ...command, type: 'applypilot/execution-request', tabId: 1, windowId: 1,
      profileId: id(), profileUpdatedAt: new Date().toISOString(), panelId: id() };
    expect(isExecutionRequest(request)).toBe(true);
    expect(isExecutionRequest({ ...request, panelId: undefined })).toBe(false);
    expect(executionOwner(undefined, request.panelId)).toBe(request.panelId);
    expect(executionOwner(command.owner, request.panelId)).toBe(command.owner);
    expect(isExecutionCommand({ ...command, action: 'step', operation: { ...approved, value: { type: 'checked', checked: true } } })).toBe(false);
  });

  it('rejects stale plans and filters legal consent and uploads out of approved operations', () => {
    const { scan } = fixture('<label>First name<input></label><label>I agree to the terms<input type="checkbox"></label><label>Upload resume<input type="file"></label>');
    const { profile, plan, pageId } = build(scan.result);
    expect(preflight(plan, scan.result, 4, pageId, profile)).toBe('https://jobs.example.test');
    expect(preflight(plan, scan.result, 4, id(), profile)).toBeNull();
    expect(preflight(plan, scan.result, 4, pageId, { ...profile, updatedAt: 'different' })).toBeNull();
    expect(plan.entries.map((entry, index) => approvedOperation(entry, scan.result.fields[index]! )?.operation.kind ?? null))
      .toEqual(['SET_TEXT', null, null]);
  });

  it('keeps deterministic dependency order within the relevant form', () => {
    const { scan } = fixture('<label>State<input></label><label>Country<input></label><label>First name<input></label>');
    const { plan } = build(scan.result);
    const operations = plan.entries.flatMap((entry, index) => {
      const operation = approvedOperation(entry, scan.result.fields[index]!);
      return operation ? [operation] : [];
    });
    expect(orderOperations(operations).map(({ row }) => row.semantic)).toEqual(['COUNTRY', 'STATE', 'FIRST_NAME']);
  });

  it('recovers a uniquely identified replacement and rejects ambiguous targets', () => {
    const { document, scanner, scan } = fixture();
    const resolve = createElementResolver(document, scan, () => scanner.scan(document));
    const original = scan.result.fields[0]!;
    const previous = document.querySelector('#first')!;
    const replacement = previous.cloneNode() as Element;
    previous.replaceWith(replacement);
    expect(resolve.resolve(original.id).element).toBe(replacement);
    replacement.replaceWith(previous.cloneNode(), previous.cloneNode());
    expect(() => resolve.resolve(original.id)).toThrow('AMBIGUOUS_TARGET');
  });

  it('rejects a live control whose label changed after the scan', () => {
    const { document, scanner, scan } = fixture();
    document.querySelector('label')!.textContent = 'Last name';
    const resolve = createElementResolver(document, scan, () => scanner.scan(document));
    expect(() => resolve.resolve(scan.result.fields[0]!.id)).toThrow('STALE_PLAN');
  });

  it('keeps equivalent revisions and detects changed field structure, values, and DOM identity', () => {
    const { document, scanner, scan } = fixture();
    const input = document.querySelector<HTMLInputElement>('#first')!;
    input.classList.add('cosmetic-class');
    expect(equivalentScan(scan, scanner.scan(document))).toBe(true);
    input.setAttribute('required', '');
    const required = scanner.scan(document);
    expect(equivalentScan(scan, required)).toBe(false);
    expect(required.result.fields[0]?.id).toBe(scan.result.fields[0]?.id);
    input.value = 'Typed by the applicant';
    const populated = scanner.scan(document);
    input.value = 'Newer applicant edit';
    const edited = scanner.scan(document);
    expect(edited.result.fields[0]?.valueRevision).not.toBe(populated.result.fields[0]?.valueRevision);
    expect(JSON.stringify(edited.result)).not.toContain('Newer applicant edit');
    expect(equivalentScan(populated, edited)).toBe(false);
    input.replaceWith(input.cloneNode());
    expect(equivalentScan(edited, scanner.scan(document))).toBe(false);
  });

  it('keeps the full authored wording of a long application question', () => {
    const question = 'Describe how you handled this situation. ' + 'Include the decisions you owned and the constraints you considered. '.repeat(5) + 'What was the outcome?';
    const { scan } = fixture('<label for="question">' + question + '</label><textarea id="question"></textarea>');
    expect(scan.result.fields[0]?.question).toBe(question);
  });

  it('keeps proposal review for an equivalent answer and invalidates a changed answer or field requirement', () => {
    const { document, scanner, scan } = fixture();
    const { plan } = build(scan.result);
    const initial = reviewAnswerIdentity(plan.entries[0]!, scan.result.fields[0]!);
    const same = scanner.scan(document);
    expect(reviewAnswerIdentity(build(same.result).plan.entries[0]!, same.result.fields[0]!)).toBe(initial);
    expect(reviewAnswerIdentity({ ...plan.entries[0]!, raw: 'Other applicant', formatted: 'Other applicant' },
      scan.result.fields[0]!)).not.toBe(initial);
    document.querySelector('#first')!.setAttribute('required', '');
    const changed = scanner.scan(document);
    expect(reviewAnswerIdentity(build(changed.result).plan.entries[0]!, changed.result.fields[0]!)).not.toBe(initial);
  });

  it('rejects stale, concurrent, unapproved, and replayed operations for a scoped session', async () => {
    const { document, scan, scanner } = fixture('<label>Upload resume<input type="file"></label>');
    const pageId = id();
    const scope = { sessionId: id(), planId: id(), pageId, scanId: scan.result.id, origin: 'https://jobs.example.test' };
    const field = scan.result.fields[0]!;
    const ref = { id: id(), fieldId: field.id, frameId: field.frameId, kind: 'SET_TEXT' as const, reviewed: true, overwrite: false };
    const command = { type: 'applypilot/execution-command' as const, owner: id(), requestId: id(), scope,
      protocol: executionProtocolVersion, expiresAt: Date.now() + 5000 };
    const approved = { ...ref, kind: 'SET_TEXT' as const, value: { type: 'text' as const, text: 'Synthetic' }, reviewed: true, overwrite: false };
    const session = createExecutionSession(document, { current: () => ({ pageId, scan }), rescan: () => scanner.scan(document), finish: () => {} });
    try {
      expect((await session.handle({ ...command, expiresAt: Date.now(), action: 'begin',
        approved: [ref], settings: defaultExecutionSettings })).issue).toBe('REQUEST_EXPIRED');
      expect(session.running).toBe(false);
      expect((await session.handle({ ...command, action: 'step', operation: approved })).issue).toBe('STALE_PLAN');
      expect((await session.handle({ ...command, action: 'begin', approved: [ref], settings: defaultExecutionSettings })).issue).toBeNull();
      expect((await session.handle({ ...command, owner: id(), action: 'step', operation: approved })).issue).toBe('STALE_PLAN');
      expect((await session.handle({ ...command, action: 'begin', approved: [ref], settings: defaultExecutionSettings })).issue).toBe('BUSY');
      expect((await session.handle({ ...command, action: 'step', operation: { ...approved, id: id() } })).issue).toBe('NOT_APPROVED');
      expect((await session.handle({ ...command, action: 'step', operation: { ...approved, kind: 'SET_DATE' } })).issue).toBe('NOT_APPROVED');
      expect((await session.handle({ ...command, action: 'step', operation: approved })).result?.status).toBe('UNSUPPORTED');
      expect((await session.handle({ ...command, action: 'step', operation: approved })).issue).toBe('NOT_APPROVED');
      expect((await session.handle({ ...command, action: 'finish' })).issue).toBeNull();
      expect(session.running).toBe(false);
    } finally { session.dispose(); }
  });

  it('times out and cancels bounded asynchronous work', async () => {
    const controller = new AbortController();
    expect(await until(() => null, performance.now() + 10, controller.signal)).toBeNull();
    const pending = wait(1000, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

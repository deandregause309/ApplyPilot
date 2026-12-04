import { parseHTML } from 'linkedom';
import { describe, expect, it } from 'vitest';
import { buildAutofillPlan } from '../../core/classification/AutofillPlanBuilder';
import { createElementResolver } from '../../core/execution/ElementResolver';
import { createExecutionSession } from '../../core/execution/ExecutionSession';
import { approvedOperation, orderOperations, preflight } from '../../core/execution/Preflight';
import { until, wait } from '../../core/execution/Waiting';
import { createFormScanner } from '../../core/scanner/FormScanner';
import { isExecutionCommand, isExecutionRequest } from '../../lib/messaging/execution';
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
      action: 'begin', approved: [ref], settings: defaultExecutionSettings };
    expect(isExecutionCommand(command)).toBe(true);
    expect(isExecutionCommand({ ...command, approved: [ref, ref] })).toBe(false);
    expect(isExecutionCommand({ ...command, settings: { ...defaultExecutionSettings, retries: 3 } })).toBe(false);
    expect(isExecutionCommand({ ...command, scope: { ...scope, origin: 'chrome://extensions' } })).toBe(false);
    const approved = { ...ref, kind: 'SET_TEXT', value: { type: 'text', text: 'Synthetic' }, overwrite: false, reviewed: false };
    expect(isExecutionCommand({ ...command, action: 'step', operation: approved })).toBe(true);
    expect(isExecutionCommand({ ...command, action: 'step', operation: { ...approved, overwrite: true } })).toBe(false);
    expect(isExecutionCommand({ ...command, action: 'step', operation: { ...approved, frameId: 'unknown' } })).toBe(false);
    expect(isExecutionRequest({ ...command, type: 'applypilot/execution-request', tabId: 1, windowId: 1,
      profileId: id(), profileUpdatedAt: new Date().toISOString() })).toBe(true);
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

  it('rejects stale, concurrent, unapproved, and replayed operations for a scoped session', async () => {
    const { document, scan, scanner } = fixture('<label>Upload resume<input type="file"></label>');
    const pageId = id();
    const scope = { sessionId: id(), planId: id(), pageId, scanId: scan.result.id, origin: 'https://jobs.example.test' };
    const field = scan.result.fields[0]!;
    const ref = { id: id(), fieldId: field.id, frameId: field.frameId, kind: 'SET_TEXT' as const, reviewed: true, overwrite: false };
    const command = { type: 'applypilot/execution-command' as const, owner: id(), requestId: id(), scope };
    const approved = { ...ref, kind: 'SET_TEXT' as const, value: { type: 'text' as const, text: 'Synthetic' }, reviewed: true, overwrite: false };
    const session = createExecutionSession(document, { current: () => ({ pageId, scan }), rescan: () => scanner.scan(document), finish: () => {} });
    try {
      expect((await session.handle({ ...command, action: 'step', operation: approved })).issue).toBe('STALE_PLAN');
      expect((await session.handle({ ...command, action: 'begin', approved: [ref], settings: defaultExecutionSettings })).issue).toBeNull();
      expect((await session.handle({ ...command, action: 'begin', approved: [ref], settings: defaultExecutionSettings })).issue).toBe('BUSY');
      expect((await session.handle({ ...command, action: 'step', operation: { ...approved, id: id() } })).issue).toBe('INVALID_REQUEST');
      expect((await session.handle({ ...command, action: 'step', operation: { ...approved, kind: 'SET_DATE' } })).issue).toBe('INVALID_REQUEST');
      expect((await session.handle({ ...command, action: 'step', operation: approved })).result?.status).toBe('UNSUPPORTED');
      expect((await session.handle({ ...command, action: 'step', operation: approved })).issue).toBe('INVALID_REQUEST');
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

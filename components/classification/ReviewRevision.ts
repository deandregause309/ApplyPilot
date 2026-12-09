import type { PlanEntry } from '../../models/classification';
import type { ScannedField } from '../../models/field';

export function reviewFieldIdentity(field: ScannedField) {
  return JSON.stringify([field.frameId, field.formId, field.sectionId, field.groupId, field.type,
    field.label, field.question, field.accessibleName, field.accessibleDescription, field.instructions, field.name, field.htmlId, field.autocomplete]);
}

export function reviewAnswerIdentity(entry: PlanEntry, field: ScannedField) {
  return JSON.stringify([reviewFieldIdentity(field), entry.original.fingerprint, entry.semantic, entry.source, entry.proposal?.id, entry.savedAnswerId, entry.raw, entry.formatted,
    entry.optionIds, entry.binding, entry.validation, field.required, field.interactable, field.hasValue, field.valueRevision,
    field.optionsStatus, field.constraints, field.adapter, ...(entry.source === 'saved-answer' ? [entry.savedAnswerRevision] : [])]);
}

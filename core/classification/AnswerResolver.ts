import type { AnalysisSettings, AnswerOverride, AnswerValue, Classification, Operation, RecordBinding, Resolution } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { referenceContext } from './AliasRegistry';
import { formatAnswer, usesOptions } from './AnswerFormatter';
import { matchOptions } from './OptionMatcher';
import { mapProfileField, recordKind } from './ProfileFieldMapper';
import { matchSavedAnswer } from './SavedAnswerMatcher';
import { blockedFields, semanticFields } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';
import { callingCode } from '../ats/GreenhouseOptions';
import { adapterFor } from '../ats/AdapterRegistry';

function operationFor(field: ScannedField, value: AnswerValue): Operation {
  if (field.type === 'radio') return 'SELECT_RADIO';
  if (field.type === 'checkbox') return 'SET_CHECKBOX';
  if (field.type === 'combobox') return 'SELECT_CUSTOM_OPTION';
  if (field.type === 'multiselect' || (field.type === 'listbox' && Array.isArray(value))) return 'SELECT_MULTIPLE';
  if (usesOptions(field)) return 'SELECT_OPTION';
  if (field.type === 'number') return 'SET_NUMBER';
  if (field.type === 'date' || field.type === 'month' || field.type === 'time') return 'SET_DATE';
  if (field.type === 'textarea') return 'SET_TEXTAREA';
  if (field.type === 'editable' || field.role === 'textbox' && field.tagName !== 'input') return 'SET_CONTENTEDITABLE';
  return 'SET_TEXT';
}

export function resolveAnswer({ field, classification, original, profile, scan, settings, binding, override }: {
  field: ScannedField;
  classification: Classification;
  original: Classification;
  profile: ApplicantProfile | null;
  scan: ScanResult;
  settings: AnalysisSettings;
  binding: RecordBinding | null;
  override?: AnswerOverride;
}): Resolution {
  const { semantic } = classification;
  const result: Resolution = {
    fieldId: field.id, semantic, source: 'unresolved', raw: null, formatted: null, optionIds: [], optionConfidence: null,
    status: 'UNKNOWN_FIELD', operation: 'SKIP', validation: 'unavailable', review: false, warnings: [],
  };
  const finish = (status: Resolution['status'], warning?: string, review = false): Resolution => ({
    ...result, status, review, warnings: warning ? [...result.warnings, warning] : result.warnings,
  });
  if (override?.skip || override?.review === 'rejected') return finish('SKIPPED');
  if (field.adapter?.manual) return finish('NEEDS_REVIEW', 'Complete this document or protected question directly on the form.', true);
  if (field.type === 'unsupported' || field.type === 'file' || field.type === 'multiselect' && field.role === 'combobox' || original.semantic === 'UNSUPPORTED' ||
    semanticFields[semantic].format === 'file' || semantic === 'UNSUPPORTED') {
    result.operation = 'UNSUPPORTED';
    return finish('UNSUPPORTED_FIELD', field.type === 'file' ? 'Attach this document on the website. Upload support is planned for Phase 9.' :
      field.type === 'multiselect' ? 'Choose values in this custom multi-select on the website.' :
      'This field cannot be included in the proposed fill operations.');
  }
  if (field.hasValue && settings.preservePopulated && !override?.overwrite) return finish('ALREADY_FILLED', 'The existing website value is preserved.');
  if (!field.interactable || field.disabled || field.readOnly || !field.visible) return finish('NOT_INTERACTABLE');
  const manual = override?.answer !== undefined;
  const protectedField = blockedFields.has(original.semantic) || blockedFields.has(semantic);
  if (protectedField && !manual) return finish('NEEDS_REVIEW', 'Only an explicitly supplied response can be considered for this question.', true);
  if (!manual && referenceContext.test([original.context, normalizeText(field.label), normalizeText(field.question),
    normalizeText(field.name)].join(' '))) return finish('UNKNOWN_FIELD', 'This question asks about someone other than the applicant.', true);
  if (classification.ambiguous && classification.strategy !== 'manual' && !manual) {
    return finish('AMBIGUOUS', 'Resolve the conflicting classification first.', true);
  }
  if (semantic !== 'UNKNOWN' && semantic !== 'CUSTOM_QUESTION' && !semanticFields[semantic].types.includes(field.type)) {
    return finish('INVALID_ANSWER', 'The selected classification is incompatible with this control.', true);
  }
  if (override?.clear) {
    if (!override.overwrite || !field.hasValue || field.required || usesOptions(field) || field.type === 'checkbox' || protectedField) {
      return finish('INVALID_ANSWER', 'Only an optional supported text, number, or date field can be cleared.', true);
    }
    result.raw = '';
    result.formatted = '';
    result.source = 'override';
    result.validation = 'valid';
    result.operation = operationFor(field, '');
    return override.review === 'approved' ? finish('READY', undefined, true) :
      finish('NEEDS_REVIEW', 'Confirm clearing the existing value.', true);
  }
  let value: AnswerValue | null = null;
  let savedReview = false;
  let mappingWarning: string | undefined;
  if (manual) {
    const proposed = override.answer?.trim() ?? '';
    if (!proposed) return finish('INVALID_ANSWER', 'Enter a proposed answer or reset the override.', true);
    if (field.type === 'multiselect') {
      value = proposed.split('\n').map((item) => item.trim()).filter(Boolean);
    } else if (semanticFields[semantic].format === 'boolean' || (field.type === 'checkbox' && !usesOptions(field))) {
      if (!/^(yes|no|true|false)$/i.test(proposed)) return finish('INVALID_ANSWER', 'Enter Yes or No for this control.', true);
      value = /^(yes|true)$/i.test(proposed);
    } else value = proposed;
    result.source = 'override';
  } else if (semanticFields[semantic].mapping) {
    const mapped = mapProfileField(profile, semantic, field, binding);
    value = mapped.value;
    result.source = value === null ? 'unresolved' : mapped.source;
    mappingWarning = mapped.warning;
  } else if (['CUSTOM_QUESTION', 'UNKNOWN', 'REFERRAL_SOURCE'].includes(semantic)) {
    const saved = matchSavedAnswer(field, profile, scan, settings.fuzzy);
    if (saved) {
      value = saved.answer.answer;
      savedReview = saved.review;
      result.source = 'saved-answer';
      result.warnings.push(saved.evidence);
    }
  }

  if (value === null) {
    if (recordKind(semantic) && !binding) return finish('MISSING_PROFILE_DATA', mappingWarning ?? 'Select the applicable profile record.', true);
    return semanticFields[semantic].mapping
      ? finish('MISSING_PROFILE_DATA', mappingWarning ?? 'The active profile has no explicit answer for this field.', classification.sensitive)
      : finish('UNKNOWN_FIELD', 'Supply an applicable answer or skip this field.', classification.review);
  }
  if (!manual && semantic === 'CITY' && field.adapter?.control === 'search-location' && profile) {
    const { city, stateOrProvince, country } = profile.personal;
    if (!city || !country) return finish('MISSING_PROFILE_DATA', 'Add a city and country to distinguish matching locations.', true);
    value = [city, stateOrProvince, country].filter(Boolean).join(', ');
  }
  if (field.adapter?.control === 'search-location' && (typeof value !== 'string' || value.split(',').filter((part) => part.trim()).length < 2)) {
    return finish('NEEDS_REVIEW', 'Enter the city and country, including the region when applicable.', true);
  }
  if (field.adapter?.control === 'telephone' && typeof value === 'string') {
    const code = callingCode(profile?.personal.countryCallingCode ?? '');
    if (!code) return finish('MISSING_PROFILE_DATA', 'Save the calling code for this phone number before autofill.', true);
    const prefix = /^\+|^00/.exec(value.trim())?.[0];
    if (prefix) {
      const digits = value.trim().slice(prefix.length).replace(/\D/g, '');
      if (!digits.startsWith(code) || digits.length <= code.length + 3) {
        return finish('NEEDS_REVIEW', 'The phone number and saved calling code disagree. Review the number on the form.', true);
      }
      value = digits.slice(code.length);
      mappingWarning = 'Confirm the national number shown with the separately selected calling code.';
    }
  }
  result.raw = value;
  if (mappingWarning) result.warnings.push(mappingWarning);
  if (field.hasValue) result.warnings.push('This proposal would replace an existing website value.');
  if (field.type === 'checkbox' && !usesOptions(field) && typeof value !== 'boolean') {
    return finish('INVALID_ANSWER', 'A standalone checkbox needs an explicit Yes or No.', true);
  }
  const formatted = formatAnswer(value, field, semantic, profile, manual);
  result.formatted = formatted.value;
  if (formatted.warning) {
    result.validation = 'invalid';
    return finish('INVALID_ANSWER', formatted.warning, true);
  }
  if (formatted.review) result.warnings.push(formatted.review);
  const supportedEligibility = field.adapter?.control === 'associated-combobox' && typeof value === 'boolean' &&
    classification.category === 'Employment eligibility';
  const discoverOptions = field.type === 'combobox' && field.optionsStatus === 'unresolved' && !protectedField &&
    (supportedEligibility || typeof value === 'string' && value.length <= 180 && !classification.sensitive);
  if (discoverOptions) result.warnings.push('Confirm this answer so ApplyPilot can look for a matching option in this dropdown.');
  if (usesOptions(field) && !discoverOptions) {
    if (!manual && classification.sensitive && /\bnot\b/.test(normalizeText(field.question ?? field.label)) &&
      field.options.some((option) => /^(yes|no) /.test(normalizeText(option.label)))) {
      result.formatted = null;
      return finish('NEEDS_REVIEW', 'Select the wording that matches the applicant’s situation explicitly.', true);
    }
    const match = adapterFor(field.adapter?.id).matchOptions?.(field, value) ??
      matchOptions(field.options, value, semantic, profile?.personal.country ?? '', field.type === 'multiselect' || field.type === 'checkbox');
    result.optionIds = match.ids;
    result.optionConfidence = match.confidence;
    if (match.reason) return finish('NO_MATCHING_OPTION', match.reason, true);
  }
  result.validation = 'valid';
  const reviewed = override?.review === 'approved';
  const mappingUncertainty = classification.confidence < settings.threshold && result.source !== 'saved-answer';
  const review = protectedField || classification.sensitive || classification.strategy === 'manual' || manual ||
    Boolean(mappingWarning || formatted.review || field.hasValue || savedReview || discoverOptions) ||
    (result.source !== 'saved-answer' && (classification.review || mappingUncertainty));
  if (review && !reviewed) return finish('NEEDS_REVIEW', 'Confirm this proposal before including it in the plan.', true);
  result.operation = operationFor(field, value);
  return finish('READY', undefined, review);
}

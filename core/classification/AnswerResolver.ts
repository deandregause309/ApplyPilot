import type { AnalysisSettings, AnswerOverride, AnswerValue, Classification, Operation, RecordBinding, Resolution } from '../../models/classification';
import type { ScannedField } from '../../models/field';
import type { ApplicantProfile } from '../../models/profile';
import type { ScanResult } from '../../models/scanner';
import { referenceContext } from './AliasRegistry';
import { formatAnswer, usesOptions } from './AnswerFormatter';
import { degreeRank, matchOptions } from './OptionMatcher';
import { mapProfileField, recordKind } from './ProfileFieldMapper';
import { rankedSavedAnswers, savedAnswerCandidates, type SavedMatchContext } from './SavedAnswerMatcher';
import { contextualScope } from './SavedAnswerContext';
import { defaultSavedAnswerPreferences } from '../../models/saved-answer';
import { blockedFields, semanticFields } from './SemanticFieldRegistry';
import { normalizeText } from './TextNormalizer';
import { callingCode } from '../ats/GreenhouseOptions';
import { adapterFor } from '../ats/AdapterRegistry';
import { isProfessionalUrl, professionalUrlForLabel, professionalUrlWarning } from './ProfessionalUrl';
import { isMultiline, normalizeMultiline } from './FreeText';
import { manualOnly, unresolvedCombobox } from '../execution/ElementResolver';
import { aiEligible } from './ApplicationQuestions';
import { activeDocument, MiB, type DocumentPreferences, type DocumentSnapshot } from '../../models/document';
import { attachmentCategory, attachmentCompatibility } from '../documents/Attachment';

function operationFor(field: ScannedField, value: AnswerValue): Operation {
  if (field.type === 'radio') return 'SELECT_RADIO';
  if (field.type === 'checkbox') return 'SET_CHECKBOX';
  if (field.type === 'combobox' || field.type === 'multiselect' && field.tagName !== 'select' &&
    field.dropdown?.kind !== 'listbox') return 'SELECT_CUSTOM_OPTION';
  if (field.type === 'multiselect' || (field.type === 'listbox' && Array.isArray(value))) return 'SELECT_MULTIPLE';
  if (usesOptions(field)) return 'SELECT_OPTION';
  if (field.type === 'number') return 'SET_NUMBER';
  if (field.type === 'date' || field.type === 'month' || field.type === 'time') return 'SET_DATE';
  if (field.type === 'textarea') return 'SET_TEXTAREA';
  if (field.type === 'editable' || field.role === 'textbox' && field.tagName !== 'input') return 'SET_CONTENTEDITABLE';
  return 'SET_TEXT';
}

export function resolveAnswer({ field, classification, original, profile, scan, settings, binding, override, documents, savedContext, dependent, automaticTextarea }: {
  field: ScannedField;
  classification: Classification;
  original: Classification;
  profile: ApplicantProfile | null;
  scan: ScanResult;
  settings: AnalysisSettings;
  binding: RecordBinding | null;
  override?: AnswerOverride;
  documents?: { snapshot: DocumentSnapshot; preferences: DocumentPreferences };
  savedContext?: SavedMatchContext;
  dependent?: boolean;
  automaticTextarea?: boolean;
}): Resolution {
  const { semantic } = classification;
  const result: Resolution = {
    fieldId: field.id, semantic, source: 'unresolved', raw: null, formatted: null, optionIds: [], optionConfidence: null,
    status: 'UNKNOWN_FIELD', operation: 'SKIP', validation: 'unavailable', review: false, warnings: [],
  };
  const multiline = isMultiline(field);
  const manual = override?.answer !== undefined;
  const finish = (status: Resolution['status'], warning?: string, review = false): Resolution => ({
    ...result, status, review, warnings: warning ? [...result.warnings, warning] : result.warnings,
  });
  if (override?.skip || override?.review === 'rejected') return finish('SKIPPED');
  if (field.type === 'file') {
    const category = attachmentCategory(field);
    if (!category || !field.file?.native || field.adapter?.manual || !field.interactable || scan.application.status !== 'detected') {
      return finish('UNSUPPORTED_FIELD', 'Attach this document on the website.');
    }
    if (field.hasValue === null || field.hasValue && (documents?.preferences.protectExisting !== false || !field.valueRevision || field.file.multiple)) {
      return finish('ALREADY_FILLED', 'The existing attachment is protected.');
    }
    if (!documents || !(category === 'RESUME' ? documents.preferences.attachResume : documents.preferences.attachCoverLetter)) {
      return finish('UNSUPPORTED_FIELD', 'Enable this attachment in Document settings or attach it on the website.');
    }
    const active = profile && activeDocument(documents.snapshot, profile.id, category);
    if (!active) return finish('MISSING_PROFILE_DATA', 'Select an active document for this applicant.');
    if (active.size > documents.preferences.maxMiB * MiB) return finish('INVALID_ANSWER', 'This document exceeds your current file-size limit.');
    const warning = attachmentCompatibility(field, active);
    if (warning) return finish('INVALID_ANSWER', warning);
    result.attachment = { documentId: active.id, checksum: active.checksum, category };
    result.source = category === 'RESUME' ? 'resume' : 'cover-letter';
    result.formatted = active.filename;
    result.validation = 'valid';
    result.operation = 'ATTACH_FILE';
    return finish('READY');
  }
  if (unresolvedCombobox(field)) return finish('NEEDS_REVIEW', 'Choose a value on the website.', true);
  if (field.dropdown && (manualOnly(field) || original.category === 'Employment eligibility' || classification.category === 'Employment eligibility')) {
    return finish('NEEDS_REVIEW', 'Answer this protected dropdown directly on the website.', true);
  }
  if (field.adapter?.manual || multiline && manualOnly(field)) return finish('NEEDS_REVIEW', 'Complete this document or protected question directly on the form.', true);
  if (field.type === 'unsupported' || original.semantic === 'UNSUPPORTED' ||
    semanticFields[semantic].format === 'file' || semantic === 'UNSUPPORTED') {
    result.operation = 'UNSUPPORTED';
    return finish('UNSUPPORTED_FIELD', field.type === 'multiselect' ? 'Choose values in this custom multi-select on the website.' :
      'This field cannot be included in the proposed fill operations.');
  }
  if (field.hasValue && (field.dropdown || multiline || settings.preservePopulated) && !override?.overwrite && !field.dropdown?.multiple) {
    if (field.invalid || field.adapter?.invalid) {
      result.validation = 'invalid';
      return finish('INVALID_ANSWER', 'Review the existing answer on the website or approve a replacement.', true);
    }
    return finish('ALREADY_FILLED', 'The existing website value is preserved.');
  }
  if ((!field.interactable || field.disabled) && !dependent || field.readOnly || !field.visible) return finish('NOT_INTERACTABLE');
  if ((override?.source === 'imported' || override?.source === 'ai-generated') && !aiEligible(field, { original, classification })) {
    return finish('NEEDS_REVIEW', 'Complete this protected question directly on the form.', true);
  }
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
    const proposed = multiline ? normalizeMultiline(override.answer ?? '') : override.answer?.trim() ?? '';
    result.source = override.source ?? 'override';
    result.proposal = override.proposal;
    if (!proposed.trim()) return finish('INVALID_ANSWER', 'Enter a proposed answer.', true);
    if (field.type === 'multiselect' || field.type === 'checkbox' && usesOptions(field)) {
      value = proposed.split('\n').map((item) => item.trim()).filter(Boolean);
    } else if ((!multiline && semanticFields[semantic].format === 'boolean') || (field.type === 'checkbox' && !usesOptions(field))) {
      if (!/^(yes|no|true|false)$/i.test(proposed)) return finish('INVALID_ANSWER', 'Enter Yes or No for this control.', true);
      value = /^(yes|true)$/i.test(proposed);
    } else value = proposed;
  } else if (semantic === 'EDUCATION_DEGREE' && /\bhighest\b/i.test(field.question ?? field.label ?? '')) {
    const completed = profile?.education.filter((item) => !item.currentlyStudying && Boolean(item.endDate) &&
      Date.parse(item.endDate) <= Date.now() && degreeRank(item.degreeType) >= 0) ?? [];
    const highest = Math.max(...completed.map(({ degreeType }) => degreeRank(degreeType)));
    const degrees = [...new Set(completed.filter(({ degreeType }) => degreeRank(degreeType) === highest).map(({ degreeType }) => degreeType))];
    if (degrees.length !== 1) return finish('MISSING_PROFILE_DATA', 'Choose an explicit highest completed qualification.', true);
    value = degrees[0]!;
    result.source = 'profile';
  } else if (semanticFields[semantic].mapping) {
    const mapped = mapProfileField(profile, semantic, field, binding);
    value = mapped.value;
    result.source = value === null ? 'unresolved' : mapped.source;
    mappingWarning = mapped.warning;
  }
  const savedPreferences = settings.savedAnswers ?? defaultSavedAnswerPreferences;
  if (!manual && value === null && profile && field.dropdown && field.hasValue === false &&
    !classification.sensitive && !original.sensitive && !override?.ignoreSavedAnswers) {
    const candidates = rankedSavedAnswers(field, profile, scan, savedContext ?? { preferences: savedPreferences })
      .filter(({ type }) => type === 'EXACT' ? savedPreferences.exact : type === 'NORMALIZED' && savedPreferences.normalized);
    const saved = candidates[0];
    if (saved && candidates[1]?.type !== saved.type) {
      value = field.dropdown.multiple ? saved.answer.split('\n').map((item) => item.trim()).filter(Boolean) : saved.answer.trim();
      result.source = 'saved-answer';
      result.savedAnswerId = saved.id;
      result.savedAnswerRevision = saved.revision;
      result.savedMatch = saved.type;
      result.warnings.push(saved.explanation);
      savedReview = true;
    } else if (saved) {
      return finish('NEEDS_REVIEW', 'More than one approved saved answer matches. Choose an option on the website.', true);
    }
  }
  if (!manual && value === null && profile && savedPreferences.enabled && !classification.sensitive && !original.sensitive &&
    !override?.ignoreSavedAnswers && multiline && (field.hasValue === false || override?.overwrite && field.hasValue === true)) {
    try {
      const suggestions = rankedSavedAnswers(field, profile, scan, savedContext ?? { preferences: savedPreferences });
      if (suggestions.length) result.savedSuggestions = suggestions;
      const selected = override?.savedAnswerId && suggestions.find(({ id, revision, selectable }) =>
        id === override.savedAnswerId && selectable && revision === override.savedAnswerRevision);
      const eligible = suggestions.filter(({ type, selectable }) => selectable && (type === 'EXACT' || type === 'NORMALIZED'));
      const canReuse = (match: typeof suggestions[number]) => {
        const record = profile.savedAnswers.find(({ id }) => id === match.id);
        return record?.library?.approved && match.differences.length === 0 && !contextualScope(record.question, record.answer) &&
          (match.type === 'EXACT' && savedPreferences.exact || match.type === 'NORMALIZED' && savedPreferences.normalized);
      };
      const reusable = eligible.filter(canReuse);
      const options = reusable.length ? reusable : eligible;
      const top = options[0];
      const candidate = selected || (!override?.savedAnswerId && top &&
        options.filter(({ type }) => type === top.type).length === 1 ? top : undefined);
      const saved = candidate && profile.savedAnswers.find(({ id }) => id === candidate.id);
      if (candidate && saved?.library) {
        const automatic = canReuse(candidate);
        value = candidate.answer;
        result.source = 'saved-answer';
        result.savedAnswerId = candidate.id;
        result.savedMatch = candidate.type;
        result.savedAnswerRevision = candidate.revision;
        result.warnings.push(candidate.explanation, ...candidate.differences);
        savedReview = !automatic;
      } else if (suggestions.length || override?.savedAnswerRevision) {
        return finish('NEEDS_REVIEW', 'Review a saved answer or write a new response.', true);
      }
    } catch {
      // A failed library lookup leaves profile and current-application answers available.
    }
  }
  if (!manual && value === null && field.hasValue !== null && savedPreferences.enabled && !override?.ignoreSavedAnswers && (multiline || ['CUSTOM_QUESTION', 'UNKNOWN', 'REFERRAL_SOURCE', 'ADDITIONAL_INFORMATION', 'COVER_LETTER_TEXT'].includes(semantic) ||
    semantic === 'PREVIOUS_EMPLOYMENT_WITH_COMPANY' || semantic === 'WILLING_TO_WORK_OVERTIME' || semantic === 'RELEVANT_EXPERIENCE' ||
    field.adapter?.id === 'lever' && semantic === 'CURRENT_COMPANY') && !classification.sensitive && !original.sensitive) {
    const binary = semantic === 'PREVIOUS_EMPLOYMENT_WITH_COMPANY' || semantic === 'WILLING_TO_WORK_OVERTIME';
    const exact = Boolean(field.dropdown) || multiline || binary || field.adapter?.id === 'lever' || ['ADDITIONAL_INFORMATION', 'COVER_LETTER_TEXT', 'RELEVANT_EXPERIENCE'].includes(semantic);
    const matches = savedAnswerCandidates(field, profile, scan, settings.fuzzy, exact, semantic === 'PREVIOUS_EMPLOYMENT_WITH_COMPANY');
    const top = matches[0];
    const tied = matches.filter(({ confidence }) => confidence === top?.confidence);
    if (multiline && tied.length > 1) result.savedAnswerChoices = tied.map(({ answer }) => ({ id: answer.id, answer: answer.answer }));
    const saved = override?.savedAnswerId && multiline ? tied.find(({ answer }) => answer.id === override.savedAnswerId) :
      tied.length === 1 ? top : undefined;
    if (!saved && result.savedAnswerChoices) return finish('NEEDS_REVIEW', 'More than one saved answer matches. Choose the applicable answer or write a new one.', true);
    if (saved) {
      value = binary ? (/^(yes|true)$/i.test(saved.answer.answer) ? true : /^(no|false)$/i.test(saved.answer.answer) ? false : null) :
        field.type === 'multiselect' || field.type === 'checkbox' && usesOptions(field)
        ? saved.answer.answer.split('\n').map((item) => item.trim()).filter(Boolean) : saved.answer.answer;
      if (value !== null) {
        savedReview = true;
        result.source = 'saved-answer';
        result.savedAnswerId = saved.answer.id;
        result.savedAnswerRevision = saved.answer.updatedAt;
        result.savedMatch = saved.answer.question === (field.question ?? field.label) ? 'EXACT' : 'NORMALIZED';
        result.warnings.push(saved.evidence);
      }
    }
  }

  if (value === null) {
    if (semantic === 'AGE_ELIGIBILITY') return finish('NEEDS_REVIEW', 'Supply and confirm the answer to this minimum age question.', true);
    if (recordKind(semantic) && !binding) return finish('MISSING_PROFILE_DATA', mappingWarning ?? 'Select the applicable profile record.', true);
    return semanticFields[semantic].mapping
      ? finish('MISSING_PROFILE_DATA', mappingWarning ?? 'The active profile has no explicit answer for this field.', classification.sensitive)
      : multiline ? finish('MISSING_PROFILE_DATA', undefined, true) :
        finish('UNKNOWN_FIELD', 'Supply an applicable answer or skip this field.', classification.review);
  }
  if (!manual && semantic === 'CITY' && field.adapter?.control === 'search-location' && profile) {
    const { city, stateOrProvince, country } = profile.personal;
    if (!city || !country) return finish('MISSING_PROFILE_DATA', 'Add a city and country to distinguish matching locations.', true);
    value = [city, stateOrProvince, country].filter(Boolean).join(', ');
  }
  if (!manual && (semantic === 'CITY' || semantic === 'CURRENT_LOCATION') && field.dropdown?.autocomplete && !field.adapter?.control) {
    const { city, stateOrProvince, country } = profile?.personal ?? {};
    if (!city || !country) return finish('MISSING_PROFILE_DATA', 'Add the city and country used to verify a location suggestion.', true);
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
  result.optionCountry = profile?.personal.country || undefined;
  if (mappingWarning) result.warnings.push(mappingWarning);
  if (field.hasValue) result.warnings.push(field.dropdown?.multiple && !override?.overwrite ?
    'Existing selections will be kept.' : 'This proposal would replace an existing website value.');
  if (field.type === 'checkbox' && !usesOptions(field) && typeof value !== 'boolean') {
    return finish('INVALID_ANSWER', 'A standalone checkbox needs an explicit Yes or No.', true);
  }
  // A manual classification edit cannot remove the validation for an explicitly recognized profile link.
  const linkSemantic = professionalUrlForLabel(field.label) ?? (isProfessionalUrl(original.semantic) ? original.semantic : semantic);
  if (isProfessionalUrl(linkSemantic)) {
    const warning = professionalUrlWarning(typeof value === 'string' ? value.trim() : '', linkSemantic, scan.application.url, result.source === 'profile');
    if (warning) {
      result.validation = 'invalid';
      return finish('INVALID_ANSWER', warning, true);
    }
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
  const possibleDiscovery = !protectedField && !classification.sensitive && (typeof value === 'string' && value.length <= 180 ||
    Array.isArray(value) && value.length <= 8 && value.every((item) => typeof item === 'string' && item.length <= 180) ||
    typeof value === 'number' && Number.isFinite(value));
  let discoverOptions = (field.type === 'combobox' || field.dropdown?.multiple && field.tagName !== 'select') &&
    field.optionsStatus === 'deferred' && (supportedEligibility || possibleDiscovery) ||
    Boolean(dependent && field.tagName === 'select' && (field.disabled || !field.options.length) && possibleDiscovery);
  if (override?.optionId) {
    const choice = field.options.find(({ id, disabled, placeholder }) => id === override.optionId && !disabled && !placeholder);
    if (!field.dropdown || field.dropdown.multiple || !choice?.label || choice.label !== value) {
      return finish('NO_MATCHING_OPTION', 'The selected website option changed. Review the available choices again.', true);
    }
    discoverOptions = false;
  }
  if (discoverOptions) result.warnings.push('Confirm this answer so ApplyPilot can look for a matching option in this dropdown.');
  if (usesOptions(field) && !discoverOptions) {
    if (!manual && classification.sensitive && /\bnot\b/.test(normalizeText(field.question ?? field.label)) &&
      field.options.some((option) => /^(yes|no) /.test(normalizeText(option.label)))) {
      result.formatted = null;
      return finish('NEEDS_REVIEW', 'Select the wording that matches the applicant’s situation explicitly.', true);
    }
    const match = override?.optionId ? { ids: [override.optionId], confidence: 1, type: 'label' as const, reason: null, unmatched: 0 } :
      adapterFor(field.adapter?.id).matchOptions?.(field, value) ??
      matchOptions(field.options, value, semantic, result.optionCountry ?? '', field.type === 'multiselect' || field.type === 'checkbox',
        field.dropdown?.multiple);
    result.optionIds = match.ids;
    result.optionConfidence = match.confidence;
    result.optionMatch = match.type;
    if (match.unmatched && match.ids.length) {
      result.partialOptions = true;
      result.warnings.push('Only some of the proposed choices are available. Confirm the matching choices before filling.');
    }
    if (match.reason) {
      if (dependent && field.tagName === 'select' && possibleDiscovery && match.type !== 'ambiguous') discoverOptions = true;
      else return finish(match.type === 'ambiguous' ? 'AMBIGUOUS' : 'NO_MATCHING_OPTION', match.reason, true);
    }
  }
  result.optionDiscovery = discoverOptions;
  result.validation = 'valid';
  if (automaticTextarea && result.source === 'ai-generated' && !protectedField &&
    aiEligible(field, { original, classification })) {
    result.operation = operationFor(field, value);
    return finish('READY');
  }
  const reviewed = override?.review === 'approved';
  const mappingUncertainty = classification.confidence < settings.threshold && result.source !== 'saved-answer';
  const review = protectedField || classification.sensitive || classification.strategy === 'manual' || manual ||
    Boolean(mappingWarning || formatted.review || field.hasValue || savedReview || discoverOptions || result.partialOptions) ||
    (result.source !== 'saved-answer' && (classification.review || mappingUncertainty));
  if (review && !reviewed) return finish('NEEDS_REVIEW', 'Confirm this proposal before including it in the plan.', true);
  result.operation = operationFor(field, value);
  return finish('READY', undefined, review);
}

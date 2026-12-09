import { emptyProfile, type SavedAnswer } from '../../models/profile';
import { answerCategories, answerScopes } from '../../models/saved-answer';
import { protectedQuestion, reviewSavedAnswer } from '../../core/classification/SavedAnswerContext';
import { parseProfile, ProfileValidationError } from './validation';

export function encodeSavedAnswers(profileId: string, answers: SavedAnswer[]) {
  return JSON.stringify({ schemaVersion: 1, profileId, categories: answerCategories, scopes: answerScopes,
    answers: answers.map((answer) => answer.library ? {
      ...answer, library: { ...answer.library, usageEvents: [] },
    } : answer) }, null, 2);
}

export function decodeSavedAnswers(json: string, profileId: string): SavedAnswer[] {
  const fail = (message: string): never => { throw new ProfileValidationError([message]); };
  let value: unknown;
  try {
    if (json.length > 5_000_000) return fail('The saved answer file is too large.');
    value = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch (cause) {
    if (cause instanceof ProfileValidationError) throw cause;
    return fail('Select a valid saved answer JSON file.');
  }
  if (!value || typeof value !== 'object' || !('schemaVersion' in value) || value.schemaVersion !== 1) {
    return fail('The saved answer schema version is unsupported.');
  }
  if (!('profileId' in value) || value.profileId !== profileId) return fail('This export belongs to a different applicant profile.');
  if (!('answers' in value) || !Array.isArray(value.answers) || value.answers.length > 2000) return fail('Expected a list of saved answers.');
  const timestamp = new Date().toISOString();
  const parsed = parseProfile({ ...emptyProfile(), name: 'Answer import', id: profileId, createdAt: timestamp,
    updatedAt: timestamp, savedAnswers: value.answers });
  return parsed.savedAnswers.map((answer) => {
    if (protectedQuestion(answer.question) || protectedQuestion(answer.answer)) return fail('This file contains a protected answer.');
    const record = reviewSavedAnswer(answer, parsed, '', 'IMPORTED', answer.library?.scope ??
      (answer.jobScope ? 'ROLE_SPECIFIC' : answer.companyScope ? 'COMPANY_SPECIFIC' : 'PROFILE_SPECIFIC'),
    false, '', undefined, answer.library?.applicationId);
    return { ...record, library: { ...record.library!, profileContext: '', resumeContext: '', enabled: false, usageCount: 0, usageEvents: [] } };
  });
}

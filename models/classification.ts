import type { SemanticField } from '../core/classification/SemanticFieldRegistry';
import type { FieldType } from './field';
import type { Platform } from './platform';
import type { AttachmentReference } from './document';
import { defaultSavedAnswerPreferences, type SavedAnswerPreferences, type SavedAnswerSuggestion, type SavedMatchType } from './saved-answer';

export type Strategy = 'approved' | 'autocomplete' | 'exact' | 'context' | 'keyword' | 'fuzzy' | 'unresolved' | 'manual';
export interface Candidate {
  semantic: SemanticField;
  score: number;
  strategy: Strategy;
  evidence: string[];
  contradictions: string[];
}
export interface Classification {
  fieldId: string;
  scanId: string;
  semantic: SemanticField;
  category: string;
  confidence: number;
  strategy: Strategy;
  candidates: Candidate[];
  evidence: string[];
  explanation: string;
  mapping: string | null;
  ambiguous: boolean;
  margin: number;
  sensitive: boolean;
  review: boolean;
  warnings: string[];
  origin: string | null;
  platform: Platform;
  label: string;
  context: string;
  fingerprint: string;
  fieldType: FieldType;
}

export interface ApprovedMapping {
  id: string;
  semantic: SemanticField;
  fieldType: FieldType;
  platform: Platform;
  origin: string;
  label: string;
  context: string;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
  confirmations: number;
  lastUsedAt: string | null;
}
export interface AnalysisSettings {
  threshold: number;
  automatic: boolean;
  fuzzy: boolean;
  reuseMappings: boolean;
  preservePopulated: boolean;
  savedAnswers?: SavedAnswerPreferences;
}
export const defaultAnalysisSettings: AnalysisSettings = {
  threshold: 0.9, automatic: false, fuzzy: true, reuseMappings: true, preservePopulated: true, savedAnswers: defaultSavedAnswerPreferences,
};

export type ResolutionStatus = 'READY' | 'NEEDS_REVIEW' | 'MISSING_PROFILE_DATA' | 'AMBIGUOUS' | 'INVALID_ANSWER' |
  'NO_MATCHING_OPTION' | 'UNKNOWN_FIELD' | 'UNSUPPORTED_FIELD' | 'ALREADY_FILLED' | 'NOT_INTERACTABLE' | 'SKIPPED';
export type AnswerSource = 'profile' | 'derived' | 'saved-answer' | 'override' | 'imported' | 'ai-generated' | 'resume' | 'cover-letter' | 'unresolved';
export type AnswerValue = string | number | boolean | string[];
export type Operation = import('./execution').FillKind | 'SKIP' | 'UNSUPPORTED';
export interface RecordBinding { kind: 'employment' | 'education'; recordId: string }
export interface AnswerOverride {
  semantic?: SemanticField;
  answer?: string;
  optionId?: string;
  review?: 'approved' | 'rejected';
  skip?: boolean;
  overwrite?: boolean;
  clear?: boolean;
  source?: 'override' | 'imported' | 'ai-generated';
  proposal?: ProposalIdentity;
  savedAnswerId?: string;
  savedAnswerRevision?: string;
  ignoreSavedAnswers?: boolean;
}
export interface ProposalIdentity {
  id: string;
  questionId: string;
  fieldId: string;
  profileId: string;
  profileRevision?: string;
  applicationId: string;
  createdAt: string;
  updatedAt: string;
  requestId?: string;
  questionRevision?: string;
  documentRevision?: string;
  jobRevision?: string;
  pipelineRevision?: number;
  provider?: { id: string; model?: string };
  missingInformation?: string[];
}
export interface Resolution {
  fieldId: string;
  semantic: SemanticField;
  source: AnswerSource;
  raw: AnswerValue | null;
  formatted: string | null;
  optionIds: string[];
  optionConfidence: number | null;
  optionMatch?: import('../core/classification/OptionMatcher').OptionMatchType;
  optionDiscovery?: boolean;
  optionCountry?: string;
  partialOptions?: true;
  status: ResolutionStatus;
  validation: 'valid' | 'invalid' | 'unavailable';
  review: boolean;
  warnings: string[];
  operation: Operation;
  proposal?: ProposalIdentity;
  savedAnswerId?: string;
  savedAnswerChoices?: { id: string; answer: string }[];
  savedSuggestions?: SavedAnswerSuggestion[];
  savedMatch?: SavedMatchType;
  savedAnswerRevision?: string;
  attachment?: AttachmentReference;
}
export interface PlanEntry extends Resolution {
  frameId: string;
  scanId: string;
  classification: Classification;
  original: Classification;
  recordKey: string | null;
  binding: RecordBinding | null;
  reviewStatus: 'pending' | 'approved' | 'rejected' | 'not-required';
  selected: boolean;
}
export interface AutofillPlan {
  schemaVersion: 1;
  id: string;
  scope: { tabId: number; documentId: string; scanId: string; profileId: string | null; profileUpdatedAt: string | null };
  entries: PlanEntry[];
  counts: { total: number; classified: number; ready: number; review: number; missing: number; unknown: number; unsupported: number; populated: number };
  classificationMs: number;
  resolutionMs: number;
}

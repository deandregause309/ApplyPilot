import { browser } from 'wxt/browser';
import { buildApplicantContext, resumeAnalysisSections } from '../../core/ai/ApplicantContext';
import type { CurrentApplication, GenerationRequest } from '../../core/ai/AnswerGeneration';
import { generalKnowledgeQuestion, incidentEvidence, isDocumentedExperience } from '../../core/ai/BackgroundDraftPolicy';
import { analyzeOllamaResume } from '../../core/ai/Ollama';
import { documentedResumeFacts, resumeAnalysisContextTokens, resumeAnalysisCounts, type ResumeAnalysis } from '../../core/ai/ResumeAnalysis';
import { indexResumeEvidence, selectResumeEvidence, type ResumePassage } from '../../core/documents/ResumeEvidence';
import { resumeRelevance } from '../../core/documents/ResumeContext';
import { fingerprint } from '../../core/classification/SavedAnswerContext';

const prefix = 'application.resume-analysis.v1.';
const keyFor = (tabId: number) => prefix + tabId;
let libraryEpoch = 0;
const tabEpochs = new Map<number, number>();

export async function clearResumeAnalysis(tabId?: number) {
  if (tabId === undefined) libraryEpoch++;
  else tabEpochs.set(tabId, (tabEpochs.get(tabId) ?? 0) + 1);
  const keys = tabId === undefined ? Object.keys(await browser.storage.session.get(null)).filter((key) => key.startsWith(prefix)) : [keyFor(tabId)];
  await browser.storage.session.remove(keys);
}

export async function searchApplicationEvidence(request: GenerationRequest, current: CurrentApplication, signal: AbortSignal) {
  const { documents, profile, tabId } = current;
  const document = documents?.documents.find(({ category }) => category === 'RESUME');
  const hasExperienceQuestions = request.questions.some((question) => !generalKnowledgeQuestion(question));
  const passages = document && documents && hasExperienceQuestions ? indexResumeEvidence(resumeAnalysisSections(profile, documents)) : [];
  const key = keyFor(tabId);
  const libraryRevision = libraryEpoch;
  const tabRevision = tabEpochs.get(tabId);
  const cacheKey = document && JSON.stringify([document.id, document.updatedAt, document.checksum, documents?.revision,
    request.preferences.model, request.preferences.endpoint, resumeAnalysisContextTokens, fingerprint(passages)]);
  const stored = passages.length ? (await browser.storage.session.get(key))[key] as { key: string; analysis: ResumeAnalysis } | undefined : undefined;
  const cached = Boolean(stored && stored.key === cacheKey);
  let analysis: ResumeAnalysis = { facts: [], chunks: 0, incomplete: false };
  if (cached && stored) analysis = stored.analysis;
  else if (passages.length) {
    try { analysis = await analyzeOllamaResume(request.preferences, passages, signal); }
    catch { signal.throwIfAborted(); analysis.incomplete = true; }
    if (!analysis.incomplete && libraryRevision === libraryEpoch && tabRevision === tabEpochs.get(tabId)) {
      signal.throwIfAborted();
      await browser.storage.session.set({ [key]: { key: cacheKey, analysis } }).catch(() => {});
    }
  }
  const facts = [...analysis.facts, ...documentedResumeFacts(passages)];
  const kinds = new Map<string, Set<string>>();
  for (const { sourceId, kind } of facts) {
    if (!kinds.has(sourceId)) kinds.set(sourceId, new Set());
    kinds.get(sourceId)!.add(kind.replaceAll('_', ' '));
  }
  const structured = passages.map((passage) => ({ ...passage, analysisTags: [...kinds.get(passage.id) ?? []] }));
  const verified = buildApplicantContext(profile, request.preferences, '');
  const supplements = [
    ...verified.workExperience?.map(({ company, jobTitle, startDate, endDate, description, responsibilities }) =>
      [[jobTitle, company, startDate, endDate].filter(Boolean).join(' | '), description, responsibilities].filter(Boolean).join('\n')) ?? [],
    verified.summary, ...verified.certifications ?? [],
  ].flatMap((text) => text?.trim() ? [{ document: 'Resume' as const, section: 'Other' as const, text }] : []);
  const secondary = indexResumeEvidence(supplements).map((passage) => ({ ...passage, id: passage.id.replace('R', 'P'), supplemental: true }));
  const job = [request.job.title, request.preferences.includeJobDescription ? request.job.description : null].filter(Boolean).join(' ');
  return {
    diagnostics: document ? { ...resumeAnalysisCounts(passages, facts), chunks: analysis.chunks, incomplete: analysis.incomplete, cached } : undefined,
    select(question: GenerationRequest['questions'][number], secondPass: boolean): ResumePassage[] | undefined {
      if (generalKnowledgeQuestion(question) || !structured.length) return undefined;
      const query = [question.originalQuestion, question.helperText, question.instructions].filter(Boolean).join(' ');
      const limit = Math.min(documents?.limit ?? 8000, secondPass ? 8200 : 4800);
      const relevantProfile = secondPass ? secondary.filter(({ text, concepts }) =>
        incidentEvidence(question.originalQuestion, text).confirmed > 0 || resumeRelevance(text, query) > 0 ||
        (concepts.includes('reliability') && incidentEvidence(question.originalQuestion, '').missing.length > 0)) : [];
      return selectResumeEvidence([...structured, ...relevantProfile], query, job, limit, secondPass, (passage) =>
        (isDocumentedExperience(question.originalQuestion, passage.text) ? 100 : 0) +
        incidentEvidence(question.originalQuestion, passage.text).confirmed * 12 - (passage.supplemental ? 4 : 0));
    },
  };
}

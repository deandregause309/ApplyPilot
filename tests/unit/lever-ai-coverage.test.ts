import { describe, expect, it } from 'vitest';
import { validateGeneratedAnswer, type GenerationRequest } from '../../core/ai/AnswerGeneration';
import { questionCategory } from '../../core/classification/FreeText';
import { defaultGenerationPreferences } from '../../models/ai';

const discovery = 'What is the most exciting or unexpected discovery you made using computational methods?';
const optimization = 'Describe a time when you developed or optimized a machine learning protocol for large scale data that led to a meaningful improvement in results or workflow.';

function validate(originalQuestion: string, answer: string, sources: string[]) {
  const question = { id: 'question', fieldId: 'field', applicationId: 'app', originalQuestion,
    category: questionCategory(originalQuestion), revision: 'v1', constraints: {}, required: false, section: null, hasValue: false };
  const evidence = sources.map((text, index) => ({ id: `R${index + 1}`, text,
    section: 'Work experience' as const, concepts: [] }));
  const request: GenerationRequest = {
    schemaVersion: 1, requestId: 'coverage', questions: [question],
    scope: { tabId: 1, applicationId: 'app', profileId: 'profile', profileRevision: 'v1' },
    applicant: { professionalTitle: '', company: '', yearsOfExperience: null, resumeEvidence: { question: evidence } },
    job: { title: 'Research Engineer', company: 'Example Lab', platform: 'lever', location: null, description: null,
      responsibilities: null, requiredQualifications: null, preferredQualifications: null, companyDescription: null, applicationUrl: null },
    preferences: defaultGenerationPreferences,
  };
  return validateGeneratedAnswer({ questionId: question.id, status: 'ready', answer, evidence: evidence.map(({ id }) => id) },
    request, question);
}

describe('research and workflow answer coverage', () => {
  it('accepts a documented finding expressed as an observed concentration', () => {
    const work = 'Compared classifier error rates across depths and identified a systematic concentration of errors in low-contrast slices.';
    const answer = 'I compared classifier error rates across depths and identified a systematic concentration of errors in low-contrast slices.';
    expect(validate(discovery, answer, [work])).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(validate(discovery, answer.replace('low-contrast', 'high-contrast'), [work]))
      .toMatchObject({ ok: false, error: { kind: 'unsupported-claim' } });
  });

  it('requires an observed result and a computational technique for a discovery', () => {
    const work = 'I compared classifier error rates across depths to identify a concentration of errors.';
    expect(validate(discovery, work, [work])).toMatchObject({
      ok: false, error: { rejection: 'INSUFFICIENT_QUESTION_COVERAGE' },
    });
    const finding = 'I observed a concentration of errors in low-contrast slices.';
    expect(validate(discovery, finding, [finding])).toMatchObject({ ok: true, value: { status: 'partial_evidence' } });
  });

  it('recognizes documented model evaluation as ML work and cutting runtime as an outcome', () => {
    const work = 'Developed and deployed a distributed model evaluation workflow using Python and Spark, cutting evaluation runtime by 90 minutes.';
    const answer = 'I developed and deployed a distributed model evaluation workflow using Python and Spark, cutting evaluation runtime by 90 minutes.';
    expect(validate(optimization, answer, [work])).toMatchObject({ ok: true, value: { status: 'ready' } });
    expect(validate(optimization, answer.replace('90', '95'), [work]))
      .toMatchObject({ ok: false, error: { rejection: 'UNSUPPORTED_MEASUREMENT' } });
  });

  it('keeps the optimization and reported result tied to the same experience', () => {
    const method = 'I developed a distributed model evaluation workflow using Python and Spark.';
    const outcome = 'Evaluation runtime fell from 6 hours to 90 minutes.';
    expect(validate(optimization, `${method} ${outcome}`, [method, outcome]))
      .toMatchObject({ ok: false, error: { rejection: 'CROSS_PROJECT_CLAIM' } });
  });
});

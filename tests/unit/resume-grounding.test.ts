import { describe, expect, it } from 'vitest';
import { indexResumeEvidence, selectResumeEvidence } from '../../core/documents/ResumeEvidence';
import { groundingWarning } from '../../core/ai/ClaimGrounding';
import { missingIncidentFacts } from '../../core/ai/BackgroundDraftPolicy';
import { parseResumeFacts, resumeAnalysisChunks, resumeAnalysisCounts, resumeAnalysisPrompt } from '../../core/ai/ResumeAnalysis';

const incidentQuestion = 'Tell us about an incident you led the review for. What was the root cause, and what systemic fix came out of it?';
const relatedExperience = 'I facilitated the operational debrief after service degradation. I isolated a retry loop. I capped retries and routed failed messages to a dead-letter queue.';

describe('resume evidence and claim grounding', () => {
  it('analyzes every passage and accepts only verbatim evidence from its original role or project', () => {
    const passages = indexResumeEvidence([
      { document: 'Resume', section: 'Work experience',
        text: 'Platform Engineer at Harborline Labs (2019–2025)\nLed an outage review.' },
      { document: 'Resume', section: 'Projects',
        text: Array.from({ length: 80 }, (_, index) => `Project ${index}. Reduced deployment time by 25%.`).join('\n\n') },
    ]);
    const chunks = resumeAnalysisChunks(passages);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(passages);
    expect(JSON.parse(resumeAnalysisPrompt(chunks.at(-1)!).messages[1]!.content).resumePassages.at(-1).text).toContain('Project 79.');
    const result = parseResumeFacts(JSON.stringify({ facts: [
      { sourceId: 'R1', kind: 'employer', quote: 'Harborline Labs' },
      { sourceId: 'R2', kind: 'project', quote: 'Project 0' },
      { sourceId: 'R2', kind: 'measurable_result', quote: 'Reduced deployment time by 25%.' },
      { sourceId: 'R1', kind: 'measurable_result', quote: 'Reduced deployment time by 25%.' },
      { sourceId: 'R2', kind: 'measurable_result', quote: 'Reduced deployment time by 50%.' },
    ] }), passages);
    expect(result).toHaveLength(3);
    expect(resumeAnalysisCounts(passages, result)).toEqual({ employment: 1, projects: 1, achievements: 1, measurements: 1 });
  });

  it('finds semantic incident evidence after long unrelated sections and retains its employment context', () => {
    const unrelated = Array.from({ length: 85 }, (_, index) => `Automated sandbox provisioning for team ${index}.`).join('\n\n');
    const index = indexResumeEvidence([
      { document: 'Resume', section: 'Projects', text: unrelated },
      { document: 'Resume', section: 'Work experience', text: `Engineer at Harborline Labs (2019–2025)\n${relatedExperience}` },
    ]);
    const selected = selectResumeEvidence(index, incidentQuestion, 'Senior Cloud Engineer', 600);
    expect(selected[0]).toMatchObject({ text: expect.stringContaining(relatedExperience), concepts: expect.arrayContaining(['reliability', 'leadership']),
      employment: { title: 'Engineer', employer: 'Harborline Labs', dates: '2019–2025' } });
    expect(missingIncidentFacts(incidentQuestion, selected.map(({ text }) => text))).toBeUndefined();
  });

  it('never combines different events to satisfy cause and remediation', () => {
    expect(missingIncidentFacts(incidentQuestion, [
      'Led the review for a service outage. We traced the outage to a slow consumer.',
      'I replaced retry logic during a platform project.',
    ])).toMatch(/systemic fix/);
    expect(missingIncidentFacts(incidentQuestion, ['I observed a service outage. I isolated a retry loop and capped retries.'])).toMatch(/your role/);
  });

  it('preserves exact before-and-after values and rejects borrowed or invented measurements', () => {
    const source = ['The portal reduced sandbox provisioning time from 40 minutes to 10 minutes. Batch job costs fell by 25%.'];
    expect(groundingWarning('I reduced sandbox provisioning time from 40 minutes to 10 minutes.', source, true)).toBeUndefined();
    for (const answer of ['Sandbox provisioning time fell by 75%.', 'The portal reduced sandbox provisioning time by 25%.',
      'The portal reduced sandbox provisioning time from 10 minutes to 40 minutes.', 'The portal reduced sandbox provisioning time from 40 hours to 10 hours.',
      'The portal reduced sandbox provisioning time from 40 minutes to 10 minutes and saved $500.']) {
      expect(groundingWarning(answer, source, true), answer).toMatch(/exact measurements/);
    }
  });

  it('rejects unsupported titles, deployment details, skills, and certifications even with a genuine quote', () => {
    const sources = ['I built a Terraform sandbox portal.', 'I led a queue review.'];
    expect(groundingWarning('I built a Terraform sandbox portal.', sources, true)).toBeUndefined();
    for (const answer of ['I built a Terraform sandbox portal on Kubernetes.', 'As a Principal Architect I built a Terraform sandbox portal.',
      'I earned a cloud certification.', 'I built a Terraform sandbox portal. I led a queue review.']) {
      expect(groundingWarning(answer, sources, true), answer).toBeTruthy();
    }
  });
});

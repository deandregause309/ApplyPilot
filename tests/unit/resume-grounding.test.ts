import { describe, expect, it } from 'vitest';
import { indexResumeEvidence, selectResumeEvidence } from '../../core/documents/ResumeEvidence';
import { groundingWarning, unsupportedClaims } from '../../core/ai/ClaimGrounding';
import { draftFromExperienceExcerpts, hasRelevantExperience, incidentEvidence, missingExperienceDetails, missingGuardrailDetails, missingIncidentFacts,
  relevantExperienceExcerpts } from '../../core/ai/BackgroundDraftPolicy';

const incidentQuestion = 'Tell us about an incident you led the review for. What was the root cause, and what systemic fix came out of it?';
const relatedExperience = 'I facilitated the operational debrief after service degradation. I isolated a retry loop. I capped retries and routed failed messages to a dead-letter queue.';

describe('resume evidence and claim grounding', () => {
  it('accepts first-person deployment paraphrases and keeps employers, metrics and tools scoped', () => {
    const work = ['Software Engineer at Example Studio (2019–2025)\n' +
      'Deployed a React and TypeScript dashboard to production for five years.\n' +
      'Built a Go scheduling service for production.'];
    expect(unsupportedClaims('During my time as a Software Engineer at Example Studio, I released a React and TypeScript dashboard into production for five years. I developed a Go scheduling service for production.', work, false)).toEqual([]);
    for (const claim of ['I shipped a React and TypeScript dashboard into production for six years.',
      'At Other Studio, I built a Go scheduling service for production.', 'I built a Go scheduling service using React.',
      'I led the deployment of a React and TypeScript dashboard.', 'I built a Go scheduling service for five years.']) {
      expect(groundingWarning(claim, work, false), claim).toBeTruthy();
    }
  });

  it('matches equivalent AI terminology and verb forms without borrowing tools or outcomes', () => {
    const sources = ['I built a retrieval-augmented generation service with PostgreSQL. ' +
      'I evaluated it on 8 internal support questions.', 'I built a billing service with Redis. It reduced latency by 20%.'];
    expect(unsupportedClaims('I developed a RAG service leveraging Postgres. I assessed it on eight internal support questions.', sources, false)).toEqual([]);
    for (const claim of ['I developed a RAG service with Redis.', 'I assessed it on eighty internal support questions.',
      'I led development of a RAG service with Postgres.', 'I developed a RAG service with Postgres. This service reduced latency by 20%.']) {
      expect(groundingWarning(claim, sources, false), claim).toBeTruthy();
    }
    expect(groundingWarning('I evaluated the dataset.', ['I provided an evaluation dataset.'], false)).toBeTruthy();
  });

  it('retrieves professional evidence for several question parts and uses job text only to rank it', () => {
    const question = 'What did you build for retrieval-augmented generation? How did you evaluate the support questions?';
    const evidence = indexResumeEvidence([{ document: 'Resume', section: 'Work experience',
      text: 'Engineer at Example Labs (2020–2025)\n• Built a RAG service with PostgreSQL.\n• Evaluated the support questions against a reference set.' }]);
    expect(selectResumeEvidence(evidence, question, 'Role requires Pinecone and AWS.', 500).map(({ text }) => text)).toEqual(
      expect.arrayContaining([expect.stringContaining('Built a RAG service'), expect.stringContaining('Evaluated the support questions')]));
    expect(relevantExperienceExcerpts(question, evidence, 'Role requires Pinecone and AWS.').map(({ text }) => text).join(' '))
      .toMatch(/PostgreSQL.*reference set|reference set.*PostgreSQL/s);
    expect(JSON.stringify(selectResumeEvidence(evidence, question, 'Role requires Pinecone and AWS.', 500))).not.toContain('Pinecone');
  });

  it('accepts a rephrased evaluation sample and rejects added methods and conclusions', () => {
    const sources = ['I evaluated the retrieval service on 8 internal support questions.'];
    const evaluation = 'I evaluated the retrieval service by testing it on 8 internal support questions.';
    expect(unsupportedClaims(evaluation, sources, false)).toEqual([]);
    const conclusion = 'This ensured the service could accurately retrieve relevant information for common queries.';
    expect(unsupportedClaims(`${evaluation} ${conclusion}`, sources, false)).toEqual([expect.objectContaining({ claim: conclusion })]);
    for (const claim of [evaluation.replace('8', '80'), evaluation.replace('testing it', 'running automated tests')]) {
      expect(groundingWarning(claim, sources, false), claim).toBeTruthy();
    }
  });

  it('allows supported paraphrasing across related sources', () => {
    const passages = ['Created reusable modules for Terraform deployment.', 'Configured least-privilege IAM for deployments.'];
    expect(groundingWarning('I built reusable Terraform deployment modules. I implemented least-privilege IAM for deployment.', passages, false)).toBeUndefined();
    expect(groundingWarning('I built reusable Terraform deployment modules with Kubernetes.', passages, false)).toMatch(/technologies absent/);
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

  it('accepts a paraphrase of review duties and identifies a fabricated diagnosis as a full claim', () => {
    const sources = ['I lead root-cause incident reviews and troubleshoot production issues with Datadog.'];
    const duty = 'I lead reviews of production incidents to determine their underlying causes.';
    expect(groundingWarning(duty, sources, false, true)).toBeUndefined();
    const invented = 'The root cause was a Kafka consumer deadlock.';
    expect(unsupportedClaims(`${duty} ${invented}`, sources, false, true)).toMatchObject([{ claim: invented }]);
  });

  it('distinguishes a repeated security question from a concrete implementation', () => {
    const prompt = 'How did you build security guardrails using least privilege, network segmentation, and secrets management?';
    expect(missingGuardrailDetails(prompt, 'I implemented least privilege, network segmentation, and secrets management.')).toMatch(/implementation detail/);
    expect(missingGuardrailDetails(prompt, 'I implemented least-privilege IAM and VPC network segmentation.')).toBeUndefined();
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

  it('grounds independently stated controls while rejecting fabricated tool associations and attestations', () => {
    const sources = [
      'Built least-privilege IAM, VPC network segmentation, secrets management and Okta identity guardrails.\n' +
      '• Applied audit-ready controls aligned with SOC 2 to integrations.',
    ];
    expect(unsupportedClaims('I configured IAM with minimum necessary permissions and partitioned networks with virtual private clouds. ' +
      'I applied audit-ready controls to integrations in line with SOC 2.', sources, false)).toEqual([]);
    expect(groundingWarning('I configured secrets management using Okta.', sources, false)).toBeTruthy();
    expect(groundingWarning('I configured secrets management with Okta.', sources, false)).toBeTruthy();
    expect(groundingWarning('I configured identity guardrails with Okta.', sources, false)).toBeUndefined();
    expect(groundingWarning('I certified the integrations as SOC 2 compliant.', sources, false)).toBeTruthy();
  });

  it('preserves separate statements and refuses to link a metric to unrelated work', () => {
    const sources = [
      'I built a Terraform delivery workflow and established automated testing.',
      'I migrated the billing API. The billing migration reduced average latency by 25%.',
    ];
    expect(groundingWarning('I created a Terraform delivery workflow. I implemented automated testing.', sources, false)).toBeUndefined();
    expect(groundingWarning('I created a Terraform delivery workflow. This reduced average latency by 25%.', sources, false)).toBeTruthy();
    const role = [sources.map((source) => '• ' + source).join('\n')];
    expect(groundingWarning('I created a Terraform delivery workflow. This reduced average latency by 25%.', role, false)).toBeTruthy();
    expect(groundingWarning('I created a Terraform delivery workflow, reducing average latency by 25%.', role, false)).toBeTruthy();
  });

  it('recognizes general incident-review duties without inventing a specific incident', () => {
    const resume = 'I lead root-cause incident reviews and troubleshoot production issues with Datadog.';
    const answer = 'I lead reviews of production incidents to determine their underlying causes.';
    expect(groundingWarning(answer, [resume], false, true)).toBeUndefined();
    expect(incidentEvidence(incidentQuestion, answer).specificEvent).toBe(false);
    expect(missingExperienceDetails(incidentQuestion, answer, [resume])).toEqual([
      'Identify the production incident whose review you led.',
      'State the verified root cause of the same incident.',
      'Describe the systemic fix made to prevent that incident from recurring.',
    ]);
  });

  it('preserves the direction of a documented cause and the employer-title association', () => {
    const sources = ['Harborline Systems | Platform Engineer\n• I facilitated the incident review after the queue stopped. ' +
      'The incident was caused by a retry loop.'];
    expect(groundingWarning('As a Platform Engineer at Harborline Systems, I facilitated the incident review.', sources, true, true)).toBeUndefined();
    expect(groundingWarning('The retry loop was caused by the incident.', sources, true, true)).toBeTruthy();
  });

  it('requires the original problem and concrete verification when self-service alone is documented', () => {
    const question = 'Describe a self-service tool you built to let another team operate independently. What was the problem, and how did you know it succeeded?';
    const answer = 'I built reusable Terraform modules that enabled application teams to manage their own environments and releases.';
    expect(missingExperienceDetails(question, answer, [answer])).toEqual([
      'Describe the original problem or dependency that the automation addressed.',
      'Describe how you verified that the team could use the automation independently.',
    ]);
  });

  it('retains the documented dependency, handoff, and incident outcomes when composing correction evidence', () => {
    const selfService = 'Describe a self-service tool you built for another team. What was the problem, and how did you know it succeeded?';
    const automation = 'At Harborline Systems, I built a Terraform self-service sandbox for the analytics team because it depended on platform staff for setup. ' +
      'The team verified the handoff by creating a sandbox without help.';
    const incident = 'At Harborline Systems, I facilitated the operational debrief after queue service degradation. ' +
      'I isolated an unbounded retry loop as the cause. I changed the queue policy to enforce a permanent retry limit and route failed messages to a dead-letter queue. ' +
      'A replay test verified that malformed events no longer blocked the queue.';
    for (const [question, source] of [[selfService, 'WORK EXPERIENCE\n' + automation], [incidentQuestion, incident]] as const) {
      const answer = draftFromExperienceExcerpts(question, [{ text: source }]);
      expect(missingExperienceDetails(question, answer, [source])).toEqual([]);
      expect(groundingWarning(answer, [source], false, question === incidentQuestion)).toBeUndefined();
    }
  });

  it('rejects converting proposed or separately attributed work into a personal implementation', () => {
    expect(groundingWarning('I built the portal.', ['I planned to build the portal.'], false)).toBeTruthy();
    expect(groundingWarning('I built the portal.', ['The vendor built the portal.'], false)).toBeTruthy();
    expect(groundingWarning('I implemented Kubernetes health checks.', ['I did not implement Kubernetes health checks.'], false)).toBeTruthy();
  });

  it('distinguishes a restatement from a grounded implementation for an open-ended experience question', () => {
    const question = 'Describe a self-service tool you built to let another team operate independently.';
    expect(hasRelevantExperience(question, 'I built a self-service tool that enabled another team to operate independently.')).toBe(false);
    expect(hasRelevantExperience(question, 'I built a self-service tool using Terraform to provision development sandboxes.')).toBe(true);
    expect(hasRelevantExperience('Describe a project you delivered.', 'I delivered a project successfully.')).toBe(false);
  });

  it('selects exact experience excerpts from one role even when another role has a tempting metric', () => {
    const question = 'Describe a self-service tool you built that helped teams operate independently.';
    const excerpts = relevantExperienceExcerpts(question, [
      { id: 'R1', section: 'Skills', text: 'Self-service, reusable modules, provisioning and deployment pipelines.' },
      { id: 'R2', section: 'Work experience', text: 'Platform Engineer | Harborline Systems\n' +
        '• Enabled analytics teams to provision sandboxes through self-service GitLab CI pipelines with automated tests.' },
      { id: 'R3', section: 'Work experience', text: 'DevOps Engineer | Riverpoint Services\n' +
        '• Reduced billing API latency by 25% after a deployment migration.' },
    ], 'Build resilient deployment pipelines.');
    expect(excerpts).toEqual([{ id: 'R2', text: expect.stringContaining('Enabled analytics teams to provision sandboxes') }]);
  });

  it('supplies a factual correction example from exact action clauses in the selected role', () => {
    const question = 'How did you implement security controls as platform guardrails?';
    const text = 'Harborline Systems | Platform Engineer\n' +
      '• Build least-privilege IAM and VPC network segmentation; review cloud costs.\n' +
      '• Establish Datadog monitoring and CloudWatch logging defaults.';
    const excerpts = relevantExperienceExcerpts(question, [{ id: 'R1', text }]);
    const draft = draftFromExperienceExcerpts(question, excerpts);
    expect(draft).toBe('At Harborline Systems, I build least-privilege IAM and VPC network segmentation. ' +
      'I establish Datadog monitoring and CloudWatch logging defaults.');
    expect(groundingWarning(draft, [text], false)).toBeUndefined();
  });
});

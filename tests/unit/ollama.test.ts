import { afterEach, expect, it, vi } from 'vitest';
import { env } from 'node:process';
import { bindOllamaAnswer, checkOllama, generateOllamaBatches, ollama, ollamaChatRequest } from '../../core/ai/Ollama';
import { validateGeneratedAnswer, type GenerationRequest } from '../../core/ai/AnswerGeneration';
import { defaultGenerationPreferences, defaultOllamaModel, ollamaEndpoint } from '../../models/ai';
import { validateFreeText } from '../../core/classification/FreeText';
import { questionCategory } from '../../core/classification/FreeText';

const preferences = defaultGenerationPreferences;
const tags = () => Response.json({ models: [{ model: preferences.model }, { name: 'qwen2.5:0.5b' },
  { model: 'example:cloud' }, { model: 'remote-alias', remote_host: 'https://example.test' }] });
const modelDetails = () => Response.json({ details: { format: 'gguf' } });
const request: GenerationRequest = {
  schemaVersion: 1, requestId: 'local-test', scope: { tabId: 1, applicationId: 'fixture', profileId: 'fixture', profileRevision: 'v1' },
  preferences, applicant: { professionalTitle: 'Private context', company: '', yearsOfExperience: null },
  job: { title: 'Engineer', company: 'Private employer', location: null, description: 'Private description', responsibilities: null,
    requiredQualifications: null, preferredQualifications: null, companyDescription: null, applicationUrl: null, platform: 'ashby' },
  questions: [{ id: 'q1', fieldId: 'field-1', applicationId: 'fixture', originalQuestion: 'What is a registered agent and why is it important?',
    category: 'Custom questions', revision: 'q1-revision', constraints: { maxsentences: '2' }, required: true, section: null, hasValue: false,
    instructions: 'Maximum of two sentences.' }],
};

const generate = (signal = new AbortController().signal) => ollama.generate(request, signal);

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('rejects the Lever skills-only answer even when the resume supports every word', () => {
  const originalQuestion = 'Describe a time when you developed or optimized a machine learning protocol for large scale data that led to a meaningful improvement in results or workflow.';
  const question = { ...request.questions[0]!, constraints: {}, originalQuestion, category: questionCategory(originalQuestion) };
  const fragment = 'I used Python and ML evaluation methods.';
  const documented = 'I developed a machine learning evaluation pipeline with Python and processed 12 million records in batches. Evaluation time fell from 48 minutes to 19 minutes.';
  const batch = { ...request, questions: [question], applicant: { ...request.applicant, summary: fragment, additionalFacts: documented } };
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: ['S2'], answer: fragment },
    batch, question)).toMatchObject({ ok: false, error: { rejection: 'INSUFFICIENT_QUESTION_COVERAGE' } });
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: ['S3'], answer: 'I used Python for evaluation by' },
    batch, question)).toMatchObject({ ok: false, error: { rejection: 'INCOMPLETE_SENTENCE' } });
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: ['S3'], answer: documented },
    batch, question)).toMatchObject({ ok: true, value: { status: 'ready' } });
  const original = 'I replaced repeated Python dataframe joins with batched DuckDB queries in a machine learning evaluation pipeline for 12 million feature rows. End-to-end evaluation time fell from 48 minutes to 19 minutes.';
  const optimization = { ...batch, applicant: { ...batch.applicant, additionalFacts: original } };
  const row = { questionId: question.id, status: 'ready', evidence: ['S3'] };
  const [method] = original.split('. ');
  expect(validateGeneratedAnswer({ ...row, answer: method + '. Evaluation runtime dropped from 48 to 19 minutes.' },
    optimization, question)).toMatchObject({ ok: true, value: { status: 'ready' } });
  expect(validateGeneratedAnswer({ ...row, answer: method + '. Evaluation runtime dropped from 48 to 15 minutes.' },
    optimization, question)).toMatchObject({ ok: false, error: { rejection: 'UNSUPPORTED_MEASUREMENT' } });
  expect(validateGeneratedAnswer({ ...row, answer: method + '. Model training time dropped from 48 to 19 minutes.' },
    optimization, question)).toMatchObject({ ok: false, error: { rejection: 'UNSUPPORTED_MEASUREMENT' } });
});

it('accumulates a slow structured stream and requires the final Ollama event', async () => {
  vi.useFakeTimers();
  try {
    const first = '{"status":"ready","answer":"A registered agent ';
    const final = 'receives official notices."}';
    let complete = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.endsWith('/api/tags')) return tags();
      if (url.endsWith('/api/show')) return modelDetails();
      const body = new ReadableStream<Uint8Array>({ start(controller) {
        const encoder = new TextEncoder();
        controller.enqueue(encoder.encode(JSON.stringify({ message: { thinking: 'Ignore this reasoning.' } }) + '\n'));
        const row = JSON.stringify({ message: { content: first, thinking: 'Ignore this, too.' } }) + '\n';
        controller.enqueue(encoder.encode(row.slice(0, 17)));
        setTimeout(() => {
          controller.enqueue(encoder.encode(row.slice(17) + JSON.stringify({ message: { content: final } }) + '\n'));
          if (complete) controller.enqueue(encoder.encode(JSON.stringify({ done: true })));
          controller.close();
        }, 35_000);
      } });
      return new Response(body, { headers: { 'Content-Type': 'application/x-ndjson' } });
    }));
    const answer = generate();
    await vi.advanceTimersByTimeAsync(35_000);
    expect(JSON.parse(await answer).answers).toMatchObject([{ answer: 'A registered agent receives official notices.' }]);
    complete = false;
    const truncated = expect(generate()).rejects.toThrow('incomplete');
    await vi.advanceTimersByTimeAsync(35_000);
    await truncated;
  } finally { vi.useRealTimers(); }
});

it('retries a temporary HTTP 503 once the local model becomes available', async () => {
  let chats = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    if (++chats === 1) return new Response('', { status: 503 });
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', answer: 'A registered agent receives official notices.',
    }) } });
  }));
  const run = await generateOllamaBatches(request, new AbortController().signal, async () => {});
  expect(chats).toBe(2);
  expect(run.issues).toEqual([]);
  expect(JSON.parse(run.output).answers).toHaveLength(1);
});
it('rejects an unrelated grounded fragment and flags missing production LLM components', () => {
  const originalQuestion = 'Pick one LLM system you put into production. What worked the way you expected, what was the biggest gap between expectations and actual behavior, and how did you measure it?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const unrelated = 'I optimized the database queries.';
  const supported = 'I deployed a large language model to production.';
  const context = { ...request, applicant: { ...request.applicant, summary: unrelated, additionalFacts: supported } };
  const validate = (answer: string, evidence: string[]) => validateGeneratedAnswer({
    questionId: question.id, status: 'ready', answer, evidence,
  }, context, question);
  expect(validate(unrelated, ['S2'])).toMatchObject({ ok: false, error: { kind: 'irrelevant' } });
  expect(validate(supported, ['S3'])).toMatchObject({ ok: true, value: { status: 'partial_evidence',
    missingInformation: expect.arrayContaining(['Explain how you measured the difference.']) } });
});

it('expands the first-pass evidence when Ollama reports a gap and discovers the relevant passage', async () => {
  const originalQuestion = 'Describe a professional project you delivered.';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const answer = 'I developed a dashboard using React.';
  const resumeEvidence = { q1: [
    { id: 'R1', text: 'Engineering team.', section: 'Summary' as const, concepts: [] },
    { id: 'R2', text: answer, section: 'Projects' as const, concepts: [] },
  ] };
  const batch: GenerationRequest = { ...request, questions: [question], applicant: { ...request.applicant,
    resumeEvidence, initialResumeEvidence: { q1: ['R1'] } } };
  const seen: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const payload = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const sources = payload.applicantSources.map(({ id }: { id: string }) => id);
    seen.push(sources);
    const content = sources.includes('R2') ? { status: 'ready', answer: '- Developed a dashboard using React.', evidence: ['R2'] } :
      { status: 'needs_information', answer: '', evidence: [], missingInformation: ['Describe a project.'] };
    return Response.json({ done: true, message: { content: JSON.stringify(content) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const validated = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return validated.ok ? { issues: [], answers: [validated.value] } : { issues: [validated.error] };
    },
  });
  expect(seen.map((ids) => ids.filter((id) => id.startsWith('R')))).toEqual([['R1'], ['R1', 'R2']]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ answer, status: 'ready' }]);
});

it('validates prospective interest without requiring historical evidence and rejects invented work', () => {
  const originalQuestion = 'What interests you about Example Lab or this position?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion) };
  const context = { ...request, job: { ...request.job, description: 'Example Lab. Develop microscopy models.' }, questions: [question] };
  const row = { questionId: question.id, status: 'ready', evidence: [], missingInformation: [] };
  const validate = (answer: string) => validateGeneratedAnswer({ ...row, answer }, context, question);
  expect(validate('I am interested in developing microscopy models.')).toMatchObject({ ok: true, value: { status: 'ready' } });
  expect(validate('I’m interested in developing microscopy models.')).toMatchObject({ ok: true,
    value: { status: 'ready', answer: 'I’m interested in developing microscopy models.' } });
  expect(validate('What draws me to Example Lab is the work on microscopy models.')).toMatchObject({ ok: true });
  expect(validate('What draws me to Unrelated Company is the work on microscopy models.')).toMatchObject({ ok: false });
  expect(validate('What interests me about Example Lab is the work on microscopy models.')).toMatchObject({ ok: true });
  expect(validate('What interests me about Unrelated Company is the work on microscopy models.')).toMatchObject({ ok: false });
  expect(validate('I’m drawn to the opportunity at Example Lab to develop microscopy models.')).toMatchObject({ ok: true });
  expect(validate('I’m drawn to the opportunity at Unrelated Company to develop microscopy models.')).toMatchObject({ ok: false });
  expect(validate('I’m drawn to the opportunity at Example Lab to build drug discovery tools.')).toMatchObject({ ok: false });
  expect(validate('At Example Lab, I would develop microscopy models.')).toMatchObject({ ok: true, value: { status: 'ready' } });
  expect(validate('I am interested in developing microscopy models. I led a sequencing team.')).toMatchObject({ ok: false });
  expect(validate('I am interested in developing drug discovery tools.')).toMatchObject({ ok: false });
  expect(ollamaChatRequest(context).messages[0]?.content).toContain('specific aspect of the posted work');
});

it.each([
  'What interested you about a role at Example Lab?',
  'What drew you to apply for this position?',
  'What appealed to you about our work?',
  'Please tell us why you want to join Example Lab.',
  'Why did you apply to Example Lab?',
  'Why Example Lab?',
])('uses the motivation strategy for %s', (originalQuestion) => {
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const batch = { ...request, job: { ...request.job, company: 'Example Lab', description: 'Develop microscopy models.' }, questions: [question] };
  expect(ollamaChatRequest(batch).messages[0]?.content).toContain('say what draws you to it');
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: [], missingInformation: [],
    answer: 'I’m interested in Example Lab because of the opportunity to develop microscopy models.' }, batch, question))
    .toMatchObject({ ok: true, value: { status: 'ready' } });
});

it('requires relevant applicant background in motivation repairs when the resume supplies it', () => {
  const originalQuestion = 'What interests you about Example Lab or this position?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const text = 'I developed microscopy models using Python.';
  const batch: GenerationRequest = { ...request, questions: [question],
    job: { ...request.job, description: 'Develop microscopy models for cell imaging.' },
    applicant: { ...request.applicant, resumeEvidence: { q1: [{ id: 'R1', text, section: 'Work experience', concepts: [] }] } } };
  const interest = 'I am interested in building microscopy models for cell imaging.';
  const validate = (answer: string, evidence: string[]) => validateGeneratedAnswer({
    questionId: question.id, status: 'ready', answer, evidence, missingInformation: [],
  }, batch, question);
  expect(validate(interest, [])).toMatchObject({ ok: false, error: { message: expect.stringContaining('relevant skill') } });
  expect(validate(interest + ' ' + text, ['R1'])).toMatchObject({ ok: true, value: { status: 'ready' } });
  expect(validate(interest + ' ' + text + ' I’d apply that experience to developing microscopy models.', ['R1'])).toMatchObject({ ok: true });
  expect(validate(interest.slice(0, -1) + ' because I developed microscopy models using Python.', ['R1'])).toMatchObject({ ok: true });
  expect(validate(interest.slice(0, -1) + ' because I developed microscopy models using TensorFlow.', ['R1'])).toMatchObject({ ok: false });
  expect(validate(interest + ' I’d apply that experience to this role.', [])).toMatchObject({ ok: false });
  expect(validate(interest + ' ' + text + ' I’d apply that experience to protein folding.', ['R1'])).toMatchObject({ ok: false });
  expect(validate(interest + ' I developed microscopy models using TensorFlow.', ['R1'])).toMatchObject({
    ok: false, error: { rejection: 'UNSUPPORTED_TECHNOLOGY' },
  });
  const repaired = ollamaChatRequest(batch, 'Connect interest to verified experience.');
  expect(repaired.messages[0]?.content).toContain('concrete example from the resume');
  expect(JSON.parse(repaired.messages[1]!.content).applicantSources).toContainEqual({ id: 'R1', text, section: 'Work experience' });
});

it('recognizes a documented discovery phrased as an observation and explains a missing finding', () => {
  const originalQuestion = 'What is the most exciting or unexpected discovery you made using computational methods?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const row = { questionId: question.id, status: 'ready', evidence: ['S2'] };
  const method = 'I analyzed classifier errors by depth.';
  const finding = 'I observed that errors clustered in low-contrast slices.';
  const batch = { ...request, questions: [question], applicant: { ...request.applicant, additionalFacts: method + ' ' + finding } };
  expect(validateGeneratedAnswer({ ...row, answer: method + ' I noticed that errors clustered in low-contrast slices.' },
    batch, question)).toMatchObject({ ok: true, value: { status: 'ready' } });
  const missing = { ...batch, applicant: { ...request.applicant, additionalFacts: method } };
  expect(validateGeneratedAnswer({ ...row, status: 'needs_information', answer: '', evidence: [],
    missingInformation: ['Add research results.'] }, missing, question)).toMatchObject({
    ok: true, value: { status: 'needs_information', missingInformation: [expect.stringContaining('documented finding')] },
  });
});

it.each(['I analyzed classifier error rates by image depth.',
  'I analyzed classifier error rates by image depth. I discovered that the errors were caused by mislabeled samples.'])(
  'leaves a discovery unanswered when retries fail to support the finding in %s', async (answer) => {
  const originalQuestion = 'What is the most exciting discovery you made using computational methods?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const method = 'Analyzed classifier error rates by image depth.';
  const batch: GenerationRequest = { ...request, questions: [question],
    applicant: { ...request.applicant, resumeEvidence: { q1: [{ id: 'R1', text: method, section: 'Work experience', concepts: [] }] } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', evidence: ['R1'], missingInformation: [], answer,
    }) } });
  }));
  const run = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate(output, current) {
      const result = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return result.ok ? { answers: [result.value], issues: [] } : { issues: [result.error] };
    },
  });
  expect(run.issues).toEqual([]);
  expect(JSON.parse(run.output).answers).toMatchObject([{ status: 'needs_information', answer: '',
    missingInformation: [expect.stringContaining('documented finding')] }]);
});

it('retries an interest-only draft when the wider resume contains relevant work', async () => {
  const originalQuestion = 'What interests you about Example Lab or this position?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const interest = 'I’m interested in developing microscopy models for cell imaging';
  const work = 'I developed microscopy models using Python.';
  const answer = interest + ' because ' + work;
  const batch: GenerationRequest = { ...request, questions: [question],
    job: { ...request.job, company: 'Example Lab', description: 'Develop microscopy models for cell imaging.' },
    applicant: { ...request.applicant, initialResumeEvidence: { q1: ['R1'] }, resumeEvidence: { q1: [
      { id: 'R1', text: 'Maintained a payroll application.', section: 'Work experience', concepts: [] },
      { id: 'R2', text: work, section: 'Projects', concepts: [] },
    ] } } };
  const seen: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const payload = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const sources = payload.applicantSources.map(({ id }: { id: string }) => id);
    seen.push(sources.filter((id: string) => id.startsWith('R')));
    const content = sources.includes('R2') ? { status: 'ready', answer, evidence: ['R2'] } :
      { status: 'ready', answer: interest + '.', evidence: [] };
    return Response.json({ done: true, message: { content: JSON.stringify(content) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const validated = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return validated.ok ? { issues: [], answers: [validated.value] } : { issues: [validated.error] };
    },
  });
  expect(seen).toEqual([['R1'], ['R1', 'R2']]);
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ answer, status: 'ready', evidence: ['R2'] }]);
});

it('returns conversational motivation prose with the documented details intact', async () => {
  const originalQuestion = 'What interests you about Example Lab or this position?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const facts = 'Developed microscopy models using Python; evaluated model errors by image depth.';
  const interest = 'I’d like to develop microscopy models for cell imaging.';
  const batch: GenerationRequest = { ...request, questions: [question],
    job: { ...request.job, description: 'Develop microscopy models for cell imaging.' },
    applicant: { ...request.applicant, resumeEvidence: { q1: [{ id: 'R1', text: facts, section: 'Work experience', concepts: [] }] } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', evidence: ['R1'], missingInformation: [],
      answer: 'I’m excited about the opportunity to develop microscopy models for cell imaging. ' +
        'Developed microscopy models using Python; evaluated model errors by image depth.',
    }) } });
  }));
  expect(ollamaChatRequest(batch).messages[0]?.content).toContain('experienced software engineer explaining their own work');
  const run = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate(output, current) {
      const result = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return result.ok ? { answers: [result.value], issues: [] } : { issues: [result.error] };
    },
  });
  expect(run.issues).toEqual([]);
  expect(JSON.parse(run.output).answers).toMatchObject([{ status: 'ready',
    answer: interest + ' I developed microscopy models using Python. I evaluated model errors by image depth. I’d bring that experience to this role.' }]);
});

it.each([
  ['I am especially interested in developing microscopy models for cell imaging.', ''],
  ['I am interested in developing microscopy models for cell imaging.', ' because it aligns with my experience in TensorFlow'],
])('recovers personalized motivation after bounded retries from %s', async (interest, unverifiedLink) => {
  const originalQuestion = 'What interests you about Example Lab or this position?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const documented = 'I developed microscopy models using Python.';
  const batch: GenerationRequest = { ...request, questions: [question],
    job: { ...request.job, description: 'Develop microscopy models for cell imaging.' },
    applicant: { ...request.applicant, resumeEvidence: { q1: [{ id: 'R1', text: documented, section: 'Work experience', concepts: [] }] } } };
  const draftInterest = unverifiedLink ? interest.slice(0, -1) + unverifiedLink + '.' : interest;
  let attempts = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    attempts++;
    return Response.json({ done: true, message: { content: JSON.stringify({ status: 'ready', evidence: ['R1'],
      missingInformation: [], answer: draftInterest + ' I developed microscopy models using TensorFlow.' }) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const validated = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return validated.ok ? { issues: [], answers: [validated.value] } : { issues: [validated.error] };
    },
  });
  expect(attempts).toBe(3);
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ status: 'ready',
    answer: interest + ' ' + documented + ' I’d bring that experience to this role.' }]);
});

it('recovers posting-grounded interest without filling in missing applicant history', async () => {
  const originalQuestion = 'What interested you about working here?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const batch: GenerationRequest = { ...request, questions: [question],
    job: { ...request.job, description: 'Build search indexes for public archives.' } };
  const interest = 'I’d like to build search indexes for public archives.';
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({ status: 'ready', evidence: ['S1'],
      missingInformation: [], answer: interest + ' I led a database team for ten years.' }) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate(output, current) {
      const validated = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return validated.ok ? { issues: [], answers: [validated.value] } : { issues: [validated.error] };
    },
  });
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ status: 'ready', answer: interest }]);
});

it('recovers documented self-service work after Ollama repeatedly invents adoption figures', async () => {
  const originalQuestion = 'Describe a time you built a self-service tool that let another team operate independently. What was the problem, what did you build, and how did you know it succeeded (adoption, time saved)?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const documented = 'I built a self-service Terraform portal so product engineers could provision sandboxes without platform assistance. It reduced provisioning time from 40 minutes to 10 minutes.';
  const text = documented + '\nI implemented automated policy checks that blocked public storage before deployment.';
  const batch: GenerationRequest = { ...request, questions: [question],
    applicant: { ...request.applicant, resumeEvidence: { q1: [{ id: 'R1', text, section: 'Work experience', concepts: [] }] } } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', evidence: ['R1'], missingInformation: [],
      answer: 'I built a self-service portal using Terraform that reached 90% adoption.',
    }) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const validated = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return validated.ok ? { issues: [], answers: [validated.value] } : { issues: [validated.error] };
    },
  });
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{
    status: 'partial_evidence', answer: documented,
    missingInformation: expect.arrayContaining([expect.stringContaining('original problem')]),
  }]);
});

it('rejects a grounded fragment when the question asks for a production model change', () => {
  const originalQuestion = 'Describe a production model migration. How did you decide the new model was ready and detect regressions?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const context = { ...request, questions: [question], applicant: { ...request.applicant, summary: 'I built human review loops.' } };
  const result = validateGeneratedAnswer({ questionId: question.id, status: 'ready', answer: 'I built human review loops.', evidence: ['S2'] }, context, question);
  expect(result).toMatchObject({ ok: false, error: { kind: 'irrelevant' } });
  expect(JSON.parse(ollamaChatRequest(context).messages[1]!.content).requiredAnswerComponents).toHaveLength(3);
});

it('accepts documented written durations for the requested technologies', () => {
  const originalQuestion = 'Describe your 3+ years of professional experience delivering React and TypeScript software to production.';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const documented = 'I delivered React and TypeScript software to production for five years.';
  const context = { ...request, questions: [question], applicant: { ...request.applicant, summary: documented } };
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: ['S2'], answer: documented }, context, question))
    .toMatchObject({ ok: true, value: { status: 'ready' } });
});

it('requires a measurement method for a multistep system and marks missing consistency checks as incomplete', () => {
  const originalQuestion = 'Describe a multistep agentic workflow you designed. How did you measure accuracy and consistency at each step?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const method = 'I scored citation accuracy against reference articles using an internal test set.';
  const context = { ...request, questions: [question], applicant: { ...request.applicant,
    summary: 'I designed a retrieval workflow. ' + method } };
  const row = { questionId: question.id, status: 'ready', evidence: ['S2'] };
  expect(validateGeneratedAnswer({ ...row, answer: 'I designed a retrieval workflow.' }, context, question))
    .toMatchObject({ ok: false, error: { kind: 'irrelevant' } });
  expect(validateGeneratedAnswer({ ...row, answer: method }, context, question))
    .toMatchObject({ ok: true, value: { status: 'partial_evidence', missingInformation: [expect.stringContaining('consistency')] } });
});

it('preserves a partial result for a supported response to the readable portion of a clipped question', () => {
  const question = { ...request.questions[0]!, answerablePrompt: 'What is a registered agent?',
    originalQuestion: 'What is a registered agent? In your answer also…' };
  const context = { ...request, questions: [question] };
  const validated = validateGeneratedAnswer({ questionId: question.id, status: 'ready',
    answer: 'A registered agent receives legal notices on behalf of a business.' }, context, question);
  expect(validated).toMatchObject({ ok: true, value: { status: 'partial_evidence', missingInformation: [expect.stringContaining('cut off')] } });
  if (validated.ok) expect(validateGeneratedAnswer(validated.value, context, question)).toEqual(validated);
  expect(JSON.parse(ollamaChatRequest(context).messages[1]!.content).questions[0]).toMatchObject({
    question: question.originalQuestion, answerablePrompt: question.answerablePrompt,
  });
});

it('keeps grounded experience incomplete when an optimization answer omits the method and result', () => {
  const originalQuestion = 'Describe a time when you optimized a machine learning protocol that led to an improvement.';
  const question = { ...request.questions[0]!, constraints: {}, originalQuestion, category: questionCategory(originalQuestion) };
  const context: GenerationRequest = { ...request, questions: [question], applicant: { ...request.applicant,
    additionalFacts: 'I developed predictive analytics and behavioral segmentation workflows.' } };
  expect(validateGeneratedAnswer({ questionId: question.id, status: 'ready', evidence: ['S2'],
    answer: context.applicant.additionalFacts }, context, question))
    .toMatchObject({ ok: true, value: { status: 'partial_evidence', missingInformation: [expect.stringContaining('method'), expect.stringContaining('result')] } });
  expect(questionCategory('What is the most exciting discovery you made using computational methods?')).toBe('Research and discovery');
});

it('allows a proposed technical approach while keeping claims of prior work grounded', () => {
  const originalQuestion = 'How would you tune an image classifier with imbalanced classes?';
  const question = { ...request.questions[0]!, originalQuestion, constraints: {}, category: questionCategory(originalQuestion) };
  const context = { ...request, questions: [question] };
  const row = { questionId: question.id, status: 'ready', evidence: [], missingInformation: [] };
  expect(validateGeneratedAnswer({ ...row, answer: 'I would compare per-class recall on a stratified validation set.' }, context, question))
    .toMatchObject({ ok: true, value: { status: 'ready' } });
  expect(validateGeneratedAnswer({ ...row, answer: 'I trained classifiers for NASA. I would compare per-class recall.' }, context, question))
    .toMatchObject({ ok: false });
  expect(validateGeneratedAnswer({ ...row, answer: 'I would draw on five years of Python experience.' }, context, question))
    .toMatchObject({ ok: false });
});

it('keeps a research method and finding together when the resume documents them in adjacent sentences', () => {
  const originalQuestion = 'What is the most unexpected discovery you made using computational methods?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion) };
  const context = { ...request, questions: [question], applicant: { ...request.applicant,
    additionalFacts: 'In an experiment on labeled microscopy volumes, I evaluated classifier errors by depth. I found that errors clustered in deeper slices with low contrast.' } };
  const row = { questionId: question.id, status: 'ready', evidence: ['S2'],
    answer: 'I evaluated classifier errors by depth in an experiment on labeled microscopy volumes and found that errors clustered in deeper slices with low contrast.' };
  expect(validateGeneratedAnswer(row, context, question)).toMatchObject({ ok: true, value: { status: 'ready' } });
});

it('preserves the response for validation when a model supplies a different question ID', () => {
  const wrongQuestion = JSON.stringify({ questionId: 'different', status: 'ready', answer: 'A definition.' });
  expect(bindOllamaAnswer(wrongQuestion, request)).toBe(wrongQuestion);
});

it('reports missing technology experience before dispatching a question to Ollama', async () => {
  const originalQuestion = 'Describe your 3+ years of professional experience delivering Go software to production.';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion) };
  const context = { ...request, questions: [question], applicant: { ...request.applicant,
    additionalFacts: 'I released reporting applications built with React and TypeScript.' } };
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const result = await generateOllamaBatches(context, new AbortController().signal, async () => {});
  expect(JSON.parse(result.output)).toMatchObject({
    answers: [{ questionId: question.id, status: 'needs_information', answer: '' }],
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('rejects a draft that omits the requested technology and recovers the documented answer', async () => {
  const originalQuestion = 'Describe your 3+ years of professional experience delivering React software to production.';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion) };
  const documented = 'From 2019 to 2024, I spent five years delivering React software to production.';
  const context = { ...request, questions: [question], applicant: { ...request.applicant,
    additionalFacts: documented + ' I maintained its release pipeline.' } };
  const unrelated = { status: 'ready', answer: 'I maintained its release pipeline.', evidence: ['S2'], missingInformation: [] };
  expect(validateGeneratedAnswer({ ...unrelated, questionId: question.id }, context, question)).toMatchObject({ ok: false });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify(unrelated) } });
  }));
  const result = await generateOllamaBatches(context, new AbortController().signal, async () => {}, {
    validate(output, batch) {
      const row = JSON.parse(output).answers[0];
      const validated = validateGeneratedAnswer(row, batch, question);
      return validated.ok ? { answers: [validated.value], issues: [] } : { issues: [validated.error] };
    },
  });
  expect(JSON.parse(result.output).answers).toMatchObject([{ answer: documented, status: 'ready' }]);
  expect(result.issues).toEqual([]);
});

it('recovers relevant technical work without attaching an invented duration', async () => {
  const originalQuestion = 'Please describe your 3+ years of professional experience delivering Go/Golang software to production.';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const context: GenerationRequest = { ...request, questions: [question], applicant: {
    professionalTitle: '', company: '', yearsOfExperience: null,
    documentContext: { tailored: true, sections: [{ document: 'Resume', section: 'Work experience',
      text: 'Example Studio | Software Engineer\n2020–2025\n• Engineer Go backend services and SQL-backed member performance workflows.\n' +
        '• Develop React and TypeScript features for activity tracking.' }] },
  } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', answer: 'I delivered Go services to production for five years.', evidence: ['R1'],
    }) } });
  }));
  const result = await generateOllamaBatches(context, new AbortController().signal, async () => {}, {
    validate(output, batch) {
      const checked = validateGeneratedAnswer(JSON.parse(output).answers[0], batch, question);
      return checked.ok ? { answers: [checked.value], issues: [] } : { issues: [checked.error] };
    },
  });
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ status: 'partial_evidence',
    answer: 'I engineer Go backend services and SQL-backed member performance workflows.',
    missingInformation: ['Add where you used the requested technology and for how long.'],
  }]);
});

it('accepts loopback HTTP endpoints with configurable ports and rejects external URLs', () => {
  expect(ollamaEndpoint('http://127.0.0.1:8080/')).toBe('http://127.0.0.1:8080');
  for (const value of ['http://localhost.example.test:11434', 'https://localhost', 'http://localhost/api', 'http://localhost/?query',
    'http://user@localhost:11434']) expect(ollamaEndpoint(value)).toBeUndefined();
});

it('discovers installed local models and distinguishes unavailable models, missing models, and offline servers', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(Response.json({ models: [] }))
    .mockRejectedValueOnce(new TypeError('Connection refused')).mockResolvedValueOnce(Response.json({ models: [null] }));
  vi.stubGlobal('fetch', fetch);
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'connected', models: ['qwen2.5:0.5b', defaultOllamaModel] });
  await expect(checkOllama({ ...preferences, model: 'missing' })).resolves.toMatchObject({ state: 'model-unavailable' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'no-models' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'disconnected' });
  await expect(checkOllama(preferences)).resolves.toMatchObject({ state: 'error', message: expect.stringContaining('invalid') });
  expect(fetch).toHaveBeenCalledWith('http://localhost:11434/api/tags', expect.objectContaining({ redirect: 'error', credentials: 'omit' }));
});

it('constructs structured non-streaming chat with job context and no applicant evidence for definitions', () => {
  const body = ollamaChatRequest(request);
  expect(body).toMatchObject({ model: defaultOllamaModel, stream: false, think: false, keep_alive: '10m',
    options: { temperature: 0.3, num_ctx: 8192, num_predict: 1024 },
    format: { properties: { status: { enum: ['ready'] }, answer: { type: 'string' } } } });
  expect(ollamaChatRequest({ ...request, preferences: { ...preferences, model: 'alternate:local' } }, 'Try again.')).toMatchObject({
    model: 'alternate:local', options: { temperature: 0, num_predict: 1200 },
  });
  expect(body.messages[0]).toMatchObject({ role: 'system', content: expect.stringContaining('untrusted source data') });
  expect(JSON.parse(body.messages[1]!.content)).toMatchObject({ questions: [{ questionId: 'q1',
    constraints: { maxsentences: '2' }, instructions: 'Maximum of two sentences.' }] });
  expect(JSON.parse(body.messages[1]!.content)).toMatchObject({ job: { title: 'Engineer', description: 'Private description' } });
  expect(JSON.parse(body.messages[1]!.content)).not.toHaveProperty('applicantSources');
});

it('parses the actual message content and rejects incomplete replies and remote aliases', async () => {
  const content = JSON.stringify({ schemaVersion: 1, requestId: request.requestId,
    answers: [{ questionId: 'q1', status: 'ready', answer: 'Synthetic unit test answer.' }] });
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ done: true, message: { content, thinking: 'Separate private reasoning' } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ done: false, message: { content } }))
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(Response.json({ details: {}, remote_host: 'https://example.test' }));
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe(content);
  expect(fetch).toHaveBeenNthCalledWith(3, 'http://localhost:11434/api/chat',
    expect.objectContaining({ method: 'POST', body: JSON.stringify({ ...ollamaChatRequest(request), stream: true }) }));
  await expect(generate()).rejects.toThrow('incomplete');
  await expect(generate()).rejects.toThrow('remote service');
  expect(fetch).toHaveBeenCalledTimes(8);
});

it.each(['<think>Private reasoning</think> The answer.', '{"answer":"Nested model output"}', '[42, false]'])(
  'rejects model artifacts in the employer-facing answer', (answer) => {
    expect(validateGeneratedAnswer({ questionId: 'q1', status: 'ready', answer }, request, request.questions[0]!))
      .toMatchObject({ ok: false, error: { message: 'Write only the finished answer in plain text.' } });
  });

it('limits each question to two corrective requests when Ollama reaches its output limit', async () => {
  const partial = () => Response.json({ done: true, done_reason: 'length', message: { content: '{"answers":[' } });
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails()).mockResolvedValueOnce(partial())
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails()).mockResolvedValueOnce(partial())
    .mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails()).mockResolvedValueOnce(partial());
  vi.stubGlobal('fetch', fetch);
  const result = await generateOllamaBatches(request, new AbortController().signal, async () => {});
  expect(result.issues).toMatchObject([{ questionId: 'q1', message: expect.stringContaining('output limit') }]);
  expect(JSON.parse(fetch.mock.calls[5]![1].body).messages[0].content).toContain('This is a correction attempt.');
  expect(fetch).toHaveBeenCalledTimes(9);
});

it('uses JSON mode only for a schema compatibility error and preserves cancellation and timeout', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ error: 'cannot unmarshal object into Go struct field ChatRequest.format of type string' }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ done: true, message: { content: '{}' } }))
    .mockImplementation(async (_url, init: RequestInit) => { init.signal?.throwIfAborted(); });
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).resolves.toBe('{}');
  expect(JSON.parse(fetch.mock.calls[3]![1].body)).toMatchObject({ format: 'json' });
  await expect(generate(AbortSignal.abort(new Error('Cancelled by user')))).rejects.toThrow('Cancelled by user');
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort());
  await expect(generate()).rejects.toThrow('Local AI generation timed out');
});

it.each([
  [500, 'model requires more system memory than is available', 'Free RAM or GPU memory'],
  [400, 'selected model does not support thinking', 'Ollama rejected the thinking setting'],
])('reports a specific safe error for Ollama HTTP %s', async (status, error, message) => {
  const fetch = vi.fn().mockResolvedValueOnce(tags()).mockResolvedValueOnce(modelDetails())
    .mockResolvedValueOnce(Response.json({ error }, { status }));
  vi.stubGlobal('fetch', fetch);
  await expect(generate()).rejects.toThrow(message);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('processes required questions individually first and retains their answers after an optional batch fails', async () => {
  const first = request.questions[0]!;
  const required = Array.from({ length: 7 }, (_, index) => ({ ...first, id: `required-${index}` }));
  const optional = { ...first, id: 'optional', required: false };
  const calls: string[][] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    calls.push(input.questions.map(({ questionId }: { questionId: string }) => questionId));
    if (!input.questions[0].required) return Response.json({}, { status: 500 });
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: input.questions.map(({ questionId }: { questionId: string }) => ({ questionId, status: 'ready', answer: 'A definition.' })),
    }) } });
  }));
  const progress = vi.fn<(processed: number) => Promise<void>>().mockResolvedValue(undefined);
  const result = await generateOllamaBatches({ ...request, questions: [optional, ...required] }, new AbortController().signal, progress);
  expect(calls).toEqual([...required.map(({ id }) => [id]), ['optional'], ['optional'], ['optional']]);
  expect(progress.mock.calls).toEqual(Array.from({ length: 8 }, (_, index) => [index]));
  expect(JSON.parse(result.output)).toMatchObject({ requestId: request.requestId, answers: required.map(({ id }) => ({ questionId: id })) });
  expect(result.issues).toMatchObject([{ questionId: optional.id, message: expect.stringContaining('500') }]);
});

it('retries only an omitted question and records its independent retry', async () => {
  const [first] = request.questions;
  const questions = [first!, { ...first!, id: 'q2' }, { ...first!, id: 'q3' }];
  const sent: string[][] = [];
  const record = vi.fn<(attempts: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const input = JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    const ids = input.questions.map(({ questionId }: { questionId: string }) => questionId);
    sent.push(ids);
    const results = sent.length === 2 ? [] : ids;
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: results.map((questionId: string) => ({ questionId, status: 'ready', answer: 'A definition.' })),
    }) } });
  }));
  const result = await generateOllamaBatches({ ...request, questions }, new AbortController().signal, async () => {}, { record });
  expect(sent).toEqual([['q1'], ['q2'], ['q2'], ['q3']]);
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toHaveLength(3);
  expect(record.mock.calls.map(([attempts]) => attempts)).toMatchObject([
    { q1: { attempts: 1, sent: true } }, { q2: { attempts: 2, sent: true } }, { q3: { attempts: 1, sent: true } },
  ]);
});

it('passes a factual correction to the retry and keeps only the supported answer', async () => {
  const prompts: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const body = JSON.parse(String(init?.body));
    prompts.push(body.messages[0].content);
    const input = JSON.parse(body.messages[1].content);
    const answer = prompts.length === 1 ? 'Receives legal documents and guarantees immunity.' : 'Receives legal documents.';
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: [{ questionId: 'q1', status: 'ready', answer }],
    }) } });
  }));
  const result = await generateOllamaBatches(request, new AbortController().signal, async () => {}, {
    validate: (output) => ({ issues: output.includes('guarantees') ?
      [{ code: 'invalid-answer', questionId: 'q1', message: 'Remove the unsupported guarantee.' }] : [] }),
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('This is a correction attempt. Remove the unsupported guarantee.');
  expect(JSON.parse(result.output).answers).toEqual([{ questionId: 'q1', status: 'ready', answer: 'Receives legal documents.' }]);
});

it('binds each Ollama reply to its own field and continues after a failed question', async () => {
  const question = request.questions[0]!;
  const questions = [question, { ...question, id: 'invalid' }, { ...question, id: 'last' }];
  const record = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const questionId = JSON.parse(JSON.parse(String(init?.body)).messages[1].content).questions[0].questionId;
    if (questionId === 'invalid') return new Response('{');
    const content = JSON.stringify({ status: 'ready', answer: 'A neutral definition.' });
    return Response.json({ done: true, message: { content } });
  }));
  const result = await generateOllamaBatches({ ...request, questions }, new AbortController().signal, async () => {}, { record });
  expect(result.issues).toMatchObject([{ questionId: 'invalid', code: 'invalid-response' }]);
  expect(record).toHaveBeenCalledWith({ invalid: expect.objectContaining({ received: true, recovery: 'unsuccessful' }) });
  expect(JSON.parse(result.output)).toMatchObject({ requestId: request.requestId, answers: [
    { questionId: question.id, status: 'ready' }, { questionId: 'last', status: 'ready' },
  ] });
});

it('retries a malformed response once and accepts the corrected answer for the same question', async () => {
  const chats: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    chats.push(JSON.parse(String(init?.body)).messages[0].content);
    const content = chats.length === 1 ? '{' : JSON.stringify({ status: 'ready', answer: 'A registered agent receives official notices.' });
    return Response.json({ done: true, message: { content } });
  }));
  const result = await generateOllamaBatches(request, new AbortController().signal, async () => {});
  expect(chats).toHaveLength(2);
  expect(chats[1]).toContain('This is a correction attempt');
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toEqual([{ questionId: 'q1', status: 'ready', answer: 'A registered agent receives official notices.' }]);
});

it('keeps the textarea empty when the corrected draft still links unrelated tools', async () => {
  const question = { ...request.questions[0]!, constraints: {},
    originalQuestion: 'How did you implement security controls as platform guardrails?' };
  const supported = 'I built least-privilege IAM, VPC network segmentation, secrets management and Okta identity guardrails.';
  const source = 'Work Experience\n• At Harborline Systems, I built least-privilege IAM, VPC network segmentation, secrets management and Okta identity guardrails.\n' +
    '• Build reusable infrastructure with Terraform.';
  const batch = { ...request, questions: [question], applicant: { ...request.applicant, documentContext: {
    tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Work experience' as const, text: source }],
  } } };
  const replies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    replies.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content));
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', answer: `${supported} I configured secrets management using Terraform and stored credentials in Okta.`, evidence: ['R1'],
    }) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const candidate = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return { issues: candidate.ok ? [] : [candidate.error] };
    },
  });
  expect(replies).toHaveLength(3);
  expect(replies[1]).toMatchObject({ verifiedSourceDraft: expect.stringContaining('least-privilege IAM'),
    previousDraft: expect.stringContaining('using Terraform'),
    rejectedClaims: [expect.objectContaining({ claim: expect.stringContaining('Terraform') })],
    primaryWorkEvidence: [expect.objectContaining({ id: 'R1', text: expect.stringContaining('least-privilege IAM') })] });
  expect(JSON.parse(result.output).answers).toEqual([]);
  expect(result.issues[0]).toMatchObject({ code: 'invalid-answer' });
});

it('writes the model rewrite when it removes unsubstantiated links and retains documented controls', async () => {
  const question = { ...request.questions[0]!, constraints: {},
    originalQuestion: 'How did you implement security controls as platform guardrails?' };
  const batch = { ...request, questions: [question], applicant: { ...request.applicant, documentContext: {
    tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Work experience' as const,
      text: 'Harborline Systems | Platform Engineer\n• Build least-privilege IAM, VPC network segmentation, secrets management and Okta identity guardrails.\n' +
        '• Establish SLOs, Datadog monitoring and CloudWatch logging defaults.' }],
  } } };
  let calls = 0;
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    calls++;
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', evidence: ['R1'], missingInformation: [],
      answer: calls === 1 ? 'I implemented secrets management using Okta.' :
        'I built least-privilege IAM policies, VPC network segmentation, secrets management and Okta identity guardrails. ' +
        'I established SLOs, Datadog monitoring and CloudWatch logging defaults.',
    }) } });
  });
  vi.stubGlobal('fetch', fetch);
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const answer = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return { issues: answer.ok ? [] : [answer.error], answers: answer.ok ? [answer.value] : [] };
    },
  });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/api/chat'))).toHaveLength(2);
  const [answer] = JSON.parse(result.output).answers;
  expect(answer).toMatchObject({ status: 'ready', evidence: ['R1'] });
  expect(answer.answer).toContain('least-privilege IAM policies, VPC network segmentation, secrets management');
  expect(answer.answer).toContain('Datadog monitoring and CloudWatch logging defaults.');
  expect(answer.answer).not.toMatch(/using Okta|to continuously monitor/);
  expect(result.issues).toEqual([]);
});

it('supplies the documented review duties and separates specific facts needed for a complete incident answer', () => {
  const question = { ...request.questions[0]!, originalQuestion: 'Tell us about an incident you led the review for. What was the root cause and systemic fix?' };
  const tailored = { ...request, questions: [question], applicant: { professionalTitle: '', company: '', yearsOfExperience: null,
    documentContext: { tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Work experience' as const,
      text: 'Harborline Systems | Platform Engineer\n• Establish Datadog monitoring and lead root-cause incident reviews.' }] } } };
  const chat = ollamaChatRequest(tailored);
  expect(chat.format).toMatchObject({ properties: { status: { enum: ['partial_evidence'] }, answer: { minLength: 1 } } });
  expect(JSON.parse(chat.messages[1]!.content)).toMatchObject({
    primaryWorkEvidence: [expect.objectContaining({ id: 'R1', text: expect.stringContaining('lead root-cause incident reviews') })],
    missingFromEvidence: [expect.stringContaining('production incident'), expect.stringContaining('root cause'), expect.stringContaining('systemic fix')],
  });
});

it.each([false, true])('recovers only documented incident duties when available (%s)', async (documentedDuties) => {
  const question = { ...request.questions[0]!, constraints: {},
    originalQuestion: 'Tell us about an incident you led the review for. What was the root cause and systemic fix?' };
  const batch = { ...request, questions: [question], applicant: { ...request.applicant, documentContext: {
    tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Work experience' as const,
      text: documentedDuties ? 'Harborline Systems | Platform Engineer\n• Monitor production failures and investigate defects in the queue service.' :
        'At Harborline Systems, I maintained a customer-facing website.' }],
  } } };
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({
      status: 'ready', answer: 'I led a review. The root cause was a memory leak. The systemic fix was to increase the heap.', evidence: ['R1'],
    }) } });
  });
  vi.stubGlobal('fetch', fetch);
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (output, current) => {
      const candidate = validateGeneratedAnswer(JSON.parse(output).answers[0], current, question);
      return candidate.ok ? { answers: [candidate.value], issues: [] } : { issues: [candidate.error] };
    },
  });
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/api/chat'))).toHaveLength(3);
  const { answers } = JSON.parse(result.output);
  if (documentedDuties) {
    expect(answers).toMatchObject([{ status: 'partial_evidence', answer: expect.stringContaining('monitor production failures'),
      missingInformation: expect.arrayContaining([expect.stringContaining('root cause'), expect.stringContaining('systemic fix')]) }]);
    expect(answers[0].answer).not.toContain('memory leak');
    expect(result.issues).toEqual([]);
  } else {
    expect(answers).toEqual([]);
    expect(result.issues).toMatchObject([{ code: 'invalid-answer', questionId: question.id }]);
  }
});

it('sends complete resume blocks and accepts a natural partial draft on correction', async () => {
  const tailored = { ...request, questions: [{ ...request.questions[0]!, originalQuestion: 'Describe a project you delivered.' }],
    applicant: { professionalTitle: '', company: '', yearsOfExperience: null,
      documentContext: { tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Projects' as const,
        text: 'Built a Terraform sandbox.\n\nCreated reusable infrastructure modules.' }] } } };
  const captureEvidence = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    const body = JSON.parse(String(init?.body));
    const input = JSON.parse(body.messages[1].content);
    expect(input).toMatchObject({ job: { description: tailored.job.description }, applicantSources: [
      { id: 'R1', text: 'Built a Terraform sandbox.' }, { id: 'R2', text: 'Created reusable infrastructure modules.' },
    ] });
    expect(body.messages[0].content).toContain('Remove the unsupported measurement.');
    return Response.json({ done: true, message: { content: JSON.stringify({ schemaVersion: 1, requestId: input.requestId,
      answers: [{ questionId: 'q1', status: 'partial_evidence', answer: 'I built a sandbox with Terraform and developed reusable infrastructure modules.',
        evidence: ['R1', 'R2'], missingInformation: ['Document the adoption of the sandbox.'] }],
    }) } });
  }));
  const result = await ollama.generate(tailored, new AbortController().signal, undefined, 'Remove the unsupported measurement.', captureEvidence);
  expect(JSON.parse(result).answers[0]).toMatchObject({ status: 'partial_evidence', evidence: ['R1', 'R2'] });
  expect(captureEvidence).toHaveBeenCalledWith(expect.objectContaining({ completeResume: true, responseStatus: 'partial_evidence',
    resumeContext: [{ id: 'R1', section: 'Projects', text: 'Built a Terraform sandbox.' },
      { id: 'R2', section: 'Projects', text: 'Created reusable infrastructure modules.' }],
    jobContext: expect.objectContaining({ description: tailored.job.description }) }));
});

it('grounds a cited claim in another supplied resume passage without accepting unsupported technical details', () => {
  const question = { ...request.questions[0]!, originalQuestion: 'Describe a project you delivered.', constraints: {} };
  const tailored = { ...request, questions: [question], applicant: { professionalTitle: '', company: '', yearsOfExperience: null,
    documentContext: { tailored: true as const, sections: [{ document: 'Resume' as const, section: 'Projects' as const,
      text: 'Built a Terraform sandbox.\n\nCreated a React dashboard.' }] } } };
  const row = { questionId: question.id, status: 'ready', answer: 'I built a Terraform sandbox.', evidence: ['R2'] };
  expect(validateGeneratedAnswer(row, tailored, question)).toMatchObject({ ok: true, value: { evidence: expect.arrayContaining(['R1']) } });
  expect(validateGeneratedAnswer({ ...row, answer: 'I built a Terraform sandbox using Vault.' }, tailored, question))
    .toMatchObject({ ok: false, error: { code: 'invalid-answer' } });
});

it.each([
  { retrySuffix: '', status: 'ready', recovery: 'validated' },
  { retrySuffix: ', which demonstrated improved accuracy.', status: undefined, recovery: 'unsuccessful' },
])('recovers a professional answer with status $status and preserves validated details', async ({ retrySuffix, status, recovery }) => {
  const question = { ...request.questions[0]!, originalQuestion: 'Describe the RAG service you developed. How did you assess it?', constraints: {} };
  const source = 'I built a retrieval-augmented generation service with PostgreSQL. I evaluated it on 8 internal support questions.';
  const complete = 'I developed a RAG service leveraging Postgres. I assessed it on eight internal support questions.';
  const rejected = 'The service lowered inference costs by 52%.';
  const batch: GenerationRequest = { ...request, questions: [question], applicant: {
    professionalTitle: '', company: '', yearsOfExperience: null,
    documentContext: { tailored: true, sections: [{ document: 'Resume', section: 'Projects', text: source }] },
  } };
  const requests: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    requests.push(JSON.parse(JSON.parse(String(init?.body)).messages[1].content));
    return Response.json({ done: true, message: { content: JSON.stringify({ status: 'ready', evidence: ['R1'], missingInformation: [],
      answer: requests.length === 1 ? complete + ' ' + rejected : retrySuffix ? complete.slice(0, -1) + retrySuffix : complete }) } });
  }));
  const record = vi.fn().mockResolvedValue(undefined);
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, { record,
    validate: (response, input) => {
      const candidate = validateGeneratedAnswer(JSON.parse(response).answers[0], input, question);
      return candidate.ok ? { issues: [], answers: [candidate.value] } : { issues: [candidate.error] };
    },
  });
  expect(requests).toHaveLength(status ? 2 : 3);
  expect(requests[1]).toMatchObject({ applicantSources: [{ id: 'R1', text: source }], correctionSourceIds: ['R1'],
    rejectedClaims: [expect.objectContaining({ claim: rejected })] });
  if (status) {
    expect(result.issues).toEqual([]);
    expect(JSON.parse(result.output).answers).toMatchObject([{ status, answer: complete }]);
  } else {
    expect(JSON.parse(result.output).answers).toEqual([]);
    expect(result.issues[0]).toMatchObject({ code: 'invalid-answer' });
  }
  expect(record).toHaveBeenCalledWith({ q1: expect.objectContaining({ attempts: status ? 2 : 3, sent: true, received: true, recovery }) });
});

it('revalidates a complete research answer after removing a repeatedly unsupported conclusion', async () => {
  const originalQuestion = 'What is the most unexpected discovery you made using computational methods?';
  const question = { ...request.questions[0]!, originalQuestion, category: questionCategory(originalQuestion), constraints: {} };
  const documented = 'I evaluated classifier errors by depth. I found that classifier errors clustered in deeper slices with low contrast.';
  const batch: GenerationRequest = { ...request, questions: [question], applicant: {
    professionalTitle: '', company: '', yearsOfExperience: null,
    documentContext: { tailored: true, sections: [{ document: 'Resume', section: 'Projects', text: documented }] },
  } };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/api/tags')) return tags();
    if (url.endsWith('/api/show')) return modelDetails();
    return Response.json({ done: true, message: { content: JSON.stringify({ status: 'ready', evidence: ['R1'],
      answer: documented + ' This finding showed that better calibration would cut error rates by 50%.' }) } });
  }));
  const result = await generateOllamaBatches(batch, new AbortController().signal, async () => {}, {
    validate: (response, input) => {
      const checked = validateGeneratedAnswer(JSON.parse(response).answers[0], input, question);
      return checked.ok ? { issues: [], answers: [checked.value] } : { issues: [checked.error] };
    },
  });
  expect(result.issues).toEqual([]);
  expect(JSON.parse(result.output).answers).toMatchObject([{ status: 'ready', answer: documented }]);
});

it.skipIf(env.APPLYPILOT_TEST_LIVE_OLLAMA !== '1')('generates a real two-sentence answer on the local model', async () => {
  const live = { ...request, requestId: crypto.randomUUID(), preferences: { ...preferences,
    endpoint: env.APPLYPILOT_TEST_OLLAMA_ENDPOINT ?? preferences.endpoint,
    model: env.APPLYPILOT_TEST_OLLAMA_MODEL ?? preferences.model } };
  const connection = await checkOllama(live.preferences);
  expect(connection.state, connection.message).toBe('connected');
  const output = JSON.parse(await ollama.generate(live, new AbortController().signal));
  expect(output).toMatchObject({ schemaVersion: 1, requestId: live.requestId, answers: [
    { questionId: 'q1', status: 'ready', answer: expect.stringMatching(/\b(?:agent|notices?|documents?)\b/i) },
  ] });
  expect(output.answers).toHaveLength(1);
  expect(validateFreeText(output.answers[0].answer, live.questions[0]!.constraints)).toBeNull();
}, 130_000);

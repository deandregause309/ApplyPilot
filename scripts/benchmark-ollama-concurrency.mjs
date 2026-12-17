import { execFileSync } from 'node:child_process';
import console from 'node:console';
import os from 'node:os';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { clearInterval, setInterval } from 'node:timers';
import { createServer } from 'vite';

const endpoint = process.argv[2] ?? 'http://127.0.0.1:11434';
const debug = process.argv.includes('--debug');
const gpu = () => {
  try {
    const binary = process.platform === 'win32' ? (process.env.SystemRoot ?? 'C:\\Windows') + '\\System32\\nvidia-smi.exe' : 'nvidia-smi';
    const row = execFileSync(binary, ['--query-gpu=name,memory.total,memory.used,memory.free',
      '--format=csv,noheader,nounits'], { encoding: 'utf8', timeout: 2500 }).trim().split('\n')[0];
    const [name, total, used, free] = row.split(',').map((value) => value.trim());
    return { name, totalMiB: Number(total), usedMiB: Number(used), freeMiB: Number(free) };
  } catch { return null; }
};
const hardware = { cpu: os.cpus()[0]?.model, logicalCpus: os.cpus().length, totalBytes: os.totalmem(),
  freeBytes: os.freemem(), gpu: gpu() };
const settings = Object.fromEntries(['OLLAMA_NUM_PARALLEL', 'OLLAMA_MAX_QUEUE', 'OLLAMA_MAX_LOADED_MODELS',
  'OLLAMA_CONTEXT_LENGTH'].map((key) => [key, process.env[key] ?? null]));
const percentile = (values, quantile) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * quantile) - 1] ?? null;
};
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const server = await createServer({ configFile: false, logLevel: 'error', cacheDir: '.wxt/ollama-benchmark',
  server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' });
try {
  const [{ prepareGeneration }, { ollama, ollamaChatRequest, bindOllamaAnswer, checkOllama, generateOllamaBatches },
    { emptyProfile }, { defaultGenerationPreferences, ollamaEndpoint }] = await Promise.all([
    '/core/ai/AnswerGeneration.ts', '/core/ai/Ollama.ts', '/models/profile.ts', '/models/ai.ts',
  ].map((path) => server.ssrLoadModule(path)));
  if (!ollamaEndpoint(endpoint)) throw new Error('Use an HTTP loopback endpoint.');
  const model = process.env.APPLYPILOT_TEST_OLLAMA_MODEL ?? defaultGenerationPreferences.model;
  const preferences = { ...defaultGenerationPreferences, endpoint, model };
  const connection = await checkOllama(preferences);
  if (connection.state !== 'connected') throw new Error(connection.message);
  const localJson = async (path) => (await globalThis.fetch(endpoint + path, { signal: globalThis.AbortSignal.timeout(5000) })).json();
  console.log(JSON.stringify({ model, hardware, settings, version: await localJson('/api/version') }));
  const scenarios = [
    ['Describe a time when you optimized a machine learning protocol for large-scale data and what improved.',
      'I replaced repeated Python dataframe joins with batched DuckDB queries in a machine learning evaluation pipeline for 12 million feature rows. End-to-end evaluation time fell from 48 minutes to 19 minutes.'],
    ['What was the root cause of a production incident you owned and what systemic fix followed?',
      'I investigated a production queue incident where a retry loop saturated worker capacity. I identified missing exponential backoff as the root cause. I added exponential backoff and a retry cap to the queue worker. The worker recovered after the change.'],
    ['What unexpected discovery did you make using computational methods?',
      'I used Python to compare spatial clustering across repeated microscopy images. I discovered that apparent clustering disappeared after correcting uneven illumination.'],
    ['What interests you about this position?',
      'I built a Python evaluation pipeline that checked retrieval failures and generated a review report for the engineering team.'],
  ];
  const makeRequest = ([question, evidence], index) => {
    const timestamp = new Date().toISOString();
    const profile = { ...emptyProfile(), id: 'synthetic-' + index, name: 'Benchmark Applicant', createdAt: timestamp, updatedAt: timestamp };
    const title = 'Software Engineer, Model Evaluation';
    const company = 'Example Research';
    const description = 'Build repeatable model evaluations and scalable data pipelines. Investigate production failures with trace data. Design regression checks, improve retrieval reliability, and explain tradeoffs to applied researchers. Python and SQL are required.';
    const field = { id: 'question', scanId: 'benchmark', frameId: 'main', type: 'textarea', tagName: 'textarea',
      question, label: question, required: true, visible: true, interactable: true, hasValue: false, constraints: {}, options: [], warnings: [] };
    const scan = { id: 'benchmark', fields: [field], frames: [{ id: 'main', access: 'accessible' }], platform: { id: 'ashby' },
      application: { status: 'detected', title, company, url: 'https://example.invalid/apply' },
      jobContext: { description: { value: description } } };
    const resume = { id: 'synthetic-resume-' + index, profileId: profile.id, category: 'RESUME', filename: 'synthetic.txt',
      updatedAt: timestamp, checksum: 'synthetic', extraction: { status: 'ready', warnings: [], originalText:
        'Projects\n' + evidence } };
    const current = { tabId: index + 1, pageId: 'benchmark', scan, profile, manualJobDescription: description,
      documents: { documents: [resume], limit: 8000, revision: resume.id, tailored: true, resumeSource: 'TAILORED' } };
    const request = prepareGeneration(current, [field.id], preferences);
    if (!request) throw new Error('Benchmark question is ineligible.');
    return { current, request };
  };
  const prompts = scenarios.map(makeRequest);
  const chat = (body) => globalThis.fetch(endpoint + '/api/chat', { method: 'POST', redirect: 'error',
    signal: globalThis.AbortSignal.timeout(150_000), headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body) });
  const warmup = ollamaChatRequest(prompts[0].request);
  const warmedAt = performance.now();
  const warmResponse = await chat({ ...warmup, options: { ...warmup.options, num_predict: 4 } });
  if (!warmResponse.ok) throw new Error('Ollama warm-up returned HTTP ' + warmResponse.status);
  const warmed = await warmResponse.json();
  console.log(JSON.stringify({ warmupMs: performance.now() - warmedAt, loadMs: warmed.load_duration / 1e6 }));
  for (const concurrency of [1, 2, 4]) {
    if (concurrency === 4 && !(hardware.gpu?.freeMiB >= 10_240 && hardware.freeBytes >= 12 * 2 ** 30)) {
      console.log(JSON.stringify({ concurrency, skipped: 'Four requests require at least 10 GiB free NVIDIA VRAM and 12 GiB available RAM in this benchmark.' }));
      continue;
    }
    let peakVramMiB = gpu()?.usedMiB ?? null;
    let peakSystemBytes = os.totalmem() - os.freemem();
    const sample = setInterval(() => {
      peakVramMiB = Math.max(peakVramMiB ?? 0, gpu()?.usedMiB ?? 0) || null;
      peakSystemBytes = Math.max(peakSystemBytes, os.totalmem() - os.freemem());
    }, 1000);
    const results = [];
    const started = performance.now();
    try {
      await Promise.all(Array.from({ length: concurrency }, async (_, slot) => {
        for (let index = slot; index < prompts.length; index += concurrency) {
          const { request } = prompts[index];
          const start = performance.now();
          const row = { validation: null, error: null };
          try {
            const response = await chat({ ...ollamaChatRequest(request), stream: false });
            if (!response.ok) row.error = 'HTTP ' + response.status;
            else {
              const data = await response.json();
              row.promptMs = data.prompt_eval_duration / 1e6;
              row.generationMs = data.eval_duration / 1e6;
              row.loadMs = data.load_duration / 1e6;
              row.promptTokensPerSecond = data.prompt_eval_count / (data.prompt_eval_duration / 1e9);
              row.tokensPerSecond = data.eval_count / (data.eval_duration / 1e9);
              const output = JSON.parse(data.message.content);
              const validated = ollama.importResponse(bindOllamaAnswer(JSON.stringify(output), request), request, prompts[index].current);
              row.validation = validated.ok ? validated.value.response.answers[0]?.status ?? 'rejected' : 'rejected';
              row.validationIssues = validated.ok ? validated.value.issues.map(({ code, message }) => ({ code, message })) : [validated.error.code];
              if (debug) {
                row.draft = output;
                row.validationIssues = validated.ok ? validated.value.issues : [validated.error];
              }
            }
          } catch (error) {
            row.error = error.name === 'TimeoutError' ? 'timeout' : error instanceof SyntaxError ? 'invalid JSON' : error.message;
          }
          results[index] = { ...row, latencyMs: performance.now() - start };
        }
      }));
    } finally { clearInterval(sample); }
    const totalMs = performance.now() - started;
    const rate = (test) => results.filter(test).length / results.length;
    const stats = (key) => mean(results.map((row) => row[key]).filter(Number.isFinite));
    const latencies = results.map(({ latencyMs }) => latencyMs);
    console.log(JSON.stringify({ concurrentHttpRequests: concurrency, totalMs, averageLatencyMs: mean(latencies),
      p50Ms: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95), promptMs: stats('promptMs'),
      generationMs: stats('generationMs'), promptTokensPerSecond: stats('promptTokensPerSecond'),
      tokensPerSecond: stats('tokensPerSecond'), successfulRequestsPerMinute: results.filter(({ error }) => !error).length * 60_000 / totalMs,
      timeoutRate: rate(({ error }) => error === 'timeout'), invalidJsonRate: rate(({ error }) => error === 'invalid JSON'),
      httpErrors: results.flatMap(({ error }) => error?.startsWith('HTTP ') ? [error] : []),
      answerValidationRate: rate(({ validation }) => validation === 'ready' || validation === 'partial_evidence'),
      peakVramMiB, peakSystemBytes, runner: await localJson('/api/ps'), results }));
  }
  if (process.argv.includes('--rewrite')) {
    for (const { current, request } of prompts) {
      const evidence = [];
      const result = await generateOllamaBatches(request, globalThis.AbortSignal.timeout(300_000), async () => {}, {
        validate(output, batch) {
          const validated = ollama.importResponse(output, batch, current);
          return validated.ok ? { answers: validated.value.response.answers, issues: validated.value.issues } : { issues: [validated.error] };
        },
        inspect: async (_id, attempt) => { evidence.push(debug ? attempt : { status: attempt.validation, message: attempt.issue?.message }); },
      });
      console.log(JSON.stringify({ correctionTrial: request.questions[0].originalQuestion,
        accepted: JSON.parse(result.output).answers.map(({ status }) => status), issues: result.issues, attempts: evidence }));
    }
  }
} finally { await server.close(); }

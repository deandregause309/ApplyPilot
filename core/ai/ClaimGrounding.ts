import { technology } from '../classification/SavedAnswerContext';
import { datedRoleHeading, resumeRoleHeading } from '../documents/ResumeContext';

export type AnswerRejection = 'MISSING_EVIDENCE' | 'UNSUPPORTED_TECHNOLOGY' | 'UNSUPPORTED_ACTION' |
  'UNSUPPORTED_MEASUREMENT' | 'UNSUPPORTED_DURATION' | 'UNSUPPORTED_CAUSAL_LINK' | 'CROSS_PROJECT_CLAIM' |
  'INSUFFICIENT_QUESTION_COVERAGE' | 'IRRELEVANT_ANSWER' | 'INCOMPLETE_SENTENCE';

type ClaimRejection = { claim: string; reason: string; category: AnswerRejection };

const connective = new Set(('a an the i me my we our to for of in and with on as at by or from that this it was were is are be been being ' +
  'which what how has had have they their them these those there then so when while about through into during ' +
  'also where within each both such than first then once additionally furthermore separately together ' +
  'did do does one case example work part same approach specifically overall context role result outcome ' +
  'include including focus involve experience practical use using utilize employ').split(' '));

const irregular = new Map(Object.entries({
  built: 'build', made: 'make', led: 'lead', ran: 'run', took: 'take', went: 'go', wrote: 'write', written: 'write',
  fell: 'fall', set: 'set', its: 'it', done: 'do', saw: 'see', gave: 'give', used: 'use', taught: 'teach',
  found: 'find', shown: 'show', grew: 'grow', shipped: 'ship',
}));

function stem(word: string) {
  const canonical = irregular.get(word) ?? word;
  const uninflected = canonical.replace(/(?:ies|ied)$/, 'y').replace(/(s|x|z|ch|sh)es$/, '$1').replace(/(?<![su])s$/, '');
  const root = uninflected.replace(/(?:ing|ed)$/, '');
  return (root === uninflected ? root : root.replace(/([b-df-hj-np-rtv-z])\1$/, '$1')).replace(/([a-z]{3})e$/, '$1');
}

const synonyms = new Map([
  ['build', 'create', 'develop', 'construct'],
  ['implement', 'configure', 'establish', 'introduce', 'setup', 'apply'],
  ['investigate', 'diagnose', 'troubleshoot', 'debug'],
  ['reduce', 'cut', 'decrease', 'lower', 'fall', 'drop'],
  ['verify', 'validate', 'confirm', 'test'],
  ['allow', 'enable', 'let', 'permit', 'empower'],
  ['monitor', 'track'],
  ['require', 'mandate'],
  ['identify', 'isolate', 'pinpoint', 'determine', 'find', 'discover'],
  ['block', 'prevent', 'stop', 'reject'],
  ['standardize', 'standardise', 'unify'],
  ['automate', 'automation', 'automatic', 'automatically'],
  ['repeatable', 'reusable', 'reproducible'],
  ['document', 'record'],
  ['review', 'debrief', 'postmortem'],
  ['guardrail', 'safeguard', 'control', 'protection'],
  ['defect', 'fault', 'issue', 'problem'],
  ['deploy', 'deployment', 'release', 'ship'],
  ['environment', 'env'],
  ['independent', 'independently'],
  ['restrict', 'restriction', 'limit', 'cap'],
  ['segment', 'segmentation', 'partition'],
  ['default', 'baseline'],
  ['hardening', 'harden'],
  ['integrate', 'incorporate', 'embed'],
  ['provision', 'provisioning'],
  ['support', 'assist', 'help'],
  ['evaluate', 'assess'],
  ['evaluation', 'assessment'],
  ['collaborate', 'partner'],
  ['compare', 'contrast'],
  ['optimize', 'optimise', 'tune'],
  ['accelerate', 'speed'],
  ['predict', 'forecast'],
  ['classification', 'classifier'],
  ['cluster', 'concentrate'],
  ['observe', 'notice'],
  ['experiment', 'experimental'],
  ['analyze', 'analyse', 'analysis'],
  ['workflow', 'pipeline'],
  ['runtime', 'duration'],
  ['disappear', 'vanish'],
  ['saturate', 'exhaust'],
].flatMap(([base, ...terms]) => [base!, ...terms].map((term) => [stem(term), stem(base!)] as const)));

function canonicalText(value: string) {
  return value.normalize('NFKC').replace(/[‘’]/g, "'").replace(/\bTS\b/g, 'TypeScript').replace(/\bGo\b(?!\s+(?:to|live|ahead|through|back|for|with|into)\b)/g, 'Golang').toLowerCase()
    .replace(/\b(?:deployed|released|shipped) (.{1,100}?) (?:into|in) production\b/g, 'deployed $1 to production')
    .replace(/\b(?:deployed|released|shipped) to (?:a |the )?production (?:environment|system)\b/g, 'deployed to production')
    .replace(/\b(?:i|we)(?:'ve| have)\b/g, '')
    .replace(/\b(?:development of|delivery of)\b/g, (term) => term.startsWith('development') ? 'develop' : 'deliver')
    .replace(/\b(?:running time|run time)\b/g, 'runtime')
    .replace(/\b(?:the )?amount of time (?:spent on|needed for|required for)\b/g, 'time for')
    .replace(/\broot[- ]cause (?:incident reviews?|post[- ]?mortems?)\b/g, 'incident review cause investigation')
    .replace(/\b(?:to|focused on|focusing on) (?:identify|investigate|find|understand|determine|pinpoint) (?:(?:the|their) )?(?:underlying |root[- ])?causes?(?: of (?:incidents?|failures?|outages?))?\b/g, 'cause investigation')
    .replace(/\b(?:reviews? of (?:production )?incidents?|(?:operational|incident) debriefs?|post[- ]?mortems?|after[- ]action reviews?)\b/g, 'incident review')
    .replace(/\b(?:root[- ]cause analysis|rca)\b/g, 'cause investigation')
    .replace(/\b(?:root[- ]|underlying )causes?\b/g, 'cause')
    .replace(/\b(?:set(?:ting)? up|put(?:ting)? in place)\b/g, 'setup')
    .replace(/\b(?:was|were) able to\b/g, 'could')
    .replace(/\b(?:could|can)\b/g, 'allow')
    .replace(/\b(?:least[- ]privilege|minimal permissions|minimum (?:necessary|required) permissions)\b/g, 'least privilege')
    .replace(/\b(?:identity and access management|iam)\b/g, 'iam')
    .replace(/\bleast privilege iam (?:polic(?:y|ies)|permissions?)\b/g, 'least privilege iam')
    .replace(/\b(?:virtual private clouds?|vpcs)\b/g, 'vpc')
    .replace(/\b(?:network segmentation using vpcs?|segment(?:ed|ing)? (?:the )?networks? (?:with|using) vpcs?)\b/g, 'vpc network segmentation')
    .replace(/\b(?:google cloud(?: platform)?|gcp)\b/g, 'gcp')
    .replace(/\b(?:amazon web services|aws)\b/g, 'aws')
    .replace(/\b(?:infrastructure[- ]as[- ]code|iac)\b/g, 'infrastructure code')
    .replace(/\b(?:continuous integration(?: and (?:delivery|deployment))?|ci(?:\/cd)?)\b/g, 'ci')
    .replace(/\bservice[- ]level objectives?\b/g, 'slo')
    .replace(/\b(?:rely|relied|relying|depend)(?:ed|s)? on\b/g, 'depend')
    .replace(/\b(?:on (?:their|its|our) own|without (?:any )?(?:help|assistance|relying on)|independently)\b/g, 'independent')
    .replace(/\b(?:self[- ]service)\b/g, 'selfservice')
    .replace(/\b(?:control access|access controls?)\b/g, 'access control')
    .replace(/\b(?:aligned (?:with|to)|in line with|consistent with)\b/g, 'aligned with')
    .replace(/\bnode(?:\.|\s)?js\b/g, 'node.js')
    .replace(/\breact\.js\b/g, 'react')
    .replace(/\b(?:large language models?|llms?)\b/g, 'llm')
    .replace(/\b(?:retrieval[- ]augmented generation|rag)\b/g, 'rag')
    .replace(/\b(?:machine learning|ml)\b/g, 'machinelearning')
    .replace(/\b(?:end[- ]to[- ]end )?(?:evaluation runtime|evaluation (?:run )?time|evaluation duration)\b/g, 'evaluation runtime')
    .replace(/\b(?:batch queries|queries in batches)\b/g, 'batched queries')
    .replace(/\b(?:after applying (?:an? )?illumination correction|after correcting (?:for )?uneven illumination)\b/g, 'after illumination correction')
    .replace(/\b(?:the development of|developing)\b/g, 'develop')
    .replace(/^\s*(?:this|that) (?:change|optimization|improvement)\s+(?=(?:reduced|cut|decreased|lowered|improved|increased|saved)\b)/, '')
    .replace(/\b(?:postgresql|postgres)\b/g, 'postgresql')
    .replace(/\b(?:kubernetes|k8s)\b/g, 'kubernetes')
    .replace(/\b(?:evaluation sets?|eval sets?)\b/g, 'evaluation set')
    .replace(/\b((?:evaluated|assessed) (?:(?!(?:and|or|then)\b)[\w-]+ ){1,7})by testing (?:it|them) on\b/g, '$1on')
    .replace(/\b(?:leveraging|utilizing|making use of)\b/g, 'using')
    .replace(spelledMeasure, (_, name: string) => String(numberWords.indexOf(name)))
    .replace(/\b(?:in order to|for the purpose of)\b/g, 'to')
    .replace(/\b(?:the number of|the process of|the use of)\b/g, '')
    .replace(/\bthe systemic fix (?:involved|was)\b/g, '')
    .replace(/\b(?:as part of (?:my|this) work|as part of my (?:ongoing |day-to-day )?responsibilities|in my role|for example|in practice|to address this|to do this|as part of that effort|on that project)\b/g, '');
}

function words(value: string) {
  return new Set((canonicalText(value).match(/[\p{L}][\p{L}\p{N}]*/gu) ?? []).flatMap((word) => {
    const root = stem(word);
    return connective.has(word) || connective.has(root) ? [] : [synonyms.get(root) ?? root];
  }));
}

const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const measureUnit = '(?:%|pp\\b|x\\b|dollars?\\b|usd\\b|years?\\b|months?\\b|weeks?\\b|days?\\b|hours?\\b|minutes?\\b|seconds?\\b|ms\\b|engineers?\\b|people\\b|teams?\\b|incidents?\\b|deployments?\\b|questions?\\b|quer(?:y|ies)\\b|requests?\\b|documents?\\b|records?\\b|samples?\\b|tokens?\\b)';
const spelledMeasure = new RegExp(`\\b(${numberWords.join('|')})(?=\\s*(?:[a-z-]+\\s+){0,3}${measureUnit})`, 'g');
const measurement = new RegExp(`(?<![\\w.])([$€£]?)(\\d[\\d,]*(?:\\.\\d+)?|${numberWords.join('|')})(\\+?)(?:\\s*(thousand|million|billion|[kmb])\\b)?(?:\\s*(?:[a-z-]+\\s+){0,3}?(${measureUnit}))?(?![\\w])`, 'gi');

function measures(value: string) {
  const normalized = value.replace(/\bpercentage points?\b/gi, 'pp').replace(/\bpercent\b/gi, '%')
    .replace(new RegExp(`\\bfrom (\\d+(?:\\.\\d+)?) to (\\d+(?:\\.\\d+)?)\\s*(${measureUnit})`, 'gi'), 'from $1 $3 to $2 $3');
  return [...normalized.matchAll(measurement)].flatMap((match) => {
    const raw = match[2]!.toLowerCase();
    const written = numberWords.indexOf(raw);
    if (written >= 0 && !match[4] && !match[5]) return [];
    const unit = match[5]?.toLowerCase() ?? '';
    const currency = match[1] === '€' ? 'eur' : match[1] === '£' ? 'gbp' :
      match[1] || /^dollars?$|^usd$/.test(unit) ? 'usd' : unit === 'ms' ? unit : unit.replace(/ies$/, 'y').replace(/s$/, '');
    return [JSON.stringify([written >= 0 ? written : Number(raw.replace(/,/g, '')), match[4]?.toLowerCase() ?? '', currency, match[3]])];
  });
}

const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const sentences = (value: string) => Array.from(sentenceSegmenter.segment(value), ({ segment }) => segment.trim()).filter(Boolean);
const hasAll = (wanted: ReadonlySet<string>, available: ReadonlySet<string>) => [...wanted].every((word) => available.has(word));
const technologies = (value: string) => new Set([...canonicalText(value).matchAll(technology)].map(([term]) => term));
const identity = /^(?:at |while (?:working )?at |during my (?:time|tenure) at |(?:(?:in my role|during my (?:time|tenure)) )?as (?:an?|the) )([^,]+),\s*/i;
const credential = /\b(?:certified|certifications?|credentials?|licensed|compliant|audited|(?:passed|performed|conducted|completed) (?:a|an|the) .*?audit)\b/i;
const leads = /\b(?:lead(?:s|ing)?|led|headed|oversaw|directed|chaired)\b(?!\s+(?:(?:software|cloud|platform|staff|senior|technical)\s+)?(?:engineer|developer|architect|time|analyst)\b|\s+to\b)/i;
const ownership = /\b(?:owned|own|owns|managed|manage|manages|responsible for)\b/i;
const cause = /\b(?:cause (?:was|involved)|caused by|traced .*? to|triggered by|diagnosed .*? as (?:the )?cause|as the cause)\b/i;
const prevention = /\b(?:prevent(?:ed)? recurrence|permanent fix|systemic fix)\b/i;
const absence = /\b(?:never|did not|does not|no longer|failed to|unable to)\b/i;
const without = /\bwithout\b/i;
const prospective = /\b(?:plan(?:ned|s)?|intend(?:ed|s)?|propos(?:e|ed|es)) to\b/i;
const outsideActor = /^\s*(?:[-•▪*]\s+)?(?:(?:the|a|an|our) (?:(?:platform|product|security|operations) )?(?:vendor|client|customer|manager|team|department))\s+/i;
const mechanism = /\b(?:via|using|through|by (?!\d)|to (?:enable|prevent|block|require|enforce))\b/i;
const boundary = /;\s+(?!\s*(?:therefore|so|thus|as a result)\b)|\s+and\s+(?=(?:I|we)\s|(?:develop|build|implement|creat|establish|deploy|monitor|lead|led|facilitat|manag|troubleshoot|investigat|configur|automat|enforc|requir|own|support)(?:s|ed|d|ing)?\b)/i;
const relatedSentence = /^(?:it |they |I (?:found|observed|discovered) that |(?:the|those|this|these|that) (?:checks?|portal|pipeline|tool|workflow|automation|team|change|optimization|control|test|project|approach|work|systems?|service|agent|evaluations?|retriever)|(?:this|that) (?:allow|enable|result|lead|led|reduce|improv)|as a result)/i;

function evidenceSpans(source: string) {
  return source.trim().split(/\n\s*\n|\n(?=\s*[-•▪*]\s+)/).flatMap((block, group) => {
    const [first = '', ...rest] = block.split(/\r?\n/);
    // A PDF can wrap an action mid-sentence. Role headings supply identity, while the prose supplies the action.
    const hasRoleHeading = datedRoleHeading.test(first) || resumeRoleHeading.test(first);
    const lines = hasRoleHeading ? [...sentences(rest.join(' ')), first] : sentences(block.replaceAll('\n', ' '));
    return lines.flatMap((line, index) => {
      // A documented antecedent may supply the name of the mechanism in its following sentence.
      const previous = lines[index - 1];
      const contexts = previous && relatedSentence.test(line) ? [line, previous + ' ' + line] : [line];
      return contexts.map((text) => ({ group, span: prepareSpan(text) }));
    });
  });
}

type EvidenceSpan = ReturnType<typeof prepareSpan>;
function prepareSpan(text: string) {
  return { text, vocabulary: words(text), measurements: measures(text) };
}

function supportsMeasurements(part: EvidenceSpan, span: EvidenceSpan) {
  const quantities = part.measurements;
  if (!quantities.length) return true;
  // A measurement must accompany the same work and preserve the order of before-and-after values.
  if (!hasAll(part.vocabulary, span.vocabulary)) return false;
  const documented = span.measurements.filter((quantity) => quantities.includes(quantity));
  if (quantities.join('|') !== documented.join('|')) return false;
  const metricDirection = (text: string) => /\b(by|to|at least|up to|more than|less than)\s+\d/i.exec(text)?.[1]?.toLowerCase();
  const claimed = metricDirection(part.text);
  const actual = metricDirection(span.text);
  return !claimed || !actual || claimed === actual;
}

function claimContextSupported(context: string, source: EvidenceSpan) {
  const name = context.replace(/\s*[([](?:19|20)\d{2}.*$/, '').trim();
  if (!name) return false;
  const phrase = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const heading = ` ${phrase(source.text)} `;
  if (!name.split(/\s+(?:at|@)\s+/i).every((part) => heading.includes(` ${phrase(part)} `))) return false;
  return measures(context).every((quantity) => source.measurements.includes(quantity));
}

function causeAnchors(text: string) {
  const described = /\b(?:cause (?:was|involved)|caused by|traced [^.!?;]+? to|triggered by)\s+([^.!?;,]+)|\b(?:identified|isolated|diagnosed|recognized|pinpointed)\s+([^.!?;,]+?)\s+as (?:the )?(?:root )?cause\b/i.exec(text);
  return words(described?.[1] ?? described?.[2] ?? '');
}

function supportsToolBindings(claim: string, source: string) {
  const clauses = source.split(/[,;]|\band\b/i).map(words);
  return [...claim.matchAll(/\b(?:with|using|via|through|leveraging|utilizing)\s+([A-Z][\w.+-]*)\b/g)].every((match) => {
    const tool = words(match[1]!);
    const target = words(claim.slice(0, match.index).split(/[,;]|\band\b/i).at(-1) ?? '');
    return !target.size || clauses.some((clause) => hasAll(tool, clause) &&
      [...target].some((word) => clause.has(word) && !/^(?:build|implement|integrat|monitor|support|automat|review)$/.test(word)));
  });
}

function supportsPart(part: EvidenceSpan, span: EvidenceSpan) {
  const configuringKnownControl = span.vocabulary.has('build') && part.vocabulary.has('implement') &&
    /\b(?:iam|rbac|vpc|segmentation|least[- ]privilege|secrets? management|guardrails?)\b/i.test(part.text);
  const anchors = configuringKnownControl ? new Set([...part.vocabulary].filter((word) => word !== 'implement')) : part.vocabulary;
  if (!anchors.size || !hasAll(anchors, span.vocabulary)) return false;
  // Responsibility, causal links and accreditation must be supported by the same statement as their subject.
  if ([credential, leads, ownership, cause, prevention].some((pattern) => pattern.test(part.text) && !pattern.test(span.text))) return false;
  if (!hasAll(causeAnchors(part.text), causeAnchors(span.text))) return false;
  if (absence.test(part.text) !== absence.test(span.text) ||
    without.test(canonicalText(part.text)) && !without.test(canonicalText(span.text))) return false;
  if (prospective.test(span.text) && !prospective.test(part.text)) return false;
  if (/^I\b/i.test(part.text) && outsideActor.test(span.text) && !/\b(?:aided|assisted|helped|supported)\b/i.test(part.text)) return false;
  if (!supportsToolBindings(part.text, span.text)) return false;
  if (mechanism.test(canonicalText(part.text)) && !span.text.split(boundary).some((clause) => {
    const wording = canonicalText(clause);
    return (mechanism.test(wording) || /\b(?:in|with)\b/.test(wording)) && hasAll(anchors, words(clause));
  })) return false;
  return supportsMeasurements(part, span);
}

export function unsupportedClaims(answer: string, sources: readonly string[], oneExperience: boolean, singleIncident = false): ClaimRejection[] {
  const evidence = sources.map((text) => ({ full: prepareSpan(text), spans: evidenceSpans(text),
    technologies: technologies(text) }));
  const claims = sentences(answer).map((text) => ({
    text, context: identity.exec(text)?.[1], parts: text.replace(identity, '').split(boundary).map(prepareSpan),
    technologies: technologies(text),
  }));
  const matched = claims.map(({ parts, context, technologies }) => evidence.flatMap((source) => {
    if (context && !claimContextSupported(context, source.full) || !hasAll(technologies, source.technologies)) return [];
    const spans = parts.map((part) => source.spans.filter(({ span }) => supportsPart(part, span)));
    const groups = new Set(spans[0]?.map(({ group }) => group).filter((group) =>
      spans.every((matches) => matches.some((match) => match.group === group))));
    return groups.size ? [{ source, groups }] : [];
  }));
  const unsupported = claims.flatMap((claim, index): ClaimRejection[] => {
    if (matched[index]!.length) {
      if (index && relatedSentence.test(claim.text) && matched[index - 1]!.length &&
        !matched[index]!.some(({ source, groups }) => matched[index - 1]!.some((previous) =>
          previous.source === source && [...groups].some((group) => previous.groups.has(group))))) {
        return [{ claim: claim.text, category: 'CROSS_PROJECT_CLAIM', reason: 'This follow-up links an outcome or implementation to a different documented experience.' }];
      }
      return [];
    }
    if (!evidence.length) return [{ claim: claim.text, category: 'MISSING_EVIDENCE', reason: 'Supply applicant evidence for this claim.' }];
    if ([...claim.technologies].some((name) => !evidence.some((source) => source.technologies.has(name)))) {
      return [{ claim: claim.text, category: 'UNSUPPORTED_TECHNOLOGY', reason: 'This claim includes technologies absent from the cited experience.' }];
    }
    if (!evidence.some((source) => claim.parts.every((part) => source.spans.some(({ span }) => supportsMeasurements(part, span))))) {
      return [{ claim: claim.text, category: /\b\d+\+?\s+(?:years?|months?|weeks?)\b/i.test(claim.text) ?
        'UNSUPPORTED_DURATION' : 'UNSUPPORTED_MEASUREMENT', reason: 'Use only the exact measurements, dates, and durations recorded for that activity.' }];
    }
    if (cause.test(claim.text) || prevention.test(claim.text) || (singleIncident && mechanism.test(claim.text))) {
      return [{ claim: claim.text, category: 'UNSUPPORTED_CAUSAL_LINK',
        reason: 'Use the documented cause or mechanism for this specific activity.' }];
    }
    return [{ claim: claim.text, category: 'UNSUPPORTED_ACTION',
      reason: 'Describe the action in the cited passage and preserve its subject, scope, tools and result.' }];
  });
  if (!unsupported.length && oneExperience && !evidence.some((source) => matched.every((matches) =>
    matches.some((match) => match.source === source)))) {
    return [{ claim: answer, category: 'CROSS_PROJECT_CLAIM', reason: 'Keep the actions and outcomes tied to one documented experience.' }];
  }
  return unsupported;
}

export function groundingWarning(answer: string, sources: readonly string[], oneExperience: boolean, singleIncident = false) {
  return unsupportedClaims(answer, sources, oneExperience, singleIncident)[0]?.reason;
}

const interestFrame = /^(?:I(?: am|'m) (?:(?:particularly|especially|deeply|most) )?(?:interested in|drawn to|excited (?:about|to))|I(?: would|'d) (?:welcome the opportunity to|like to|be (?:interested in|excited to))|I look forward to|What (?:(?:interests me about|draws me to) ([^.!?,]{1,90})|interests me) is)\s+/i;
const prospectiveFrame = /^(?:I(?: would|'d) (?:start by |first |then |also )?|My approach would be to )/i;

export function splitProspectiveClaims(answer: string, strategy: 'motivation' | 'approach', jobSources: readonly string[]) {
  const historical: string[] = [];
  const rejected: string[] = [];
  const bridges: string[] = [];
  let prospective = false;
  let linked = false;
  const postingTerms = words(jobSources.join(' '));
  const matchesTopic = (text: string) => {
    const terms = words(text);
    return /^(?:this|the) (?:role|job|position)[.!]?$/i.test(text) || terms.size > 0 && hasAll(terms, postingTerms);
  };
  const factual = /\b(?:because|since|having|whose|which|where|previously|already|I have|I've|I had|I (?:led|built|used|developed|achieved|trained|worked|designed|implemented)|my (?:experience|background|work|expertise|track record)|(?:prior|extensive|professional) experience|years of (?:[\w/-]+ ){0,5}experience|(?:is|are|was|were|has|have) (?:known|recognized|certified|leading|won|been))\b|https?:\/\//i;
  for (const sentence of sentences(answer)) {
    const workplace = /^At ([^,.!?]{2,90}),\s+/i.exec(sentence);
    const postedWorkplace = strategy === 'motivation' && workplace && jobSources.some((source) =>
      ` ${canonicalText(source).replace(/[^\p{L}\p{N}]+/gu, ' ')} `.includes(` ${canonicalText(workplace[1]!).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `));
    const body = (postedWorkplace && workplace ? sentence.slice(workplace[0].length) : sentence).replace(/’/g, "'");
    const interest = strategy === 'motivation' ? interestFrame.exec(body) : null;
    const frame = interest ?? prospectiveFrame.exec(body);
    if (!frame) {
      historical.push(sentence);
      continue;
    }
    const subject = body.slice(frame[0].length);
    const bridge = strategy === 'motivation' && /^(?:like to )?(?:bring|apply|use|draw on) (?:this|that|the same|these|those) (?:experience|approach|skills|background)(?: (?:to|in) (.+)| (here[.!]?))$/i.exec(subject);
    if (bridge) {
      if ((bridge[2] || matchesTopic(bridge[1] ?? '')) && !factual.test(subject) && !measures(subject).length) bridges.push(sentence);
      else rejected.push(sentence);
      continue;
    }
    const namedInterest = interest?.[1];
    const pastLink = strategy === 'motivation' ?
      /^(.+?) because (I(?:'ve | (?:have|worked|built|developed|designed|used|implemented|maintained|ran|evaluated|led) ).+)$/i.exec(subject) : null;
    // Ground a past-work clause separately even when it shares a sentence with a reason for applying.
    const reason = (pastLink?.[1] ?? subject).replace(/\bbecause of the (?:opportunity|chance) to\b/i, ' ');
    const topic = reason.replace(/^(?:(?:the (?:opportunity|chance) to|this (?:role|position)|(?:working|contributing) (?:on|to)|(?:help(?:ing)?|support(?:ing)?|contribut(?:e|ing)) (?:to )?)\s*)+/i, '').trim();
    const employerOpportunity = /^the (?:opportunity|chance) at ([^.!?,]{1,90}?) to\s+(.+)$/i.exec(reason);
    const matchesPosting = (!namedInterest || matchesTopic(namedInterest)) && (employerOpportunity ?
      matchesTopic(employerOpportunity[1]!) && matchesTopic(employerOpportunity[2]!) : matchesTopic(reason) || matchesTopic(topic));
    if (factual.test(reason) || /^https?:/i.test(reason) ||
      strategy === 'motivation' && (!matchesPosting || measures(reason).length > 0)) rejected.push(sentence);
    else {
      prospective = true;
      if (pastLink) {
        historical.push(pastLink[2]!);
        linked = true;
      }
    }
  }
  if (bridges.length && (!prospective || !historical.length)) rejected.push(...bridges);
  return { historical: historical.join(' '), rejected, prospective, linked: linked || bridges.length > 0 && !rejected.length };
}

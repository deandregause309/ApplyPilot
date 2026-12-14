import { normalizeText } from '../classification/TextNormalizer';
import { technology } from '../classification/SavedAnswerContext';

export function generalKnowledgeQuestion(question: { originalQuestion: string; category: string }) {
  const text = normalizeText(question.originalQuestion);
  // General definitions can be answered without sharing applicant details.
  return question.category === 'Custom questions' && /^(?:what (?:is|are)|how does|why is)\b/.test(text) &&
    !/\b(?:you|your|applicant|candidate|employer|experience|qualification|eligibility)\b/.test(text);
}

export function usesApplicantVoice(answer: string) {
  return /\b(?:I|my|me|mine|we|our|us|you|your|applicant|candidate)\b/i.test(answer) || /https?:\/\/|\bwww\./i.test(answer);
}

export function asksAboutCurrentDecisions(question: string) {
  return /\b(?:what|which)\b.{0,70}\bare you (?:weighing|considering|evaluating)\b.{0,25}\b(?:right now|currently|at the moment)\b/
    .test(normalizeText(question));
}

export function describesCurrentDecisions(source: string) {
  return /\b(?:i am|i m|we are|we re) (?:currently |still )?(?:weighing|considering|evaluating)\b|\b(?:currently|right now) (?:weighing|considering|evaluating)\b|\b(?:my|our) current (?:options|alternatives|trade offs) (?:are|include)\b/
    .test(normalizeText(source));
}

export function unsupportedEmployer(answer: string, sources: readonly string[]) {
  const cited = sources.map(normalizeText);
  const employer = /\b(?:[Aa]t|[Ee]mployed by|[Ww]orked for|[Ww]orking for|[Rr]ole with) ((?:[A-Z][\p{L}\d&'-]* ){0,4}(?:Technologies|Systems|Solutions|Company|Inc|Corp|LLC|Ltd|Group|Labs))\b/gu;
  return [...answer.matchAll(employer)].some(([, name]) => {
    if (!name) return false;
    const normalized = normalizeText(name);
    return !cited.some((text) => ` ${text} `.includes(` ${normalized} `));
  });
}

export function asksForIncidentReview(question: string) {
  const text = normalizeText(question);
  return /\b(?:incident|outage|postmortem|post incident)\b/.test(text) && /\b(?:root cause|systemic fix|incident review)\b/.test(text);
}

export function incidentEvidence(question: string, source: string) {
  if (!asksForIncidentReview(question)) return { confirmed: 0, missing: [] };
  const prompt = normalizeText(question);
  const text = normalizeText(source);
  const event = /\b(?:incident|outage|post ?mortem|production (?:failures?|troubleshooting|issues?)|(?:service|production|customer) degradation|downtime|operational (?:disruption|debrief)|after action review)\b/.test(text);
  const review = /\b(?:led|owned|facilitated|ran|chaired|conducted|coordinated|drove)\b.{0,60}\b(?:review|debrief|post ?mortem)\b/.test(text);
  const cause = /\b(?:root cause (?:was|of)|caused by|traced\b.{0,65}\bto|triggered by|due to|resulted from|isolated (?:an? |the )?(?:[\w-]+ ){0,5}(?:retry loop|deadlock|race condition|memory leak)|(?:isolated|identified|pinpointed|diagnosed)\b.{1,85}\b(?:as the cause|as the trigger))\b/.test(text);
  const fix = /\b(?:implemented|introduced|added|changed|capped|capping|replaced|redesigned|standardized|enforced|automated|limited|rolled out)\b.{0,100}\b(?:policy|checks?|guards?|fallback|limits?|controls?|alerts?|monitoring|workflow|validation|tests?|threshold|queue|rules?|prevention|retries)\b|\b(?:systemic fix|permanent fix|prevented recurrence)\b/.test(text);
  const missing = [
    ...(!event ? ['Identify the production incident whose review you led.'] : []),
    ...(/\b(?:you led|your role)\b/.test(prompt) && !review ? ['Describe your role in leading the incident review or operational debrief.'] : []),
    ...(/\broot cause\b/.test(prompt) && !cause ? ['State the verified root cause of the same incident.'] : []),
    ...(/\bsystemic fix\b/.test(prompt) && !fix ? ['Describe the systemic fix made to prevent that incident from recurring.'] : []),
  ];
  return { confirmed: event ? Number(event) + Number(review) + Number(cause) + Number(fix) : 0, missing };
}

export function missingIncidentFacts(question: string, sources: readonly string[]) {
  if (!asksForIncidentReview(question)) return;
  const best = sources.map((source) => incidentEvidence(question, source)).sort((a, b) => a.missing.length - b.missing.length)[0]
    ?? incidentEvidence(question, '');
  return best.missing.length ? best.missing.join(' ') : undefined;
}

export function isDocumentedExperience(question: string, source: string) {
  const prompt = normalizeText(question);
  if (asksForIncidentReview(question)) {
    return !missingIncidentFacts(question, [source]);
  }
  if (/\b(?:self service|operate independently)\b/.test(prompt) && /\b(?:built|build|automation|tool|platform capability)\b/.test(prompt)) {
    return /\b(?:built|designed|created|implemented|automated|developed)\b/i.test(source) &&
      /\b(?:self[- ]service|independent\w*|without help|without assistance)\b/i.test(source) &&
      /\b(?:because|manual|depended|needed|problem|reliant|bottleneck)\b/i.test(source) &&
      /\b(?:reduced|improved|verified|measured|adopted|saved|confirmed)\b/i.test(source);
  }
  if (/\b(?:security|compliance)\b/.test(prompt) && /\b(?:guardrails?|controls?|approval gates?)\b/.test(prompt)) {
    return /\b(?:implemented|built|enforced|configured|blocked|required|enabled)\b/i.test(source) &&
      /\b(?:iam|rbac|least[- ]privilege|encrypt\w*|segmentation|secrets management|policy checks?|audit logging)\b/i.test(source) &&
      /\b(?:guardrails?|policy checks?|automated|blocked|prevented|enforced)\b/i.test(source);
  }
  if (/\b\d{1,2}[+]?\s+years?\b/i.test(question) && /\bexperience\b/i.test(question) &&
    ([...question.toLowerCase().matchAll(technology)].length || /\bGo\b/.test(question))) {
    return /\b(?:production|launched|shipped|deployed)\b/i.test(source) && supportsRequestedExperience(question, [source]);
  }
  return false;
}

function requestedTechnologies(question: string) {
  const requested = new Set([...question.toLowerCase().matchAll(technology)].map(([name]) => name === 'golang' ? 'go' : name));
  if (/\bGo\b(?!\s+(?:to|live|ahead|through|back|for|with|into)\b)/.test(question)) requested.add('go');
  return [...requested];
}

const namesTechnology = (value: string, name: string) => name === 'go' ?
  /\bGolang\b/i.test(value) || /\bGo\b(?!\s+(?:to|live|ahead|through|back|for|with|into)\b)/.test(value) :
  [...value.toLowerCase().matchAll(technology)].some(([term]) => term === name);

export function relatesToRequestedExperience(question: string, answer: string) {
  const requested = requestedTechnologies(question);
  return !/\bexperience\b/i.test(question) || !requested.length || requested.some((name) => namesTechnology(answer, name));
}

export function asksForTechnologyExperience(question: string) {
  return /\bexperience\b/i.test(question) && requestedTechnologies(question).length > 0;
}

export function supportsRequestedExperience(question: string, sources: readonly string[]) {
  const minimum = /\b(\d{1,2})\s*(?:\+|or more)?\s+years?\b/i.exec(question);
  const requested = requestedTechnologies(question);
  if (!minimum || !requested.length || !/\bexperience\b/i.test(question)) return true;
  const years = Number(minimum[1]);
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const passages = sources.flatMap((source) => source.split('\n').flatMap((line) =>
    Array.from(segmenter.segment(line), ({ segment }) => segment)));
  const supports = (name: string) => passages.some((passage) => {
    if (!namesTechnology(passage, name)) return false;
    if (/\bproduction\b/i.test(question) && !/\b(?:production|live service|shipped|deployed)\b/i.test(passage)) return false;
    const duration = [...passage.matchAll(/\b(\d{1,2})\s*\+?\s+years?\b/gi)].some((match) => Number(match[1]) >= years);
    const range = [...passage.matchAll(/(?:\b(?:from|during|since)\s+|^\s*[-•*]?\s*)(\b(?:19|20)\d{2})\s*(?:[-–—]|to)\s*((?:19|20)\d{2})\b/gi)]
      .some((match) => Number(match[2]) - Number(match[1]) >= years);
    return duration || range;
  });
  return /\bor\b/i.test(question) ? requested.some(supports) : requested.every(supports);
}

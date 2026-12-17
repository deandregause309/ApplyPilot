import { includesPhrase, normalizeText } from '../classification/TextNormalizer';
import { roleMotivationQuestion } from '../classification/FreeText';
import type { JobContext } from '../ats/JobContext';
import { technology } from '../classification/SavedAnswerContext';
import { resumeRelevance } from '../documents/ResumeContext';
import { evidenceRelevance, questionEvidenceParts } from '../documents/ResumeEvidence';

export function generalKnowledgeQuestion(question: { originalQuestion: string; category: string; answerablePrompt?: string }) {
  const text = normalizeText(question.answerablePrompt ?? question.originalQuestion);
  // General definitions can be answered without sharing applicant details.
  return (question.category === 'Custom questions' || question.category === 'General knowledge') && /^(?:what (?:is|are)|how does|why is)\b/.test(text) &&
    !/\b(?:you|your|applicant|candidate|employer|experience|qualification|eligibility)\b/.test(text);
}

export function prospectiveQuestion(question: { originalQuestion: string; category: string; answerablePrompt?: string },
  job?: Pick<JobContext, 'title' | 'company'>) {
  const wording = question.answerablePrompt ?? question.originalQuestion;
  const text = normalizeText(wording);
  if (/^(?:how would you (?!describe\b|rate\b|characterize\b|summari[sz]e\b|quantify\b)|what would you (?:do|try)\b|suppose\b|imagine (?:that |you\b))/.test(text) &&
    !/\b(?:years?|certif\w*|salary|compensation|visa|sponsor\w*|relocat\w*|your (?:past|previous|current))\b/.test(text)) return 'approach';
  if (roleMotivationQuestion(wording) || text.startsWith('why ') &&
    [job?.company, job?.title].some((name) => normalizeText(name) === text.slice(4))) return 'motivation';
}

export function researchFindingQuestion(question: string) {
  return /\b(?:discover(?:y|ies)|unexpected (?:finding|result)s?|research findings?)\b/i.test(question) &&
    /\b(?:computational|research|experiments?|methods?|data|analysis)\b/i.test(question);
}

export function asksForImplementationOutcome(question: string) {
  return /\b(?:develop(?:ed|ing)|optimi[sz]\w*|implement(?:ed|ing))\b/i.test(question) &&
    /\b(?:improv\w*|outcomes?|results?|impact)\b/i.test(question) &&
    /\b(?:describe|example|tell us|walk us through)\b/i.test(question);
}

const statedFinding = /\b(?:(?:found|discovered|identified|observed|revealed|showed|noticed|detected) that|(?:findings?|results?|discovery) (?:was|were) that)\b/i;
const observedPattern = /\b(?:identified|observed|detected|found|revealed|discovered|noticed) (?:an? |the )?(?:(?:systematic|statistically significant|significant|unexpected|consistent|strong|previously unknown) ){0,2}(?:pattern|association|correlation|relationship|finding|signal|(?:difference|concentration|trend|cluster) (?:in|of|between|among|across))\b/i;
const hasResearchFinding = (text: string) => statedFinding.test(text) || observedPattern.test(text);
const outcome = /\b(?:reduc(?:ed|tion|ing)|improv(?:ed|ement|ing)|increas(?:ed|e|ing)|decreas(?:ed|ing)|fell|dropped|sav(?:ed|ing)|cut(?:ting)?|shorten(?:ed|ing)|enabled|accelerated|from \d+.{1,30}to \d+)\b/i;
const implementation = /\b(?:using|by|via|with|trained|evaluated|benchmarked|partitioned|parallelized|vectorized|batched|profiled|fine[- ]tuned)\b/i;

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
  const employer = /\b(?:[Aa]t|[Ee]mployed by|[Ww]orked for|[Ww]orking for|[Rr]ole with) ([A-Z][\p{L}\d&'-]*(?:\s+(?!(?:I|My|We|Our)\b)[A-Z][\p{L}\d&'-]*){0,4})\b/gu;
  return [...answer.matchAll(employer)].find(([, name]) => {
    if (!name) return false;
    const normalized = normalizeText(name);
    return !cited.some((text) => ` ${text} `.includes(` ${normalized} `));
  })?.[0];
}

export function asksForIncidentReview(question: string) {
  const text = normalizeText(question);
  return /\b(?:incidents?|outages?|post ?mortems?|post incident)\b/.test(text) &&
    /\b(?:root causes?|systemic fix|incident review|post ?mortems?)\b/.test(text);
}

export function asksForGuardrails(question: string) {
  const text = normalizeText(question);
  return /\b(?:security|compliance)\b/.test(text) && /\b(?:guardrails?|controls?|approval gates?)\b/.test(text);
}

export function asksForSelfService(question: string) {
  const text = normalizeText(question);
  return /\b(?:self service|operate independently)\b/.test(text) && /\b(?:built|build|automation|tool|platform capability)\b/.test(text);
}

export function evidenceBlocks(text: string) {
  return text.split(/\n(?=\s*[-•▪*]\s+)/);
}

export function implementationEvidence(text: string) {
  const [heading, ...bullets] = evidenceBlocks(text);
  if (!heading || !bullets.length) return [text];
  const role = experienceHeading(heading);
  return [heading, ...bullets.map((bullet) => [role, bullet].filter(Boolean).join('\n'))];
}

function experienceHeading(text: string) {
  return text.split('\n').find((line) => /^[^|\n]{2,100}\|[^|\n]{2,100}$/.test(line.trim()) ||
    /^(?!\s*[-•▪*])[^.!?\n]{2,100}\s+(?:at|@)\s+[^.!?\n]{2,100}\(\s*(?:19|20)\d{2}.*\)\s*$/i.test(line));
}

export function relevantExperienceExcerpts(question: string, sources: readonly { id: string; text: string; section?: string }[], job = '') {
  const focus = asksForIncidentReview(question) ? 'incident' : asksForGuardrails(question) ? 'security' :
    asksForSelfService(question) ? 'automation' : undefined;
  if (!focus) {
    const work = sources.filter(({ id, section }) => /^R\d+$/.test(id) &&
      (!section || /work experience|projects|achievements|summary/i.test(section)));
    return [...new Map(questionEvidenceParts(question).slice(0, 5).flatMap((part) => work.flatMap(({ id, text }) =>
      implementationEvidence(text).filter((passage) => passage.length <= 1600).map((passage) => ({ id, text: passage,
        score: evidenceRelevance(passage, part), job: evidenceRelevance(passage, job) })))
      .filter(({ score }) => score > 0).sort((a, b) => b.score - a.score || b.job - a.job).slice(0, 3))
      .map(({ id, text }) => [text, { id, text }])).values()].slice(0, 6);
  }
  const ranked = sources.flatMap((source) => {
    if (source.section && !/work experience|projects/i.test(source.section)) return [];
    return implementationEvidence(source.text).flatMap((text) => {
      if (text.length > 850) return [];
      const score = focus === 'incident' ?
        8 * Number(/\b(?:incident reviews?|post[- ]?mortems?|operational debriefs?|root[- ]cause)\b/i.test(text)) +
        3 * Number(/\b(?:troubleshoot\w*|production (?:support|failures?)|outage|Datadog|CloudWatch)\b/i.test(text)) :
        focus === 'security' ?
          4 * (text.match(/\b(?:IAM|RBAC|segmentation|secrets management|Okta|SOC 2|policy checks?|least[- ]privilege|audit[- ]ready|encryption)\b/gi)?.length ?? 0) +
          2 * Number(/\b(?:monitoring|logging defaults?|automated tests?)\b/i.test(text)) :
          6 * Number(/\b(?:self[- ]service|independent\w*|(?:their|its) own)\b/i.test(text)) +
          3 * Number(/\b(?:deployment patterns?|reusable modules?|automated tests?|rollback workflows?|provision\w*)\b/i.test(text));
      return score > 0 ? [{ id: source.id, text, score, jobRelevance: resumeRelevance(text, job) }] : [];
    });
  }).sort((a, b) => b.score - a.score || b.jobRelevance - a.jobRelevance);
  const best = ranked[0]?.id;
  return ranked.filter(({ id }) => id === best).slice(0, 5).map(({ id, text }) => ({ id, text }));
}

export function draftFromExperienceExcerpts(question: string, excerpts: readonly { text: string }[]) {
  const incident = asksForIncidentReview(question);
  const controls = asksForGuardrails(question);
  const technical = asksForTechnologyExperience(question);
  if (!incident && !controls && !technical && !asksForSelfService(question)) return '';
  const action = /^(?:apply|applied|balance|build|built|chang(?:e|ed)|configure[ds]?|construct(?:ed)?|create[ds]?|deploy(?:ed)?|design(?:ed)?|develop(?:ed)?|enable[ds]?|enforce[ds]?|engineer(?:ed)?|establish(?:ed)?|facilitat(?:e|ed)|implement(?:ed)?|investigat(?:e|ed)|isolat(?:e|ed)|lead|led|maintain(?:ed)?|monitor(?:ed)?|operate[ds]?|provid(?:e|ed)|release[ds]?|ship(?:ped)?|support(?:ed)?|troubleshoot|troubleshot|wrote)\b/i;
  const relevant = incident ? /\b(?:incident reviews?|operational debriefs?|root[- ]cause|outage|troubleshoot\w*|post[- ]?mortems?|Datadog|CloudWatch|logging defaults?|production failures?|retry (?:loop|limit)|dead[- ]letter|replay test)\b/i :
    controls ? /\b(?:IAM|RBAC|segmentation|secrets management|Okta|SOC 2|least[- ]privilege|policy checks?|Datadog|CloudWatch|logging defaults?|encryption)\b/i :
      /\b(?:self[- ]service|independent\w*|(?:their|its) own|reusable deployment|provision\w*)\b/i;
  const roleContext = /^At [^,]{2,100},\s+/i;
  const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  const statements = excerpts.flatMap(({ text }) => {
    const [, ...bullets] = evidenceBlocks(text);
    return (bullets.length ? bullets : [text]).flatMap((bullet) => {
      const normalized = bullet.replace(/^\s*(?:work experience|professional experience|employment history|projects)\s*\r?\n/i, '')
        .replace(/^\s*[-•▪*]\s+/, '').replace(/\s+/g, ' ').trim();
      const lines = Array.from(segmenter.segment(normalized), ({ segment }) => segment)
        .flatMap((sentence) => sentence.split(/;\s+/)).map((statement) => statement.trim().replace(/[.!?]$/, ''));
      const describesRelevantAction = (line: string) => action.test(line.replace(roleContext, '').replace(/^I\s+/i, '')) &&
        (technical ? relatesToRequestedExperience(question, line) : relevant.test(line));
      const first = lines.findIndex(describesRelevantAction);
      if (first < 0) return [];
      const followup = incident ? /\b(?:retry|dead[- ]letter|replay test|caus\w*)\b/i :
        controls ? /\b(?:\bchecks? blocked|(?:required|enforced) encryption|deploy without manual approval)\b/i :
          /\b(?:verified|confirmed|observed|provisioning time|without (?:help|assistance)|independently)\b/i;
      return lines.slice(first).filter((line, index) => index === 0 || describesRelevantAction(line) || !technical && followup.test(line));
    });
  });
  const heading = excerpts.map(({ text }) => experienceHeading(text)).find(Boolean);
  const employer = !technical && heading?.match(/^([^|]{2,100})\|\s*[^|]+\b(?:engineer|developer|manager|architect|analyst|consultant|administrator|director|specialist)\b/i)?.[1]?.trim();
  return [...new Set(statements)].slice(0, technical ? 3 : 6).map((statement, index) => {
    const context = roleContext.exec(statement)?.[0] ?? (index === 0 && employer ? `At ${employer}, ` : '');
    const firstPerson = statement.replace(roleContext, '').replace(action, (verb) => 'I ' + verb.toLowerCase());
    return context + firstPerson + '.';
  }).join(' ');
}

export function missingGuardrailDetails(question: string, answer: string) {
  if (!asksForGuardrails(question)) return;
  const prompt = normalizeText(question);
  const normalized = normalizeText(answer);
  const concreteControl = /\b(?:iam|rbac|vpcs?|okta|auth0|sso|mfa|datadog|cloudwatch|cloudtrail|vault|network policies|policy checks|public storage|encryption before deployment|key rotation|identity federation|service accounts?|pipeline checks|automated checks|allowlists?|firewall rules?|security groups?|audit trails?|soc 2|iso 27001)\b/g;
  if ([...normalized.matchAll(concreteControl)].some(([detail]) => !includesPhrase(prompt, detail))) return;
  const describesMechanism = /\b(?:blocked|limited|restricted|encrypted|segmented|isolated|scoped|rotated|rejected|recorded) (?:[\w-]+\s+){1,5}[\w-]+\b/.test(normalized) ||
    /\b(?:enforced|required|checked|validated|tested|verified)\b.{5,80}\b(?:in|at|before|through|using|with)\b.{6,}/.test(normalized);
  if (!describesMechanism) return 'Describe a documented implementation detail, such as the control’s scope, mechanism or enforcement point.';
}

export function incidentEvidence(question: string, source: string) {
  if (!asksForIncidentReview(question)) return { confirmed: 0, specificEvent: false, missing: [] };
  const prompt = normalizeText(question);
  const text = normalizeText(source);
  const related = /\b(?:incidents?|outages?|post ?mortems?|production (?:failures?|troubleshooting|issues?)|(?:service|production|customer) degradation|downtime|operational (?:disruption|debrief)|after action review)\b/.test(text);
  const event = /\b(?:an?|the|one|this|that|following|after|during)\b(?: [\w-]+){0,5} (?:incident(?! reviews?)|outage|downtime|(?:production|service|customer) degradation|production failure|operational disruption)\b/.test(text) ||
    /\b(?:service|production|customer) degradation\b/.test(text);
  const review = /\b(?:lead|led|owned|facilitated|ran|chaired|conducted|coordinated|drove)\b.{0,60}\b(?:reviews?|debriefs?|post ?mortems?)\b/.test(text);
  const cause = /\b(?:root cause was\b.{3,}|caused by|traced\b.{0,65}\bto|triggered by|due to|resulted from|(?:isolated|identified|pinpointed|diagnosed)\b.{1,85}\b(?:as (?:the )?(?:root )?cause|as (?:the )?trigger)|isolated (?:an? |the )?(?:[\w-]+ ){0,5}(?:retry loop|deadlock|race condition|memory leak))\b/.test(text);
  const fix = /\b(?:implemented|introduced|added|changed|capped|capping|replaced|redesigned|standardized|enforced|automated|limited|rolled out)\b.{0,100}\b(?:policy|checks?|guards?|fallback|limits?|controls?|alerts?|monitoring|workflow|validation|tests?|threshold|queue|rules?|prevention|retries)\b|\b(?:systemic|permanent) fix (?:was|involved)\b.{8,}/.test(text);
  const missing = [
    ...(!event ? ['Identify the production incident whose review you led.'] : []),
    ...(/\b(?:you led|your role)\b/.test(prompt) && !review ? ['Describe your role in leading the incident review or operational debrief.'] : []),
    ...(/\broot cause\b/.test(prompt) && !(event && cause) ? ['State the verified root cause of the same incident.'] : []),
    ...(/\bsystemic fix\b/.test(prompt) && !(event && fix) ? ['Describe the systemic fix made to prevent that incident from recurring.'] : []),
  ];
  return { confirmed: related ? 1 + Number(review) + Number(event && cause) + Number(event && fix) : 0, specificEvent: event, missing };
}

export function missingIncidentFacts(question: string, sources: readonly string[]) {
  if (!asksForIncidentReview(question)) return;
  const entries = incidentAccounts(sources);
  const best = entries.map((source) => incidentEvidence(question, source)).sort((a, b) => a.missing.length - b.missing.length)[0]
    ?? incidentEvidence(question, '');
  return best.missing.length ? best.missing.join(' ') : undefined;
}

export function incidentAccounts(sources: readonly string[]) {
  return sources.flatMap((source) => source.split(/\n\s*\n/).flatMap((paragraph) => {
    const accounts: string[] = [];
    const role = experienceHeading(paragraph);
    const blocks = evidenceBlocks(paragraph).flatMap((block) =>
      block.split(/(?<=[.!?])\s+(?=(?:In|During|For|After) (?:another|a separate|an unrelated)\b|Separately,)/i));
    for (const block of blocks) {
      const previous = accounts.at(-1);
      const continuation = /^\s*[-•▪*]\s+(?:(?:its|the) root cause\b|the (?:same incident|review|outage)\b|(?:after|following|to prevent recurrence of) (?:that|the same) (?:incident|outage)\b|to prevent (?:a )?recurrence\b)/i;
      if (previous && continuation.test(block) && /\b(?:incident|outage|debrief|postmortem)\b/i.test(previous)) {
        accounts[accounts.length - 1] += '\n' + block;
      } else accounts.push(role && !block.includes(role) ? role + '\n' + block : block);
    }
    return accounts;
  }));
}

export function isDocumentedExperience(question: string, source: string) {
  if (asksForIncidentReview(question) || asksForSelfService(question) || asksForGuardrails(question) ||
    (researchFindingQuestion(question) || asksForImplementationOutcome(question) || systemQuestionComponents(question).length > 0) &&
      missingExperienceDetails(question, source, [source]).length === 0) {
    return hasRelevantExperience(question, source);
  }
  if (/\b\d{1,2}[+]?\s+years?\b/i.test(question) && /\bexperience\b/i.test(question) &&
    ([...question.toLowerCase().matchAll(technology)].length || /\bGo\b/.test(question))) {
    return /\b(?:production|launched|shipped|deployed)\b/i.test(source) && supportsRequestedExperience(question, [source]);
  }
  return false;
}

function selfServiceDetails(question: string, answer: string, source: readonly string[]) {
  const prompt = normalizeText(question);
  if (!asksForSelfService(question)) return [];
  const describesHandoff = (text: string) => /\b(?:self service|independent\w*|without (?:help|assistance|relying|platform support)|(?:on )?(?:their|its) own)\b/.test(normalizeText(text));
  const describesTeam = (text: string) => /\b(?:teams?|developers?|engineers?|operators?|users?|consumers?|analysts?)\b/i.test(text);
  const missing: string[] = [];
  if (/\b(?:independently|another team|self service)\b/.test(prompt) &&
    (!describesHandoff(answer) || !describesTeam(answer) || !source.some((text) => describesHandoff(text) && describesTeam(text)))) {
    missing.push('Identify who used the automation and how they operated independently.');
  }
  const problem = /\b(?:manual (?:work|set ?up|provision\w*|deploy\w*|release\w*|requests?|approvals?|steps?)|depend\w* on|reli(?:ed|es|ance) on|blocked|bottleneck|wait\w* for|before this|original problem|previously|interrupt\w*|pain point|had to (?:request|ask|wait))\b/i;
  if (/\bwhat was the problem\b/.test(prompt) && (!problem.test(answer) || !source.some((text) => describesHandoff(text) && problem.test(text)))) {
    missing.push('Describe the original problem or dependency that the automation addressed.');
  }
  const describesResult = (text: string) => /\b(?:saved|adopted|verified|measured|confirmed|reduced|improved|avoided|from \d+ .+ to \d+|demonstrated|successfully)\b.{0,100}\b(?:handoff|provision\w*|self service|automation|set ?up|environment|deploy\w*|release|sandbox|setup|independent\w*|help)\b|\b(?:provision\w*|self service|automation|environment|deploy\w*|release|sandbox|setup|handoff)\b.{0,60}\b(?:adopted|reduced|improved|saved|verified|confirmed|took|fell)\b/.test(normalizeText(text)) ||
    describesTeam(text) && /\b(?:created|provisioned|deployed|launched|operated|set up|managed|used|ran)\b.{0,100}\b(?:without (?:help|assistance|support)|on (?:their|its) own|independently)\b/.test(normalizeText(text));
  if (/\b(?:how did (?:you|your team) know|measure success|how did you verify)\b/.test(prompt) &&
    (!describesResult(answer) || !source.some((text) => describesHandoff(text) && describesResult(text)))) {
    missing.push('Describe how you verified that the team could use the automation independently.');
  }
  return missing;
}

export function hasRelevantExperience(question: string, answer: string) {
  const components = systemQuestionComponents(question);
  if (components.length) return components[0]!.matches(answer);
  if (asksForGuardrails(question)) return !missingGuardrailDetails(question, answer);
  if (asksForIncidentReview(question)) {
    return incidentEvidence(question, answer).specificEvent ||
      /\b(?:troubleshoot\w*|monitor\w*|alert\w*|investigat\w*|corrective actions?)\b.{5,110}\b(?:with|using|in|for|of|by|production|service|failures?|defects?|errors?)\b/i.test(answer);
  }
  if (asksForSelfService(question)) {
    return /\b(?:automat\w*|self[- ]service|reusable modules?|provision\w*|infrastructure as code|deployment pipelines?)\b/i.test(answer) &&
      hasSpecificDetail(question, answer);
  }
  if (researchFindingQuestion(question)) return hasResearchFinding(answer);
  const machineLearning = /\b(?:machine[- ]learning|ml|model[- ](?:training|evaluation|validation|scoring|serving)|trained|fine[- ]tun\w*|inference|classification models?|predictive analytics|behavioral segmentation)\b/i;
  if (asksForImplementationOutcome(question) && /\b(?:machine[- ]learning|ml)\b/i.test(question)) {
    return machineLearning.test(answer) &&
      /\b(?:optimiz\w*|develop\w*|implement\w*|replac\w*|design\w*|built|train\w*|normaliz\w*|partition\w*|paralleliz\w*|batch\w*|vectoriz\w*|refactor\w*|index\w*|tun\w*)\b/i.test(answer) &&
      hasSpecificDetail(question, answer);
  }
  return !/^(?:describe|walk us through|tell us about|share (?:an|a) example|give (?:us )?(?:an|a) example)\b/.test(normalizeText(question)) ||
    hasSpecificDetail(question, answer);
}

function hasSpecificDetail(question: string, answer: string) {
  const prompt = new Set(normalizeText(question).split(' '));
  const prose = /^(?:after|also|another|because|before|both|done|during|each|even|from|have|into|like|more|most|once|only|other|ourselves|over|said|since|some|such|than|that|their|them|then|there|these|they|this|those|through|together|upon|very|were|what|when|where|which|while|will|with|within|would|your)$/;
  const narrative = /^(?:about|achiev\w*|actually|also|application|apply|approach|automation|because|been|being|build|built|capability|create\w*|deliver\w*|describe|design\w*|develop\w*|directly|enable\w*|example|experiences?|help\w*|identify\w*|implement\w*|independent\w*|operat\w*|outcomes?|platform|practical|projects?|provided|relevant|responsib\w*|results?|service|specific\w*|solution|success\w*|team|things?|tools?|using|worked?|workflow|would)$/;
  return normalizeText(answer).split(' ').some((word) => word.length > 3 && !prompt.has(word) && !prose.test(word) && !narrative.test(word));
}

export function missingExperienceDetails(question: string, answer: string, sources: readonly string[]) {
  const components = systemQuestionComponents(question);
  if (components.length) return components.filter(({ matches }) => !matches(answer)).map(({ prompt }) => prompt);
  if (asksForIncidentReview(question)) {
    const best = incidentAccounts(sources).map((source) => incidentEvidence(question, source))
      .sort((a, b) => a.missing.length - b.missing.length)[0] ?? incidentEvidence(question, '');
    const gaps = new Set([...best.missing, ...incidentEvidence(question, answer).missing]);
    return [...gaps];
  }
  if (asksForSelfService(question)) return selfServiceDetails(question, answer, sources.map((source) => implementationEvidence(source).join(' ')));
  if (researchFindingQuestion(question) && (!hasResearchFinding(answer) ||
    !/\b(?:experiment\w*|analys[ei]s|analy[sz]\w*|evaluat\w*|test\w*|compar\w*|measur\w*|simulation\w*|computational)\b/i.test(answer))) {
    return ['Describe the documented finding and the analysis or experiment that produced it.'];
  }
  if (asksForImplementationOutcome(question)) {
    const scale = /\b(?:large[- ]scale|big data|large (?:data(?:\s*sets?)?|volumes?)|at scale)\b/i;
    return [
      ...(!implementation.test(answer) ? ['Describe the documented method or optimization you used.'] : []),
      ...(scale.test(question) && !scale.test(answer) && !/\b(?:\d[\d,.]*\s*(?:million|billion|thousand|gb|tb|rows|records)|distributed|partition\w*|batch\w*|parallel\w*)\b/i.test(answer) ?
        ['Explain the documented data scale or how the pipeline handled it.'] : []),
      ...(!outcome.test(answer) ? ['State the documented result for that same work.'] : []),
    ];
  }
  const missing = missingGuardrailDetails(question, answer);
  return missing ? [missing] : [];
}

function systemQuestionComponents(question: string) {
  const model = /\b(?:models?|llms?|large language models?)\b/i;
  const change = /\b(?:switch\w*|chang\w*|migrat\w*|replac\w*|upgrad\w*|transitio\w*|swapp?\w*)\b/i;
  const evaluation = /\b(?:measur\w*|evaluat\w*|test\w*|scor\w*|assess\w*|verif\w*|benchmark\w*|compar\w*)\b/i;
  const criteria = /\b(?:readiness|criteria|acceptance|pass(?:ed|ing)?|thresholds?|release gates?|baselines?)\b/i;
  const llm = /\b(?:llms?|large language models?)\b/i;
  const production = /\b(?:production|deploy\w*|launch\w*|shipp\w*|live (?:service|system))\b/i;
  if (llm.test(question) && production.test(question) && /\b(?:expect\w*|actual behavior|gaps?)\b/i.test(question)) return [
    { prompt: 'Describe the documented LLM system and what was deployed.', matches: (text: string) => llm.test(text) && production.test(text) },
    { prompt: 'Explain the expected behavior and what worked.', matches: (text: string) => /\b(?:expect\w*|intended|as designed|met (?:the |our )?(?:goal|target|criteria))\b/i.test(text) },
    { prompt: 'Describe the observed gap between expected and actual behavior.', matches: (text: string) =>
      /\b(?:gaps?|shortfalls?|unexpected\w*|fail\w*|inconsisten\w*|fell short|missed|instead|worse|regress\w*|however)\b/i.test(text) },
    ...(evaluation.test(question) ? [{ prompt: 'Explain how you measured the difference.', matches: (text: string) =>
      evaluation.test(text) && /\b(?:cases?|queries|samples?|rates?|latenc\w*|accuracy|scores?|sets?|baseline|traces?|logs?|rubric)\b/i.test(text) }] : []),
  ];
  if (model.test(question) && change.test(question) && /\b(?:production|regressions?|readiness|migrat\w*)\b/i.test(question)) return [
    { prompt: 'Describe the documented model change and its production context.', matches: (text: string) => model.test(text) && change.test(text) },
    ...(/\b(?:readiness|criteria|decid\w*|ready)\b/i.test(question) ? [
      { prompt: 'State the documented criteria used to decide whether the replacement was ready.', matches: (text: string) => criteria.test(text) && evaluation.test(text) },
    ] : []),
    ...(/\bregressions?\b/i.test(question) ? [
      { prompt: 'Explain how regressions were verified or handled.', matches: (text: string) => /\b(?:regress\w*|rollback|comparison|compared|degrad\w*)\b/i.test(text) && evaluation.test(text) },
    ] : []),
  ];
  const metrics = /\b(?:accurac\w*|consisten\w*|quality|correctness|agreement|precision|recall|pass rate)\b/i;
  const method = /\b(?:reference|ground truth|held[- ]out|test (?:set|cases?|suite)|datasets?|rubric|baselines?|repeated runs?|scored|scoring|judg\w*|labels?|human review)\b/i;
  if (/\b(?:prompt|context window)\b/i.test(question) && /\b(?:context|retriev\w*|examples|tokens)\b/i.test(question) &&
    /\b(?:decid\w*|cho(?:se|ose|ice)|select\w*|includ\w*|exclud\w*|pick\w*|trade[- ]offs?)\b/i.test(question)) {
    return [
      { prompt: 'Describe the documented prompt and the context selection decision.', matches: (text: string) =>
        /\b(?:prompt|context window)\b/i.test(text) && /\b(?:select\w*|chos\w*|includ\w*|exclud\w*|retriev\w*|filter\w*|rank\w*|truncat\w*|limit\w*)\b/i.test(text) },
      ...(evaluation.test(question) ? [{ prompt: 'Explain how you evaluated that decision.', matches: (text: string) =>
        evaluation.test(text) && method.test(text) }] : []),
    ];
  }
  if (evaluation.test(question) && /\b(?:dataset|test set)\b/i.test(question) && /\b(?:score|metric|measure)\b/i.test(question)) return [
    { prompt: 'Explain what the documented evaluation measured and how it scored responses.', matches: (text: string) =>
      evaluation.test(text) && (metrics.test(text) || /\b(?:scored|rubric|reference answers?|criteria)\b/i.test(text)) },
    { prompt: 'State the documented origin of the evaluation data.', matches: (text: string) =>
      /\b(?:dataset|test set|test suite|examples?|questions?)\b.{0,90}\b(?:from|sampled|collected|sourced|historical|de[- ]identified|labeled|internal)\b/i.test(text) },
  ];
  if (evaluation.test(question) && metrics.test(question) && /\b(?:agents?|agentic|multi[- ]step|pipelines?|workflows?|systems?|llms?|models?)\b/i.test(question)) return [
    { prompt: 'Explain the documented evaluation method and what it measured.', matches: (text: string) => evaluation.test(text) && method.test(text) },
    ...(/\b(?:consistency|repeatability|multi[- ]step|each step|across steps)\b/i.test(question) ? [
      { prompt: 'Describe the documented consistency check across steps or repeated runs.', matches: (text: string) =>
        /\b(?:each step|per[- ]step|across steps|multi[- ]step|repeated runs?|agreement|variance|consistency|repeatability)\b/i.test(text) && evaluation.test(text) },
    ] : []),
  ];
  return [];
}

export function requiredAnswerComponents(question: string) {
  const system = systemQuestionComponents(question);
  if (system.length) return system.map(({ prompt }) => prompt);
  if (asksForIncidentReview(question) || asksForSelfService(question) || asksForImplementationOutcome(question) || researchFindingQuestion(question)) {
    return missingExperienceDetails(question, '', []);
  }
  return questionEvidenceParts(question).slice(1, 8);
}

function requestedTechnologies(question: string) {
  const requested = new Set(technologyNames(question));
  if (/\bGo\b(?!\s+(?:to|live|ahead|through|back|for|with|into)\b)/.test(question)) requested.add('go');
  return [...requested];
}

function technologyNames(text: string) {
  return [...text.replace(/\bTS\b/g, 'TypeScript').toLowerCase()
    .replace(/\bamazon web services\b/g, 'aws').replace(/\bpostgres\b/g, 'postgresql').matchAll(technology)]
    .map(([name]) => name === 'golang' ? 'go' : name);
}

const namesTechnology = (value: string, name: string) => name === 'go' ?
  /\bGolang\b/i.test(value) || /\bGo\b(?!\s+(?:to|live|ahead|through|back|for|with|into)\b)/.test(value) :
  technologyNames(value).includes(name);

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
  const yearWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const yearCount = new RegExp(`\\b(\\d{1,2}|${yearWords.join('|')})\\s*\\+?[- ]\\s*years?\\b`, 'gi');
  const supports = (name: string) => passages.some((passage) => {
    if (!namesTechnology(passage, name)) return false;
    if (/\bproduction\b/i.test(question) && !/\b(?:production|live service|shipped|deployed)\b/i.test(passage)) return false;
    const duration = [...passage.matchAll(yearCount)].some(([, count]) =>
      (Number(count) || yearWords.indexOf(count!.toLowerCase())) >= years);
    const employmentDates = /\b(?:I (?:worked|served|was employed|held a role) (?:as|at|with|for)|my (?:employment|tenure))\b/i.test(passage);
    const range = !employmentDates && [...passage.matchAll(/(?:\b(?:from|during|since)\s+|^\s*[-•*]?\s*)(\b(?:19|20)\d{2})\s*(?:[-–—]|to)\s*((?:19|20)\d{2})\b/gi)]
      .some((match) => Number(match[2]) - Number(match[1]) >= years);
    return duration || range;
  });
  return /\bor\b/i.test(question) ? requested.some(supports) : requested.every(supports);
}

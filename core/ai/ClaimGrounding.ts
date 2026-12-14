import { technology } from '../classification/SavedAnswerContext';

const connective = new Set(('a an the I me my we our to for of in and with on as at by or from that this it was were is are be being ' +
  'which what how has had have they their them these those there then so when while after before about through into during ' +
  'also where within could would can instead rather both such than whether if each ' +
  'did do does one case example work part same approach specifically overall context role result outcome').toLowerCase().split(' '));
const equivalent = new Map(Object.entries({ built: 'build', made: 'make', led: 'lead', ran: 'run', took: 'take', went: 'go', 'set-up': 'setup',
  'pre-deployment': 'deployment', 'post-mortem': 'postmortem', independently: 'independent', its: 'it', wrote: 'write', written: 'write' }));

function words(value: string) {
  return new Set((value.toLowerCase().match(/[a-z][a-z-]*/g) ?? []).filter((word) => !connective.has(word))
    .map((word) => (equivalent.get(word) ?? word.replace(/(?:ization|isation)$/, 'ize').replace(/ies$/, 'y').replace(/(?:ing|ed|es|s)$/, ''))
      .replace(/([b-df-hj-np-tv-z])\1$/, '$1').replace(/([a-z]{3})e$/, '$1')));
}

const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const measureUnit = '(?:%|pp\\b|x\\b|dollars?\\b|usd\\b|years?\\b|months?\\b|weeks?\\b|days?\\b|hours?\\b|minutes?\\b|seconds?\\b|ms\\b|engineers?\\b|people\\b|teams?\\b|incidents?\\b|deployments?\\b)';
const measurement = new RegExp(`(?<![\\w.])([$€£]?)(\\d[\\d,]*(?:\\.\\d+)?|${numberWords.join('|')})(\\+?)(?:\\s*(thousand|million|billion|[kmb])\\b)?(?:\\s*(${measureUnit}))?(?![\\w])`, 'gi');

function measures(value: string) {
  return [...value.replace(/\bpercentage points?\b/gi, 'pp').replace(/\bpercent\b/gi, '%').matchAll(measurement)].flatMap((match) => {
    const raw = match[2]!.toLowerCase();
    const written = numberWords.indexOf(raw);
    if (written >= 0 && !match[4] && !match[5]) return [];
    const unit = match[5]?.toLowerCase() ?? '';
    const currency = match[1] === '€' ? 'eur' : match[1] === '£' ? 'gbp' :
      match[1] || /^dollars?$|^usd$/.test(unit) ? 'usd' : unit === 'ms' ? unit : unit.replace(/s$/, '');
    return [JSON.stringify([written >= 0 ? written : Number(raw.replace(/,/g, '')), match[4]?.toLowerCase() ?? '', currency, match[3]])];
  });
}

function sentences(value: string) {
  return Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(value), ({ segment }) => segment.trim()).filter(Boolean);
}

export function omitsMeasuredResult(answer: string, source: string) {
  const used = new Set(measures(answer));
  return sentences(source).filter(isOutcomeSentence)
    .flatMap(measures).some((quantity) => !used.has(quantity));
}

function isOutcomeSentence(text: string) {
  return /\b(?:reduc\w*|improv\w*|saved|increas\w*|decreas\w*|cut|accelerat\w*|fell|grew|lower\w*|rais\w*)\b/i.test(text);
}

export function measuredOutcomeQuotes(source: string) {
  return sentences(source).filter((sentence) => sentence.length <= 550 && isOutcomeSentence(sentence) && measures(sentence).length > 0);
}

export function groundingWarning(answer: string, sources: readonly string[], oneExperience: boolean, matchSentences = false) {
  const terms = (value: string) => new Set([...value.toLowerCase().matchAll(technology)].map(([term]) => term));
  const sourceTerms = terms(sources.join('\n'));
  if ([...terms(answer)].some((term) => !sourceTerms.has(term))) return 'Remove technologies absent from the cited experience.';
  const claims = sentences(answer);
  const evidence = sources.map((text) => ({ vocabulary: words(text), phrases: sentences(text) }));
  const supportsMeasurements = (claim: string, source: (typeof evidence)[number]) => {
    const quantities = measures(claim);
    if (!quantities.length) return true;
    const subject = words(claim);
    return source.phrases.some((phrase) => {
      const documented = measures(phrase);
      if (!quantities.every((quantity) => documented.includes(quantity))) return false;
      // A metric must be stated alongside the same work or outcome. Copy its order when there is a before-and-after comparison.
      const phraseWords = words(phrase);
      return quantities.join('|') === documented.filter((quantity) => quantities.includes(quantity)).join('|') &&
        [...subject].every((word) => phraseWords.has(word));
    });
  };
  if (claims.some((claim) => !evidence.some((source) => supportsMeasurements(claim, source)))) {
    return 'Use only the exact measurements, dates, and durations recorded for the cited activity. Keep their order and units.';
  }
  const supports = (claim: string, source: (typeof evidence)[number]) => supportsMeasurements(claim, source) &&
    (matchSentences ? source.phrases.some((phrase) => {
      const vocabulary = words(phrase);
      return [...words(claim)].every((word) => vocabulary.has(word));
    }) : [...words(claim)].every((word) => source.vocabulary.has(word)));
  if (oneExperience ? !evidence.some((source) => claims.every((claim) => supports(claim, source))) :
    claims.some((claim) => !evidence.some((source) => supports(claim, source)))) {
    return 'Use the cited passage’s factual wording. Remove undocumented roles, actions, project details and outcomes. Keep one project or incident together.';
  }
}

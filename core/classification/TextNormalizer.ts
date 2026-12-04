export function normalizeText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/[’']/g, '').toLowerCase()
    .replace(/\be[\s_-]+mail\b/g, 'email').replace(/\blinked\s+in\b/g, 'linkedin')
    .replace(/\b(?:yrs?|yr)\b/g, 'years').replace(/\btel\b/g, 'telephone')
    .replace(/\bfirst[\s_-]*name\b/g, 'first name').replace(/\blast[\s_-]*name\b/g, 'last name')
    .replace(/\b(?:cannot|cant)\b/g, 'can not').replace(/\bdont\b/g, 'do not')
    .replace(/\barent\b/g, 'are not').replace(/\bisnt\b/g, 'is not')
    .replace(/\bdoesnt\b/g, 'does not').replace(/\bwillnt\b|\bwont\b/g, 'will not')
    .replace(/\((?:required|optional)\)\s*\**$/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export const words = (text: string) => text.split(' ').filter(Boolean);
export const includesPhrase = (text: string, phrase: string) => (' ' + text + ' ').includes(' ' + phrase + ' ');

export function semanticQualifiers(text: string) {
  return words(text).filter((word) => /^(now|current|currently|previous|past|future|later|minimum|maximum|legal|preferred|start|end|not|never|without|no|annual|monthly|hourly|weekly|least|most|before|after|only|or|and)$/.test(word)).sort().join(' ');
}

// One insertion, deletion, substitution or adjacent transposition. It never changes
// an explicit qualifier or compares unrelated multi-word questions.
export function minorTypo(left: string, right: string): boolean {
  if (left.length < 5 || right.length < 5 || Math.abs(left.length - right.length) > 1 ||
    semanticQualifiers(left) !== semanticQualifiers(right) || words(left).length !== words(right).length) return false;
  let index = 0;
  while (index < Math.min(left.length, right.length) && left[index] === right[index]) index++;
  if (left === right) return false;
  if (left.length > right.length) return left.slice(index + 1) === right.slice(index);
  if (right.length > left.length) return right.slice(index + 1) === left.slice(index);
  return left.slice(index + 1) === right.slice(index + 1) ||
    (left[index] === right[index + 1] && right[index] === left[index + 1] && left.slice(index + 2) === right.slice(index + 2));
}

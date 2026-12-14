import type { ScannedField } from '../../models/field';
import type { ScanResult } from '../../models/scanner';
import { normalizeText } from './TextNormalizer';

export const employerAIRestriction = 'The employer asks applicants to complete this application without AI.';

const aiTool = `(?:(?:generative )?ai(?: tools?| assistants?)?|artificial intelligence|chat ?gpt|large language models?|llms?)`;
const prohibition = new RegExp(String.raw`\b(?:(?<!\bwe )(?:do not|must not|should not|never) (?:use|rely on) (?:any )?${aiTool}|(?:avoid|without) (?:using |the use of )?${aiTool}|${aiTool} (?:use )?(?:is |are )?(?:not (?:allowed|permitted)|prohibited))\b`);
const applicationScope = /\b(?:applications?|while applying|when applying)\b/;

function hasProhibition(value: string | null | undefined, applicationWide: boolean) {
  return (value ?? '').split(/[.!?;\n]+/).some((sentence) => {
    const text = normalizeText(sentence);
    return prohibition.test(text) && (!applicationWide || applicationScope.test(text));
  });
}

function fieldText(field: ScannedField) {
  return [field.question, field.label, field.accessibleName, field.accessibleDescription, field.instructions, field.section];
}

export function questionBlocksAI(field: ScannedField) {
  return fieldText(field).some((text) => hasProhibition(text, false));
}

export function applicationBlocksAI(scan: ScanResult, manualJobDescription?: string) {
  return [scan.jobContext?.description?.value, scan.job?.description?.value, manualJobDescription].some((text) => hasProhibition(text, true)) ||
    scan.fields.some((field) => field.visible && fieldText(field).some((text) => hasProhibition(text, true)));
}

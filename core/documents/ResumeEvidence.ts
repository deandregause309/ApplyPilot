import { employmentPassages, resumeRelevance, resumeRoleHeading, type ResumeSection } from './ResumeContext';
import { technology } from '../classification/SavedAnswerContext';

const concepts = {
  automation: /\b(?:automat\w*|self[- ]serv\w*|reusable modules?|terraform|infrastructure as code|provision\w*|developer portals?|deployment pipelines?)\b/i,
  infrastructure: /\b(?:infrastructure|platforms?|cloud|kubernetes|containers?|networks?|terraform|aws|azure|gcp)\b/i,
  security: /\b(?:secur\w*|compliance|guardrails?|iam|rbac|least[- ]privilege|secrets?|encrypt\w*|policy[- ]as[- ]code|policy checks?|segmentation)\b/i,
  reliability: /\b(?:incidents?|outages?|post[- ]?mortems?|root cause|rca|troubleshoot\w*|(?:service|production) degradation|production (?:failures?|support|issues?)|downtime|on[- ]call|reliability|monitoring|alerting|(?:failure|defect) investigation|corrective actions?|preventive (?:changes?|improvements?)|operational debrief|after[- ]action review)\b/i,
  leadership: /\b(?:led|lead\w*|coordinat\w*|owned|mentored|managed|facilitat\w*|oversaw)\b/i,
  certifications: /\b(?:certif\w*|credentials?|licenses?)\b/i,
  results: /\b(?:reduc\w*|improv\w*|adoption|outcomes?|results?|verified|measur\w*|succeed\w*)\b/i,
};
type Concept = keyof typeof concepts;
const conceptNames = Object.keys(concepts) as Concept[];
const tags = (value: string) => conceptNames.filter((name) => concepts[name].test(value));

export interface ResumePassage {
  id: string;
  section: ResumeSection['section'];
  text: string;
  concepts: Concept[];
  employment?: { description: string; dates: string; title?: string; employer?: string };
  technologies?: string[];
  analysisTags?: string[];
  supplemental?: boolean;
}

const roleDates = /\b((?:(?:[A-Za-z]{3,9}\.?\s+|\d{1,2}[/.-])?(?:19|20)\d{2})\s*(?:[-–—]|to)\s*(?:(?:[A-Za-z]{3,9}\.?\s+|\d{1,2}[/.-])?(?:19|20)\d{2}|present|current))\b[\s)\]]*$/i;

export function indexResumeEvidence(sections: readonly ResumeSection[]): ResumePassage[] {
  const passages: ResumePassage[] = [];
  for (const { document, section, text } of sections) {
    if (document !== 'Resume') continue;
    let role: string | undefined;
    const paragraphs = section === 'Work experience' ? employmentPassages(text) : text.split(/\n\s*\n/);
    for (const paragraph of paragraphs) {
      const lines = paragraph.trim().split('\n');
      const heading = lines[0];
      const hasRoleHeading = section === 'Work experience' && heading && heading.length < 160 &&
        (roleDates.test(heading) || resumeRoleHeading.test(heading)) &&
        !/[.!?]$/.test(heading) && !/^\s*[-•*]/.test(heading);
      if (hasRoleHeading) {
        role = lines.shift();
        if (lines[0] && roleDates.test(lines[0].split('|')[0]!.trim())) role += '\n' + lines.shift();
      }
      else if (heading && heading.length < 120 && !/^\s*[-•▪*]\s+|[.!?]$/.test(heading) &&
        (/\b(?:at|@)\b.*\b(?:engineer|analyst|developer|manager|lead|consultant)\b/i.test(heading) ||
          /^(?:[\w&.'-]+ ){0,5}(?:engineer|analyst|developer|manager|lead|consultant)(?:\s|$)/i.test(heading))) role = undefined;
      const groups: string[] = [];
      for (const entry of lines.join('\n').trim().split(/\n(?=\s*[-•▪*]\s+)/)) {
        const previous = groups.at(-1);
        if (previous && /\b(?:incident|outage|debrief|post[- ]?mortem)\b/i.test(previous) &&
          /^\s*[-•▪*]\s+(?:the (?:review|incident|outage|debrief) (?:found|identified|revealed|led to)|(?:its|the) root cause was|following (?:that|the) (?:incident|outage|review)|to prevent (?:a )?recurrence)\b/i.test(entry)) {
          groups[groups.length - 1] += '\n' + entry.replace(/^\s*[-•▪*]\s+/, '');
        } else groups.push(entry);
      }
      for (const group of groups) {
        const excerpt = group.replace(/\s+/g, ' ').trim();
        if (!excerpt && !hasRoleHeading) continue;
        // Keep the complete document searchable. Split very long entries without discarding their tails.
        const chunks = excerpt.length <= 1600 ? [excerpt] : excerpt.match(/.{1,1550}(?:\s|$)|.{1,1550}/g) ?? [];
        for (const chunk of chunks) {
          const passage = [role, chunk.trim()].filter(Boolean).join('\n');
          if (!passage) continue;
          const dates = role?.split(/\n|\|/g).map((line) => line.trim().match(roleDates)?.[1]).find(Boolean);
          const identity = role?.match(/^(.+?)\s+(?:at|@)\s+(.+?)(?:\s+\(|\s+\||$)/i);
          const headingParts = role && resumeRoleHeading.test(role) ? role.split('\n', 1)[0]?.split('|', 2).map((part) => part.trim()) : undefined;
          const technologies = [...new Set([...passage.toLowerCase().matchAll(technology)].map(([name]) => name))];
          passages.push({ id: `R${passages.length + 1}`, section, text: passage, concepts: tags(passage),
            ...(role && dates ? { employment: { description: role, dates,
              ...(identity ? { title: identity[1], employer: identity[2] } : headingParts ? { employer: headingParts[0], title: headingParts[1] } : {}) } } : {}),
            ...(technologies.length ? { technologies } : {}),
          });
        }
      }
    }
  }
  return passages;
}

export function selectResumeEvidence(index: readonly ResumePassage[], question: string, job: string, limit: number,
  secondPass = false, priority: (passage: ResumePassage) => number = () => 0) {
  const sought = tags(question);
  const focus = /\b(?:incident|outage|post[- ]?mortem|systemic fix|root cause)\b/i.test(question) ? 'reliability' :
    /\b(?:guardrails?|compliance|least[- ]privilege)\b/i.test(question) ? 'security' :
      /\b(?:self[- ]service|automate|automation)\b/i.test(question) ? 'automation' : undefined;
  const matching = focus ? index.filter((passage) => passage.concepts.includes(focus)) : [];
  const weighted = (matching.length && !secondPass ? matching : index).map((passage) => ({ passage,
    relevance: priority(passage) + resumeRelevance(passage.text + ' ' + (passage.analysisTags ?? []).join(' '), question) +
      passage.concepts.filter((concept) => sought.includes(concept)).length * 6,
    roleRelevance: Math.min(3, resumeRelevance(passage.text, job)),
  })).sort((a, b) => b.relevance - a.relevance || b.roleRelevance - a.roleRelevance);
  const selected: ResumePassage[] = [];
  let remaining = Math.min(limit, secondPass ? 9200 : 5200);
  for (const { passage, relevance } of weighted) {
    if (selected.length >= (secondPass ? 14 : 7) || remaining <= 0) break;
    if (!secondPass && relevance === 0 && selected.length >= 3 || passage.text.length > remaining) continue;
    selected.push(passage);
    remaining -= passage.text.length;
  }
  return selected;
}

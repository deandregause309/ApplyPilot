export const sectionNames = ['Summary', 'Work experience', 'Skills', 'Projects', 'Education', 'Certifications',
  'Achievements', 'Publications', 'Languages', 'Other'] as const;
export type DocumentSection = (typeof sectionNames)[number];
const headings: Record<string, DocumentSection> = {
  summary: 'Summary', 'professional summary': 'Summary', profile: 'Summary', 'career summary': 'Summary', objective: 'Summary',
  experience: 'Work experience', employment: 'Work experience', 'work experience': 'Work experience',
  'professional experience': 'Work experience', 'employment history': 'Work experience',
  skills: 'Skills', 'technical skills': 'Skills', technologies: 'Skills', 'core competencies': 'Skills',
  projects: 'Projects', 'selected projects': 'Projects', education: 'Education', certifications: 'Certifications',
  licenses: 'Certifications', achievements: 'Achievements', awards: 'Achievements', publications: 'Publications', languages: 'Languages',
};
export function normalizeDocumentText(text: string) {
  return text.replace(/\r\n?/g, '\n').replace(/\0/g, '').replace(/[ \t]+$/gm, '').replace(/\n{4,}/g, '\n\n\n').trim();
}
export function documentSections(text: string) {
  const sections: { title: DocumentSection; text: string }[] = [];
  let title: DocumentSection = 'Other';
  let lines: string[] = [];
  for (const line of normalizeDocumentText(text).split('\n')) {
    const heading = headings[line.trim().replace(/:$/, '').toLowerCase()];
    if (heading && Object.hasOwn(headings, line.trim().replace(/:$/, '').toLowerCase())) {
      if (lines.some((part) => part.trim())) sections.push({ title, text: lines.join('\n').trim() });
      title = heading;
      lines = [];
    } else lines.push(line);
  }
  if (lines.some((part) => part.trim())) sections.push({ title, text: lines.join('\n').trim() });
  return sections;
}

import type { Confidence } from './field';

export type Platform = 'greenhouse' | 'lever' | 'ashby' | 'workday' | 'workable' | 'smartrecruiters' |
  'icims' | 'taleo' | 'linkedin' | 'generic';

export interface PlatformDetection { id: Platform; confidence: Confidence; evidence: string[] }

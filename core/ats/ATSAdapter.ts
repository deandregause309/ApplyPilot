import type { AdapterCapability, AdapterId, AdapterLayout, JobMetadata } from '../../models/ats';
import type { PlatformDetection } from '../../models/platform';
import type { ScannedField } from '../../models/field';
import type { SemanticField } from '../classification/SemanticFieldRegistry';
import type { FrameBoundary, WalkRoot } from '../scanner/DOMTraverser';
import type { HandlerFactory } from '../execution/NativeControls';
import type { FieldCandidate } from '../scanner/FieldDetector';
import type { AnswerValue } from '../../models/classification';
import type { matchOptions } from '../classification/OptionMatcher';
import type { SectionContext } from '../scanner/SectionDetector';
import type { AdapterHandlerId } from '../../models/execution';

export interface AdapterContext {
  document: Document;
  roots: readonly WalkRoot[];
  frames: readonly FrameBoundary[];
}
export interface AdapterDetectionResult {
  platform: PlatformDetection;
  layout: AdapterLayout;
  warnings: string[];
  // An empty set marks a recognized page without an accessible application.
  forms?: ReadonlySet<Element>;
  mappingScope?: string;
  job?: JobMetadata;
}
export interface ATSAdapter {
  id: AdapterId;
  version: string;
  capabilities: readonly AdapterCapability[];
  detect?: (context: AdapterContext) => AdapterDetectionResult | null;
  enhanceField?: (field: ScannedField, candidate: FieldCandidate) => void;
  documentGroup?: (element: Element) => Element | null;
  sectionFor?: (element: Element) => SectionContext | null;
  classificationHint?: (field: ScannedField) => SemanticField | undefined;
  matchOptions?: (field: ScannedField, answer: AnswerValue) => ReturnType<typeof matchOptions> | null;
  dependencies?: (field: ScannedField) => readonly SemanticField[];
  handlers?: readonly { id: AdapterHandlerId; create: HandlerFactory }[];
}

import { isSemanticField, semanticFields, type SemanticField } from '../../core/classification/SemanticFieldRegistry';
import { defaultAnalysisSettings, type AnalysisSettings, type ApprovedMapping, type Classification } from '../../models/classification';
import { fieldTypes } from '../../models/field';
import { answerScopes, defaultSavedAnswerPreferences } from '../../models/saved-answer';

export const analysisStorageKey = 'fieldAnalysis';
export interface AnalysisData { version: 1; settings: AnalysisSettings; mappings: ApprovedMapping[] }
interface Storage {
  read(): Promise<unknown>;
  write(value: AnalysisData): Promise<void>;
  exclusive<T>(operation: () => Promise<T>): Promise<T>;
  subscribe(listener: () => void): () => void;
}
const platforms = ['generic', 'greenhouse', 'lever', 'ashby', 'workday', 'workable', 'smartrecruiters', 'icims', 'taleo', 'linkedin'];
const forbidden: SemanticField[] = ['UNKNOWN', 'CUSTOM_QUESTION', 'UNSUPPORTED'];
const own = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const isTimestamp = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
const cleanMetadata = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max && !/\b\d{5,}\b|@/.test(value);
function site(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) && url.origin === value; }
  catch { return false; }
}

export function mappingAllowed(classification: Classification, semantic: SemanticField) {
  return site(classification.origin) && Boolean(classification.label) && cleanMetadata(classification.label, 200) &&
    cleanMetadata(classification.context, 200) && !classification.sensitive && classification.semantic !== 'UNSUPPORTED' &&
    !classification.warnings.includes('Applicant profile values are excluded in reference contexts.') &&
    !semanticFields[semantic].sensitive && !forbidden.includes(semantic) &&
    semanticFields[semantic].types.includes(classification.fieldType);
}

function readSettings(raw: unknown): AnalysisSettings {
  if (!own(raw)) throw new Error('Invalid classification preferences.');
  const { threshold, automatic, fuzzy, reuseMappings, preservePopulated } = raw;
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0.5 || threshold > 1 ||
    typeof automatic !== 'boolean' || typeof fuzzy !== 'boolean' || typeof reuseMappings !== 'boolean' ||
    typeof preservePopulated !== 'boolean') throw new Error('Invalid classification preferences.');
  const saved = { ...defaultSavedAnswerPreferences, ...(own(raw.savedAnswers) ? raw.savedAnswers : {}) };
  const { enabled, exact, normalized, similar, autoSaveAI, defaultScope, freshnessDays } = saved;
  if (typeof enabled !== 'boolean' || typeof exact !== 'boolean' || typeof normalized !== 'boolean' ||
    typeof similar !== 'boolean' || typeof autoSaveAI !== 'boolean' ||
    !answerScopes.includes(defaultScope) || !Number.isInteger(freshnessDays) || freshnessDays < 1 || freshnessDays > 3650) {
    throw new Error('Invalid saved answer preferences.');
  }
  return { threshold, automatic, fuzzy, reuseMappings, preservePopulated,
    savedAnswers: { enabled, exact, normalized, similar, autoSaveAI, defaultScope, freshnessDays } };
}

function readMapping(raw: unknown): ApprovedMapping {
  if (!own(raw)) throw new Error('Invalid approved mapping.');
  const fieldType = fieldTypes.find((type) => raw.fieldType === type);
  const { id, semantic, platform, origin, label, context, fingerprint, createdAt, updatedAt, confirmations, lastUsedAt } = raw;
  if (typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id) || !fieldType ||
    !isSemanticField(semantic) || forbidden.includes(semantic) || semanticFields[semantic].sensitive ||
    !semanticFields[semantic].types.includes(fieldType) || typeof platform !== 'string' || !platforms.includes(platform) ||
    !site(origin) || !cleanMetadata(label, 200) || !label || !cleanMetadata(context, 200) ||
    typeof fingerprint !== 'string' || !/^[a-f\d]{8}$/.test(fingerprint) || !isTimestamp(createdAt) || !isTimestamp(updatedAt) ||
    typeof confirmations !== 'number' || !Number.isSafeInteger(confirmations) || confirmations < 1 ||
    (lastUsedAt !== null && !isTimestamp(lastUsedAt))) throw new Error('Invalid approved mapping.');
  return { id, semantic, fieldType, platform: platform as ApprovedMapping['platform'], origin, label, context,
    fingerprint, createdAt, updatedAt, confirmations, lastUsedAt };
}

function readAnalysis(raw: unknown): AnalysisData {
  if (raw === undefined) return { version: 1, settings: { ...defaultAnalysisSettings }, mappings: [] };
  if (!own(raw) || (raw.version !== 0 && raw.version !== 1) || !Array.isArray(raw.mappings) || raw.mappings.length > 500) {
    throw new Error('Saved classification settings or mappings could not be read. Existing data was retained.');
  }
  const seen = new Set<string>();
  const mappings = raw.mappings.map((item: unknown) => {
    const entry = readMapping(raw.version === 0 && own(item) ? { confirmations: 1, lastUsedAt: null, ...item } : item);
    if (seen.has(entry.id)) throw new Error('Duplicate mapping identifier.');
    seen.add(entry.id);
    return entry;
  });
  return { version: 1, mappings, settings: readSettings(raw.version === 0 && own(raw.settings) ?
    { ...defaultAnalysisSettings, ...raw.settings } : raw.settings) };
}

export function createMappingRepository(storage: Storage, clock = () => new Date()) {
  const read = async () => readAnalysis(await storage.read());
  const update = (edit: (data: AnalysisData) => void) => storage.exclusive(async () => {
    const data = await read();
    edit(data);
    const validated = readAnalysis(data);
    await storage.write(validated);
    return validated;
  });
  return {
    read,
    migrateRetiredPreferences() {
      return storage.exclusive(async () => {
        const raw = await storage.read();
        if (!own(raw) || !own(raw.settings) || !Object.hasOwn(raw.settings, 'mockTextareaAnswers')) return;
        await storage.write(readAnalysis(raw));
      });
    },
    subscribe: storage.subscribe,
    saveSettings(patch: Partial<AnalysisSettings>) { return update((data) => { data.settings = { ...data.settings, ...patch }; }); },
    resetSettings() { return update((data) => { data.settings = { ...defaultAnalysisSettings }; }); },
    confirm(classification: Classification, semantic: SemanticField) {
      const { fingerprint, fieldType, label, context, platform, origin } = classification;
      if (!site(origin) || !mappingAllowed(classification, semantic)) throw new Error('This field cannot be saved as a reusable mapping.');
      return update((data) => {
        const time = clock().toISOString();
        const prior = data.mappings.find((mapping) => mapping.fingerprint === fingerprint && mapping.origin === origin &&
          mapping.platform === platform && mapping.fieldType === fieldType && mapping.label === label && mapping.context === context);
        if (prior) {
          prior.confirmations++;
          prior.updatedAt = time;
          prior.semantic = semantic;
        } else {
          if (data.mappings.length >= 500) throw new Error('Remove an existing mapping before saving another.');
          data.mappings.push({ id: crypto.randomUUID(), origin, fingerprint, fieldType, label, context, platform, semantic,
            confirmations: 1, lastUsedAt: null, createdAt: time, updatedAt: time });
        }
      });
    },
    edit(id: string, semantic: SemanticField) {
      return update((data) => {
        const mapping = data.mappings.find((item) => item.id === id);
        if (!mapping) throw new Error('Mapping no longer exists.');
        mapping.semantic = semantic;
        mapping.updatedAt = clock().toISOString();
        mapping.confirmations++;
      });
    },
    remove(id: string) { return update((data) => { data.mappings = data.mappings.filter((item) => item.id !== id); }); },
    resetMappings() { return update((data) => { data.mappings = []; }); },
    markUsed(ids: readonly string[]) {
      return storage.exclusive(async () => {
        const data = await read();
        const now = clock();
        const stale = data.mappings.filter((item) => ids.includes(item.id) &&
          (!item.lastUsedAt || now.getTime() - Date.parse(item.lastUsedAt) > 600_000));
        if (!stale.length) return;
        for (const item of stale) item.lastUsedAt = now.toISOString();
        await storage.write(data);
      });
    },
  };
}

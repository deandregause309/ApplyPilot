export const panelSections = {
  autofill: 'Autofill',
  profiles: 'Profiles',
  resumes: 'Resumes',
  history: 'History',
  settings: 'Settings',
} as const;

export type PanelSection = keyof typeof panelSections;

export const panelSectionIds = Object.keys(panelSections) as PanelSection[];

export const defaultPanelSection: PanelSection = 'autofill';

export function isPanelSection(value: unknown): value is PanelSection {
  return typeof value === 'string' && Object.hasOwn(panelSections, value);
}

const defaultSectionKey = 'preferences.defaultSection';

interface LocalStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(values: Record<string, string>): Promise<void>;
}

export function createPreferencesStorage(area: LocalStorageArea) {
  return {
    async getDefaultSection(): Promise<PanelSection> {
      const stored = (await area.get(defaultSectionKey))[defaultSectionKey];
      return isPanelSection(stored) ? stored : defaultPanelSection;
    },

    setDefaultSection(section: PanelSection): Promise<void> {
      return area.set({ [defaultSectionKey]: section });
    },
  };
}

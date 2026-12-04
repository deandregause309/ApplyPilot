import { useState } from 'react';
import { browser } from 'wxt/browser';
import {
  defaultPanelSection,
  isPanelSection,
  panelSectionIds,
  panelSections,
  type PanelSection,
} from '../../lib/storage/preferences';
import { usePageConnection, type ConnectionStatus } from './use-page-connection';
import { usePanelPreferences } from './use-panel-preferences';
import { ActiveProfileSelector } from '../../components/profiles/ActiveProfileSelector';
import { useConfirmation } from '../../components/profiles/controls';
import { ProfilesPanel } from '../../components/profiles/ProfilesPanel';
import { useProfiles } from '../../components/profiles/use-profiles';
import { ScanInspector } from '../../components/autofill/ScanInspector';
import { ClassificationSettings } from '../../components/classification/ClassificationSettings';
import { useAnalysisStorage } from '../../components/classification/use-analysis-storage';

const connectionCopy: Record<ConnectionStatus, { label: string; detail: string; color: string }> = {
  checking: {
    label: 'Checking page',
    detail: 'Waiting for a response from the current tab.',
    color: 'bg-sky-300',
  },
  connected: {
    label: 'Page connected',
    detail: 'ApplyPilot can communicate with this tab.',
    color: 'bg-emerald-300',
  },
  unavailable: {
    label: 'Page unavailable',
    detail: 'On an unfamiliar website, open ApplyPilot from the toolbar and select Scan Page.',
    color: 'bg-amber-300',
  },
  error: {
    label: 'Connection check failed',
    detail: 'Try checking the current tab again.',
    color: 'bg-rose-300',
  },
};

const sectionDetails = {
  resumes: 'Resume management is not available yet.',
  history: 'Application tracking is not available yet.',
} as const;

export function App() {
  const [selectedSection, setSelectedSection] = useState<PanelSection>();
  const [profileDirty, setProfileDirty] = useState(false);
  const { status, refresh } = usePageConnection();
  const preferences = usePanelPreferences();
  const profiles = useProfiles();
  const analysis = useAnalysisStorage();
  const activeProfile = profiles.error ? null : profiles.collection?.profiles.find((profile) => profile.id === profiles.collection?.activeProfileId) ?? null;
  const { confirm, dialog } = useConfirmation();
  const section = selectedSection ?? preferences.defaultSection ?? defaultPanelSection;
  const connection = connectionCopy[status];
  const version = browser?.runtime?.getManifest().version;

  async function navigate(destination: PanelSection) {
    if (section === destination || (section === 'profiles' && profiles.busy)) return;
    if (section === 'profiles' && profileDirty && !await confirm({
      title: 'Leave without saving?', detail: 'Changes to this profile will be lost.', action: 'Discard changes',
    })) return;
    setSelectedSection(destination);
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-2xl flex-col border-x border-slate-200 bg-slate-50">
      <header className="bg-[#10233d] px-4 pt-6 pb-5 text-white min-[360px]:px-6">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-sky-300 text-lg font-extrabold text-[#10233d]">A</span>
          <p className="text-xl font-semibold tracking-tight">ApplyPilot</p>
        </div>
        <p role="status" className="mt-5 flex w-fit items-center gap-2 rounded-full bg-white/10 px-3 py-1.5 text-xs font-medium text-slate-100">
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${connection.color}`} />
          {connection.label}
        </p>
      </header>

      <nav aria-label="ApplyPilot sections" className="border-b border-slate-200 bg-white px-2 pt-1 min-[360px]:px-4">
        <div className="flex flex-wrap gap-x-1">
          {panelSectionIds.map((id) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? 'page' : undefined}
              className="flex-1 border-b-2 border-transparent px-1.5 py-3 text-center text-xs font-semibold text-slate-600 hover:text-sky-800 aria-[current=page]:border-sky-700 aria-[current=page]:text-sky-800"
              onClick={() => void navigate(id)}
            >
              {panelSections[id]}
            </button>
          ))}
        </div>
      </nav>

      <main className="flex-1 px-4 py-7 min-[360px]:px-6">
        <h1 className="text-2xl font-bold tracking-tight text-slate-950">{panelSections[section]}</h1>

        {section === 'autofill' && (
          <>
            <section aria-labelledby="application-profile" className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 id="application-profile" className="font-semibold text-slate-900">Applicant profile</h2>
              <ActiveProfileSelector state={profiles} onOpenProfiles={() => void navigate('profiles')} />
              <p id="autofill-help" className="mt-3 text-sm leading-6 text-slate-600">Filling application forms is not available yet.</p>
              <button
                type="button"
                disabled
                aria-describedby="autofill-help"
                className="mt-4 w-full rounded-lg bg-slate-200 px-3.5 py-2 text-sm font-semibold text-slate-600"
              >
                Autofill application
              </button>
            </section>
            <ScanInspector refreshConnection={refresh} profile={activeProfile} analysis={analysis} />
            <section aria-labelledby="page-connection" className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <h2 id="page-connection" className="font-semibold text-slate-900">Page connection</h2>
              <p className="mt-1.5 text-sm leading-6 text-slate-600">{connection.detail}</p>
              <button
                type="button"
                onClick={refresh}
                className="mt-4 rounded-lg bg-sky-800 px-3.5 py-2 text-sm font-semibold text-white hover:bg-sky-900"
              >
                Check again
              </button>
            </section>
            <section aria-labelledby="supported-boards" className="mt-6">
              <h2 id="supported-boards" className="text-sm font-semibold text-slate-900">Job boards with built-in access</h2>
              <ul className="mt-2 flex list-none flex-wrap gap-1.5">
                {['Greenhouse', 'Lever', 'Ashby'].map((board) => (
                  <li key={board} className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700">{board}</li>
                ))}
              </ul>
            </section>
          </>
        )}

        {section === 'settings' && (
          <div className="mt-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <label htmlFor="default-section" className="block font-semibold text-slate-900">Default section</label>
            <p id="default-section-help" className="mt-1 text-sm leading-6 text-slate-600">Choose which section opens when you launch ApplyPilot. This setting is saved on this device.</p>
            <select
              id="default-section"
              aria-describedby="default-section-help"
              className="mt-3 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:opacity-60"
              value={preferences.defaultSection ?? ''}
              disabled={!preferences.defaultSection || preferences.saving}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (isPanelSection(value)) void preferences.saveDefaultSection(value);
              }}
            >
              <option value="" disabled>{preferences.error ? 'Unavailable' : 'Loading…'}</option>
              {panelSectionIds.map((id) => <option key={id} value={id}>{panelSections[id]}</option>)}
            </select>
            {preferences.error && <p role="alert" className="mt-2 text-sm text-rose-700">{preferences.error}</p>}
          </div>
        )}

        {section === 'settings' && <ClassificationSettings state={analysis} confirm={confirm} />}

        {section === 'profiles' && <ProfilesPanel state={profiles} confirm={confirm} onDirtyChange={setProfileDirty} />}

        {(section === 'resumes' || section === 'history') && (
          <p className="mt-3 text-sm leading-6 text-slate-600">{sectionDetails[section]}</p>
        )}
      </main>
      {version && <footer className="border-t border-slate-200 px-4 py-3 text-xs text-slate-600 min-[360px]:px-6">Version {version}</footer>}
      {dialog}
    </div>
  );
}

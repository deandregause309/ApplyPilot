import { lazy, Suspense, useState } from 'react';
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
import { ExecutionSettings } from '../../components/autofill/ExecutionSettings';
import { AdapterSettings } from '../../components/autofill/AdapterSettings';
import { ClassificationSettings } from '../../components/classification/ClassificationSettings';
import { AISettings } from '../../components/classification/AISettings';
import { DocumentPanel } from '../../components/resumes/DocumentPanel';
import { DocumentSettings } from '../../components/resumes/DocumentSettings';
import { useDocuments } from '../../components/resumes/use-documents';
import { useAnalysisStorage } from '../../components/classification/use-analysis-storage';
import { SavedAnswerSettings } from '../../components/classification/SavedAnswerSettings';
import { defaultSavedAnswerPreferences } from '../../models/saved-answer';
import { TrackingSettings } from '../../components/history/TrackingSettings';

const ApplicationTracker = lazy(async () => ({ default: (await import('../../components/history/ApplicationTracker')).ApplicationTracker }));

const connectionCopy: Record<ConnectionStatus, { label: string; color: string }> = {
  checking: {
    label: 'Checking page',
    color: 'bg-sky-300',
  },
  connected: {
    label: 'Page connected',
    color: 'bg-emerald-300',
  },
  unavailable: {
    label: 'Page unavailable',
    color: 'bg-amber-300',
  },
  error: {
    label: 'Connection check failed',
    color: 'bg-rose-300',
  },
};

export function App() {
  const [selectedSection, setSelectedSection] = useState<PanelSection>();
  const [profileDirty, setProfileDirty] = useState(false);
  const [historyId, setHistoryId] = useState<string>();
  const { status, refresh } = usePageConnection();
  const preferences = usePanelPreferences();
  const profiles = useProfiles();
  const analysis = useAnalysisStorage();
  const documents = useDocuments();
  const activeProfile = profiles.error ? null : profiles.collection?.profiles.find((profile) => profile.id === profiles.collection?.activeProfileId) ?? null;
  const { confirm, dialog } = useConfirmation();
  const section = selectedSection ?? preferences.defaultSection ?? defaultPanelSection;
  const connection = connectionCopy[status];

  async function navigate(destination: PanelSection) {
    if (section === destination || (section === 'profiles' && profiles.busy)) return;
    if (section === 'profiles' && profileDirty && !await confirm({
      title: 'Leave without saving?', detail: 'Changes to this profile will be lost.', action: 'Discard changes',
    })) return;
    setSelectedSection(destination);
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-3xl flex-col bg-slate-50">
      <header className="flex items-center justify-between gap-2 bg-[#10233d] px-3 py-2.5 text-white min-[480px]:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <img src="/icon/32.png" alt="" className="size-7 shrink-0 rounded-md" />
          <p className="text-base font-semibold tracking-tight">ApplyPilot</p>
        </div>
        <button type="button" onClick={refresh} title="Check page connection"
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-slate-100 hover:bg-white/10">
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${connection.color}`} />
          <span role="status">{connection.label}</span>
        </button>
      </header>

      <nav aria-label="ApplyPilot sections" className="border-b border-slate-200 bg-white px-2">
        <div className="grid grid-cols-5">
          {panelSectionIds.map((id) => (
            <button
              key={id}
              type="button"
              aria-current={section === id ? 'page' : undefined}
              className="border-b-2 border-transparent px-1 py-2.5 text-center text-xs font-semibold text-slate-600 hover:text-sky-800 aria-[current=page]:border-sky-700 aria-[current=page]:bg-sky-50 aria-[current=page]:text-sky-900"
              onClick={() => { if (id === 'history' && section !== 'history') setHistoryId(undefined); void navigate(id); }}
            >
              {panelSections[id]}
            </button>
          ))}
        </div>
      </nav>

      <main className="min-w-0 flex-1 px-3 pt-3 min-[480px]:px-4">
        <h1 className={section === 'autofill' ? 'sr-only' : 'text-lg font-semibold tracking-tight text-slate-950'}>{panelSections[section]}</h1>

        {section === 'autofill' && (
          <ScanInspector refreshConnection={refresh} profile={activeProfile} analysis={analysis} documents={documents} confirm={confirm}
            openAISettings={() => void navigate('settings').then(() => {
              requestAnimationFrame(() => document.getElementById('ai-settings-heading')?.scrollIntoView({ block: 'start' }));
            })}
            openHistory={(id) => { setHistoryId(id); void navigate('history'); }} profileControl={
            <ActiveProfileSelector state={profiles} onOpenProfiles={() => void navigate('profiles')} />
          } />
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

        {section === 'settings' && <><ClassificationSettings state={analysis} confirm={confirm} /><SavedAnswerSettings state={analysis} />
          <AISettings /><DocumentSettings state={documents} /><ExecutionSettings /><AdapterSettings /><TrackingSettings /></>}

        {section === 'profiles' && <ProfilesPanel state={profiles} confirm={confirm} onDirtyChange={setProfileDirty} documents={documents}
          savedPreferences={analysis.data.settings.savedAnswers ?? defaultSavedAnswerPreferences} />}

        {section === 'resumes' && <DocumentPanel state={documents} profiles={profiles.collection?.profiles ?? []}
          activeProfileId={activeProfile?.id} confirm={confirm} />}

        {section === 'history' && <Suspense fallback={<p role="status" className="my-3 text-sm text-slate-600">Loading application history…</p>}>
          <ApplicationTracker initialId={historyId} profiles={profiles.collection?.profiles ?? []}
            activeProfileId={activeProfile?.id} documents={documents.snapshot.documents} confirm={confirm} />
        </Suspense>}
      </main>
      {dialog}
    </div>
  );
}

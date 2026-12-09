import type { ScanResult } from '../../models/scanner';
import { workflowLabels } from '../../core/ai/AutofillWorkflow';

const platformLabels = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workday: 'Workday', workable: 'Workable',
  smartrecruiters: 'SmartRecruiters', icims: 'iCIMS', taleo: 'Taleo', linkedin: 'LinkedIn', generic: 'Generic',
};
const statuses = { detected: 'Application detected', possible: 'Possible application', none: 'No application detected', unsupported: 'Unsupported page' };

export function ApplicationStatus({ result, restricted, busy, ready, profileControl }: {
  result?: ScanResult | null; restricted: boolean; busy: boolean; ready: boolean;
  profileControl: React.ReactNode;
}) {
  const application = result?.application;
  const location = result?.job?.location?.value ?? application?.location;
  return <div className="mb-3 space-y-2">
    <div className="min-w-0">
        <h2 id="application-detection" className="text-base leading-5 font-semibold wrap-anywhere text-slate-950">
          {application?.title ?? 'Application'}
        </h2>
        {(application?.company || location) && <p className="mt-1 text-xs wrap-anywhere text-slate-700">
          {[application?.company, location].filter(Boolean).join(' · ')}
        </p>}
        {result && <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-slate-600">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-sky-600" />{platformLabels[result.platform.id]}
        </p>}
    </div>
    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">{profileControl}</div>
    <p role="status" className={`text-xs font-medium ${application?.status === 'detected' ? 'text-emerald-800' : 'text-slate-600'}`}>
      {busy ? workflowLabels.SCANNING : application ? statuses[application.status] :
        restricted ? statuses.unsupported : ready ? 'Ready to scan' : 'Connecting to page…'}
    </p>
  </div>;
}

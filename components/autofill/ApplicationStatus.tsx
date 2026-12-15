import type { ScanResult } from '../../models/scanner';
import { incompleteQuestionWarning } from '../../models/field';
import { workflowLabels } from '../../core/ai/AutofillWorkflow';

const platformLabels = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workday: 'Workday', workable: 'Workable',
  smartrecruiters: 'SmartRecruiters', icims: 'iCIMS', taleo: 'Taleo', linkedin: 'LinkedIn', generic: 'Generic',
};
const statuses = { detected: 'Application detected', possible: 'Possible application', none: 'No application detected', unsupported: 'Unsupported page' };

export function ApplicationStatus({ result, restricted, busy, ready, profileControl, resumeControl }: {
  result?: ScanResult | null; restricted: boolean; busy: boolean; ready: boolean;
  profileControl: React.ReactNode;
  resumeControl?: React.ReactNode;
}) {
  const application = result?.application;
  const title = result?.job?.title?.value ?? application?.title;
  const company = result?.job?.company?.value ?? application?.company;
  const location = result?.job?.location?.value ?? application?.location;
  const truncated = result?.fields.filter(({ interactable, hasValue, warnings }) =>
    interactable && hasValue === false && warnings.includes(incompleteQuestionWarning)).length ?? 0;
  return <div className="mb-3 space-y-2">
    <div className="min-w-0">
        <h2 id="application-detection" className="text-base leading-5 font-semibold wrap-anywhere text-slate-950">
          {title ?? 'Application'}
        </h2>
        {(company || location) && <p className="mt-1 text-xs wrap-anywhere text-slate-700">
          {[company, location].filter(Boolean).join(' · ')}
        </p>}
        {result && <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-slate-600">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-sky-600" />{platformLabels[result.platform.id]}
        </p>}
    </div>
    <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">{profileControl}</div>
    {resumeControl}
    <p role="status" className={`text-xs font-medium ${application?.status === 'detected' ? 'text-emerald-800' : 'text-slate-600'}`}>
      {busy ? workflowLabels.SCANNING : application ? statuses[application.status] :
        restricted ? statuses.unsupported : ready ? 'Ready to scan' : 'Connecting to page…'}
    </p>
    {truncated > 0 && <p className="text-xs text-amber-900">
      {truncated === 1 ? 'The employer’s question appears cut off. Review it on the website.' :
        `${truncated} employer questions appear cut off. Review them on the website.`}
    </p>}
  </div>;
}

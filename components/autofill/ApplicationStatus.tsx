import type { ScanResult } from '../../models/scanner';

const platformLabels = {
  greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workday: 'Workday', workable: 'Workable',
  smartrecruiters: 'SmartRecruiters', icims: 'iCIMS', taleo: 'Taleo', linkedin: 'LinkedIn', generic: 'Generic / unknown',
};
const statuses = { detected: 'Application detected', possible: 'Possible application', none: 'No application detected', unsupported: 'Unsupported page' };

export function ApplicationStatus({ result, restricted }: { result: ScanResult | null | undefined; restricted: boolean }) {
  const application = result?.application;
  return <>
    <p className="mt-1.5 text-sm text-slate-800" role="status">{application ? statuses[application.status] :
      restricted ? statuses.unsupported : 'Page not scanned'}</p>
    {result && <div className="mt-1 space-y-0.5 text-sm text-slate-600 wrap-anywhere">
      <p>Platform: {platformLabels[result.platform.id]}</p>
      {application?.title && <p>{application.title}</p>}
      {application?.company && <p>{application.company}</p>}
    </div>}
  </>;
}

interface ScanTraceDetails {
  requestId?: string;
  type?: 'applypilot/scanner-request' | 'applypilot/scanner-command' | 'applypilot/scanner-state' | 'applypilot/scanner-reply';
  tabId?: number;
  frameId?: number | string;
  pageId?: string;
  scanId?: string;
  fieldCount?: number;
  durationMs?: number;
  code?: string;
}

export function traceScan(stage: string, details: ScanTraceDetails, error?: unknown) {
  if (!import.meta.env.DEV) return;
  // Exception messages and page stack frames can contain labels, URLs or values.
  // Keep only source locations in extension scripts and discard the exception text.
  const stack = error instanceof Error ? error.stack?.split('\n').slice(1).flatMap((line) => {
    const source = /(?:chrome-extension:\/\/[a-p]{32}|http:\/\/127\.0\.0\.1:\d+)(\/[\w./-]+\.(?:[cm]?js|tsx?))(?:\?[tv]=\w+)?:(\d+):(\d+)/.exec(line);
    return source ? [`${source[1]}:${source[2]}:${source[3]}`] : [];
  }) : undefined;
  const errorCode = error instanceof TypeError && /TrustedHTML|Trusted Types/.test(error.message) ? 'TRUSTED_HTML_REQUIRED' :
    error instanceof TypeError ? 'TYPE_ERROR' : error !== undefined ? 'SCAN_ERROR' : undefined;
  console.debug('[ApplyPilot scanner]', { stage, ...details, errorCode, stack });
}

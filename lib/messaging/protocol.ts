export interface PageConnectionRequest {
  type: 'applypilot/check-page-connection';
  windowId: number;
}

export interface PagePing {
  type: 'applypilot/page-ping';
}

export interface PagePong {
  type: 'applypilot/page-pong';
}

const pageConnectionStatuses = ['connected', 'unavailable', 'error'] as const;

export interface PageConnectionResponse {
  type: 'applypilot/page-connection';
  status: (typeof pageConnectionStatuses)[number];
}

export function isPageConnectionRequest(value: unknown): value is PageConnectionRequest {
  return typeof value === 'object' && value !== null &&
    'type' in value && value.type === 'applypilot/check-page-connection' &&
    'windowId' in value && typeof value.windowId === 'number' &&
    Number.isSafeInteger(value.windowId) && value.windowId >= 0;
}

export function isPagePing(value: unknown): value is PagePing {
  return typeof value === 'object' && value !== null &&
    'type' in value && value.type === 'applypilot/page-ping';
}

export function isPagePong(value: unknown): value is PagePong {
  return typeof value === 'object' && value !== null &&
    'type' in value && value.type === 'applypilot/page-pong';
}

export function isPageConnectionResponse(value: unknown): value is PageConnectionResponse {
  return typeof value === 'object' && value !== null &&
    'type' in value && value.type === 'applypilot/page-connection' &&
    'status' in value && pageConnectionStatuses.some((status) => status === value.status);
}

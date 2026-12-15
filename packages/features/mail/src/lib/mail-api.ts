'use client';

import type {
  ConnectMailAccountRequest,
  MailAccountInfo,
  MailDraftResult,
  MailFlagAction,
  MailFolder,
  MailListFilter,
  MailListResult,
  MailMessageDetail,
  MailSearchScope,
  MailSendResult,
  MailServerSettings,
  MailSettingsTestResult,
  MailStatus,
  SaveMailServerSettingsRequest,
  UpdateMailProfileRequest,
} from '@enterprise-platform/contracts-mail';
import { authFetch } from '@enterprise-platform/shared-ui';

export const MAIL_BASE = '/api/platform/v1/mail';

/** Lỗi từ máy chủ Mail: `message` là câu tiếng Việt, `code` để giao diện rẽ nhánh (ví dụ MAIL_AUTH_FAILED). */
export class MailApiError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function csrf(): string {
  if (typeof document === 'undefined') return '';
  return decodeURIComponent(
    document.cookie
      .split('; ')
      .find((item) => item.startsWith('ep_csrf='))
      ?.split('=')
      .slice(1)
      .join('=') ?? '',
  );
}

async function fail(response: Response): Promise<never> {
  const body = (await response.json().catch(() => ({}))) as { message?: unknown; code?: unknown };
  const message = Array.isArray(body.message) ? body.message.join(' ') : body.message;
  throw new MailApiError(
    typeof message === 'string' && message ? message : `Không thực hiện được (${response.status}).`,
    typeof body.code === 'string' ? body.code : 'MAIL_ERROR',
    response.status,
  );
}

async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await authFetch(`${MAIL_BASE}${path}`, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) return fail(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

async function multipart<T>(path: string, payload: unknown, files: readonly File[]): Promise<T> {
  const form = new FormData();
  form.set('payload', JSON.stringify(payload));
  for (const file of files) form.append('files', file, file.name);
  const response = await authFetch(`${MAIL_BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { 'x-csrf-token': csrf() },
    body: form,
  });
  if (!response.ok) return fail(response);
  return (await response.json()) as T;
}

const query = (params: Record<string, string | number | undefined>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, String(value));
  const text = search.toString();
  return text ? `?${text}` : '';
};

export interface ComposePayload {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  replyTo?: { folder: string; uid: number; all?: boolean };
  forwardOf?: { folder: string; uid: number; includeAttachments?: boolean };
  replaceDraft?: { folder: string; uid: number };
}

export const mailApi = {
  status: () => request<MailStatus>('/status'),
  settings: () => request<MailServerSettings>('/settings'),
  saveSettings: (input: SaveMailServerSettingsRequest) => request<MailServerSettings>('/settings', 'PUT', input),
  testSettings: (input: SaveMailServerSettingsRequest) => request<MailSettingsTestResult>('/settings/test', 'POST', input),
  connect: (input: ConnectMailAccountRequest) => request<MailAccountInfo>('/account', 'PUT', input),
  saveProfile: (input: UpdateMailProfileRequest) => request<MailAccountInfo>('/account/profile', 'PUT', input),
  disconnect: () => request<void>('/account', 'DELETE'),
  folders: async () => (await request<{ folders: MailFolder[] }>('/folders')).folders,
  poll: (folder: string) => request<{ total: number; unseen: number; uidNext: number; uidValidity: string }>(`/poll${query({ folder })}`),
  list: (input: { folder: string; filter?: MailListFilter; q?: string; scope?: MailSearchScope; since?: string; before?: string; page?: number; pageSize?: number }) =>
    request<MailListResult>(`/messages${query(input)}`),
  read: (folder: string, uid: number, options: { images?: boolean; peek?: boolean } = {}) =>
    request<MailMessageDetail>(`/messages/${uid}${query({ folder, images: options.images ? 1 : undefined, peek: options.peek ? 1 : undefined })}`),
  flag: (folder: string, uids: readonly number[], action: MailFlagAction) => request<void>('/messages/flag', 'POST', { folder, uids, action }),
  move: (folder: string, uids: readonly number[], target?: string) => request<{ deleted: boolean }>('/messages/move', 'POST', { folder, uids, target }),
  send: (payload: ComposePayload, files: readonly File[]) => multipart<MailSendResult>('/send', payload, files),
  saveDraft: (payload: ComposePayload, files: readonly File[]) => multipart<MailDraftResult>('/drafts', payload, files),
  rawUrl: (folder: string, uid: number) => `${MAIL_BASE}/messages/${uid}/raw${query({ folder })}`,
  attachmentUrl: (folder: string, uid: number, part: string) => `${MAIL_BASE}/messages/${uid}/attachments/${encodeURIComponent(part)}${query({ folder })}`,
};

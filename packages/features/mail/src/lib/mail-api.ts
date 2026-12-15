'use client';

import type {
  ConnectMailAccountRequest,
  MailAccountInfo,
  MailContactGroup,
  MailContactSuggestion,
  ImportMailContactsResult,
  MailContact,
  MailFolderMeta,
  SaveMailContactRequest,
  MailLink,
  MailNotifyMode,
  MailNotifySettings,
  MailRule,
  MailRulesRunResult,
  MailScheduledItem,
  MailSignature,
  MailTemplate,
  MailVacation,
  SaveMailRuleRequest,
  SaveMailSignatureRequest,
  SaveMailTemplateRequest,
  SaveMailContactGroupRequest,
  CreateMailLinkRequest,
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
  accountId?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  html: string;
  priority?: 'high' | 'normal' | 'low';
  readReceipt?: boolean;
  scheduleAt?: string;
  meeting?: { summary?: string; start: string; end: string; location?: string };
  replyTo?: { folder: string; uid: number; all?: boolean };
  forwardOf?: { folder: string; uid: number; includeAttachments?: boolean };
  replaceDraft?: { folder: string; uid: number };
}

export const mailApi = {
  // chữ ký, mẫu thư, luật, trả lời tự động, nhóm, gợi ý, hẹn giờ, liên kết
  signatures: async (account?: string) => (await request<{ signatures: MailSignature[] }>(`/signatures${query({ account })}`)).signatures,
  saveSignature: (account: string, input: SaveMailSignatureRequest) => request<void>(`/accounts/${encodeURIComponent(account)}/signatures`, 'PUT', input),
  deleteSignature: (id: string) => request<void>(`/signatures/${encodeURIComponent(id)}`, 'DELETE'),
  templates: async () => (await request<{ templates: MailTemplate[] }>('/templates')).templates,
  saveTemplate: (input: SaveMailTemplateRequest) => request<void>('/templates', 'PUT', input),
  deleteTemplate: (id: string) => request<void>(`/templates/${encodeURIComponent(id)}`, 'DELETE'),
  rules: async (account: string) => (await request<{ rules: MailRule[] }>(`/accounts/${encodeURIComponent(account)}/rules`)).rules,
  saveRule: (account: string, input: SaveMailRuleRequest) => request<void>(`/accounts/${encodeURIComponent(account)}/rules`, 'PUT', input),
  deleteRule: (id: string) => request<void>(`/rules/${encodeURIComponent(id)}`, 'DELETE'),
  runRules: (account: string, folder: string, minUid?: number) => request<MailRulesRunResult>(`/accounts/${encodeURIComponent(account)}/rules/run`, 'POST', { folder, ...(minUid ? { minUid } : {}) }),
  reorderRules: async (account: string, ids: readonly string[]) => (await request<{ rules: MailRule[] }>(`/accounts/${encodeURIComponent(account)}/rules/order`, 'PUT', { ids })).rules,
  folderMeta: async (account: string) => (await request<{ items: MailFolderMeta[] }>(`/accounts/${encodeURIComponent(account)}/folder-meta`)).items,
  saveFolderMeta: (account: string, input: { path: string; color?: string; favorite?: boolean }) => request<MailFolderMeta>(`/accounts/${encodeURIComponent(account)}/folder-meta`, 'PUT', input),
  contacts: async (q = '') => (await request<{ contacts: MailContact[] }>(`/contacts${query({ q })}`)).contacts,
  saveContact: (input: SaveMailContactRequest) => request<MailContact>('/contacts', 'PUT', input),
  deleteContact: (id: string) => request<void>(`/contacts/${encodeURIComponent(id)}`, 'DELETE'),
  importContacts: (contacts: readonly SaveMailContactRequest[]) => request<ImportMailContactsResult>('/contacts/import', 'POST', { contacts }),
  blockSender: (account: string, address: string) => request<void>(`/accounts/${encodeURIComponent(account)}/block`, 'POST', { address }),
  notifySettings: (account: string) => request<MailNotifySettings>(`/accounts/${encodeURIComponent(account)}/notify`),
  saveNotifySettings: (account: string, mode: MailNotifyMode) => request<MailNotifySettings>(`/accounts/${encodeURIComponent(account)}/notify`, 'PUT', { mode }),
  vacation: (account: string) => request<MailVacation>(`/accounts/${encodeURIComponent(account)}/vacation`),
  saveVacation: (account: string, input: MailVacation) => request<MailVacation>(`/accounts/${encodeURIComponent(account)}/vacation`, 'PUT', input),
  groups: async () => (await request<{ groups: MailContactGroup[] }>('/groups')).groups,
  saveGroup: (input: SaveMailContactGroupRequest) => request<void>('/groups', 'PUT', input),
  deleteGroup: (id: string) => request<void>(`/groups/${encodeURIComponent(id)}`, 'DELETE'),
  suggest: async (q: string, account?: string) => (await request<{ suggestions: MailContactSuggestion[] }>(`/suggest${query({ q, account })}`)).suggestions,
  known: async (account?: string) => (await request<{ addresses: string[] }>(`/known${query({ account })}`)).addresses,
  scheduled: async () => (await request<{ items: MailScheduledItem[] }>('/scheduled')).items,
  cancelScheduled: (id: string) => request<void>(`/scheduled/${encodeURIComponent(id)}`, 'DELETE'),
  link: (input: CreateMailLinkRequest) => request<void>('/links', 'POST', input),
  links: async (type: string, id: string) => (await request<{ links: MailLink[] }>(`/links${query({ type, id })}`)).links,
  unlink: (id: string) => request<void>(`/links/${encodeURIComponent(id)}`, 'DELETE'),
  inviteReply: (account: string, folder: string, uid: number, partstat: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE') =>
    request<void>(`/messages/${uid}/invite-reply`, 'POST', { accountId: account, folder, partstat }),

  status: () => request<MailStatus>('/status'),
  settings: () => request<MailServerSettings>('/settings'),
  saveSettings: (input: SaveMailServerSettingsRequest) => request<MailServerSettings>('/settings', 'PUT', input),
  testSettings: (input: SaveMailServerSettingsRequest) => request<MailSettingsTestResult>('/settings/test', 'POST', input),
  /** Thêm hộp thư mới, hoặc (có `id`) đổi mật khẩu / thông tin đăng nhập. */
  connect: (input: ConnectMailAccountRequest) => request<MailAccountInfo>('/accounts', 'POST', input),
  saveProfile: (id: string, input: UpdateMailProfileRequest) => request<MailAccountInfo>(`/accounts/${encodeURIComponent(id)}`, 'PUT', input),
  disconnect: (id: string) => request<void>(`/accounts/${encodeURIComponent(id)}`, 'DELETE'),
  folders: async (account: string) => (await request<{ folders: MailFolder[] }>(`/folders${query({ account })}`)).folders,
  poll: (account: string, folder: string) => request<{ total: number; unseen: number; uidNext: number; uidValidity: string }>(`/poll${query({ account, folder })}`),
  list: (input: { account: string; folder: string; filter?: MailListFilter; q?: string; preview?: 1 | undefined; scope?: MailSearchScope; since?: string; before?: string; page?: number; pageSize?: number }) =>
    request<MailListResult>(`/messages${query(input)}`),
  read: (account: string, folder: string, uid: number, options: { images?: boolean; peek?: boolean } = {}) =>
    request<MailMessageDetail>(`/messages/${uid}${query({ account, folder, images: options.images ? 1 : undefined, peek: options.peek ? 1 : undefined })}`),
  flag: (account: string, folder: string, uids: readonly number[], action: MailFlagAction) => request<void>('/messages/flag', 'POST', { accountId: account, folder, uids, action }),
  move: (account: string, folder: string, uids: readonly number[], target?: string) => request<{ deleted: boolean }>('/messages/move', 'POST', { accountId: account, folder, uids, target }),
  category: (account: string, folder: string, uids: readonly number[], category: number, on: boolean) => request<void>('/messages/category', 'POST', { accountId: account, folder, uids, category, on }),
  createFolder: (account: string, path: string) => request<void>('/folders', 'POST', { accountId: account, path }),
  renameFolder: (account: string, path: string, newPath: string) => request<void>('/folders', 'PUT', { accountId: account, path, newPath }),
  deleteFolder: (account: string, path: string) => request<void>(`/folders${query({ account, path })}`, 'DELETE'),
  send: (payload: ComposePayload, files: readonly File[]) => multipart<MailSendResult>('/send', payload, files),
  saveDraft: (payload: ComposePayload, files: readonly File[]) => multipart<MailDraftResult>('/drafts', payload, files),
  pin: (account: string, folder: string, uids: readonly number[], on: boolean) => request<void>('/messages/flag', 'POST', { accountId: account, folder, uids, action: on ? 'pin' : 'unpin' }),
  rawUrl: (account: string, folder: string, uid: number) => `${MAIL_BASE}/messages/${uid}/raw${query({ account, folder })}`,
  attachmentUrl: (account: string, folder: string, uid: number, part: string) => `${MAIL_BASE}/messages/${uid}/attachments/${encodeURIComponent(part)}${query({ account, folder })}`,
};

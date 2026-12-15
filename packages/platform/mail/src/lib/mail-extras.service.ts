import { randomUUID } from 'node:crypto';
import { isTenantAdmin, tenantActionHeld, type TenantUserPrincipal } from '@enterprise-platform/contracts-identity';
import {
  MAIL_MAX_RECIPIENTS,
  isMailAddress,
  type CreateMailLinkRequest,
  type MailContactGroup,
  type MailContactSuggestion,
  type MailLink,
  type MailLinkEntity,
  type MailRule,
  type MailRulesRunResult,
  type MailScheduledItem,
  type MailSignature,
  type MailTemplate,
  type ImportMailContactsResult,
  type MailContact,
  type MailFolderMeta,
  type MailNotifySettings,
  type MailVacation,
} from '@enterprise-platform/contracts-mail';
import { mailInvalid, mailNotFound } from './mail-errors.js';
import { listFoldersLight, readMessage } from './mail-imap.js';
import { MailExtrasStore } from './mail-extras-store.js';
import { applyRules } from './mail-rules-apply.js';
import { ruleProblem } from './mail-rules-engine.js';
import { singleLine } from './mail-smtp.js';
import type { MailDatabases } from './mail-store.js';
import type { MailService, UploadedFile } from './mail.service.js';

const MAX_RULES = 50;
const MAX_SIGNATURES = 10;
const MAX_TEMPLATES = 50;
const MAX_PENDING_SCHEDULED = 20;
const SIGNATURE_MAX = 20_000;
const TEMPLATE_MAX = 100_000;
const ENTITY_TYPES: readonly MailLinkEntity[] = ['customer', 'opportunity', 'quote', 'task'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value: unknown, max: number): string => (typeof value === 'string' ? singleLine(value).slice(0, max) : '');

/** Chữ ký, mẫu thư, luật tự động, trả lời tự động, nhóm người nhận, gợi ý người nhận, thư hẹn giờ và liên kết thư ↔ nghiệp vụ. */
export class MailExtrasService {
  private readonly store: MailExtrasStore;
  private readonly history = new Map<string, { at: number; list: MailContactSuggestion[] }>();

  constructor(
    databases: MailDatabases,
    private readonly mail: MailService,
    private readonly now: () => number = Date.now,
  ) {
    this.store = new MailExtrasStore(databases);
  }

  private async owned(principal: TenantUserPrincipal, accountId: string): Promise<string> {
    this.mail.assertUse(principal);
    if (!UUID.test(accountId) || !(await this.store.ownsAccount(principal.tenantId, principal.userId, accountId))) throw mailNotFound('Không tìm thấy hộp thư.');
    return accountId;
  }

  // ---------------------------------------------------------------- chữ ký
  async signatures(principal: TenantUserPrincipal, accountId?: string): Promise<MailSignature[]> {
    this.mail.assertUse(principal);
    return this.store.signatures(principal.tenantId, principal.userId, accountId);
  }

  async saveSignature(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<void> {
    await this.owned(principal, accountId);
    const body = (input ?? {}) as Record<string, unknown>;
    const name = text(body.name, 100);
    const html = typeof body.html === 'string' ? body.html : '';
    if (!name) throw mailInvalid('Nhập tên chữ ký.');
    if (html.length > SIGNATURE_MAX) throw mailInvalid('Chữ ký quá dài.');
    const existing = await this.store.signatures(principal.tenantId, principal.userId, accountId);
    const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : randomUUID();
    if (!existing.some((item) => item.id === id) && existing.length >= MAX_SIGNATURES) throw mailInvalid(`Mỗi hộp thư tối đa ${MAX_SIGNATURES} chữ ký.`);
    await this.store.saveSignature(principal.tenantId, principal.userId, accountId, { id, name, html, defaultNew: body.defaultNew === true, defaultReply: body.defaultReply === true });
  }

  async deleteSignature(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!(await this.store.deleteSignature(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy chữ ký.');
  }

  // ---------------------------------------------------------------- mẫu thư
  async templates(principal: TenantUserPrincipal): Promise<MailTemplate[]> {
    this.mail.assertUse(principal);
    return this.store.templates(principal.tenantId, principal.userId);
  }

  async saveTemplate(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    this.mail.assertUse(principal);
    const body = (input ?? {}) as Record<string, unknown>;
    const name = text(body.name, 100);
    const html = typeof body.html === 'string' ? body.html : '';
    if (!name) throw mailInvalid('Nhập tên mẫu thư.');
    if (html.length > TEMPLATE_MAX) throw mailInvalid('Mẫu thư quá dài.');
    const existing = await this.store.templates(principal.tenantId, principal.userId);
    const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : randomUUID();
    if (!existing.some((item) => item.id === id) && existing.length >= MAX_TEMPLATES) throw mailInvalid(`Tối đa ${MAX_TEMPLATES} mẫu thư.`);
    await this.store.saveTemplate(principal.tenantId, principal.userId, { id, name, subject: text(body.subject, 300), html });
  }

  async deleteTemplate(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!(await this.store.deleteTemplate(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy mẫu thư.');
  }

  // ---------------------------------------------------------------- luật
  async rules(principal: TenantUserPrincipal, accountId: string): Promise<MailRule[]> {
    await this.owned(principal, accountId);
    return this.store.rules(principal.tenantId, principal.userId, accountId);
  }

  async saveRule(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<void> {
    await this.owned(principal, accountId);
    const body = (input ?? {}) as Record<string, unknown>;
    const conditions = (body.conditions ?? {}) as MailRule['conditions'];
    const actions = (body.actions ?? {}) as MailRule['actions'];
    const clean = {
      conditions: {
        ...(typeof conditions.from === 'string' && conditions.from.trim() ? { from: conditions.from.trim() } : {}),
        ...(typeof conditions.to === 'string' && conditions.to.trim() ? { to: conditions.to.trim() } : {}),
        ...(typeof conditions.subject === 'string' && conditions.subject.trim() ? { subject: conditions.subject.trim() } : {}),
        ...(typeof conditions.hasAttachment === 'boolean' ? { hasAttachment: conditions.hasAttachment } : {}),
      },
      actions: {
        ...(typeof actions.moveTo === 'string' && actions.moveTo ? { moveTo: actions.moveTo } : {}),
        ...(Number.isInteger(actions.category) ? { category: actions.category } : {}),
        ...(actions.markRead === true ? { markRead: true } : {}),
        ...(actions.flag === true ? { flag: true } : {}),
        ...(actions.delete === true ? { delete: true } : {}),
      },
    };
    const problem = ruleProblem(clean.conditions, clean.actions);
    if (problem) throw mailInvalid(problem);
    const name = text(body.name, 100) || 'Luật mới';
    const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : randomUUID();
    await this.store.saveRule(principal.tenantId, principal.userId, accountId, { id, name, enabled: body.enabled !== false, conditions: clean.conditions, actions: clean.actions, stopProcessing: body.stopProcessing === true }, MAX_RULES);
  }

  async deleteRule(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!(await this.store.deleteRule(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy luật.');
  }

  /** "Chạy luật trên thư hiện có": áp luật bật của hộp thư lên tối đa 500 thư mới nhất của một thư mục. */
  /** `minUid` có thì chỉ xét thư từ UID đó trở đi (chạy luật cho thư MỚI khi người dùng đang mở Mail, không đụng thư cũ). */
  async runRules(principal: TenantUserPrincipal, accountId: string, folder: string | undefined, minUid?: number): Promise<MailRulesRunResult> {
    await this.owned(principal, accountId);
    const rules = await this.store.rules(principal.tenantId, principal.userId, accountId);
    return this.mail.runImap(principal, accountId, (client) => applyRules(client, rules, { folder: folder && folder.length <= 500 ? folder : 'INBOX', limit: 500, ...(Number.isInteger(minUid) && (minUid as number) > 0 ? { minUid: minUid as number } : {}) }));
  }

  async reorderRules(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<MailRule[]> {
    await this.owned(principal, accountId);
    const ids = (Array.isArray((input as { ids?: unknown } | null)?.ids) ? ((input as { ids: unknown[] }).ids) : []).filter((id): id is string => typeof id === 'string' && UUID.test(id)).slice(0, 200);
    await this.store.reorderRules(principal.tenantId, principal.userId, accountId, ids);
    return this.store.rules(principal.tenantId, principal.userId, accountId);
  }

  /** Chặn người gửi = luật chuyển thư của địa chỉ đó vào Thư rác (và gỡ chặn = xoá luật). */
  async blockSender(principal: TenantUserPrincipal, accountId: string, address: unknown): Promise<void> {
    if (typeof address !== 'string' || !isMailAddress(address)) throw mailInvalid('Địa chỉ người gửi không hợp lệ.');
    const email = address.trim().toLowerCase();
    const existing = (await this.rules(principal, accountId)).find((rule) => rule.conditions.from?.toLowerCase() === email && rule.actions.moveTo === 'junk');
    await this.saveRule(principal, accountId, { id: existing?.id, name: `Chặn ${email}`, conditions: { from: email }, actions: { moveTo: 'junk', markRead: true }, stopProcessing: true });
  }

  // ---------------------------------------------------------------- chế độ báo thư mới
  async notifySettings(principal: TenantUserPrincipal, accountId: string): Promise<MailNotifySettings> {
    await this.owned(principal, accountId);
    return { mode: await this.store.notifyMode(principal.tenantId, principal.userId, accountId) };
  }

  async saveNotifySettings(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<MailNotifySettings> {
    await this.owned(principal, accountId);
    const mode = (input as { mode?: unknown } | null)?.mode;
    if (mode !== 'all' && mode !== 'important') throw mailInvalid('Chế độ báo thư không hợp lệ.');
    await this.store.saveNotifyMode(principal.tenantId, principal.userId, accountId, mode);
    return { mode };
  }

  // ---------------------------------------------------------------- trả lời tự động
  async vacation(principal: TenantUserPrincipal, accountId: string): Promise<MailVacation> {
    await this.owned(principal, accountId);
    return (await this.store.vacation(principal.tenantId, principal.userId, accountId)) ?? { enabled: false, subject: '', body: '', from: null, until: null };
  }

  async saveVacation(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<MailVacation> {
    await this.owned(principal, accountId);
    const body = (input ?? {}) as Record<string, unknown>;
    const date = (value: unknown): string | null => {
      if (typeof value !== 'string' || !value) return null;
      const parsed = new Date(value);
      if (Number.isNaN(parsed.getTime())) throw mailInvalid('Ngày không hợp lệ.');
      return parsed.toISOString();
    };
    const vacation: MailVacation = {
      enabled: body.enabled === true,
      subject: text(body.subject, 300),
      body: typeof body.body === 'string' ? body.body.slice(0, 5000) : '',
      from: date(body.from),
      until: date(body.until),
    };
    if (vacation.enabled && !vacation.body.trim()) throw mailInvalid('Nhập nội dung trả lời tự động.');
    if (vacation.from && vacation.until && vacation.until < vacation.from) throw mailInvalid('Ngày kết thúc phải sau ngày bắt đầu.');
    await this.store.saveVacation(principal.tenantId, principal.userId, accountId, vacation);
    return vacation;
  }

  // ---------------------------------------------------------------- danh bạ cá nhân ("Người")
  async contacts(principal: TenantUserPrincipal, query: string): Promise<MailContact[]> {
    this.mail.assertUse(principal);
    return this.store.contacts(principal.tenantId, principal.userId, query.slice(0, 100));
  }

  private cleanContact(raw: unknown, id: string): MailContact {
    const body = (raw ?? {}) as Record<string, unknown>;
    const name = text(body.name, 200);
    const emails = [...new Set((Array.isArray(body.emails) ? (body.emails as unknown[]) : []).filter((a): a is string => typeof a === 'string').map((a) => a.trim().toLowerCase()).filter(Boolean))].slice(0, 5);
    const phones = [...new Set((Array.isArray(body.phones) ? (body.phones as unknown[]) : []).filter((a): a is string => typeof a === 'string').map((a) => singleLine(a).slice(0, 40)).filter(Boolean))].slice(0, 5);
    const bad = emails.find((address) => !isMailAddress(address));
    if (bad) throw mailInvalid(`Địa chỉ không hợp lệ: ${bad.slice(0, 80)}`);
    if (!name && emails.length === 0) throw mailInvalid('Nhập tên hoặc email của liên hệ.');
    return { id, name: name || (emails[0] ?? ''), emails, phones, company: text(body.company, 200), title: text(body.title, 200), note: typeof body.note === 'string' ? body.note.slice(0, 2000) : '' };
  }

  async saveContact(principal: TenantUserPrincipal, input: unknown): Promise<MailContact> {
    this.mail.assertUse(principal);
    const raw = (input ?? {}) as Record<string, unknown>;
    const id = typeof raw.id === 'string' && UUID.test(raw.id) ? raw.id : randomUUID();
    const contact = this.cleanContact(raw, id);
    await this.store.saveContact(principal.tenantId, principal.userId, contact);
    return contact;
  }

  async deleteContact(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!UUID.test(id) || !(await this.store.deleteContact(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy liên hệ.');
  }

  /** Nhập hàng loạt (CSV/vCard đã được trình duyệt đọc thành danh sách): trùng địa chỉ chính thì gộp (dữ liệu đã có được giữ, chỉ điền chỗ trống và thêm email/điện thoại mới), không thì tạo; tối đa 2000 dòng một lần. */
  async importContacts(principal: TenantUserPrincipal, input: unknown): Promise<ImportMailContactsResult> {
    this.mail.assertUse(principal);
    const list = Array.isArray((input as { contacts?: unknown } | null)?.contacts) ? ((input as { contacts: unknown[] }).contacts) : [];
    if (list.length > 2000) throw mailInvalid('Mỗi lần nhập tối đa 2000 liên hệ.');
    let created = 0;
    let updated = 0;
    let skipped = 0;
    for (const raw of list) {
      try {
        const probe = this.cleanContact(raw, randomUUID());
        const existing = probe.emails[0] ? await this.store.contactByEmail(principal.tenantId, principal.userId, probe.emails[0]) : null;
        const merged: MailContact = existing ? { ...probe, id: existing.id, name: existing.name || probe.name, company: existing.company || probe.company, title: existing.title || probe.title, note: existing.note || probe.note, emails: [...new Set([...existing.emails, ...probe.emails])].slice(0, 5), phones: [...new Set([...existing.phones, ...probe.phones])].slice(0, 5) } : probe;
        await this.store.saveContact(principal.tenantId, principal.userId, merged);
        if (existing) updated += 1;
        else created += 1;
      } catch (error) {
        if ((error as { code?: string } | null)?.code === 'MAIL_NOT_READY') throw error;
        skipped += 1;
      }
    }
    return { created, updated, skipped };
  }

  // ---------------------------------------------------------------- màu và yêu thích thư mục
  async folderMeta(principal: TenantUserPrincipal, accountId: string): Promise<MailFolderMeta[]> {
    await this.owned(principal, accountId);
    return this.store.folderMeta(principal.tenantId, principal.userId, accountId);
  }

  async saveFolderMeta(principal: TenantUserPrincipal, accountId: string, input: unknown): Promise<MailFolderMeta> {
    await this.owned(principal, accountId);
    const body = (input ?? {}) as Record<string, unknown>;
    const path = typeof body.path === 'string' ? body.path : '';
    if (!path || path.length > 500) throw mailInvalid('Thư mục không hợp lệ.');
    const color = typeof body.color === 'string' && /^#[0-9a-f]{6}$/i.test(body.color) ? body.color.toLowerCase() : '';
    const meta: MailFolderMeta = { path, color, favorite: body.favorite === true };
    await this.store.saveFolderMeta(principal.tenantId, principal.userId, accountId, meta);
    return meta;
  }

  // ---------------------------------------------------------------- nhóm và gợi ý người nhận
  async groups(principal: TenantUserPrincipal): Promise<MailContactGroup[]> {
    this.mail.assertUse(principal);
    return this.store.groups(principal.tenantId, principal.userId);
  }

  async saveGroup(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    this.mail.assertUse(principal);
    const body = (input ?? {}) as Record<string, unknown>;
    const name = text(body.name, 100);
    const addresses = [...new Set((Array.isArray(body.addresses) ? (body.addresses as unknown[]) : []).filter((a): a is string => typeof a === 'string').map((a) => a.trim().toLowerCase()))];
    if (!name) throw mailInvalid('Nhập tên nhóm.');
    if (!addresses.length || addresses.length > MAIL_MAX_RECIPIENTS) throw mailInvalid(`Nhóm cần từ 1 đến ${MAIL_MAX_RECIPIENTS} địa chỉ.`);
    const bad = addresses.find((a) => !isMailAddress(a));
    if (bad) throw mailInvalid(`Địa chỉ không hợp lệ: ${bad.slice(0, 80)}`);
    const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : randomUUID();
    await this.store.saveGroup(principal.tenantId, principal.userId, { id, name, addresses });
  }

  async deleteGroup(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!(await this.store.deleteGroup(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy nhóm.');
  }

  /**
   * Gợi ý khi gõ người nhận: nhóm cá nhân, người đã gửi thư tới (thư mục Đã gửi của hộp thư, nhớ 10 phút), danh bạ cá nhân, nhân sự ERP
   * và liên hệ/khách hàng CRM (chỉ khi người dùng có quyền xem Bán hàng). Mỗi gợi ý mang nguồn.
   */
  async suggest(principal: TenantUserPrincipal, query: string, accountId?: string): Promise<MailContactSuggestion[]> {
    this.mail.assertUse(principal);
    const q = query.trim().toLowerCase().slice(0, 100);
    if (q.length < 1) return [];
    const out: MailContactSuggestion[] = [];
    const seen = new Set<string>();
    const add = (item: MailContactSuggestion) => {
      const key = item.address.toLowerCase();
      if (seen.has(key) || out.length >= 12) return;
      seen.add(key);
      out.push(item);
    };
    for (const group of await this.store.groups(principal.tenantId, principal.userId)) {
      if (group.name.toLowerCase().includes(q)) add({ name: `${group.name} (${group.addresses.length})`, address: group.addresses.join(', '), source: 'group' });
    }
    try {
      for (const item of await this.recent(principal, accountId)) if (item.address.toLowerCase().includes(q) || item.name.toLowerCase().includes(q)) add(item);
    } catch {
      /* chưa nối được hộp thư: bỏ qua nguồn lịch sử */
    }
    // Danh bạ cá nhân đứng trước nhân sự và CRM; CRM chỉ cho người có quyền xem Bán hàng (`crm.read`).
    for (const item of await this.store.contactSuggestions(principal.tenantId, principal.userId, q).catch(() => [])) add(item);
    for (const item of await this.store.directory(principal.tenantId, q.replace(/[%_]/g, ''))) add(item);
    const permissions = principal.permissions ?? [];
    if (isTenantAdmin(principal.roles) || permissions.includes('tenant.manage') || tenantActionHeld(permissions, 'crm.read')) {
      for (const item of await this.store.crmContacts(principal.tenantId, q.replace(/[%_]/g, ''))) add(item);
    }
    return out;
  }

  /** Địa chỉ đã gửi gần đây (tối đa 300 thư mới nhất của thư mục Đã gửi), xếp theo số lần gửi. */
  private async recent(principal: TenantUserPrincipal, accountId?: string): Promise<MailContactSuggestion[]> {
    const account = await this.mail.resolveAccount(principal, accountId);
    const key = account.id;
    const cached = this.history.get(key);
    if (cached && cached.at > this.now() - 600_000) return cached.list;
    const counts = new Map<string, { name: string; count: number }>();
    await this.mail.runImap(principal, account.id, async (client) => {
      const folders = await listFoldersLight(client);
      const sent = folders.find((folder) => folder.role === 'sent');
      if (!sent) return;
      const lock = await client.getMailboxLock(sent.path, { readOnly: true });
      try {
        const total = client.mailbox ? client.mailbox.exists : 0;
        if (!total) return;
        const first = Math.max(1, total - 299);
        for await (const message of client.fetch(`${first}:${total}`, { envelope: true })) {
          for (const person of [...(message.envelope?.to ?? []), ...(message.envelope?.cc ?? [])]) {
            const address = person.address?.trim().toLowerCase();
            if (!address) continue;
            const entry = counts.get(address) ?? { name: person.name?.trim() ?? '', count: 0 };
            entry.count += 1;
            if (!entry.name && person.name) entry.name = person.name.trim();
            counts.set(address, entry);
          }
        }
      } finally {
        lock.release();
      }
    });
    const list = [...counts.entries()].sort((a, b) => b[1].count - a[1].count).map(([address, entry]) => ({ name: entry.name, address, source: 'history' as const }));
    this.history.set(key, { at: this.now(), list });
    return list;
  }

  /** Địa chỉ "ưu tiên" cho tab Ưu tiên/Khác: người mình đã từng gửi thư tới. */
  async known(principal: TenantUserPrincipal, accountId?: string): Promise<string[]> {
    this.mail.assertUse(principal);
    try {
      return (await this.recent(principal, accountId)).map((item) => item.address);
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- thư hẹn giờ
  /** Lưu thư hẹn giờ ở ERP; worker gửi đúng giờ bằng SMTP của hộp thư (không phụ thuộc trình duyệt). */
  async schedule(principal: TenantUserPrincipal, payload: unknown, files: readonly UploadedFile[]): Promise<MailScheduledItem> {
    const body = (payload ?? {}) as Record<string, unknown>;
    const account = await this.mail.resolveAccount(principal, typeof body.accountId === 'string' ? body.accountId : undefined);
    const sendAt = typeof body.scheduleAt === 'string' ? new Date(body.scheduleAt) : new Date(NaN);
    const now = this.now();
    if (Number.isNaN(sendAt.getTime())) throw mailInvalid('Giờ hẹn gửi không hợp lệ.');
    if (sendAt.getTime() < now + 60_000) throw mailInvalid('Giờ hẹn gửi phải sau hiện tại ít nhất 1 phút.');
    if (sendAt.getTime() > now + 90 * 86_400_000) throw mailInvalid('Chỉ hẹn giờ gửi trong vòng 90 ngày.');
    const list = (raw: unknown): string[] => [...new Set((Array.isArray(raw) ? (raw as unknown[]) : []).filter((a): a is string => typeof a === 'string').map((a) => a.trim()).filter(Boolean))];
    const to = list(body.to);
    const cc = list(body.cc);
    const bcc = list(body.bcc);
    const everyone = [...to, ...cc, ...bcc];
    if (!everyone.length) throw mailInvalid('Nhập ít nhất một người nhận.');
    if (everyone.length > MAIL_MAX_RECIPIENTS) throw mailInvalid(`Mỗi thư tối đa ${MAIL_MAX_RECIPIENTS} người nhận.`);
    const bad = everyone.find((a) => !isMailAddress(a));
    if (bad) throw mailInvalid(`Địa chỉ không hợp lệ: ${bad.slice(0, 80)}`);
    const html = typeof body.html === 'string' ? body.html : '';
    if (html.length > 2_000_000) throw mailInvalid('Nội dung thư quá dài.');
    const total = files.reduce((sum, file) => sum + file.size, 0);
    if (files.length > 10 || total > 20 * 1024 * 1024) throw mailInvalid('Thư hẹn giờ tối đa 10 tệp, tổng 20 MB.');
    const id = randomUUID();
    const subject = text(body.subject, 300);
    await this.store.createScheduled(principal.tenantId, {
      id,
      accountId: account.id,
      userId: principal.userId,
      sendAt: sendAt.toISOString(),
      payload: { to, cc, bcc, subject, html, ...(body.priority === 'high' || body.priority === 'low' ? { priority: body.priority } : {}), ...(body.readReceipt === true ? { readReceipt: true } : {}) },
      files: files.map((file) => ({ id: randomUUID(), filename: file.originalname.slice(0, 200), contentType: file.mimetype.slice(0, 150), content: file.buffer })),
      maxPending: MAX_PENDING_SCHEDULED,
    });
    return { id, accountId: account.id, sendAt: sendAt.toISOString(), subject, to, status: 'pending', lastError: '' };
  }

  async scheduled(principal: TenantUserPrincipal): Promise<MailScheduledItem[]> {
    this.mail.assertUse(principal);
    return this.store.scheduled(principal.tenantId, principal.userId);
  }

  async cancelScheduled(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!UUID.test(id) || !(await this.store.cancelScheduled(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy thư hẹn giờ (có thể đang gửi).');
  }

  // ---------------------------------------------------------------- liên kết nghiệp vụ
  async link(principal: TenantUserPrincipal, input: unknown): Promise<void> {
    const body = (input ?? {}) as Partial<CreateMailLinkRequest>;
    if (!body.entityType || !ENTITY_TYPES.includes(body.entityType)) throw mailInvalid('Loại hồ sơ không hợp lệ.');
    if (typeof body.entityId !== 'string' || !UUID.test(body.entityId)) throw mailInvalid('Mã hồ sơ không hợp lệ.');
    if (typeof body.folder !== 'string' || !body.folder || !Number.isInteger(body.uid)) throw mailInvalid('Thư không hợp lệ.');
    const account = await this.mail.resolveAccount(principal, body.accountId);
    const folder = body.folder;
    const uid = Number(body.uid);
    const message = await this.mail.runImap(principal, account.id, (client) => readMessage(client, { folder, uid, markSeen: false, allowRemoteImages: false }));
    await this.store.createLink(principal.tenantId, {
      id: randomUUID(),
      accountId: account.id,
      userId: principal.userId,
      entityType: body.entityType,
      entityId: body.entityId,
      messageId: message.messageId || `${account.id}:${folder}:${uid}`,
      folder,
      uid,
      subject: message.subject,
      fromAddress: message.from?.address ?? '',
      fromName: message.from?.name ?? '',
      date: message.date,
    });
  }

  /** Thư của CHÍNH người này đã gắn vào một hồ sơ. Quyền xem hồ sơ do nơi hiển thị (phân hệ chủ) kiểm; ở đây luôn chỉ trả thư của người gọi. */
  async linksFor(principal: TenantUserPrincipal, entityType: string, entityId: string): Promise<MailLink[]> {
    this.mail.assertUse(principal);
    if (!ENTITY_TYPES.includes(entityType as MailLinkEntity) || !UUID.test(entityId)) throw mailInvalid('Hồ sơ không hợp lệ.');
    return this.store.linksFor(principal.tenantId, principal.userId, entityType as MailLinkEntity, entityId);
  }

  async unlink(principal: TenantUserPrincipal, id: string): Promise<void> {
    this.mail.assertUse(principal);
    if (!UUID.test(id) || !(await this.store.deleteLink(principal.tenantId, principal.userId, id))) throw mailNotFound('Không tìm thấy liên kết.');
  }
}

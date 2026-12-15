import type { MailAccountStatus, MailServerSettings, SaveMailServerSettingsRequest } from '@enterprise-platform/contracts-mail';
import { mailInvalid } from '../lib/mail-errors.js';
import { EMPTY_MAIL_SETTINGS, type MailAccountRow, type MailStorePort, type ProfilePatch, type SaveAccountInput } from '../lib/mail-store.js';

/** Kho trong bộ nhớ cho test (không có DB). Bắt chước ràng buộc của bảng: tối đa N hộp mỗi người, không trùng email mỗi người. */
export class MemoryMailStore implements MailStorePort {
  settingsValue: MailServerSettings = EMPTY_MAIL_SETTINGS;
  readonly rows = new Map<string, MailAccountRow>();
  private counter = 0;

  async settings(): Promise<MailServerSettings> {
    return this.settingsValue;
  }

  async saveSettings(_tenantId: string, _userId: string, input: SaveMailServerSettingsRequest): Promise<MailServerSettings> {
    this.settingsValue = { ...input, configured: input.imap.host !== '' && input.smtp.host !== '', updatedAt: new Date().toISOString() };
    return this.settingsValue;
  }

  async accounts(_tenantId: string, userId: string): Promise<MailAccountRow[]> {
    return [...this.rows.values()].filter((row) => row.userId === userId).sort((a, b) => a.sortOrder - b.sortOrder);
  }

  async saveAccount(tenantId: string, input: SaveAccountInput): Promise<MailAccountRow> {
    const mine = await this.accounts(tenantId, input.userId);
    const existing = this.rows.get(input.id);
    if (existing && existing.userId !== input.userId) throw mailInvalid('Không tìm thấy hộp thư cần sửa.');
    if (!existing && mine.length >= input.maxAccounts) throw mailInvalid(`Mỗi người tối đa ${input.maxAccounts} hộp thư.`);
    if (mine.some((row) => row.id !== input.id && row.email.toLowerCase() === input.email.toLowerCase())) throw mailInvalid('Hộp thư này đã được thêm.');
    const row: MailAccountRow = {
      id: input.id,
      userId: input.userId,
      email: input.email,
      username: input.username,
      passwordCipher: input.passwordCipher,
      displayName: input.displayName,
      color: input.color,
      signature: existing?.signature ?? '',
      isDefault: existing?.isDefault ?? mine.length === 0,
      sortOrder: existing?.sortOrder ?? this.counter++,
      notify: existing?.notify ?? true,
      serverOverride: input.serverOverride,
      status: 'ok',
      lastError: '',
      lastCheckedAt: new Date().toISOString(),
      lastActiveAt: null,
      notifiedUidValidity: null,
      notifiedUidNext: null,
    };
    this.rows.set(row.id, row);
    return row;
  }

  async updateProfile(tenantId: string, userId: string, accountId: string, patch: ProfilePatch): Promise<MailAccountRow | null> {
    const row = this.rows.get(accountId);
    if (!row || row.userId !== userId) return null;
    const next: MailAccountRow = {
      ...row,
      ...(patch.displayName !== undefined ? { displayName: patch.displayName } : {}),
      ...(patch.signature !== undefined ? { signature: patch.signature } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.notify !== undefined ? { notify: patch.notify } : {}),
      ...(patch.sortOrder !== undefined ? { sortOrder: patch.sortOrder } : {}),
    };
    this.rows.set(accountId, next);
    if (patch.isDefault) {
      for (const mine of await this.accounts(tenantId, userId)) this.rows.set(mine.id, { ...this.rows.get(mine.id)!, isDefault: mine.id === accountId });
    }
    return this.rows.get(accountId)!;
  }

  async deleteAccount(tenantId: string, userId: string, accountId: string): Promise<boolean> {
    const row = this.rows.get(accountId);
    if (!row || row.userId !== userId) return false;
    this.rows.delete(accountId);
    const rest = await this.accounts(tenantId, userId);
    if (rest.length && !rest.some((item) => item.isDefault)) this.rows.set(rest[0]!.id, { ...rest[0]!, isDefault: true });
    return true;
  }

  async markStatus(_tenantId: string, accountId: string, status: MailAccountStatus, error: string): Promise<void> {
    const row = this.rows.get(accountId);
    if (row) this.rows.set(accountId, { ...row, status, lastError: error });
  }

  async touchActive(): Promise<void> {
    return undefined;
  }
}

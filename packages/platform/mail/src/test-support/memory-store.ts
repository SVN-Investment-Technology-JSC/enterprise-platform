import type { MailAccountStatus, MailServerSettings, SaveMailServerSettingsRequest } from '@enterprise-platform/contracts-mail';
import { EMPTY_MAIL_SETTINGS, type MailAccountRow, type MailStorePort } from '../lib/mail-store.js';

/** Kho trong bộ nhớ cho test (không có DB). */
export class MemoryMailStore implements MailStorePort {
  settingsValue: MailServerSettings = EMPTY_MAIL_SETTINGS;
  readonly accounts = new Map<string, MailAccountRow>();

  async settings(): Promise<MailServerSettings> {
    return this.settingsValue;
  }

  async saveSettings(_tenantId: string, _userId: string, input: SaveMailServerSettingsRequest): Promise<MailServerSettings> {
    this.settingsValue = { ...input, configured: input.imap.host !== '' && input.smtp.host !== '', updatedAt: new Date().toISOString() };
    return this.settingsValue;
  }

  async account(_tenantId: string, userId: string): Promise<MailAccountRow | null> {
    return this.accounts.get(userId) ?? null;
  }

  async saveAccount(_tenantId: string, input: { userId: string; email: string; username: string; passwordCipher: string; displayName: string }): Promise<MailAccountRow> {
    const row: MailAccountRow = {
      userId: input.userId,
      email: input.email,
      username: input.username,
      passwordCipher: input.passwordCipher,
      displayName: input.displayName,
      signature: this.accounts.get(input.userId)?.signature ?? '',
      status: 'ok',
      lastError: '',
      lastCheckedAt: new Date().toISOString(),
      lastActiveAt: null,
      notifiedUidValidity: null,
      notifiedUidNext: null,
    };
    this.accounts.set(input.userId, row);
    return row;
  }

  async updateProfile(_tenantId: string, userId: string, displayName: string, signature: string): Promise<MailAccountRow | null> {
    const row = this.accounts.get(userId);
    if (!row) return null;
    const next = { ...row, displayName, signature };
    this.accounts.set(userId, next);
    return next;
  }

  async deleteAccount(_tenantId: string, userId: string): Promise<boolean> {
    return this.accounts.delete(userId);
  }

  async markStatus(_tenantId: string, userId: string, status: MailAccountStatus, error: string): Promise<void> {
    const row = this.accounts.get(userId);
    if (row) this.accounts.set(userId, { ...row, status, lastError: error });
  }

  async touchActive(): Promise<void> {
    return undefined;
  }
}

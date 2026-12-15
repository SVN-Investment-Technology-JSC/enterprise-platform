import type {
  MailContact,
  MailContactGroup,
  MailFolderMeta,
  MailContactSuggestion,
  MailLink,
  MailLinkEntity,
  MailNotifyMode,
  MailRule,
  MailRuleActions,
  MailRuleConditions,
  MailScheduledItem,
  MailSignature,
  MailTemplate,
  MailVacation,
} from '@enterprise-platform/contracts-mail';
import { mailInvalid, mailNotFound } from './mail-errors.js';
import { guardMailSchema, type MailDatabases } from './mail-store.js';

const iso = (value: Date | string | null): string | null => (value === null ? null : new Date(value).toISOString());

export interface ScheduledRow {
  readonly id: string;
  readonly accountId: string;
  readonly userId: string;
  readonly sendAt: string;
  readonly payload: Record<string, unknown>;
  readonly attempts: number;
}

export interface ScheduledFile {
  readonly filename: string;
  readonly contentType: string;
  readonly content: Buffer;
}

/** Kho dữ liệu phần mở rộng của Mail: chữ ký, mẫu thư, luật, trả lời tự động, nhóm người nhận, thư hẹn giờ, liên kết nghiệp vụ. */
export class MailExtrasStore {
  constructor(private readonly databases: MailDatabases) {}

  private async db(tenantId: string) {
    return this.databases.pool(tenantId);
  }

  /** Hộp thư phải thuộc người này (chống thao tác chéo người dùng). */
  async ownsAccount(tenantId: string, userId: string, accountId: string): Promise<boolean> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query(`SELECT 1 FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $2`, [accountId, userId]);
      return rows.length > 0;
    });
  }

  // ---------------------------------------------------------------- chế độ báo thư mới (migration 0059)
  async notifyMode(tenantId: string, userId: string, accountId: string): Promise<MailNotifyMode> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ notify_mode: string }>(`SELECT notify_mode FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $2`, [accountId, userId]);
      return rows[0]?.notify_mode === 'important' ? 'important' : 'all';
    });
  }

  async saveNotifyMode(tenantId: string, userId: string, accountId: string, mode: MailNotifyMode): Promise<void> {
    return guardMailSchema(async () => {
      await (await this.db(tenantId)).query(`UPDATE core_schema.mail_accounts SET notify_mode = $3, updated_at = now() WHERE id = $1 AND user_id = $2`, [accountId, userId, mode]);
    });
  }

  // ---------------------------------------------------------------- chữ ký
  async signatures(tenantId: string, userId: string, accountId?: string): Promise<MailSignature[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; account_id: string; name: string; html: string; default_new: boolean; default_reply: boolean }>(
        `SELECT s.id, s.account_id, s.name, s.html, s.default_new, s.default_reply
           FROM core_schema.mail_signatures s JOIN core_schema.mail_accounts a ON a.id = s.account_id
          WHERE a.user_id = $1 AND ($2::uuid IS NULL OR s.account_id = $2) ORDER BY s.created_at`,
        [userId, accountId ?? null],
      );
      return rows.map((row) => ({ id: row.id, accountId: row.account_id, name: row.name, html: row.html, defaultNew: row.default_new, defaultReply: row.default_reply }));
    });
  }

  async saveSignature(tenantId: string, userId: string, accountId: string, input: { id: string; name: string; html: string; defaultNew: boolean; defaultReply: boolean }): Promise<void> {
    if (!(await this.ownsAccount(tenantId, userId, accountId))) throw mailNotFound('Không tìm thấy hộp thư.');
    await guardMailSchema(async () => {
      const db = await this.db(tenantId);
      // Mặc định là duy nhất mỗi hộp: đặt cái này thì bỏ cờ ở các chữ ký khác.
      if (input.defaultNew) await db.query(`UPDATE core_schema.mail_signatures SET default_new = false WHERE account_id = $1 AND id <> $2`, [accountId, input.id]);
      if (input.defaultReply) await db.query(`UPDATE core_schema.mail_signatures SET default_reply = false WHERE account_id = $1 AND id <> $2`, [accountId, input.id]);
      const result = await db.query(
        `INSERT INTO core_schema.mail_signatures (id, account_id, name, html, default_new, default_reply) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, html = EXCLUDED.html, default_new = EXCLUDED.default_new, default_reply = EXCLUDED.default_reply
         WHERE core_schema.mail_signatures.account_id = $2`,
        [input.id, accountId, input.name, input.html, input.defaultNew, input.defaultReply],
      );
      if ((result.rowCount ?? 0) === 0) throw mailNotFound('Không tìm thấy chữ ký.');
    });
  }

  async deleteSignature(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `DELETE FROM core_schema.mail_signatures s USING core_schema.mail_accounts a WHERE s.id = $1 AND a.id = s.account_id AND a.user_id = $2`,
        [id, userId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  // ---------------------------------------------------------------- mẫu thư
  async templates(tenantId: string, userId: string): Promise<MailTemplate[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<MailTemplate>(`SELECT id, name, subject, html FROM core_schema.mail_templates WHERE user_id = $1 ORDER BY name`, [userId]);
      return rows;
    });
  }

  async saveTemplate(tenantId: string, userId: string, input: MailTemplate): Promise<void> {
    await guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `INSERT INTO core_schema.mail_templates (id, user_id, name, subject, html) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, subject = EXCLUDED.subject, html = EXCLUDED.html WHERE core_schema.mail_templates.user_id = $2`,
        [input.id, userId, input.name, input.subject, input.html],
      );
      if ((result.rowCount ?? 0) === 0) throw mailNotFound('Không tìm thấy mẫu thư.');
    });
  }

  async deleteTemplate(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => ((await (await this.db(tenantId)).query(`DELETE FROM core_schema.mail_templates WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount ?? 0) > 0);
  }

  // ---------------------------------------------------------------- luật
  async rules(tenantId: string, userId: string, accountId: string): Promise<MailRule[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; account_id: string; name: string; enabled: boolean; conditions: MailRuleConditions; actions: MailRuleActions; stop_processing: boolean; sort_order: number }>(
        `SELECT r.id, r.account_id, r.name, r.enabled, r.conditions, r.actions, r.stop_processing, r.sort_order
           FROM core_schema.mail_rules r JOIN core_schema.mail_accounts a ON a.id = r.account_id WHERE a.user_id = $1 AND r.account_id = $2 ORDER BY r.sort_order, r.created_at`,
        [userId, accountId],
      );
      return rows.map((row) => ({ id: row.id, accountId: row.account_id, name: row.name, enabled: row.enabled, conditions: row.conditions, actions: row.actions, stopProcessing: row.stop_processing, sortOrder: row.sort_order }));
    });
  }

  async saveRule(tenantId: string, userId: string, accountId: string, input: { id: string; name: string; enabled: boolean; conditions: MailRuleConditions; actions: MailRuleActions; stopProcessing: boolean }, maxRules: number): Promise<void> {
    if (!(await this.ownsAccount(tenantId, userId, accountId))) throw mailNotFound('Không tìm thấy hộp thư.');
    await guardMailSchema(async () => {
      const db = await this.db(tenantId);
      const { rows } = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM core_schema.mail_rules WHERE account_id = $1 AND id <> $2`, [accountId, input.id]);
      if (Number(rows[0]?.n ?? 0) >= maxRules) throw mailInvalid(`Mỗi hộp thư tối đa ${maxRules} luật.`);
      const result = await db.query(
        `INSERT INTO core_schema.mail_rules (id, account_id, name, enabled, conditions, actions, stop_processing, sort_order)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, COALESCE((SELECT max(sort_order) + 1 FROM core_schema.mail_rules WHERE account_id = $2), 0))
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, enabled = EXCLUDED.enabled, conditions = EXCLUDED.conditions, actions = EXCLUDED.actions, stop_processing = EXCLUDED.stop_processing
         WHERE core_schema.mail_rules.account_id = $2`,
        [input.id, accountId, input.name, input.enabled, JSON.stringify(input.conditions), JSON.stringify(input.actions), input.stopProcessing],
      );
      if ((result.rowCount ?? 0) === 0) throw mailNotFound('Không tìm thấy luật.');
    });
  }

  /** Đặt thứ tự luật theo danh sách mã (luật không có trong danh sách giữ nguyên chỗ sau cùng). */
  async reorderRules(tenantId: string, userId: string, accountId: string, ids: readonly string[]): Promise<void> {
    await guardMailSchema(async () => {
      const db = await this.db(tenantId);
      for (const [index, id] of ids.entries()) {
        await db.query(`UPDATE core_schema.mail_rules r SET sort_order = $1 FROM core_schema.mail_accounts a WHERE r.id = $2 AND r.account_id = $3 AND a.id = r.account_id AND a.user_id = $4`, [index, id, accountId, userId]);
      }
    });
  }

  async deleteRule(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `DELETE FROM core_schema.mail_rules r USING core_schema.mail_accounts a WHERE r.id = $1 AND a.id = r.account_id AND a.user_id = $2`,
        [id, userId],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  // ---------------------------------------------------------------- trả lời tự động
  async vacation(tenantId: string, userId: string, accountId: string): Promise<MailVacation | null> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ vacation_enabled: boolean; vacation_subject: string; vacation_body: string; vacation_from: Date | null; vacation_until: Date | null }>(
        `SELECT vacation_enabled, vacation_subject, vacation_body, vacation_from, vacation_until FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $2`,
        [accountId, userId],
      );
      const row = rows[0];
      return row ? { enabled: row.vacation_enabled, subject: row.vacation_subject, body: row.vacation_body, from: iso(row.vacation_from), until: iso(row.vacation_until) } : null;
    });
  }

  /** Bật trả lời tự động đặt mốc UID để chỉ trả lời thư tới SAU lúc bật (không trả lời thư cũ). */
  async saveVacation(tenantId: string, userId: string, accountId: string, input: MailVacation): Promise<boolean> {
    return guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `UPDATE core_schema.mail_accounts SET vacation_enabled = $3, vacation_subject = $4, vacation_body = $5, vacation_from = $6, vacation_until = $7,
                vacation_since_uid = CASE WHEN $3 AND NOT vacation_enabled THEN COALESCE(notified_uid_next, 0) ELSE vacation_since_uid END, updated_at = now()
          WHERE id = $1 AND user_id = $2`,
        [accountId, userId, input.enabled, input.subject, input.body, input.from, input.until],
      );
      return (result.rowCount ?? 0) > 0;
    });
  }

  // ---------------------------------------------------------------- nhóm người nhận và gợi ý
  async groups(tenantId: string, userId: string): Promise<MailContactGroup[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; name: string; addresses: string[] }>(`SELECT id, name, addresses FROM core_schema.mail_contact_groups WHERE user_id = $1 ORDER BY name`, [userId]);
      return rows.map((row) => ({ id: row.id, name: row.name, addresses: row.addresses }));
    });
  }

  async saveGroup(tenantId: string, userId: string, input: MailContactGroup): Promise<void> {
    await guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `INSERT INTO core_schema.mail_contact_groups (id, user_id, name, addresses) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, addresses = EXCLUDED.addresses WHERE core_schema.mail_contact_groups.user_id = $2`,
        [input.id, userId, input.name, JSON.stringify(input.addresses)],
      );
      if ((result.rowCount ?? 0) === 0) throw mailNotFound('Không tìm thấy nhóm.');
    });
  }

  async deleteGroup(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => ((await (await this.db(tenantId)).query(`DELETE FROM core_schema.mail_contact_groups WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount ?? 0) > 0);
  }

  /** Danh bạ nhân sự ERP (người dùng đang hoạt động) khớp từ khoá. */
  async directory(tenantId: string, q: string, limit = 8): Promise<MailContactSuggestion[]> {
    return guardMailSchema(async () => {
      const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const { rows } = await (await this.db(tenantId)).query<{ full_name: string; email: string }>(
        `SELECT full_name, email FROM core_schema.users WHERE is_active AND status = 'active' AND (full_name ILIKE $1 OR email ILIKE $1) ORDER BY full_name LIMIT $2`,
        [like, limit],
      );
      return rows.map((row) => ({ name: row.full_name, address: row.email, source: 'directory' as const }));
    });
  }

  // ---------------------------------------------------------------- danh bạ cá nhân (migration 0059)
  private contactOf(row: { id: string; name: string; emails: string[]; phones: string[]; company: string; job_title: string; note: string }): MailContact {
    return { id: row.id, name: row.name, emails: row.emails, phones: row.phones, company: row.company, title: row.job_title, note: row.note };
  }

  async contacts(tenantId: string, userId: string, q = '', limit = 500): Promise<MailContact[]> {
    return guardMailSchema(async () => {
      const like = `%${q.trim().replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const { rows } = await (await this.db(tenantId)).query<{ id: string; name: string; emails: string[]; phones: string[]; company: string; job_title: string; note: string }>(
        `SELECT id, name, emails, phones, company, job_title, note FROM core_schema.mail_contacts
          WHERE user_id = $1 AND ($2 = '%%' OR name ILIKE $2 OR emails::text ILIKE $2 OR company ILIKE $2 OR phones::text ILIKE $2)
          ORDER BY lower(name) LIMIT $3`,
        [userId, like, limit],
      );
      return rows.map((row) => this.contactOf(row));
    });
  }

  async saveContact(tenantId: string, userId: string, input: MailContact): Promise<void> {
    await guardMailSchema(async () => {
      const result = await (await this.db(tenantId)).query(
        `INSERT INTO core_schema.mail_contacts (id, user_id, name, emails, phones, company, job_title, note) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, emails = EXCLUDED.emails, phones = EXCLUDED.phones, company = EXCLUDED.company, job_title = EXCLUDED.job_title, note = EXCLUDED.note, updated_at = now()
          WHERE core_schema.mail_contacts.user_id = $2`,
        [input.id, userId, input.name, JSON.stringify(input.emails), JSON.stringify(input.phones), input.company, input.title, input.note],
      );
      if ((result.rowCount ?? 0) === 0) throw mailNotFound('Không tìm thấy liên hệ.');
    });
  }

  async deleteContact(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => ((await (await this.db(tenantId)).query(`DELETE FROM core_schema.mail_contacts WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount ?? 0) > 0);
  }

  /** Liên hệ có địa chỉ này (không phân biệt hoa thường) để nhập danh bạ không tạo trùng. */
  async contactByEmail(tenantId: string, userId: string, email: string): Promise<MailContact | null> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; name: string; emails: string[]; phones: string[]; company: string; job_title: string; note: string }>(
        `SELECT id, name, emails, phones, company, job_title, note FROM core_schema.mail_contacts WHERE user_id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(emails) e WHERE lower(e) = lower($2)) LIMIT 1`,
        [userId, email],
      );
      return rows[0] ? this.contactOf(rows[0]) : null;
    });
  }

  /** Gợi ý từ danh bạ cá nhân: mỗi địa chỉ của liên hệ khớp một dòng. */
  async contactSuggestions(tenantId: string, userId: string, q: string, limit = 8): Promise<MailContactSuggestion[]> {
    const out: MailContactSuggestion[] = [];
    for (const contact of await this.contacts(tenantId, userId, q, limit)) {
      for (const email of contact.emails) {
        if (out.length < limit && (contact.name.toLowerCase().includes(q) || email.toLowerCase().includes(q) || contact.company.toLowerCase().includes(q))) out.push({ name: contact.name, address: email, source: 'contact' });
      }
    }
    return out;
  }

  /** Liên hệ và khách hàng của Bán hàng (CRM) khớp từ khoá. Tenant không bật CRM (chưa có bảng) thì rỗng; người gọi đã kiểm quyền xem CRM. */
  async crmContacts(tenantId: string, q: string, limit = 6): Promise<MailContactSuggestion[]> {
    try {
      const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const { rows } = await (await this.db(tenantId)).query<{ name: string; email: string }>(
        `SELECT name, email FROM (
           SELECT c.full_name AS name, c.email FROM crm_schema.customer_contacts c WHERE c.email IS NOT NULL AND c.email <> ''
           UNION ALL
           SELECT cu.name, cu.email FROM crm_schema.customers cu WHERE cu.email IS NOT NULL AND cu.email <> ''
         ) x WHERE name ILIKE $1 OR email ILIKE $1 ORDER BY name LIMIT $2`,
        [like, limit],
      );
      return rows.map((row) => ({ name: row.name, address: row.email, source: 'crm' as const }));
    } catch {
      return [];
    }
  }

  // ---------------------------------------------------------------- màu và yêu thích của thư mục (migration 0059)
  async folderMeta(tenantId: string, userId: string, accountId: string): Promise<MailFolderMeta[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ folder_path: string; color: string; favorite: boolean }>(
        `SELECT m.folder_path, m.color, m.favorite FROM core_schema.mail_folder_meta m JOIN core_schema.mail_accounts a ON a.id = m.account_id WHERE a.id = $1 AND a.user_id = $2`,
        [accountId, userId],
      );
      return rows.map((row) => ({ path: row.folder_path, color: row.color, favorite: row.favorite }));
    });
  }

  async saveFolderMeta(tenantId: string, userId: string, accountId: string, input: MailFolderMeta): Promise<void> {
    await guardMailSchema(async () => {
      const db = await this.db(tenantId);
      if (!input.color && !input.favorite) {
        await db.query(`DELETE FROM core_schema.mail_folder_meta WHERE account_id = $1 AND folder_path = $2 AND EXISTS (SELECT 1 FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $3)`, [accountId, input.path, userId]);
        return;
      }
      await db.query(
        `INSERT INTO core_schema.mail_folder_meta (account_id, folder_path, color, favorite)
         SELECT $1, $2, $3, $4 WHERE EXISTS (SELECT 1 FROM core_schema.mail_accounts WHERE id = $1 AND user_id = $5)
         ON CONFLICT (account_id, folder_path) DO UPDATE SET color = EXCLUDED.color, favorite = EXCLUDED.favorite`,
        [accountId, input.path, input.color, input.favorite, userId],
      );
    });
  }

  // ---------------------------------------------------------------- thư hẹn giờ
  async createScheduled(tenantId: string, input: { id: string; accountId: string; userId: string; sendAt: string; payload: Record<string, unknown>; files: readonly (ScheduledFile & { id: string })[]; maxPending: number }): Promise<void> {
    await guardMailSchema(async () => {
      const db = await this.db(tenantId);
      const { rows } = await db.query<{ n: string }>(`SELECT count(*)::text AS n FROM core_schema.mail_scheduled WHERE user_id = $1 AND status <> 'failed'`, [input.userId]);
      if (Number(rows[0]?.n ?? 0) >= input.maxPending) throw mailInvalid(`Chỉ được hẹn giờ tối đa ${input.maxPending} thư cùng lúc.`);
      await db.query(`INSERT INTO core_schema.mail_scheduled (id, account_id, user_id, send_at, payload) VALUES ($1, $2, $3, $4, $5::jsonb)`, [input.id, input.accountId, input.userId, input.sendAt, JSON.stringify(input.payload)]);
      for (const file of input.files) {
        await db.query(`INSERT INTO core_schema.mail_scheduled_files (id, scheduled_id, filename, content_type, content) VALUES ($1, $2, $3, $4, $5)`, [file.id, input.id, file.filename, file.contentType, file.content]);
      }
    });
  }

  async scheduled(tenantId: string, userId: string): Promise<MailScheduledItem[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; account_id: string; send_at: Date; payload: { subject?: string; to?: string[] }; status: MailScheduledItem['status']; last_error: string }>(
        `SELECT id, account_id, send_at, payload, status, last_error FROM core_schema.mail_scheduled WHERE user_id = $1 ORDER BY send_at`,
        [userId],
      );
      return rows.map((row) => ({ id: row.id, accountId: row.account_id, sendAt: new Date(row.send_at).toISOString(), subject: row.payload.subject ?? '', to: row.payload.to ?? [], status: row.status, lastError: row.last_error }));
    });
  }

  async cancelScheduled(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => ((await (await this.db(tenantId)).query(`DELETE FROM core_schema.mail_scheduled WHERE id = $1 AND user_id = $2 AND status <> 'sending'`, [id, userId])).rowCount ?? 0) > 0);
  }

  // ---------------------------------------------------------------- liên kết nghiệp vụ
  async createLink(tenantId: string, input: { id: string; accountId: string; userId: string; entityType: MailLinkEntity; entityId: string; messageId: string; folder: string; uid: number; subject: string; fromAddress: string; fromName: string; date: string | null }): Promise<void> {
    if (!(await this.ownsAccount(tenantId, input.userId, input.accountId))) throw mailNotFound('Không tìm thấy hộp thư.');
    await guardMailSchema(async () => {
      await (await this.db(tenantId)).query(
        `INSERT INTO core_schema.mail_links (id, account_id, user_id, entity_type, entity_id, message_id, folder, uid, subject, from_address, from_name, mail_date)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT ON CONSTRAINT mail_links_unique DO UPDATE SET folder = EXCLUDED.folder, uid = EXCLUDED.uid`,
        [input.id, input.accountId, input.userId, input.entityType, input.entityId, input.messageId.slice(0, 500), input.folder, input.uid, input.subject.slice(0, 500), input.fromAddress.slice(0, 254), input.fromName.slice(0, 200), input.date],
      );
    });
  }

  /** Thư gắn vào một hồ sơ. Mỗi người chỉ thấy thư của CHÍNH hộp thư mình (không lộ thư người khác dù cùng xem hồ sơ). */
  async linksFor(tenantId: string, userId: string, entityType: MailLinkEntity, entityId: string): Promise<MailLink[]> {
    return guardMailSchema(async () => {
      const { rows } = await (await this.db(tenantId)).query<{ id: string; account_id: string; entity_type: MailLinkEntity; entity_id: string; folder: string; uid: number; subject: string; from_address: string; from_name: string; mail_date: Date | null }>(
        `SELECT id, account_id, entity_type, entity_id, folder, uid, subject, from_address, from_name, mail_date FROM core_schema.mail_links
          WHERE user_id = $1 AND entity_type = $2 AND entity_id = $3 ORDER BY mail_date DESC NULLS LAST LIMIT 100`,
        [userId, entityType, entityId],
      );
      return rows.map((row) => ({ id: row.id, accountId: row.account_id, entityType: row.entity_type, entityId: row.entity_id, folder: row.folder, uid: row.uid, subject: row.subject, fromAddress: row.from_address, fromName: row.from_name, date: iso(row.mail_date) }));
    });
  }

  async deleteLink(tenantId: string, userId: string, id: string): Promise<boolean> {
    return guardMailSchema(async () => ((await (await this.db(tenantId)).query(`DELETE FROM core_schema.mail_links WHERE id = $1 AND user_id = $2`, [id, userId])).rowCount ?? 0) > 0);
  }
}

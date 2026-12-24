'use client';

import type { ConnectAccountCompany, ConnectConversationView } from '@enterprise-platform/contracts-connect';
import { MessageCircle, Users } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCxT } from './customer-i18n';
import { CompanyList, CxAvatar, CxEmpty, CxTopBar, foldText } from './customer-shell';
import s from './customer-shell.module.css';

/** Một nhân viên khách đã trao đổi cùng (lấy từ `people` của các hội thoại; khách không xem được danh bạ nhân viên của doanh nghiệp). */
export interface KnownStaff {
  readonly id: string;
  readonly name: string;
  /** Hội thoại gần nhất có người này (mở khi bấm "Nhắn tin"); ưu tiên hội thoại 1-1. */
  readonly conversationId: string;
}

/** Nhân viên trong các hội thoại của doanh nghiệp đang mở, mỗi người một dòng, theo hội thoại mới nhất (1-1 trước nhóm). */
export function knownStaff(conversations: readonly ConnectConversationView[]): KnownStaff[] {
  const at = (c: ConnectConversationView) => Date.parse(c.lastMessageAt ?? c.createdAt) || 0;
  const ordered = [...conversations].sort((a, b) => (a.kind === b.kind ? at(b) - at(a) : a.kind === 'direct' ? -1 : 1));
  const out = new Map<string, KnownStaff>();
  for (const conversation of ordered) {
    for (const person of conversation.people) {
      if (person.type !== 'staff' || out.has(person.id)) continue;
      out.set(person.id, { id: person.id, name: person.displayName, conversationId: conversation.id });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

/**
 * Tab "Danh bạ": theo doanh nghiệp, những nhân viên khách đang trao đổi cùng (bấm để mở hội thoại); bên dưới là Đồng nghiệp (phần W3) và Bạn bè (phần W7)
 * do các phần đó cắm vào. Tài khoản nhiều doanh nghiệp mà chưa mở doanh nghiệp nào: chọn doanh nghiệp trước.
 */
export function CustomerContacts({
  tenantCode,
  tenantName,
  conversations,
  companies,
  query,
  onQuery,
  onOpenConversation,
  onOpenCompany,
  colleaguesSection,
  friendsSection,
}: {
  tenantCode: string | null;
  tenantName: string;
  conversations: readonly ConnectConversationView[];
  companies: readonly ConnectAccountCompany[];
  query: string;
  onQuery: (value: string) => void;
  onOpenConversation: (conversationId: string) => void;
  onOpenCompany: (tenantCode: string) => void;
  colleaguesSection?: ReactNode;
  friendsSection?: ReactNode;
}) {
  const { t } = useCxT();
  const needle = foldText(query.trim());
  const staff = knownStaff(conversations).filter((person) => !needle || foldText(person.name).includes(needle));
  return (
    <div className={s.page}>
      <CxTopBar title={t('contacts.title')} subtitle={tenantCode ? tenantName : undefined} />
      <div className={s.tools}>
        <input className={s.search} type="text" inputMode="search" enterKeyHint="search" value={query} onChange={(e) => onQuery(e.target.value)} placeholder={t('shell.search')} aria-label={t('contacts.title')} autoComplete="off" />
      </div>
      <div className={s.list}>
        {tenantCode ? (
          <section aria-label={t('contacts.staff', { company: tenantName })}>
            <h2 className={s.sectionHead}>{t('contacts.staff', { company: tenantName })}</h2>
            {staff.length === 0 ? <p className={s.notice}>{t('shell.noStaff')}</p> : null}
            <div role="list">
              {staff.map((person) => (
                <div role="listitem" key={person.id}>
                  <button type="button" className={s.row} onClick={() => onOpenConversation(person.conversationId)} aria-label={`${t('contacts.message')} ${person.name}`}>
                    <CxAvatar seed={person.id} name={person.name} size={36} />
                    <span className={s.rowText}>
                      <b>{person.name}</b>
                      <span className={s.mut}>{tenantName}</span>
                    </span>
                    <span className={s.mut} aria-hidden="true"><MessageCircle size={16} /></span>
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : companies.length > 0 ? (
          <>
            <h2 className={s.sectionHead}>{t('shell.companies')}</h2>
            <CompanyList companies={companies} query={query} onOpen={onOpenCompany} />
          </>
        ) : (
          <CxEmpty icon={<Users size={34} />}>{t('shell.noCompanies')}</CxEmpty>
        )}
        {colleaguesSection ? (
          <section aria-label={t('contacts.colleagues')}>
            <h2 className={s.sectionHead}>{t('contacts.colleagues')}</h2>
            {colleaguesSection}
          </section>
        ) : null}
        {friendsSection ? (
          <section aria-label={t('contacts.friends')}>
            <h2 className={s.sectionHead}>{t('contacts.friends')}</h2>
            {friendsSection}
          </section>
        ) : null}
      </div>
    </div>
  );
}

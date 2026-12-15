'use client';

import { authFetch } from '@enterprise-platform/shared-ui';
import { useEffect, useState } from 'react';

interface MailLinkRow {
  readonly id: string;
  readonly accountId: string;
  readonly folder: string;
  readonly uid: number;
  readonly subject: string;
  readonly fromAddress: string;
  readonly fromName: string;
  readonly date: string | null;
}

const when = (iso: string | null): string => {
  if (!iso) return '';
  const date = new Date(iso);
  return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
};

/**
 * "Thư liên quan" của khách hàng: các thư người xem ĐÃ GẮN vào khách này từ ứng dụng Mail (chỉ thư của chính người xem,
 * không lộ thư người khác) và nút soạn thư tới người liên hệ. Mail chưa bật hoặc người xem chưa có quyền Mail thì hiện lời báo ngắn.
 */
export function CustomerMailPanel({ customerId, emails }: { customerId: string; emails: readonly string[] }) {
  const [links, setLinks] = useState<MailLinkRow[]>([]);
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await authFetch(`/api/platform/v1/mail/links?type=customer&id=${encodeURIComponent(customerId)}`, { credentials: 'same-origin', cache: 'no-store' });
        if (cancelled) return;
        if (response.status === 403) setNote('Bạn chưa được dùng Mail.');
        else if (response.status === 503) setNote('Mail chưa được bật cho công ty.');
        else if (!response.ok) setNote('Không tải được thư liên quan.');
        else setLinks(((await response.json()) as { links: MailLinkRow[] }).links);
      } catch {
        if (!cancelled) setNote('Không tải được thư liên quan.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [customerId]);

  return (
    <section aria-label="Thư liên quan" style={{ display: 'grid', gap: 12 }}>
      {emails.length ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {emails.map((email) => (
            <a key={email} href={`/mail?compose=${encodeURIComponent(email)}`} style={{ border: '1px solid #cbd5e1', borderRadius: 6, padding: '4px 10px', fontSize: 13 }}>
              Soạn thư tới {email}
            </a>
          ))}
        </div>
      ) : null}
      {loading ? <p>Đang tải...</p> : note ? <p>{note}</p> : links.length === 0 ? <p>Chưa có thư nào được gắn vào khách hàng này. Mở thư trong Mail, bấm "Gắn vào hồ sơ".</p> : null}
      <ul style={{ display: 'grid', gap: 6, listStyle: 'none', padding: 0, margin: 0 }}>
        {links.map((link) => (
          <li key={link.id} style={{ border: '1px solid #e2e8f0', borderRadius: 6, padding: '6px 10px' }}>
            <a href={`/mail?account=${encodeURIComponent(link.accountId)}&folder=${encodeURIComponent(link.folder)}&uid=${link.uid}`} style={{ fontWeight: 600 }}>
              {link.subject || '(không có chủ đề)'}
            </a>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              {link.fromName || link.fromAddress} · {when(link.date)}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

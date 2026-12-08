'use client';

import type { SocialDirectoryPerson } from '@enterprise-platform/contracts-social';
import { openChat } from '@enterprise-platform/feature-chat';
import { Check, Copy, Mail, MessageCircle, Phone } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '../../utils';
import { telHref } from './directory.model';

const COPIED_MS = 1600;

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Trình duyệt không cho dùng Clipboard API (http, iframe, WebView): dùng cách cũ.
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let done = false;
    try {
      done = document.execCommand('copy');
    } catch {
      done = false;
    }
    area.remove();
    return done;
  }
}

/** Sao chép một chuỗi và nhớ "vừa chép xong" của đúng người đó trong ít giây để nút đổi dấu tích. */
export function useCopyFeedback() {
  const [copiedId, setCopiedId] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (id: string, text: string) => {
    if (!(await writeClipboard(text))) return;
    setCopiedId(id);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopiedId(undefined), COPIED_MS);
  }, []);
  return { copiedId, copy };
}

const BUTTON =
  'inline-flex size-8 flex-none cursor-pointer items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 no-underline transition hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 focus-visible:ring-3 focus-visible:ring-blue-500/30 focus-visible:outline-none';

/** Hành động nhanh với một người: gọi, sao chép số, nhắn tin nội bộ, gửi email. Chỉ hiện hành động có dữ kiện. */
export function PersonActions({
  person,
  copied,
  onCopy,
  className,
}: {
  readonly person: SocialDirectoryPerson;
  readonly copied: boolean;
  readonly onCopy: (person: SocialDirectoryPerson) => void;
  readonly className?: string;
}) {
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      {person.phone ? (
        <>
          <a
            href={telHref(person.phone)}
            className={cn(BUTTON, 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-800')}
            aria-label={`Gọi ${person.displayName}`}
            title="Gọi"
          >
            <Phone size={14} aria-hidden="true" />
          </a>
          <button
            type="button"
            className={BUTTON}
            aria-label={copied ? 'Đã sao chép số điện thoại' : `Sao chép số của ${person.displayName}`}
            title={copied ? 'Đã sao chép' : 'Sao chép số'}
            onClick={() => onCopy(person)}
          >
            {copied ? <Check size={14} className="text-emerald-600" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </button>
        </>
      ) : null}
      <button
        type="button"
        className={BUTTON}
        aria-label={`Nhắn tin cho ${person.displayName}`}
        title="Nhắn tin"
        onClick={() => openChat({ userId: person.userId })}
      >
        <MessageCircle size={14} aria-hidden="true" />
      </button>
      {person.email ? (
        <a href={`mailto:${person.email}`} className={BUTTON} aria-label={`Gửi email cho ${person.displayName}`} title={person.email}>
          <Mail size={14} aria-hidden="true" />
        </a>
      ) : null}
    </span>
  );
}

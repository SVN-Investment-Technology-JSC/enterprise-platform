'use client';

import { ChevronDown, ChevronRight, KeyRound, ListChecks, Shield } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export const AUTHORIZATION_INTRO_STORAGE_KEY = 'authorization.intro.open';

interface AuthorizationIntroProps {
  readonly actionCount: number;
  readonly permissionCount: number;
  readonly roleCount: number;
  readonly activeTab: 'roles' | 'permissions';
  readonly onJump: (tab: 'roles' | 'permissions') => void;
}

function readStoredOpen(): boolean | undefined {
  try {
    const value = window.localStorage.getItem(AUTHORIZATION_INTRO_STORAGE_KEY);
    if (value === 'true') return true;
    if (value === 'false') return false;
  } catch {
    // Trình duyệt chặn localStorage thì dùng mặc định.
  }
  return undefined;
}

function writeStoredOpen(open: boolean) {
  try {
    window.localStorage.setItem(AUTHORIZATION_INTRO_STORAGE_KEY, String(open));
  } catch {
    // Không lưu được thì chỉ mất việc nhớ lựa chọn.
  }
}

/** Dải giải thích mô hình Hành động, Permission, Vai trò; có thể thu gọn và nhớ lựa chọn. */
export function AuthorizationIntro({
  actionCount,
  permissionCount,
  roleCount,
  activeTab,
  onJump,
}: AuthorizationIntroProps) {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    const stored = readStoredOpen();
    if (stored !== undefined) setOpen(stored);
  }, []);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    writeStoredOpen(next);
  };

  return (
    <section
      aria-label="Cách phân quyền hoạt động"
      className="rounded-[14px] border border-[#eef0f3] bg-white"
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls="authorization-intro-steps"
        onClick={toggle}
        className="flex w-full cursor-pointer items-center gap-2 rounded-[14px] px-4 py-2.5 text-left text-[13px] font-semibold text-slate-700 hover:bg-[#fafbfc] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600"
      >
        {open ? (
          <ChevronDown className="size-4 shrink-0" aria-hidden />
        ) : (
          <ChevronRight className="size-4 shrink-0" aria-hidden />
        )}
        <span className="flex-1">Cách phân quyền hoạt động</span>
        <span className="text-xs font-medium text-slate-500">{open ? 'Thu gọn' : 'Mở rộng'}</span>
      </button>
      {open ? (
        <ol
          id="authorization-intro-steps"
          className="m-0 grid list-none grid-cols-1 gap-2 px-4 pb-3.5 pt-0 md:grid-cols-[1fr_auto_1fr_auto_1fr] md:items-stretch"
        >
          <Step
            icon={<ListChecks className="size-4" aria-hidden />}
            title="Hành động"
            count={actionCount}
            text="Một việc cụ thể, ví dụ Xem hồ sơ nhân viên."
          />
          <Arrow />
          <Step
            icon={<KeyRound className="size-4" aria-hidden />}
            title="Permission"
            count={permissionCount}
            text="Gói hành động đặt tên, ví dụ Kế toán kho."
            active={activeTab === 'permissions'}
            onJump={() => onJump('permissions')}
          />
          <Arrow />
          <Step
            icon={<Shield className="size-4" aria-hidden />}
            title="Vai trò"
            count={roleCount}
            text="Gói Permission, gán cho người dùng."
            active={activeTab === 'roles'}
            onJump={() => onJump('roles')}
          />
        </ol>
      ) : null}
    </section>
  );
}

function Arrow() {
  return (
    <li aria-hidden className="grid place-items-center py-0.5 text-slate-400 md:py-0">
      <span className="md:hidden">↓</span>
      <span className="hidden md:inline">→</span>
    </li>
  );
}

function Step({
  icon,
  title,
  count,
  text,
  active = false,
  onJump,
}: {
  icon: ReactNode;
  title: string;
  count: number;
  text: string;
  active?: boolean;
  onJump?: () => void;
}) {
  const body = (
    <>
      <span className="flex items-center gap-2">
        <span
          aria-hidden
          className="grid size-7 shrink-0 place-items-center rounded-[7px] bg-[#fff6d6] text-[#8a6400]"
        >
          {icon}
        </span>
        <b className="text-[14px] text-[#18181b]">{title}</b>
        <span className="rounded-full bg-[#f1f3f6] px-2 text-xs font-semibold tabular-nums text-slate-700">
          {count}
        </span>
      </span>
      <span className="text-xs leading-snug text-slate-600">{text}</span>
    </>
  );
  const box = cn(
    'flex min-w-0 flex-col gap-1.5 rounded-[10px] border px-3 py-2.5 text-left',
    active ? 'border-amber-300 bg-[#fffbeb]' : 'border-[#eef0f3] bg-[#fafbfc]',
  );
  return (
    <li className="m-0 flex min-w-0 flex-col">
      {onJump ? (
        <button
          type="button"
          onClick={onJump}
          aria-label={`${title}: ${count}. Mở tab ${title}`}
          className={cn(
            box,
            'h-full w-full cursor-pointer hover:border-slate-300 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600',
          )}
        >
          {body}
        </button>
      ) : (
        <div className={cn(box, 'h-full')}>{body}</div>
      )}
    </li>
  );
}

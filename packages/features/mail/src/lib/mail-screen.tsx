'use client';

import type { MailStatus } from '@enterprise-platform/contracts-mail';
import { Mail as MailIcon, Wrench } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFillHeight } from './mail-hooks';
import styles from './mail.module.css';
import { MailAccountSettingsDialog } from './mail-account-settings';
import { mailApi } from './mail-api';
import { MailConnect } from './mail-connect';
import { MailDialog, primaryClass } from './mail-dialog';
import { loadPrefs, savePrefs, DEFAULT_PREFS, type MailPrefs } from './mail-prefs';
import { MailServerSettingsDialog } from './mail-server-settings';
import { MailWorkspace } from './mail-workspace';

/** Khung Mail vừa đúng phần còn lại của cửa sổ dưới thanh của shell: không cuộn trang ngoài, chỉ các vùng bên trong cuộn. */
function Frame({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useFillHeight(ref);
  return (
    <div ref={ref} className={styles.frame} data-testid="mail-frame">
      {children}
    </div>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div className="grid min-h-[60dvh] place-items-center p-4">{children}</div>;
}

/** Ứng dụng Mail: kiểm trạng thái (chưa sẵn sàng, chưa nối hộp thư) rồi vào màn làm việc kiểu Outlook. */
export function MailScreen() {
  const [status, setStatus] = useState<MailStatus>();
  const [error, setError] = useState('');
  const [prefs, setPrefs] = useState<MailPrefs>(DEFAULT_PREFS);
  const [dialog, setDialog] = useState<'' | 'server' | 'settings' | 'add'>('');
  const [tab, setTab] = useState<'ui' | 'account' | 'rules' | 'quick' | undefined>();

  const refresh = useCallback(async () => {
    try {
      setStatus(await mailApi.status());
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được Mail.');
    }
  }, []);

  useEffect(() => {
    setPrefs(loadPrefs());
    void refresh();
  }, [refresh]);

  if (error) {
    return (
      <Centered>
        <p role="alert" className="max-w-md rounded border border-red-200 bg-red-50 px-4 py-3 text-[14px] text-red-700">
          {error}
        </p>
      </Centered>
    );
  }
  if (!status) return <Centered>Đang tải Mail...</Centered>;

  const serverDialog = dialog === 'server' ? <MailServerSettingsDialog onClose={() => setDialog('')} onSaved={() => void refresh()} /> : null;

  if (status.notReady) {
    return (
      <Centered>
        <div className="max-w-md space-y-3 rounded-lg border border-slate-200 bg-white p-6 text-center shadow-sm">
          <MailIcon className="mx-auto text-slate-400" size={32} />
          <p className="text-[14px] text-slate-700">{status.notReadyMessage}</p>
          {status.capabilities.canConfigure && status.notReady !== 'schema' && status.notReady !== 'key' ? (
            <button type="button" className={`${primaryClass} mx-auto`} onClick={() => setDialog('server')}>
              <Wrench size={14} /> Cấu hình máy chủ Mail
            </button>
          ) : null}
        </div>
        {serverDialog}
      </Centered>
    );
  }

  if (status.accounts.length === 0) {
    return (
      <Centered>
        <div className="w-full max-w-md space-y-3 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
          <div className="flex items-center gap-2">
            <MailIcon className="text-blue-600" size={22} />
            <h1 className="text-[17px] font-semibold text-slate-900">Đăng nhập mail doanh nghiệp</h1>
          </div>
          <MailConnect status={status} onDone={() => void refresh()} />
          {status.capabilities.canConfigure ? (
            <button type="button" className="cursor-pointer text-[12px] text-blue-700 hover:underline" onClick={() => setDialog('server')}>
              Cấu hình máy chủ Mail của công ty
            </button>
          ) : null}
        </div>
        {serverDialog}
      </Centered>
    );
  }

  const broken = status.accounts.filter((account) => account.status === 'auth_failed');
  return (
    <Frame>
      {broken.length ? (
        <p role="alert" className="flex items-center gap-2 bg-red-50 px-4 py-1.5 text-[13px] text-red-800">
          Mật khẩu hộp thư {broken.map((account) => account.email).join(', ')} không còn đúng; hệ thống đã dừng tự thử lại.
          <button type="button" className="cursor-pointer font-semibold underline" onClick={() => { setTab('account'); setDialog('settings'); }}>
            Nhập lại
          </button>
        </p>
      ) : null}
      <MailWorkspace
        status={status}
        prefs={prefs}
        onPrefs={setPrefs}
        onSettings={(next) => {
          setTab(next);
          setDialog('settings');
        }}
        onAccountsChanged={() => void refresh()}
        onServerSettings={() => setDialog('server')}
      />
      {serverDialog}
      {dialog === 'settings' ? (
        <MailAccountSettingsDialog status={status} prefs={prefs} initialTab={tab} onPrefs={(next) => { setPrefs(next); savePrefs(next); }} onClose={() => setDialog('')} onChanged={() => void refresh()} onAdd={() => setDialog('add')} />
      ) : null}
      {dialog === 'add' ? (
        <MailDialog title="Đăng nhập mail doanh nghiệp" onClose={() => setDialog('settings')} width={460}>
          <MailConnect
            status={status}
            onCancel={() => setDialog('settings')}
            onDone={() => {
              setDialog('settings');
              void refresh();
            }}
          />
        </MailDialog>
      ) : null}
    </Frame>
  );
}

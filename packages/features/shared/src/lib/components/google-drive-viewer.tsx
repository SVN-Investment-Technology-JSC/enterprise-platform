'use client';

import type { GoogleDriveShortcut, GoogleDriveViewAccess } from '@enterprise-platform/contracts-shared';
import { toast, useFilePreview, type PreviewFile } from '@enterprise-platform/shared-ui';
import { useCallback, useState, type ReactNode } from 'react';
import * as drive from '../google-drive-api';
import { pickFromGoogle } from '../google-picker';
import * as api from '../shared-api';
import local from '../google-drive.module.scss';
import styles from '../shared.module.scss';
import { Dialog } from './dialog';

/** Chuyển trang (tách riêng để test thay thế được). */
export const navigation = { go: (url: string) => window.location.assign(url) };

/** Chuyển trình duyệt sang trang đồng ý của Google (đổi tài khoản cũng đi đường này). */
export async function connectGoogle(level?: 'file' | 'readonly'): Promise<void> {
  const { authUrl } = await drive.startDriveConnect({ returnTo: 'web', level });
  navigation.go(authUrl);
}

type Pending = { readonly shortcut: GoogleDriveShortcut; readonly access?: GoogleDriveViewAccess; readonly busy: boolean };

/**
 * Mở một lối tắt Google Drive NGAY TRONG ERP, bằng tài khoản Google của chính người xem:
 * - có quyền: dùng khung xem sẵn có (PDF, ảnh, Word, Excel, video, âm thanh, văn bản), nút "Tải về" cũng đi qua máy chủ;
 * - chưa kết nối: mời kết nối; đã kết nối nhưng tài khoản đó không có quyền: báo rõ email và gợi ý nhờ chủ tệp chia sẻ;
 * - quyền hẹp (`drive.file`): một chạm để cho ERP mở tệp bằng Google Picker rồi xem luôn.
 * Máy chủ chuyển tiếp từ Google, không lưu bản sao nào.
 */
export function useShortcutViewer(): {
  readonly open: (shortcut: GoogleDriveShortcut) => void;
  readonly element: ReactNode;
} {
  const [pending, setPending] = useState<Pending>();
  const [error, setError] = useState<string>();

  const resolveTicket = useCallback(async (file: PreviewFile) => {
    const access = await drive.shortcutAccess(file.id);
    if (access.state !== 'ok' || !access.preview) {
      throw { message: access.message ?? 'Không mở được tệp này.' };
    }
    return {
      downloadUrl: drive.shortcutContentUrl(file.id, 'preview'),
      fileName: access.preview.fileName,
      contentType: access.preview.contentType,
    };
  }, []);
  const { preview, openPreview } = useFilePreview(resolveTicket, (file) => drive.downloadShortcut(file.id));

  const check = useCallback(
    async (shortcut: GoogleDriveShortcut) => {
      setError(undefined);
      setPending({ shortcut, busy: true });
      try {
        const access = await drive.shortcutAccess(shortcut.id);
        if (access.state === 'ok' && access.preview && !access.preview.isFolder) {
          setPending(undefined);
          openPreview(
            [
              {
                id: shortcut.id,
                fileName: access.preview.fileName,
                contentType: access.preview.contentType,
                sizeBytes: access.preview.sizeBytes,
              },
            ],
            shortcut.id,
          );
          return;
        }
        if (access.state === 'ok') {
          setPending({ shortcut, access: { ...access, state: 'unavailable', message: 'Đây là thư mục Google Drive. Mở thư mục trên Google Drive để xem bên trong.' }, busy: false });
          return;
        }
        setPending({ shortcut, access, busy: false });
      } catch (cause) {
        setPending(undefined);
        toast.error(api.errorMessage(cause, 'Không mở được lối tắt.'));
      }
    },
    [openPreview],
  );

  const grant = useCallback(
    async (shortcut: GoogleDriveShortcut) => {
      try {
        const session = await drive.loadPickerSession();
        const picked = await pickFromGoogle(session, 'grant', [shortcut.driveFileId]);
        if (picked.length === 0) {
          // Không chọn được: tài khoản này không thấy tệp trong Drive của mình nghĩa là chưa có quyền.
          setError('Tài khoản Google của bạn không thấy tệp này. Hãy nhờ chủ tệp chia sẻ.');
          return;
        }
        await check(shortcut);
      } catch (cause) {
        setError(api.errorMessage(cause, 'Không mở được hộp chọn của Google.'));
      }
    },
    [check],
  );

  const access = pending?.access;
  const close = () => {
    setPending(undefined);
    setError(undefined);
  };

  let title = '';
  let body: ReactNode = null;
  let submitLabel: string | undefined;
  let onSubmit: () => void = close;
  if (pending && access) {
    const account = access.email ? `Tài khoản Google: ${access.email}` : undefined;
    body = (
      <>
        <p>{access.message}</p>
        {account ? <p className={styles.muted}>{account}</p> : null}
        {pending.shortcut.webViewLink ? (
          <p>
            <a className={local.linkButton} href={pending.shortcut.webViewLink} target="_blank" rel="noopener noreferrer">
              Mở trên Google
            </a>
          </p>
        ) : null}
      </>
    );
    if (access.state === 'not_connected') {
      title = 'Kết nối Google Drive để xem';
      submitLabel = 'Kết nối Google Drive';
      onSubmit = () => void connectGoogle().catch((cause) => setError(api.errorMessage(cause, 'Không bắt đầu được kết nối.')));
    } else if (access.state === 'no_access') {
      title = 'Chưa có quyền xem tệp này';
      submitLabel = 'Đổi tài khoản Google';
      onSubmit = () => void connectGoogle().catch((cause) => setError(api.errorMessage(cause, 'Không bắt đầu được kết nối.')));
    } else if (access.state === 'needs_grant') {
      title = 'Cho phép ERP mở tệp này';
      submitLabel = access.pickerAvailable ? 'Cho phép' : undefined;
      onSubmit = () => void grant(pending.shortcut);
    } else {
      title = 'Chưa mở được tệp';
      submitLabel = 'Thử lại';
      onSubmit = () => void check(pending.shortcut);
    }
  }

  return {
    open: (shortcut) => void check(shortcut),
    element: (
      <>
        {preview}
        {pending && access ? (
          <Dialog open title={title} submitLabel={submitLabel} submitDisabled={!submitLabel} error={error} onClose={close} onSubmit={onSubmit}>
            {body}
          </Dialog>
        ) : null}
      </>
    ),
  };
}

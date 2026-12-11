'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { Scissors } from 'lucide-react';
import { useCallback, useState } from 'react';
import { captureScreen, screenCaptureSupported, type Capture } from './screenshot-capture';
import { ScreenshotEditor } from './screenshot-editor';
import { nativeScreenshotSupported, requestNativeScreenshot } from './screenshot-native';

/**
 * Nút "Chụp màn hình" ở ô soạn tin (dùng chung chat nội bộ và chat công việc, web và trợ lý máy tính).
 * - Trong trợ lý máy tính (app báo khả năng `screenshot`): app chụp cả màn hình và mở NGAY lớp kéo chọn vùng + chú thích của nó (không hộp chọn màn hình);
 *   "Gửi vào chat" trả tệp PNG về đây (`onPick`, như ảnh dán), Sao chép / Lưu do app làm.
 * - Trình duyệt: chọn màn hình / cửa sổ trong hộp chọn của trình duyệt (bắt buộc với web), rồi vào thẳng bước kéo chọn vùng trên khung hình đó; thả chuột là
 *   sang bước chú thích, xong Gửi vào tin nhắn, Sao chép hoặc Tải về. Ẩn khi nơi chạy không chụp được màn hình.
 */
export function ScreenshotButton({
  className,
  disabled,
  title,
  onPick,
}: {
  readonly className?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onPick: (file: File) => void;
}) {
  const [capture, setCapture] = useState<Capture | null>(null);
  const [busy, setBusy] = useState(false);

  const native = nativeScreenshotSupported();

  const start = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (native) {
        const outcome = await requestNativeScreenshot();
        if (outcome.status === 'sent') onPick(outcome.file);
        else if (outcome.status === 'error') toast.error(outcome.message);
        return;
      }
      const result = await captureScreen();
      if (result) setCapture(result);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'Không chụp được màn hình.');
    } finally {
      setBusy(false);
    }
  }, [busy, native, onPick]);

  if (!native && !screenCaptureSupported()) return null;
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label="Chụp màn hình"
        title={title ?? (native ? 'Cắt màn hình: kéo chọn vùng, chú thích rồi gửi hoặc sao chép' : 'Chụp màn hình: cắt, chú thích rồi gửi hoặc sao chép')}
        disabled={disabled || busy}
        onClick={() => void start()}
      >
        <Scissors aria-hidden="true" />
      </button>
      {capture ? (
        <ScreenshotEditor
          source={capture.source}
          onCancel={() => setCapture(null)}
          onSend={(file) => {
            setCapture(null);
            onPick(file);
          }}
        />
      ) : null}
    </>
  );
}

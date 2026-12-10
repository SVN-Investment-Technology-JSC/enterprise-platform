'use client';

import { toast } from '@enterprise-platform/shared-ui';
import { Scissors } from 'lucide-react';
import { useCallback, useState } from 'react';
import { captureScreen, screenCaptureSupported, type Capture } from './screenshot-capture';
import { ScreenshotEditor } from './screenshot-editor';

/**
 * Nút "Chụp màn hình" ở ô soạn tin (dùng chung chat nội bộ và chat công việc, web và trợ lý máy tính): chọn màn hình / cửa sổ trong hộp chọn của trình
 * duyệt, rồi cắt, chú thích và Gửi vào tin nhắn (`onPick` nhận tệp PNG như ảnh dán), Sao chép hoặc Tải về. Ẩn khi nơi chạy không chụp được màn hình.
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

  const start = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await captureScreen();
      if (result) setCapture(result);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'Không chụp được màn hình.');
    } finally {
      setBusy(false);
    }
  }, [busy]);

  if (!screenCaptureSupported()) return null;
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label="Chụp màn hình"
        title={title ?? 'Chụp màn hình: cắt, chú thích rồi gửi hoặc sao chép'}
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

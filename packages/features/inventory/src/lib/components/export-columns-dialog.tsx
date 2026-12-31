'use client';

import { Download } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '../ui/button';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';

export interface ExportColumnOption {
  readonly key: string;
  readonly label: string;
}

/** Cột đã chọn lần trước trên máy này (chỉ giữ khoá còn hợp lệ); không đọc được thì dùng mặc định. */
export function readExportColumnPrefs(storageKey: string, options: readonly ExportColumnOption[], fallback: readonly string[]): string[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(storageKey) ?? 'null') as unknown;
    if (Array.isArray(raw)) {
      const valid = options.filter((option) => raw.includes(option.key)).map((option) => option.key);
      if (valid.length > 0) return valid;
    }
  } catch {
    // Dữ liệu hỏng hay bị chặn lưu trữ: dùng mặc định.
  }
  return [...fallback];
}

function writeExportColumnPrefs(storageKey: string, keys: readonly string[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(keys));
  } catch {
    // Không lưu được (chế độ riêng tư): lần sau dùng mặc định.
  }
}

/**
 * Chọn các cột cần xuất Excel (ví dụ thủ kho chỉ cần mã và giá). Nhớ lựa chọn gần nhất trên máy này;
 * thứ tự cột trong tệp theo thứ tự của `options`, không theo thứ tự bấm.
 */
export function ExportColumnsDialog({
  title = 'Chọn cột cần xuất',
  rowCount,
  options,
  defaults,
  storageKey,
  onExport,
  onClose,
}: {
  readonly title?: string;
  readonly rowCount: number;
  readonly options: readonly ExportColumnOption[];
  readonly defaults: readonly string[];
  readonly storageKey: string;
  /** Nhận các khoá đã chọn theo thứ tự chuẩn; từ chối (reject) thì hộp thoại hiện lỗi và giữ nguyên. */
  readonly onExport: (keys: string[]) => Promise<void> | void;
  readonly onClose: () => void;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(readExportColumnPrefs(storageKey, options, defaults)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const baseId = useId();
  const keys = options.filter((option) => selected.has(option.key)).map((option) => option.key);

  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const run = async () => {
    if (keys.length === 0 || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onExport(keys);
      writeExportColumnPrefs(storageKey, keys);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : 'Không xuất được tệp Excel.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog onEscape={busy ? undefined : onClose}>
      <DialogContent className="max-w-[460px]" aria-label={title}>
        <DialogHeader>
          <div>
            <DialogTitle>{title}</DialogTitle>
            <p className="mt-0.5 text-xs text-slate-500">Xuất {rowCount} dòng đang hiện theo bộ lọc.</p>
          </div>
          <DialogCloseButton onClick={onClose} disabled={busy} />
        </DialogHeader>
        <DialogBody className="flex flex-col gap-3">
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="h-7 px-2 text-xs" onClick={() => setSelected(new Set(options.map((option) => option.key)))}>
              Chọn tất cả
            </Button>
            <Button type="button" variant="outline" className="h-7 px-2 text-xs" onClick={() => setSelected(new Set(defaults))}>
              Mặc định
            </Button>
            <Button type="button" variant="outline" className="h-7 px-2 text-xs" onClick={() => setSelected(new Set())}>
              Bỏ chọn
            </Button>
          </div>
          <ul className="m-0 grid list-none grid-cols-2 gap-x-4 gap-y-1.5 p-0" aria-label="Các cột">
            {options.map((option) => (
              <li key={option.key}>
                <label htmlFor={`${baseId}-${option.key}`} className="flex cursor-pointer items-center gap-2 text-sm text-slate-800">
                  <input id={`${baseId}-${option.key}`} type="checkbox" checked={selected.has(option.key)} onChange={() => toggle(option.key)} />
                  {option.label}
                </label>
              </li>
            ))}
          </ul>
          {keys.length === 0 ? (
            <p role="alert" className="m-0 text-xs text-red-600">
              Chọn ít nhất một cột.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="m-0 text-xs text-red-600">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onClose}>
            Huỷ
          </Button>
          <Button type="button" size="lg" disabled={keys.length === 0 || busy} onClick={() => void run()}>
            <Download size={14} />
            {busy ? 'Đang xuất…' : 'Xuất Excel'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

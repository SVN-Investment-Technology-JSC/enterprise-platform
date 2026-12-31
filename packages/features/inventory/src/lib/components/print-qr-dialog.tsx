'use client';

import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Download, Printer } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { downloadQrPng, downloadQrSvg } from '../qr-code.model';
import {
  DEFAULT_QR_LABEL_SIZE,
  MAX_QR_COPIES,
  QR_LABEL_SIZES,
  clampCopies,
  clampSkip,
  expandLabels,
  labelSizeOf,
  pageCountFor,
  printCss,
  type QrLabelItem,
  type QrLabelSizeId,
} from '../qr-label.model';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { QrLabelSheet } from './qr-label-sheet';

const PREFS_KEY = 'inventory.qr-label.prefs';
export const QR_PRINT_ROOT_ID = 'qr-print-root';

/** Cỡ tem và số bản đã chọn lần trước (nhớ trên máy này); không đọc được thì dùng mặc định. */
function readPrefs(): { size: QrLabelSizeId; copies: number } {
  try {
    const raw = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? '{}') as { size?: string; copies?: number };
    return { size: labelSizeOf(raw.size).id, copies: clampCopies(raw.copies ?? 1) };
  } catch {
    return { size: DEFAULT_QR_LABEL_SIZE, copies: 1 };
  }
}

function writePrefs(size: QrLabelSizeId, copies: number): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ size, copies }));
  } catch {
    // Không lưu được (chế độ riêng tư): lần sau dùng mặc định.
  }
}

/**
 * Hộp thoại in mã QR cho một hay nhiều mặt hàng/thiết bị. Nội dung mã QR là chính mã sản phẩm.
 * Xem trước đúng khổ tem; "In" gọi `window.print()` với CSS chỉ in vùng tem (đúng khổ giấy tem);
 * "Tải PNG/SVG" lưu ảnh mã QR của một mã.
 */
export function PrintQrDialog({ items, onClose }: { readonly items: readonly QrLabelItem[]; readonly onClose: () => void }) {
  const [prefs] = useState(readPrefs);
  const [sizeId, setSizeId] = useState<QrLabelSizeId>(prefs.size);
  const [copies, setCopies] = useState(prefs.copies);
  /** Số ô đầu trang A4 bỏ trống để dùng lại tờ đã in dở. */
  const [skipCells, setSkipCells] = useState(0);
  const [downloadCode, setDownloadCode] = useState(items[0]?.code ?? '');
  const [error, setError] = useState<string>();
  const copiesId = useId();
  const size = labelSizeOf(sizeId);
  const labels = useMemo(() => expandLabels(items, copies), [items, copies]);
  const uniqueCodes = useMemo(() => [...new Set(items.map((item) => item.code.trim()).filter(Boolean))], [items]);
  const perPage = size.columns * size.rows;
  const skip = clampSkip(skipCells, size);
  const pageCount = pageCountFor(labels.length, size, skip);
  // Khổ tiết kiệm giấy nhất cho lô tem này: gợi ý khi khổ đang chọn tốn nhiều trang hơn hẳn.
  const bestSize = useMemo(
    () => QR_LABEL_SIZES.reduce((best, option) => (pageCountFor(labels.length, option) < pageCountFor(labels.length, best) ? option : best), size),
    [labels.length, size],
  );
  const savedPages = pageCount - pageCountFor(labels.length, bestSize);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  const print = () => {
    writePrefs(sizeId, copies);
    window.print();
  };

  const save = (kind: 'png' | 'svg') => {
    try {
      setError(undefined);
      if (kind === 'png') downloadQrPng(downloadCode);
      else downloadQrSvg(downloadCode);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không tải được ảnh mã QR.');
    }
  };

  return (
    <Dialog onEscape={onClose}>
      <DialogContent className="max-w-[860px]" aria-label="In mã QR">
        <DialogHeader>
          <div>
            <DialogTitle>In mã QR ({uniqueCodes.length} mã)</DialogTitle>
            <p className="mt-0.5 text-xs text-slate-500">Mã QR chứa đúng mã sản phẩm; ứng dụng quét đọc được mã này và tra ra hồ sơ trong kho.</p>
          </div>
          <DialogCloseButton title="Đóng (Esc)" onClick={onClose} />
        </DialogHeader>

        <DialogBody className="grid gap-4 md:grid-cols-[250px_minmax(0,1fr)]">
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Khổ tem">
              <span className="text-xs font-bold text-slate-500">Khổ tem</span>
              {QR_LABEL_SIZES.map((option) => (
                <label
                  key={option.id}
                  className={cn(
                    'flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm',
                    sizeId === option.id ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800' : 'border-slate-200 text-slate-700 hover:bg-slate-50',
                  )}
                >
                  <input type="radio" name="qr-label-size" checked={sizeId === option.id} onChange={() => setSizeId(option.id)} />
                  {option.label}
                </label>
              ))}
              {savedPages > 0 ? (
                <div role="status" className="flex flex-col gap-1 rounded-md bg-amber-50 px-2.5 py-2 text-xs text-amber-900">
                  <span>
                    {labels.length} tem cần {pageCount} trang ở khổ này, nhưng chỉ {pageCountFor(labels.length, bestSize)} trang nếu dùng {bestSize.label}.
                  </span>
                  <Button type="button" variant="outline" className="h-7 self-start px-2 text-xs" onClick={() => setSizeId(bestSize.id)}>
                    Dùng {bestSize.label}
                  </Button>
                </div>
              ) : null}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={copiesId}>Số bản mỗi mã</Label>
              <Input
                id={copiesId}
                type="number"
                min={1}
                max={MAX_QR_COPIES}
                inputMode="numeric"
                value={copies}
                onChange={(event) => setCopies(clampCopies(event.target.value))}
              />
              <span className="text-xs text-slate-500">
                Tổng {labels.length} tem{pageCount > 1 || size.columns > 1 ? `, ${pageCount} trang` : ''}.
              </span>
            </div>
            {perPage > 1 ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${copiesId}-skip`}>Bắt đầu từ ô số</Label>
                <Input
                  id={`${copiesId}-skip`}
                  type="number"
                  min={1}
                  max={perPage}
                  inputMode="numeric"
                  value={skip + 1}
                  onChange={(event) => setSkipCells(clampSkip(Number(event.target.value) - 1, size))}
                />
                <span className="text-xs text-slate-500">Đặt lớn hơn 1 để dùng lại tờ giấy đã in dở, bỏ qua các ô đã dùng.</span>
              </div>
            ) : null}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${copiesId}-download`}>Tải ảnh của một mã</Label>
              <SearchableSelect
                className="h-9 w-full"
                height={36}
                clearable={false}
                options={uniqueCodes.map((code) => ({ value: code, label: code }))}
                value={downloadCode}
                onChange={(value) => setDownloadCode(value)}
              />
              <div className="flex gap-2">
                <Button type="button" variant="outline" size="lg" className="flex-1" onClick={() => save('png')}>
                  <Download size={14} />
                  Tải PNG
                </Button>
                <Button type="button" variant="outline" size="lg" className="flex-1" onClick={() => save('svg')}>
                  <Download size={14} />
                  Tải SVG
                </Button>
              </div>
              {error ? (
                <span role="alert" className="text-xs text-red-600">
                  {error}
                </span>
              ) : null}
            </div>
          </div>

          <div className="min-h-0">
            <span className="text-xs font-bold text-slate-500">Xem trước</span>
            <div
              data-testid="qr-preview"
              className="mt-1.5 max-h-[52vh] overflow-auto rounded-lg border border-dashed border-slate-300 bg-slate-100 p-3"
            >
              <div className="flex flex-col gap-3" style={{ zoom: size.id === 'a4-3x8' ? 0.55 : 1.1 }}>
                <QrLabelSheet labels={labels} size={size} skip={skip} />
              </div>
            </div>
          </div>
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            Đóng
          </Button>
          <Button type="button" size="lg" disabled={labels.length === 0} onClick={print}>
            <Printer size={15} />
            In {labels.length} tem
          </Button>
        </DialogFooter>
      </DialogContent>

      {/* Bản in: nằm ngoài giao diện (ẩn trên màn hình), chỉ hiện khi in và ẩn mọi thứ còn lại. */}
      {mounted
        ? createPortal(
            <>
              <style>{printCss(size, QR_PRINT_ROOT_ID)}</style>
              <div id={QR_PRINT_ROOT_ID} aria-hidden="true">
                <QrLabelSheet labels={labels} size={size} skip={skip} />
              </div>
            </>,
            document.body,
          )
        : null}
    </Dialog>
  );
}

'use client';

import {
  MATERIAL_CODE_MAX_LENGTH,
  MATERIAL_TRACKING_MODES,
  type CreateMaterialRequest,
  type InventoryTradeCatalog,
  type MaterialTrackingMode,
} from '@enterprise-platform/contracts-inventory';
import { SearchableSelect, VnNumberInput, CloseGuard } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { previewMaterialCode } from '../inventory-api';
import { FormError, submitErrorMessage } from './form-error';
import { MATERIAL_TRACKING_LABEL } from '../inventory-labels';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import {
  DEFAULT_SALE_VAT_RATE,
  TRADE_GROUP_LABEL,
  VAT_RATE_INVALID_MESSAGE,
  canonicalUnit,
  categoriesOf,
  parseVatRateInput,
  withCurrent,
  type TradeGroup,
} from '../trade-items.model';

/** Dáng ô nhập của `Input`, cho `VnNumberInput` (không đi qua component `Input`). */
const NUMBER_INPUT_CLASS =
  'h-9 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-sm outline-none placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100 disabled:bg-slate-100 disabled:opacity-50 aria-invalid:border-red-500';

/**
 * Tạo mới một mặt hàng kinh doanh. Việc sửa làm ngay trên drawer chi tiết (`TradeItemDrawer`).
 * Phân loại, đơn vị và sử dụng chọn từ danh mục khai trong Cài đặt.
 */
export function TradeItemFormDialog({
  catalog,
  units = [],
  serviceUnits = [],
  busy,
  onCancel,
  onCreate,
}: {
  catalog?: InventoryTradeCatalog;
  /** Danh mục đơn vị tính khai ở Cài đặt; rỗng thì cho gõ tự do để không chặn việc tạo mã. */
  units?: readonly string[];
  /** Danh mục đơn vị của dịch vụ khai ở Cài đặt; dịch vụ chọn từ đây, không dùng đơn vị của hàng hóa. */
  serviceUnits?: readonly string[];
  busy?: boolean;
  onCancel: () => void;
  /** Gửi lên Kho; từ chối (reject) khi thất bại để form giữ lại dữ liệu và hiện lý do. */
  onCreate: (input: CreateMaterialRequest) => Promise<void> | void;
}) {
  const [code, setCode] = useState('');
  // Người dùng đã sửa ô Mã chưa: chưa sửa thì ô luôn theo mã Kho gợi ý (đổi nhóm thì đổi mã), sửa rồi thì giữ mã của họ.
  const [codeTouched, setCodeTouched] = useState(false);
  const codeTouchedRef = useRef(false);
  const [name, setName] = useState('');
  const [barcode, setBarcode] = useState('');
  const [group, setGroup] = useState<TradeGroup>('GOODS');
  const [category, setCategory] = useState('');
  const [unit, setUnit] = useState('');
  const [usage, setUsage] = useState('');
  // Lô, serial là thuộc tính của từng mặt hàng, chọn lúc tạo; mặc định không theo dõi.
  const [tracking, setTracking] = useState<MaterialTrackingMode>('NONE');
  const [price, setPrice] = useState('');
  const [vat, setVat] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string>();

  const groupOptions = useMemo(
    () => (Object.keys(TRADE_GROUP_LABEL) as TradeGroup[]).map((value) => ({ value, label: TRADE_GROUP_LABEL[value] })),
    [],
  );
  // Mỗi nhóm một danh sách phân loại riêng; đổi nhóm thì đổi danh sách.
  const categoryOptions = useMemo(
    () => withCurrent(categoriesOf(group, catalog), category),
    [group, catalog, category],
  );
  const trackingOptions = useMemo(
    () => MATERIAL_TRACKING_MODES.map((value) => ({ value, label: MATERIAL_TRACKING_LABEL[value] })),
    [],
  );
  const usageOptions = useMemo(
    () => withCurrent(catalog?.usageModes ?? [], usage),
    [catalog, usage],
  );

  const unitChoices = group === 'SERVICE' ? serviceUnits : units;
  const unitOptions = useMemo(() => withCurrent(unitChoices, unit), [unitChoices, unit]);

  // Mã dự kiến tự điền vào ô Mã; số thật do Kho cấp lúc lưu.
  useEffect(() => {
    let cancelled = false;
    previewMaterialCode(group)
      .then((preview) => {
        if (cancelled) return;
        if (!codeTouchedRef.current) setCode(preview.code);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [group]);

  const priceValue = price.trim() === '' ? undefined : Number(price);
  const priceInvalid = priceValue !== undefined && (!Number.isFinite(priceValue) || priceValue < 0);
  const { value: vatValue, invalid: vatInvalid } = parseVatRateInput(vat);
  const ready = name.trim() !== '' && unit.trim() !== '' && !priceInvalid && !vatInvalid;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ready) return;
    setError(undefined);
    try {
      await onCreate({
        // Mã gợi ý chưa sửa hoặc ô để trống: để Kho cấp số lúc lưu (tránh trùng khi người khác vừa tạo); đã gõ thì dùng mã gõ.
        code: codeTouched && code.trim() ? code.trim().toUpperCase() : undefined,
        name: name.trim(),
        unit: canonicalUnit(unit, unitChoices),
        category: 'CONSUMABLE',
        kind: group === 'SERVICE' ? 'SERVICE' : 'STOCK',
        trackingMode: group === 'SERVICE' ? undefined : tracking,
        barcode: barcode.trim() || undefined,
        tradeCategory: category || undefined,
        tradeMode: usage || undefined,
        salePrice: priceValue,
        currency: priceValue === undefined ? undefined : 'VND',
        vatRate: vatValue,
        description: description.trim() || undefined,
      });
    } catch (cause) {
      setError(submitErrorMessage(cause, 'Không lưu được hàng hóa.'));
    }
  };

  const title = 'Tạo hàng hóa';

  const dirtySnapshot = JSON.stringify([codeTouched ? code : '', name, barcode, group, category, unit, usage, tracking, price, vat, description]);
  const [initialSnapshot] = useState(dirtySnapshot);
  const isDirty = dirtySnapshot !== initialSnapshot;

  return (
    <Dialog onEscape={isDirty ? undefined : onCancel}>
      <DialogContent className="max-w-[620px]" aria-label={title}>
        <form onSubmit={submit} className="flex min-h-0 flex-col">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <CloseGuard dirty={isDirty} busy={busy} onClose={onCancel}>
              <DialogCloseButton />
            </CloseGuard>
          </DialogHeader>

          <DialogBody>
            <div className="grid grid-cols-2 gap-x-[1.35rem] gap-y-[1.15rem]">
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-code">Mã</Label>
                <Input
                  id="trade-code"
                  autoFocus
                  maxLength={MATERIAL_CODE_MAX_LENGTH}
                  placeholder="Để trống: Kho tự cấp mã"
                  value={code}
                  onChange={(event) => {
                    codeTouchedRef.current = true;
                    setCodeTouched(true);
                    setCode(event.target.value);
                  }}
                />
                <span className="text-xs text-slate-500">Mã tự điền theo quy tắc ở Cài đặt, mục Đánh số mã; sửa lại nếu muốn dùng mã riêng, xóa trống để Kho tự cấp.</span>
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-name" required>Tên</Label>
                <Input
                  id="trade-name"
                  required
                  placeholder="Tên hàng hóa hoặc dịch vụ"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-barcode">Barcode</Label>
                <Input
                  id="trade-barcode"
                  placeholder="Mã vạch"
                  value={barcode}
                  onChange={(event) => setBarcode(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label>Nhóm</Label>
                <SearchableSelect
                  options={groupOptions}
                  value={group}
                  placeholder="— Chọn nhóm —"
                  onChange={(value) => {
                    setGroup((value || 'GOODS') as TradeGroup);
                    if (value === 'SERVICE') setTracking('NONE');
                    // Mỗi nhóm một danh mục đơn vị riêng: đơn vị đã chọn của nhóm cũ không còn hợp lệ ở nhóm mới.
                    setUnit('');
                    // Phân loại thuộc danh sách của nhóm cũ, không còn hợp lệ ở nhóm mới.
                    setCategory('');
                  }}
                  clearable={false}
                  height={36}
                  className="w-full"
                />
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label>Phân loại</Label>
                <SearchableSelect
                  options={categoryOptions}
                  value={category}
                  placeholder={
                    categoryOptions.length === 0 ? '— Chưa khai báo trong Cài đặt —' : '— Chọn phân loại —'
                  }
                  onChange={(value) => setCategory(value || '')}
                  clearable
                  height={36}
                  className="w-full"
                />
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-unit" required>Đơn vị</Label>
                {unitChoices.length > 0 ? (
                  <SearchableSelect
                    options={unitOptions}
                    value={unit}
                    placeholder="— Chọn đơn vị —"
                    emptyText="Không tìm thấy đơn vị tính"
                    onChange={(value) => setUnit(value || '')}
                    clearable={false}
                    height={36}
                    className="w-full"
                  />
                ) : (
                  <Input
                    id="trade-unit"
                    required
                    placeholder="Cái, Mét, Giờ…"
                    value={unit}
                    onChange={(event) => setUnit(event.target.value)}
                  />
                )}
              </div>
              {group === 'GOODS' ? (
                <div className="flex flex-col gap-[0.4rem]">
                  <Label>Cách theo dõi</Label>
                  <SearchableSelect
                    options={trackingOptions}
                    value={tracking}
                    placeholder="— Chọn cách theo dõi —"
                    onChange={(value) => setTracking((value || 'NONE') as MaterialTrackingMode)}
                    clearable={false}
                    height={36}
                    className="w-full"
                  />
                  <span className="text-xs text-slate-500">
                    {tracking === 'SERIAL'
                      ? 'Nhập kho phải kèm đủ số serial cho từng cái.'
                      : tracking === 'LOT'
                        ? 'Nhập kho khai số lô, hạn dùng; xuất theo lô gần hết hạn trước.'
                        : 'Chỉ đếm số lượng. Chọn lúc tạo; có tồn rồi thì khó đổi.'}
                  </span>
                </div>
              ) : null}
              <div className="flex flex-col gap-[0.4rem]">
                <Label>Sử dụng</Label>
                <SearchableSelect
                  options={usageOptions}
                  value={usage}
                  placeholder="— Chọn cách sử dụng —"
                  onChange={(value) => setUsage(value || '')}
                  clearable
                  height={36}
                  className="w-full"
                />
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-price">Giá bán (VND)</Label>
                <VnNumberInput
                  id="trade-price"
                  className={NUMBER_INPUT_CLASS}
                  placeholder="Bỏ trống nếu chưa khai báo"
                  value={price}
                  onChange={setPrice}
                  aria-invalid={priceInvalid}
                />
                {priceInvalid ? (
                  <span role="alert" className="text-xs text-red-600">
                    Giá bán phải là số không âm.
                  </span>
                ) : null}
              </div>
              <div className="flex flex-col gap-[0.4rem]">
                <Label htmlFor="trade-vat">Thuế suất VAT (%)</Label>
                <VnNumberInput
                  id="trade-vat"
                  className={NUMBER_INPUT_CLASS}
                  placeholder="VD: 8 hoặc 8,5"
                  value={vat}
                  onChange={setVat}
                  aria-invalid={vatInvalid}
                  aria-describedby="trade-vat-hint"
                />
                {vatInvalid ? (
                  <span role="alert" className="text-xs text-red-600">
                    {VAT_RATE_INVALID_MESSAGE}
                  </span>
                ) : (
                  <span id="trade-vat-hint" className="text-xs text-slate-500">
                    Bỏ trống là chưa khai, bên bán tính {DEFAULT_SALE_VAT_RATE}%; nhập nếu mặt hàng chịu thuế suất khác
                  </span>
                )}
              </div>
            </div>
            <div className="flex flex-col gap-[0.4rem]">
              <Label htmlFor="trade-description">Mô tả</Label>
              <Textarea
                id="trade-description"
                rows={3}
                maxLength={2000}
                placeholder="Thông tin thêm về hàng hóa hoặc dịch vụ"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <FormError error={error} />
          </DialogBody>

          <DialogFooter>
            <CloseGuard dirty={isDirty} busy={busy} onClose={onCancel}>
              <Button type="button" variant="outline" disabled={busy}>
                Huỷ
              </Button>
            </CloseGuard>
            <Button type="submit" disabled={busy || !ready}>
              {busy ? 'Đang lưu…' : 'Tạo mới'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

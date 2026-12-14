'use client';

import { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Eye, Info, Loader2, Save } from 'lucide-react';
import type { HrmPostApprovalEditPreview } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { CORRECTION_DEFAULT_TIME } from '../hrm-correction-sessions';
import { OT_NEXT_DAY_REST_LABELS } from '../ot-request-view';
import {
  initialRevisionForm,
  notRevisableNote,
  revisionKindOf,
  revisionPayload,
  type RevisionForm,
  type RevisionNextDayRest,
  type RevisionRangeForm,
} from '../request-revision-model';
import { formatMoneyInput, parseMoneyInput, postApprovalKindOf } from '../post-approval-edit-model';
import { Button } from './button';
import { DatePickerInput } from './date-picker-input';
import { DateTimeInput } from './date-time-input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './dialog';
import { HrmCorrectionPunches } from './hrm-correction-punches';
import { Input } from './input';
import { useRequestReasonCatalog } from './request-reason-fields';

type Option = { value: string; label: string };

/** Lựa chọn "Ngày hôm sau" của đơn làm thêm giờ, cùng nhãn với màn duyệt và form tạo đơn. */
const OT_NEXT_DAY_REST_OPTIONS: Option[] = (['NONE', 'HALF', 'FULL'] as const).map((value) => ({
  value,
  label: OT_NEXT_DAY_REST_LABELS[value],
}));

export interface RequestRevisionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * revise: người duyệt chỉnh sửa (Lưu / Lưu và phê duyệt); owner: người nộp sửa đơn đang chờ duyệt của mình;
   * approved: người có thẩm quyền chỉnh sửa đơn ĐÃ DUYỆT (bắt buộc lý do, xem trước hậu quả, đơn giữ trạng thái đã duyệt).
   */
  mode: 'revise' | 'owner' | 'approved';
  /** Loại đơn (khoá màn duyệt như ATTENDANCE, OT hoặc khoá API như correction, ot). */
  kind: string;
  /** Dữ liệu đơn như danh sách đơn của API trả về. */
  raw: Record<string, unknown>;
  title: string;
  /** Ném lỗi (thông điệp tiếng Việt) để hộp thoại giữ nguyên nội dung và hiện lỗi. */
  onSubmit: (
    fields: Record<string, unknown>,
    options: { approve: boolean; note: string; reason?: string },
  ) => Promise<void>;
  /** Chế độ approved: chạy thử, trả thay đổi và hậu quả dự kiến (quỹ phép, giờ làm thêm, công...). */
  onPreview?: (fields: Record<string, unknown>, reason: string) => Promise<HrmPostApprovalEditPreview['items']>;
  /** Chế độ approved: lý do người dùng không sửa được đơn này (từ máy chủ); có thì khoá nút lưu. */
  blockedReason?: string | null;
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <span className="mb-1 block text-xs font-semibold text-slate-700">
      {children}
    </span>
  );
}

const TEXTAREA =
  'w-full resize-none rounded-lg border border-slate-200 px-3 py-2 text-[13px] outline-none focus:border-[#d9ab00] focus:ring-2 focus:ring-[#d9ab00]/30';

/**
 * Sửa đơn đang chờ duyệt mà vẫn giữ nguyên đơn (cùng mã, cùng lịch sử): người duyệt sửa khi thông tin sai, hoặc người nộp
 * sửa đơn của mình (ví dụ sau khi được yêu cầu bổ sung). Chỉ gửi các trường đã đổi; máy chủ kiểm tra lại bằng đúng quy tắc
 * khi tạo đơn.
 */
export function RequestRevisionDialog(props: RequestRevisionDialogProps) {
  const approvedMode = props.mode === 'approved';
  const advance = approvedMode && postApprovalKindOf(props.kind) === 'advance';
  const kind = advance ? null : revisionKindOf(props.kind);
  const initial = useMemo(
    () => (kind ? initialRevisionForm(kind, props.raw) : null),
    [kind, props.raw],
  );
  const [form, setForm] = useState<RevisionForm | null>(initial);
  const [note, setNote] = useState('');
  const [editReason, setEditReason] = useState('');
  const [preview, setPreview] = useState<HrmPostApprovalEditPreview['items'] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const initialAmount = String(props.raw.approvedAmount ?? props.raw.approved_amount ?? props.raw.requestedAmount ?? '');
  const initialText = String(props.raw.description ?? props.raw.reason ?? '');
  const [amountText, setAmountText] = useState(formatMoneyInput(String(Math.round(Number(initialAmount) || 0))));
  const [advanceText, setAdvanceText] = useState(initialText);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'save' | 'approve' | null>(null);
  const [leaveTypes, setLeaveTypes] = useState<Option[]>([]);
  const [shifts, setShifts] = useState<Option[]>([]);
  const reasons = useRequestReasonCatalog(
    kind ?? '',
    props.open && Boolean(kind) && kind !== 'leave',
  );

  useEffect(() => {
    if (!props.open) return;
    setForm(initial);
    setNote('');
    setEditReason('');
    setPreview(null);
    setAmountText(formatMoneyInput(String(Math.round(Number(initialAmount) || 0))));
    setAdvanceText(initialText);
    setError('');
  }, [props.open, initial, initialAmount, initialText]);

  useEffect(() => {
    if (!props.open || kind !== 'leave') return;
    let active = true;
    hrmFetch<{ data: { id: string; name: string }[] }>(
      '/leave-types?active=true',
    )
      .then(
        (res) =>
          active &&
          setLeaveTypes(
            (res?.data ?? []).map((t) => ({ value: t.id, label: t.name })),
          ),
      )
      .catch(() => active && setLeaveTypes([]));
    return () => {
      active = false;
    };
  }, [props.open, kind]);

  useEffect(() => {
    if (!props.open || kind !== 'shift_change') return;
    let active = true;
    hrmFetch<{ data: { id: string; name: string; code?: string }[] }>(
      '/shifts?status=ACTIVE',
    )
      .then(
        (res) =>
          active &&
          setShifts(
            (res?.data ?? []).map((s) => ({
              value: s.id,
              label: s.code ? `${s.code} · ${s.name}` : s.name,
            })),
          ),
      )
      .catch(() => active && setShifts([]));
    return () => {
      active = false;
    };
  }, [props.open, kind]);

  const patch = (next: Partial<RevisionForm>) =>
    setForm((current) => (current ? { ...current, ...next } : current));

  /** Đơn làm thêm nhiều khoảng: sửa riêng một khoảng. */
  const patchRange = (id: string, next: Partial<RevisionRangeForm>) =>
    setForm((current) =>
      current
        ? { ...current, ranges: current.ranges.map((range) => (range.id === id ? { ...range, ...next } : range)) }
        : current,
    );

  /** Nội dung đã đổi (chỉ các trường khác ban đầu); ném lỗi tiếng Việt khi nhập chưa hợp lệ. */
  const buildFields = (): Record<string, unknown> => {
    if (advance) {
      const out: Record<string, unknown> = {};
      const amount = parseMoneyInput(amountText);
      if (amount !== Math.round(Number(initialAmount) || 0)) {
        if (amount <= 0) throw new Error('Nhập số tiền duyệt lớn hơn 0.');
        out.approvedAmount = amount;
      }
      if (advanceText.trim() !== initialText.trim()) {
        if (!advanceText.trim()) throw new Error('Nhập mô tả.');
        out.description = advanceText.trim();
      }
      return out;
    }
    return kind && initial && form ? revisionPayload(kind, initial, form) : {};
  };

  /** Lý do chỉnh sửa sau duyệt: bắt buộc, từ 5 ký tự. */
  const checkedReason = (): string => {
    const text = editReason.trim().replace(/\s+/g, ' ');
    if (!text) throw new Error('Nhập lý do chỉnh sửa.');
    if (text.length < 5) throw new Error('Lý do chỉnh sửa cần ít nhất 5 ký tự.');
    return text;
  };

  const runPreview = async () => {
    setError('');
    setPreview(null);
    let fields: Record<string, unknown>;
    let reason: string;
    try {
      fields = buildFields();
      if (!Object.keys(fields).length) throw new Error('Chưa có thay đổi nào so với đơn hiện tại.');
      reason = checkedReason();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nội dung chưa hợp lệ.');
      return;
    }
    if (!props.onPreview) return;
    setPreviewing(true);
    try {
      setPreview(await props.onPreview(fields, reason));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không xem trước được hậu quả.');
    } finally {
      setPreviewing(false);
    }
  };

  const submit = async (approve: boolean) => {
    setError('');
    let fields: Record<string, unknown> = {};
    let reason: string | undefined;
    try {
      fields = buildFields();
      if (approvedMode) reason = checkedReason();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Nội dung chưa hợp lệ.');
      return;
    }
    if (!Object.keys(fields).length) {
      setError('Chưa có thay đổi nào so với đơn hiện tại.');
      return;
    }
    setBusy(approve ? 'approve' : 'save');
    try {
      await props.onSubmit(fields, { approve, note: note.trim(), ...(reason ? { reason } : {}) });
      props.onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được đơn.');
    } finally {
      setBusy(null);
    }
  };

  const reasonOptions: Option[] = reasons.choices.map((c) => ({
    value: c.id,
    label: c.name,
  }));
  const disabled = busy !== null;

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => !busy && props.onOpenChange(next)}
    >
      <DialogContent className="max-w-xl" data-testid="request-revision-dialog">
        <DialogHeader className="border-b border-slate-100 px-5 py-4 pr-12">
          <DialogTitle>
            {approvedMode
              ? `Chỉnh sửa ${props.title.toLowerCase()} đã duyệt`
              : props.mode === 'revise'
                ? `Chỉnh sửa ${props.title.toLowerCase()}`
                : `Chỉnh sửa ${props.title.toLowerCase()} của tôi`}
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-500">
            {approvedMode
              ? 'Đơn giữ trạng thái đã duyệt, không cần duyệt lại. Mọi thay đổi được kiểm tra lại như khi tạo đơn; quỹ phép, giờ làm thêm, công và lịch ca được tính lại; lần chỉnh sửa được ghi vào lịch sử điều chỉnh và báo cho nhân viên cùng người duyệt.'
              : props.mode === 'revise'
                ? 'Đơn giữ nguyên mã và lịch sử. Mọi thay đổi được kiểm tra lại như khi tạo đơn, ghi vào trao đổi của đơn (giá trị cũ và mới) và báo cho người nộp.'
                : 'Đơn giữ nguyên mã, vẫn chờ duyệt. Mọi thay đổi được kiểm tra lại như khi tạo đơn, ghi vào trao đổi của đơn (giá trị cũ và mới) và báo cho người duyệt.'}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-3 overflow-y-auto px-5 py-4">
          {props.blockedReason ? (
            <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              {props.blockedReason}
            </p>
          ) : null}
          {advance ? (
            <>
              <div>
                <Label>Số tiền đã duyệt (đ)</Label>
                <Input
                  aria-label="Số tiền đã duyệt"
                  inputMode="numeric"
                  value={amountText}
                  disabled={disabled}
                  onChange={(e) => setAmountText(formatMoneyInput(e.target.value))}
                />
              </div>
              <div>
                <Label>Mô tả</Label>
                <textarea
                  aria-label="Mô tả"
                  rows={2}
                  maxLength={2000}
                  value={advanceText}
                  disabled={disabled}
                  onChange={(e) => setAdvanceText(e.target.value)}
                  className={TEXTAREA}
                />
              </div>
            </>
          ) : !kind || !form ? (
            <p className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              {notRevisableNote(props.kind)}
            </p>
          ) : (
            <>
              {kind === 'correction' ? (
                <>
                  <div>
                    <Label>Ngày công</Label>
                    <p className="font-mono text-[13px] font-semibold text-slate-900">
                      {form.punchDate
                        ? form.punchDate.split('-').reverse().join('/')
                        : '—'}
                    </p>
                  </div>
                  <HrmCorrectionPunches
                    kind={form.punchKind}
                    time={form.punchTime}
                    defaults={CORRECTION_DEFAULT_TIME}
                    disabled={disabled}
                    onChange={(next) =>
                      patch({
                        punchKind: next.kind === 'IN' ? 'IN' : 'OUT',
                        punchTime: next.time,
                      })
                    }
                  />
                </>
              ) : null}

              {kind === 'leave' ? (
                <div>
                  <Label>Loại nghỉ</Label>
                  <SearchableSelect
                    height={36}
                    options={leaveTypes}
                    value={form.leaveTypeId}
                    onChange={(value) =>
                      patch({
                        leaveTypeId: value || (initial?.leaveTypeId ?? ''),
                      })
                    }
                    clearable={false}
                    disabled={disabled}
                    placeholder="Chọn loại nghỉ"
                  />
                </div>
              ) : null}

              {kind === 'ot' && form.ranges.length ? (
                <div className="space-y-2" data-testid="revision-ot-ranges">
                  <Label>Các khoảng làm thêm ({form.ranges.length} khoảng)</Label>
                  {form.ranges.map((range, index) => (
                    <div
                      key={range.id}
                      data-testid="revision-ot-range"
                      className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 p-3 sm:grid-cols-2"
                    >
                      <div>
                        <Label>Khoảng {index + 1}: từ ngày giờ</Label>
                        <DateTimeInput
                          aria-label={`Khoảng ${index + 1}: từ ngày giờ`}
                          value={range.fromAt}
                          disabled={disabled}
                          onChange={(v) => patchRange(range.id, { fromAt: v })}
                        />
                      </div>
                      <div>
                        <Label>Khoảng {index + 1}: đến ngày giờ</Label>
                        <DateTimeInput
                          aria-label={`Khoảng ${index + 1}: đến ngày giờ`}
                          value={range.toAt}
                          disabled={disabled}
                          onChange={(v) => patchRange(range.id, { toAt: v })}
                        />
                      </div>
                      <label className="block sm:col-span-2">
                        <Label>Ngày hôm sau</Label>
                        <SearchableSelect
                          height={36}
                          options={OT_NEXT_DAY_REST_OPTIONS}
                          value={range.nextDayRest}
                          onChange={(value) =>
                            value && patchRange(range.id, { nextDayRest: value as RevisionNextDayRest })
                          }
                          clearable={false}
                          searchInDropdown
                          hideDropdownSearch
                          disabled={disabled}
                        />
                      </label>
                    </div>
                  ))}
                </div>
              ) : kind === 'ot' || kind === 'business_trip' || kind === 'leave' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <Label>Từ ngày giờ</Label>
                    <DateTimeInput
                      aria-label="Từ ngày giờ"
                      value={form.fromAt}
                      disabled={disabled}
                      onChange={(v) => patch({ fromAt: v })}
                    />
                  </div>
                  <div>
                    <Label>Đến ngày giờ</Label>
                    <DateTimeInput
                      aria-label="Đến ngày giờ"
                      value={form.toAt}
                      disabled={disabled}
                      onChange={(v) => patch({ toAt: v })}
                    />
                  </div>
                  {kind === 'ot' ? (
                    <label className="block sm:col-span-2">
                      <Label>Ngày hôm sau</Label>
                      <SearchableSelect
                        height={36}
                        options={OT_NEXT_DAY_REST_OPTIONS}
                        value={form.nextDayRest}
                        onChange={(value) => value && patch({ nextDayRest: value as RevisionNextDayRest })}
                        clearable={false}
                        searchInDropdown
                        hideDropdownSearch
                        disabled={disabled}
                      />
                    </label>
                  ) : null}
                </div>
              ) : null}

              {kind === 'shift_change' ? (
                <>
                  <div>
                    <Label>Ca đề xuất</Label>
                    <SearchableSelect
                      height={36}
                      options={shifts}
                      value={form.requestedShiftId}
                      onChange={(value) =>
                        patch({
                          requestedShiftId:
                            value || (initial?.requestedShiftId ?? ''),
                        })
                      }
                      clearable={false}
                      disabled={disabled}
                      placeholder="Chọn ca"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <Label>Từ ngày</Label>
                      <DatePickerInput
                        height={36}
                        value={form.fromDate}
                        onChange={(v: string) => patch({ fromDate: v })}
                        placeholder="dd/mm/yyyy"
                      />
                    </div>
                    <div>
                      <Label>Đến ngày</Label>
                      <DatePickerInput
                        height={36}
                        value={form.toDate}
                        onChange={(v: string) => patch({ toDate: v })}
                        placeholder="dd/mm/yyyy"
                      />
                    </div>
                  </div>
                </>
              ) : null}

              {kind === 'business_trip' ? (
                <div>
                  <Label>Nơi công tác</Label>
                  <Input
                    aria-label="Nơi công tác"
                    value={form.destination}
                    disabled={disabled}
                    maxLength={255}
                    onChange={(e) => patch({ destination: e.target.value })}
                  />
                </div>
              ) : null}

              {kind !== 'leave' ? (
                <div>
                  <Label>Lý do</Label>
                  <SearchableSelect
                    height={36}
                    options={reasonOptions}
                    value={form.reasonId}
                    onChange={(value) =>
                      patch({ reasonId: value || (initial?.reasonId ?? '') })
                    }
                    clearable={false}
                    disabled={disabled || reasons.loading}
                    placeholder={
                      reasons.loading ? 'Đang tải lý do...' : 'Chọn lý do'
                    }
                  />
                </div>
              ) : null}

              <div>
                <Label>Mô tả</Label>
                <textarea
                  aria-label="Mô tả"
                  rows={2}
                  maxLength={2000}
                  value={form.description}
                  disabled={disabled}
                  onChange={(e) => patch({ description: e.target.value })}
                  className={TEXTAREA}
                />
              </div>
            </>
          )}

          {approvedMode ? (
            <>
              <div>
                <Label>Lý do chỉnh sửa (bắt buộc)</Label>
                <textarea
                  aria-label="Lý do chỉnh sửa"
                  rows={2}
                  maxLength={2000}
                  value={editReason}
                  disabled={disabled}
                  onChange={(e) => {
                    setEditReason(e.target.value);
                    setPreview(null);
                  }}
                  className={TEXTAREA}
                />
              </div>
              {preview ? (
                <div
                  data-testid="post-approval-preview"
                  className="space-y-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-xs text-slate-800"
                >
                  <p className="font-semibold text-indigo-900">Hậu quả sẽ được tính lại khi lưu</p>
                  {preview.map((item) => (
                    <div key={item.requestId} className="space-y-1">
                      <ul className="space-y-0.5">
                        {item.changes.map((c) => (
                          <li key={c.field}>
                            <b>{c.label}:</b> {c.before} → {c.after}
                          </li>
                        ))}
                      </ul>
                      <ul className="list-disc space-y-0.5 pl-4">
                        {item.consequences.map((c, i) => (
                          <li key={`${c.code}-${i}`}>
                            <b>{c.label}:</b> {c.detail}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}

          {props.mode === 'revise' ? (
            <div>
              <Label>Ý kiến xử lý (kèm khi phê duyệt)</Label>
              <textarea
                aria-label="Ý kiến xử lý"
                rows={2}
                maxLength={2000}
                value={note}
                disabled={disabled}
                onChange={(e) => setNote(e.target.value)}
                className={TEXTAREA}
              />
            </div>
          ) : null}

          {error ? (
            <p role="alert" className="text-xs font-semibold text-red-700">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <Button
            variant="outline"
            disabled={disabled}
            onClick={() => props.onOpenChange(false)}
            className="h-9 text-[13px]"
          >
            Đóng
          </Button>
          {approvedMode ? (
            <>
              {props.onPreview ? (
                <Button
                  variant="outline"
                  disabled={disabled || previewing || Boolean(props.blockedReason) || (!kind && !advance)}
                  onClick={() => void runPreview()}
                  className="h-9 gap-1.5 text-[13px]"
                >
                  {previewing ? <Loader2 className="size-4 animate-spin" /> : <Eye className="size-4" />}
                  Xem hậu quả
                </Button>
              ) : null}
              <Button
                disabled={disabled || previewing || Boolean(props.blockedReason) || (!kind && !advance)}
                onClick={() => void submit(false)}
                className="h-9 gap-1.5 border-0 bg-[#021E73] text-[13px] font-semibold text-white hover:bg-[#03268f]"
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                Lưu chỉnh sửa
              </Button>
            </>
          ) : props.mode === 'revise' ? (
            <>
              <Button
                variant="outline"
                disabled={disabled || !kind}
                onClick={() => void submit(false)}
                className="h-9 gap-1.5 text-[13px]"
              >
                {busy === 'save' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <Save className="size-4" />
                )}
                Lưu
              </Button>
              <Button
                disabled={disabled || !kind}
                onClick={() => void submit(true)}
                className="h-9 gap-1.5 border-0 bg-emerald-600 text-[13px] font-semibold text-white hover:bg-emerald-700"
              >
                {busy === 'approve' ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="size-4" />
                )}
                Lưu và phê duyệt
              </Button>
            </>
          ) : (
            <Button
              disabled={disabled || !kind}
              onClick={() => void submit(false)}
              className="h-9 gap-1.5 border-0 bg-[#021E73] text-[13px] font-semibold text-white hover:bg-[#03268f]"
            >
              {busy ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Save className="size-4" />
              )}
              Lưu thay đổi
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ListOrdered, Loader2, ReceiptText, Save, X } from 'lucide-react';
import {
  HRM_PAYSLIP_POLICY_DEFAULTS,
  type HrmPayItem,
  type HrmPayslipPolicySettings,
  type HrmPositionRank,
} from '@enterprise-platform/contracts-hrm';
import { SearchableSelect, VnNumberInput } from '@enterprise-platform/shared-ui';
import { hrmEmployeeOptions, hrmFetch, type EmployeeOption } from '../hrm-api';
import { useHrmPermissions } from '../hrm-permissions';
import { payPolicyApi } from '../hrm-pay-policy-api';
import { Button } from './button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from './dialog';
import { SortableTable, type SortableColumn } from './my-leave/sortable-table';
import { InfoNote, SettingsSection, SettingsSwitch } from './settings-kit';
import { toast } from './toast';

type Settings = HrmPayslipPolicySettings & { enforced?: boolean };

/** Bản nháp trên màn: số lưu dạng chuỗi cho ô nhập; công tắc bật/tắt tách riêng khỏi số. */
interface Draft {
  feedbackOn: boolean;
  feedbackDays: string;
  historyOn: boolean;
  historyMonths: string;
  hidden: string[];
  reopenOn: boolean;
  reopenDays: string;
  negativeNet: boolean;
  missingBank: boolean;
  payWithoutWork: boolean;
  changeVsPrevious: boolean;
  changePercent: string;
  rankOn: boolean;
  exempt: string[];
}

const num = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
const intOrNull = (value: string) => (value.trim() === '' ? null : Math.round(Number(value)));

export function draftOf(s: HrmPayslipPolicySettings): Draft {
  return {
    feedbackOn: s.payslipFeedbackDays !== 0,
    feedbackDays: s.payslipFeedbackDays ? String(s.payslipFeedbackDays) : '',
    historyOn: s.payslipHistoryMonths !== null,
    historyMonths: num(s.payslipHistoryMonths),
    hidden: [...s.payslipHiddenItemCodes],
    reopenOn: s.reopenWindowDays !== null,
    reopenDays: num(s.reopenWindowDays),
    negativeNet: s.finalizeWarnings.negativeNet,
    missingBank: s.finalizeWarnings.missingBank,
    payWithoutWork: s.finalizeWarnings.payWithoutWork,
    changeVsPrevious: s.finalizeWarnings.changeVsPrevious,
    changePercent: String(s.finalizeWarnings.changePercent),
    rankOn: s.salaryRankRestrict,
    exempt: [...s.salaryRankExemptUserIds],
  };
}

/** Bản nháp → cài đặt gửi máy chủ. Trao đổi bật mà để trống số ngày = không giới hạn; giới hạn tháng/ngày bật thì bắt buộc nhập. */
export function settingsOf(d: Draft): HrmPayslipPolicySettings {
  return {
    salaryRankRestrict: d.rankOn,
    salaryRankExemptUserIds: d.exempt,
    reopenWindowDays: d.reopenOn ? (intOrNull(d.reopenDays) ?? 0) : null,
    payslipFeedbackDays: d.feedbackOn ? intOrNull(d.feedbackDays) : 0,
    payslipHistoryMonths: d.historyOn ? (intOrNull(d.historyMonths) ?? 1) : null,
    payslipHiddenItemCodes: d.hidden,
    finalizeWarnings: {
      negativeNet: d.negativeNet,
      missingBank: d.missingBank,
      payWithoutWork: d.payWithoutWork,
      changeVsPrevious: d.changeVsPrevious,
      changePercent: intOrNull(d.changePercent) ?? HRM_PAYSLIP_POLICY_DEFAULTS.finalizeWarnings.changePercent,
    },
  };
}

function Row({
  label,
  note,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  note?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  onChange?: (next: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 p-3">
      {onChange ? <SettingsSwitch label={label} checked={!!checked} disabled={disabled} onChange={onChange} /> : null}
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="text-sm font-semibold text-slate-900">{label}</div>
        {note ? <p className="text-[12px] text-slate-500">{note}</p> : null}
        {children}
      </div>
    </div>
  );
}

function SmallNumber({
  value,
  onChange,
  disabled,
  label,
  suffix,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  label: string;
  suffix: string;
  placeholder?: string;
}) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-600">
      <VnNumberInput
        aria-label={label}
        value={value}
        maxDecimals={0}
        disabled={disabled}
        placeholder={placeholder}
        onChange={onChange}
        className="h-8 w-20 rounded-md border border-slate-200 px-2 text-right text-xs outline-none focus:border-blue-400 disabled:bg-slate-50"
      />
      {suffix}
    </span>
  );
}

function Chips({ items, onRemove, disabled }: { items: { value: string; label: string }[]; onRemove: (v: string) => void; disabled?: boolean }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <span key={item.value} className="inline-flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-0.5 pr-1 pl-2.5 text-xs text-slate-700">
          {item.label}
          <button
            type="button"
            aria-label={`Bỏ ${item.label}`}
            disabled={disabled}
            onClick={() => onRemove(item.value)}
            className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 disabled:opacity-50"
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
    </div>
  );
}

/** Hộp thoại xếp thứ tự chức vụ: số nhỏ = cao; bỏ trống = chưa xếp (không áp luật). Bấm ra ngoài để đóng. */
function PositionRanksDialog({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<HrmPositionRank[]>([]);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    hrmFetch<{ data: HrmPositionRank[] }>('/position-ranks')
      .then((r) => setRows(r.data))
      .catch((e) => setError(e instanceof Error ? e.message : 'Không tải được danh sách chức danh'))
      .finally(() => setLoading(false));
  }, []);

  const valueOf = (row: HrmPositionRank) => edits[row.positionId] ?? num(row.rankOrder);
  const changed = rows.filter((row) => (edits[row.positionId] ?? num(row.rankOrder)) !== num(row.rankOrder));

  async function save() {
    setSaving(true);
    setError('');
    try {
      const result = await hrmFetch<{ data: HrmPositionRank[] }>('/position-ranks', {
        method: 'PUT',
        body: JSON.stringify({ items: changed.map((row) => ({ positionId: row.positionId, rankOrder: intOrNull(valueOf(row)) })) }),
      });
      setRows(result.data);
      setEdits({});
      toast.success('Đã lưu thứ tự chức vụ');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được');
    } finally {
      setSaving(false);
    }
  }

  const columns: SortableColumn<HrmPositionRank>[] = [
    { key: 'name', label: 'Chức danh', width: 220, sortValue: (r) => r.positionName, render: (r) => r.positionName },
    { key: 'unit', label: 'Đơn vị', width: 200, sortValue: (r) => r.unitName ?? '', render: (r) => r.unitName ?? '' },
    { key: 'holders', label: 'Số người', width: 90, align: 'right', sortValue: (r) => r.holderCount, render: (r) => r.holderCount },
    {
      key: 'rank',
      label: 'Thứ tự',
      width: 110,
      sortValue: (r) => intOrNull(valueOf(r)),
      render: (r) => (
        <VnNumberInput
          aria-label={`Thứ tự của ${r.positionName}`}
          value={valueOf(r)}
          maxDecimals={0}
          placeholder="Chưa xếp"
          onChange={(v) => setEdits((e) => ({ ...e, [r.positionId]: v }))}
          className="h-8 w-full rounded-md border border-slate-200 px-2 text-right text-xs outline-none focus:border-blue-400"
        />
      ),
    },
  ];

  return (
    <Dialog open onOpenChange={(open) => (!open && !saving ? onClose() : undefined)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader className="border-b border-slate-100 px-5 py-4">
          <DialogTitle>Thứ tự chức vụ</DialogTitle>
          <p className="text-xs text-slate-500">
            Số nhỏ là chức vụ cao (1 = cao nhất). Cùng thứ tự vẫn xem được lương của nhau. Chức danh để trống không bị giới hạn.
          </p>
        </DialogHeader>
        <div className="max-h-[60vh] space-y-3 overflow-y-auto px-5 py-4">
          {error ? (
            <InfoNote tone="red" role="alert">
              {error}
            </InfoNote>
          ) : null}
          <SortableTable
            label="Thứ tự chức vụ"
            columns={columns}
            rows={rows}
            rowKey={(r) => r.positionId}
            loading={loading}
            empty="Sơ đồ tổ chức chưa có chức danh."
          />
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose} disabled={saving} className="h-9 text-xs">
            Đóng
          </Button>
          <Button type="button" onClick={() => void save()} disabled={!changed.length || saving} className="h-9 gap-1.5 text-xs font-semibold">
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-4" />}
            Lưu {changed.length ? `(${changed.length})` : ''}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Tiền lương → Thiết lập → Phiếu lương, chốt lương và quyền xem lương (đối chiếu 1Office, gọn hơn): mọi tuỳ chọn trên một
 * thẻ, bật/tắt bằng công tắc, số ngày/tháng nhập ngay cạnh.
 */
export function PayslipPolicyCard() {
  const { can } = useHrmPermissions();
  const canEdit = can('hrm.payroll.configure');
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Draft>(() => draftOf(HRM_PAYSLIP_POLICY_DEFAULTS));
  const [items, setItems] = useState<HrmPayItem[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [ranksOpen, setRanksOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const result = await hrmFetch<{ data: Settings }>('/payslip-policy-settings');
      setSaved(result.data);
      setDraft(draftOf(result.data));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được cài đặt');
    } finally {
      setLoading(false);
    }
    // Danh mục để chọn: lỗi thì vẫn dùng được phần còn lại.
    payPolicyApi.items().then(setItems).catch(() => undefined);
    hrmEmployeeOptions().then(setEmployees).catch(() => undefined);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  const dirty = !!saved && JSON.stringify(settingsOf(draft)) !== JSON.stringify(settingsOf(draftOf(saved)));
  const notEnforced = saved?.enforced === false;
  const locked = !canEdit || saving || !saved || notEnforced;

  const itemName = useMemo(() => new Map(items.map((i) => [i.code, i.name])), [items]);
  const itemOptions = items
    .filter((i) => !draft.hidden.includes(i.code))
    .map((i) => ({ value: i.code, label: i.name, description: i.status === 'ACTIVE' ? undefined : 'Ngừng dùng' }));
  // Người được miễn lưu theo tài khoản: chỉ nhân viên đã có tài khoản mới chọn được.
  const byUser = useMemo(() => new Map(employees.filter((e) => e.userId).map((e) => [e.userId as string, e.label])), [employees]);
  const employeeOptions = employees
    .filter((e) => e.userId && !draft.exempt.includes(e.userId))
    .map((e) => ({ value: e.userId as string, label: e.label, description: e.department ?? undefined }));

  async function save() {
    setSaving(true);
    setError('');
    try {
      const result = await hrmFetch<{ data: Settings }>('/payslip-policy-settings', {
        method: 'PUT',
        body: JSON.stringify(settingsOf(draft)),
      });
      setSaved(result.data);
      setDraft(draftOf(result.data));
      toast.success('Đã lưu cài đặt phiếu lương');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được cài đặt');
    } finally {
      setSaving(false);
    }
  }

  const group = (title: string, children: ReactNode) => (
    <div className="space-y-1.5">
      <h3 className="px-1 text-xs font-bold tracking-wider text-slate-500 uppercase">{title}</h3>
      <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">{children}</div>
    </div>
  );

  return (
    <SettingsSection
      icon={ReceiptText}
      tone="blue"
      title="Phiếu lương, chốt lương và quyền xem lương"
      actions={
        <>
          <Button
            permission="hrm.payroll.configure"
            type="button"
            variant="outline"
            disabled={!dirty || saving}
            onClick={() => saved && setDraft(draftOf(saved))}
            className="h-9 px-3 text-xs font-semibold"
          >
            Hoàn tác
          </Button>
          <Button
            permission="hrm.payroll.configure"
            type="button"
            disabled={!dirty || saving || notEnforced}
            onClick={() => void save()}
            className="h-9 gap-1.5 px-3 text-xs font-semibold"
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-4" />}
            {saving ? 'Đang lưu...' : 'Lưu thay đổi'}
          </Button>
        </>
      }
      bodyClassName="space-y-4"
    >
      {error ? (
        <InfoNote tone="red" role="alert">
          {error}
        </InfoNote>
      ) : null}
      {notEnforced ? (
        <InfoNote tone="amber" role="status">
          Hệ thống chưa áp dụng bảng cài đặt phiếu lương (cần quản trị viên cập nhật cơ sở dữ liệu), nên chưa thể thay đổi.
        </InfoNote>
      ) : null}

      {loading ? (
        <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
          <Loader2 className="size-4 animate-spin" /> Đang tải cài đặt...
        </div>
      ) : (
        <>
          {group(
            'Phiếu lương',
            <>
              <Row
                label="Nhân viên trao đổi với nhân sự trên phiếu lương"
                note="Nhân viên gửi thắc mắc, khiếu nại ngay trên phiếu; người có quyền trả lời nhận thông báo và trả lời tại Tiền lương → Trao đổi phiếu lương."
                checked={draft.feedbackOn}
                disabled={locked}
                onChange={(v) => set('feedbackOn', v)}
              >
                {draft.feedbackOn ? (
                  <SmallNumber
                    label="Số ngày được trao đổi"
                    value={draft.feedbackDays}
                    onChange={(v) => set('feedbackDays', v)}
                    disabled={locked}
                    placeholder="Không hạn"
                    suffix="ngày kể từ khi phát hành (để trống: không giới hạn)"
                  />
                ) : null}
              </Row>
              <Row
                label="Giới hạn số tháng nhân viên xem lại phiếu"
                note="Tắt: nhân viên xem được mọi phiếu đã phát hành."
                checked={draft.historyOn}
                disabled={locked}
                onChange={(v) => set('historyOn', v)}
              >
                {draft.historyOn ? (
                  <SmallNumber
                    label="Số tháng gần nhất"
                    value={draft.historyMonths}
                    onChange={(v) => set('historyMonths', v)}
                    disabled={locked}
                    suffix="tháng gần nhất"
                  />
                ) : null}
              </Row>
              <Row label="Khoản không hiện trên phiếu lương" note="Khoản bị ẩn vẫn được tính vào tổng thu nhập, khấu trừ và thực lĩnh.">
                <Chips
                  items={draft.hidden.map((code) => ({ value: code, label: itemName.get(code) ?? code }))}
                  disabled={locked}
                  onRemove={(code) => set('hidden', draft.hidden.filter((c) => c !== code))}
                />
                <div className="max-w-sm">
                  <SearchableSelect
                    options={itemOptions}
                    value=""
                    disabled={locked}
                    placeholder="Chọn khoản lương cần ẩn"
                    onChange={(code) => code && set('hidden', [...draft.hidden, code])}
                  />
                </div>
              </Row>
            </>,
          )}

          {group(
            'Chốt lương',
            <>
              <Row
                label="Giới hạn thời gian mở điều chỉnh sau khi chốt"
                note="Quá hạn thì không mở điều chỉnh bảng lương đã chốt được nữa. Tính từ lần chốt đầu tiên của kỳ."
                checked={draft.reopenOn}
                disabled={locked}
                onChange={(v) => set('reopenOn', v)}
              >
                {draft.reopenOn ? (
                  <SmallNumber
                    label="Số ngày được mở điều chỉnh"
                    value={draft.reopenDays}
                    onChange={(v) => set('reopenDays', v)}
                    disabled={locked}
                    suffix="ngày sau khi chốt"
                  />
                ) : null}
              </Row>
              <Row
                label="Cảnh báo trước khi chốt"
                note="Khi bấm Chốt lương, hệ thống liệt kê người vướng các quy tắc đang bật để người chốt xem lại. Chỉ cảnh báo, không chặn chốt."
              >
                <div className="grid gap-2 @xl:grid-cols-2">
                  {(
                    [
                      ['negativeNet', 'Thực lĩnh âm'],
                      ['missingBank', 'Chưa có tài khoản ngân hàng'],
                      ['payWithoutWork', 'Có lương nhưng không có công'],
                      ['changeVsPrevious', 'Thực lĩnh chênh nhiều so với tháng trước'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key} className="flex items-center gap-2 text-xs text-slate-700">
                      <SettingsSwitch label={label} checked={draft[key]} disabled={locked} onChange={(v) => set(key, v)} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                {draft.changeVsPrevious ? (
                  <SmallNumber
                    label="Ngưỡng chênh lệch"
                    value={draft.changePercent}
                    onChange={(v) => set('changePercent', v)}
                    disabled={locked}
                    suffix="% trở lên so với thực lĩnh tháng trước"
                  />
                ) : null}
              </Row>
            </>,
          )}

          {group(
            'Quyền xem lương',
            <>
              <Row
                label="Chức vụ thấp hơn không xem, sửa lương và phụ cấp của chức vụ cao hơn"
                note="Theo thứ tự chức vụ (số nhỏ là cao). Cùng thứ tự vẫn xem được. Không áp với chính chủ, quản trị nhân sự và người được miễn dưới đây; người hoặc chức danh chưa xếp thứ tự thì không giới hạn."
                checked={draft.rankOn}
                disabled={locked}
                onChange={(v) => set('rankOn', v)}
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!canEdit || notEnforced}
                  onClick={() => setRanksOpen(true)}
                  className="h-8 gap-1.5 text-xs"
                >
                  <ListOrdered className="size-3.5" />
                  Xếp thứ tự chức vụ
                </Button>
              </Row>
              {draft.rankOn ? (
                <Row label="Người được miễn" note="Xem, sửa được lương mọi chức vụ trong phạm vi quyền của mình (ví dụ kế toán lương).">
                  <Chips
                    items={draft.exempt.map((id) => ({ value: id, label: byUser.get(id) ?? 'Tài khoản không còn là nhân viên' }))}
                    disabled={locked}
                    onRemove={(id) => set('exempt', draft.exempt.filter((x) => x !== id))}
                  />
                  <div className="max-w-sm">
                    <SearchableSelect
                      options={employeeOptions}
                      value=""
                      disabled={locked}
                      placeholder="Chọn người được miễn"
                      onChange={(id) => id && set('exempt', [...draft.exempt, id])}
                    />
                  </div>
                </Row>
              ) : null}
            </>,
          )}
        </>
      )}

      {!canEdit && !loading ? <p className="text-xs text-slate-500">Bạn chỉ có quyền xem; thay đổi cần quyền cấu hình lương.</p> : null}
      {ranksOpen ? <PositionRanksDialog onClose={() => setRanksOpen(false)} /> : null}
    </SettingsSection>
  );
}

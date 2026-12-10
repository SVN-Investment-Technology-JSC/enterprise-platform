'use client';
import { useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import type { HrmPayItem, HrmPayItemCategory, HrmPayPolicy, HrmPayPolicyVersion } from '@enterprise-platform/contracts-hrm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { payPolicyApi } from '../../hrm-pay-policy-api';
import { draftErrors, draftFromLine, firstOfNextMonth, lineToPayload, viDate, type LineDraft } from '../../pay-policy-form';
import { Button } from '../button';
import { DatePickerInput } from '../date-picker-input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../dialog';
import { Input } from '../input';
import { InfoNote, RadioCards, SettingsSwitch, StatusPill } from '../settings-kit';
import { toast } from '../toast';
import { useCloseGuard } from '../use-close-guard';
import { PayLinesEditor } from './pay-lines-editor';

type SaveMode = 'new-version' | 'edit-version';
type Flags = Record<string, { taxable: boolean; insurable: boolean }>;

/** Dòng nháp → dạng so sánh (dòng chưa chọn cách tính vẫn so được). */
const comparable = (lines: readonly LineDraft[]) =>
  JSON.stringify(lines.map((line) => (line.method ? lineToPayload(line) : { payItemId: line.payItemId })));

/** Cờ chịu thuế / đóng bảo hiểm của các khoản trong chính sách (thu gọn trong "Nâng cao"). */
function AdvancedFlags({
  items,
  lines,
  flags,
  readOnly,
  onChange,
}: {
  items: readonly HrmPayItem[];
  lines: readonly LineDraft[];
  flags: Flags;
  readOnly: boolean;
  onChange: (id: string, patch: Partial<{ taxable: boolean; insurable: boolean }>) => void;
}) {
  const [open, setOpen] = useState(false);
  const used = items.filter((i) => lines.some((l) => l.payItemId === i.id));
  return (
    <div className="rounded-lg border border-slate-200">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] font-semibold text-slate-600 hover:bg-slate-50"
      >
        <span>Nâng cao: khoản chịu thuế, khoản đóng bảo hiểm</span>
        <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open ? (
        <div className="space-y-2 border-t border-slate-200 p-3 text-[13px]">
          <p className="text-[12px] text-slate-500">
            Cờ thuộc về khoản lương nên áp cho mọi chính sách dùng khoản đó. Khoản chịu thuế được cộng vào thu nhập tính thuế TNCN.
          </p>
          {used.length === 0 ? <p className="text-slate-400">Chưa chọn khoản nào.</p> : null}
          {used.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-2 last:border-0">
              <span className="font-medium text-slate-800">{item.name}</span>
              <span className="flex items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <SettingsSwitch
                    label={`${item.name} chịu thuế`}
                    checked={flags[item.id]?.taxable ?? item.taxable}
                    disabled={readOnly}
                    onChange={(v) => onChange(item.id, { taxable: v })}
                  />
                  Chịu thuế
                </span>
                <span className="flex items-center gap-1.5">
                  <SettingsSwitch
                    label={`${item.name} đóng bảo hiểm`}
                    checked={flags[item.id]?.insurable ?? item.insurable}
                    disabled={readOnly}
                    onChange={(v) => onChange(item.id, { insurable: v })}
                  />
                  Đóng bảo hiểm
                </span>
              </span>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * Tạo hoặc sửa một chính sách lương. Sửa chính sách đang dùng: mặc định lưu thành phiên bản mới từ một ngày (giữ lịch sử,
 * không đụng kỳ đã chốt); sửa thẳng phiên bản chỉ được khi khoảng của nó chưa thuộc kỳ lương đã chốt (máy chủ kiểm).
 * `initialLines` dùng khi tạo nhanh một chính sách (ví dụ ngoại lệ một nhân viên).
 */
export function PolicyEditorDialog({
  policy,
  items,
  canManage,
  initialName = '',
  onClose,
  onSaved,
  onItemCreated,
}: {
  policy: HrmPayPolicy | null;
  items: readonly HrmPayItem[];
  canManage: boolean;
  initialName?: string;
  onClose: () => void;
  onSaved: (policy: HrmPayPolicy) => void;
  onItemCreated: (item: HrmPayItem) => void;
}) {
  const versions: readonly HrmPayPolicyVersion[] = policy?.versions ?? [];
  const [versionId, setVersionId] = useState(versions[0]?.id ?? '');
  const version = versions.find((v) => v.id === versionId) ?? null;
  const [name, setName] = useState(policy?.name ?? initialName);
  const [description, setDescription] = useState(policy?.description ?? '');
  const [effectiveFrom, setEffectiveFrom] = useState(firstOfNextMonth());
  const [lines, setLines] = useState<LineDraft[]>(() => (versions[0]?.lines ?? []).map(draftFromLine));
  const [baselineLines, setBaselineLines] = useState(() => comparable(lines));
  const [mode, setMode] = useState<SaveMode>('new-version');
  const [flags, setFlags] = useState<Flags>({});
  const [localItems, setLocalItems] = useState<HrmPayItem[]>([...items]);
  const [active, setActive] = useState(policy?.status !== 'INACTIVE');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const readOnly = !canManage;
  const linesChanged = comparable(lines) !== baselineLines;
  const dirty =
    !readOnly &&
    (linesChanged ||
      name !== (policy?.name ?? initialName) ||
      description !== (policy?.description ?? '') ||
      Object.keys(flags).length > 0 ||
      active !== (policy?.status !== 'INACTIVE'));
  const guard = useCloseGuard({ dirty, busy: saving, onClose });

  const createItem = async (itemName: string, category: HrmPayItemCategory) => {
    const created = await payPolicyApi.createItem({ name: itemName, category });
    setLocalItems((prev) => [...prev, created]);
    onItemCreated(created);
    toast.success(`Đã tạo khoản "${created.name}"`);
    return created;
  };

  const switchVersion = (id: string) => {
    const next = versions.find((x) => x.id === id);
    const drafts = (next?.lines ?? []).map(draftFromLine);
    setVersionId(id);
    setLines(drafts);
    setBaselineLines(comparable(drafts));
  };

  async function submit() {
    if (!name.trim()) return setError('Nhập tên chính sách');
    const problems = draftErrors(lines, localItems);
    if (problems.length) return setError(problems.join('; '));
    setSaving(true);
    setError('');
    try {
      for (const [id, patch] of Object.entries(flags)) await payPolicyApi.updateItem(id, patch);
      const payload = lines.map(lineToPayload);
      let saved: HrmPayPolicy;
      if (!policy) {
        saved = await payPolicyApi.createPolicy({
          name: name.trim(),
          description: description.trim() || null,
          effectiveFrom,
          lines: payload,
        });
      } else {
        saved = await payPolicyApi.updatePolicy(policy.id, {
          name: name.trim(),
          description: description.trim() || null,
          status: active ? 'ACTIVE' : 'INACTIVE',
        });
        if (linesChanged && mode === 'new-version')
          saved = await payPolicyApi.addVersion(policy.id, { effectiveFrom, lines: payload });
        else if (linesChanged && version) saved = await payPolicyApi.updateVersion(policy.id, version.id, { lines: payload });
      }
      toast.success('Đã lưu chính sách lương');
      onSaved(saved);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không lưu được chính sách lương');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : guard.requestClose())}>
      <DialogContent className="max-h-[92dvh] max-w-5xl space-y-4 overflow-y-auto bg-white p-5 @container sm:p-6">
        <DialogHeader>
          <DialogTitle>{policy ? (readOnly ? policy.name : 'Sửa chính sách lương') : 'Tạo chính sách lương'}</DialogTitle>
          <DialogDescription>
            Chọn khoản và cách tính có sẵn, chỉ nhập số tiền, tỷ lệ hoặc điều kiện. Cột diễn giải cho biết khoản được tính thế nào.
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 text-[14px] @xl:grid-cols-2">
          <label className="block font-semibold text-slate-700">
            Tên chính sách *
            <Input
              value={name}
              disabled={readOnly}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ví dụ: Chính sách khối văn phòng"
              className="mt-1 h-10 text-[14px]"
            />
          </label>
          <label className="block font-semibold text-slate-700">
            Mô tả
            <Input
              value={description}
              disabled={readOnly}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Không bắt buộc"
              className="mt-1 h-10 text-[14px]"
            />
          </label>
        </div>

        {policy && versions.length ? (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="font-semibold text-slate-700">Phiên bản</span>
            <SearchableSelect
              height={36}
              className="min-w-[260px]"
              value={versionId}
              clearable={false}
              options={versions.map((v) => ({
                value: v.id,
                label: `Phiên bản ${v.versionNo}: ${viDate(v.effectiveFrom)} → ${viDate(v.effectiveTo)}`,
              }))}
              onChange={switchVersion}
            />
            {version?.status === 'SUPERSEDED' ? <StatusPill tone="slate">Đã có phiên bản sau</StatusPill> : null}
          </div>
        ) : null}

        <PayLinesEditor
          lines={lines}
          items={localItems}
          readOnly={readOnly}
          onChange={setLines}
          onCreateItem={canManage ? createItem : undefined}
        />

        <AdvancedFlags
          items={localItems}
          lines={lines}
          flags={flags}
          readOnly={readOnly}
          onChange={(id, patch) => {
            const item = localItems.find((i) => i.id === id);
            setFlags((prev) => {
              const base = prev[id] ?? { taxable: item?.taxable ?? true, insurable: item?.insurable ?? false };
              return { ...prev, [id]: { ...base, ...patch } };
            });
          }}
        />

        {!readOnly ? (
          <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-3 text-[14px]">
            {policy ? (
              <RadioCards<SaveMode>
                label="Cách lưu thay đổi các khoản"
                value={mode}
                onChange={setMode}
                options={[
                  {
                    value: 'new-version',
                    title: 'Áp dụng từ một ngày',
                    description: 'Tạo phiên bản mới; các tháng trước giữ nguyên cách tính cũ.',
                  },
                  {
                    value: 'edit-version',
                    title: 'Sửa phiên bản đang xem',
                    description: 'Chỉ được khi phiên bản chưa dùng cho kỳ lương đã chốt.',
                  },
                ]}
              />
            ) : null}
            {!policy || mode === 'new-version' ? (
              <div className="max-w-xs">
                <span className="mb-1 block font-semibold text-slate-700">Áp dụng từ ngày *</span>
                <DatePickerInput aria-label="Áp dụng từ ngày" height={40} value={effectiveFrom} onChange={setEffectiveFrom} />
              </div>
            ) : null}
            {policy ? (
              <span className="flex items-center gap-2 text-[13px] text-slate-700">
                <SettingsSwitch label="Đang dùng" checked={active} onChange={setActive} />
                {active ? 'Đang dùng' : 'Ngừng dùng (chỉ được khi không còn phân công)'}
              </span>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <InfoNote tone="red" role="alert">
            {error}
          </InfoNote>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button size="sm" variant="outline" className="h-9 text-[14px]" onClick={guard.requestClose} disabled={saving}>
            {readOnly ? 'Đóng' : 'Huỷ'}
          </Button>
          {!readOnly ? (
            <Button
              size="sm"
              className="h-9 bg-blue-600 text-[14px] font-semibold text-white hover:bg-blue-700"
              disabled={saving}
              onClick={() => void submit()}
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : 'Lưu chính sách'}
            </Button>
          ) : null}
        </div>
      </DialogContent>
      {guard.confirm}
    </Dialog>
  );
}

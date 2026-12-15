'use client';

import {
  MATERIAL_CODE_TOKENS,
  formatMaterialCode,
  materialCodeParts,
  materialCodeTemplateError,
  normalizeMaterialCodeTemplate,
  type InventoryNumberingSettings,
  type InventorySettingsSnapshot,
  type MaterialCodeGroup,
} from '@enterprise-platform/contracts-inventory';
import { useRef, useState } from 'react';
import { saveInventorySetting } from '../inventory-api';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { FormError, submitErrorMessage } from './form-error';

const GROUPS: readonly { group: MaterialCodeGroup; key: keyof InventoryNumberingSettings; label: string }[] = [
  { group: 'GOODS', key: 'goods', label: 'Hàng hóa' },
  { group: 'SERVICE', key: 'service', label: 'Dịch vụ' },
];

/** Khóa để màn cha gắn vào component: đổi phiên bản cấu hình thì bản nháp được tạo lại từ cấu hình mới. */
export function numberingSectionKey(settings: InventorySettingsSnapshot | undefined): string {
  return String(settings?.['numbering.material']?.version ?? 0);
}

function example(template: string): string {
  const today = new Date();
  try {
    return formatMaterialCode(materialCodeParts(template, { year: today.getFullYear(), month: today.getMonth() + 1 }), 1);
  } catch {
    return '';
  }
}

/**
 * Cài đặt "Đánh số mã": quy tắc sinh mã cho hàng hóa và dịch vụ mới, vd `HH_{SO:4}` → HH_0001, `DV_{SO:3}` → DV_001.
 * Để trống ô Mã khi tạo (hoặc để trống cột Mã khi nhập Excel) thì Kho cấp mã theo quy tắc; người dùng vẫn gõ mã tay
 * được. Đổi quy tắc không đổi mã đã có. Tự lưu bằng nút riêng; màn cha gắn `key={numberingSectionKey(settings)}`.
 */
export function NumberingSettingsSection({
  settings,
  canManage,
  onSaved,
}: {
  settings: InventorySettingsSnapshot | undefined;
  canManage: boolean;
  onSaved: (message: string) => void;
}) {
  const stored = settings?.['numbering.material']?.value;
  const version = settings?.['numbering.material']?.version ?? 0;
  const [draft, setDraft] = useState<Record<MaterialCodeGroup, string>>({
    GOODS: stored?.goods.template ?? '',
    SERVICE: stored?.service.template ?? '',
  });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [active, setActive] = useState<MaterialCodeGroup>('GOODS');
  const inputs = useRef<Partial<Record<MaterialCodeGroup, HTMLInputElement | null>>>({});

  if (!stored) return <p className="m-0 text-sm text-slate-500">Đang tải quy tắc đánh số…</p>;

  const normalized = (group: MaterialCodeGroup) => normalizeMaterialCodeTemplate(draft[group]);
  const problem = (group: MaterialCodeGroup) => (draft[group] ? materialCodeTemplateError(normalized(group)) : 'Quy tắc mã không được để trống.');
  const changed = GROUPS.some(({ group, key }) => normalized(group) !== stored[key].template);
  const invalid = GROUPS.some(({ group }) => problem(group) !== undefined);

  /** Chèn token vào chỗ con trỏ đang đứng trong ô quy tắc của nhóm đang chọn. */
  const insert = (token: string) => {
    const element = inputs.current[active];
    const text = draft[active];
    const start = element?.selectionStart ?? text.length;
    const end = element?.selectionEnd ?? text.length;
    setDraft((current) => ({ ...current, [active]: `${text.slice(0, start)}${token}${text.slice(end)}` }));
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await saveInventorySetting(
        'numbering.material',
        { goods: { template: normalized('GOODS') }, service: { template: normalized('SERVICE') } },
        version,
      );
      onSaved('Đã lưu quy tắc đánh số mã. Mã đã có giữ nguyên.');
    } catch (cause) {
      setError(submitErrorMessage(cause, 'Không lưu được quy tắc đánh số mã.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-sm text-slate-600">
        Để trống ô Mã khi tạo hàng hóa hoặc dịch vụ (hay để trống cột Mã khi nhập Excel) thì Kho tự cấp mã theo quy tắc
        dưới đây. Người dùng vẫn gõ mã tay được; mã gõ tay khớp mẫu cũng được tính để dãy số không bị trùng.
      </p>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {GROUPS.map(({ group, label }) => {
          const error = problem(group);
          return (
            <div key={group} className="flex flex-col gap-1.5">
              <Label htmlFor={`numbering-${group}`}>{`Quy tắc mã ${label.toLowerCase()}`}</Label>
              <Input
                id={`numbering-${group}`}
                ref={(element) => {
                  inputs.current[group] = element;
                }}
                value={draft[group]}
                disabled={!canManage || saving}
                maxLength={64}
                placeholder={group === 'GOODS' ? 'Ví dụ: HH_{SO:4}' : 'Ví dụ: DV_{SO:3}'}
                aria-invalid={error ? true : undefined}
                onFocus={() => setActive(group)}
                onChange={(event) => setDraft((current) => ({ ...current, [group]: event.target.value.toUpperCase() }))}
              />
              {error ? (
                <span role="alert" className="text-xs text-red-600">
                  {error}
                </span>
              ) : (
                <span className="text-xs text-slate-500">
                  Mã đầu tiên: <code className="font-mono font-semibold text-slate-800">{example(normalized(group))}</code>
                </span>
              )}
            </div>
          );
        })}
      </div>

      {canManage ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-slate-500">
            Chèn vào quy tắc {GROUPS.find((entry) => entry.group === active)?.label.toLowerCase()}:
          </span>
          {MATERIAL_CODE_TOKENS.map((entry) => (
            <Button
              key={entry.token}
              type="button"
              variant="outline"
              title={entry.label}
              aria-label={`${entry.token} ${entry.label}`}
              onClick={() => insert(entry.token)}
            >
              {entry.token}
            </Button>
          ))}
        </div>
      ) : null}

      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-slate-600">
        {MATERIAL_CODE_TOKENS.map((entry) => (
          <li key={entry.token}>
            <code className="font-mono font-semibold text-slate-800">{entry.token}</code> {entry.label}
          </li>
        ))}
      </ul>

      <FormError error={error} />
      {canManage ? (
        <div>
          <Button type="button" disabled={saving || !changed || invalid} onClick={() => void save()}>
            {saving ? 'Đang lưu…' : 'Lưu quy tắc'}
          </Button>
        </div>
      ) : (
        <p className="m-0 text-xs text-slate-500">Chỉ người quản lý Kho được đổi quy tắc.</p>
      )}
    </div>
  );
}

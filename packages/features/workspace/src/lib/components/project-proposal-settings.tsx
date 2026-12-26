'use client';

import {
  PROJECT_PROPOSAL_NAME_VARIABLES,
  PROJECT_PROPOSAL_NAME_VARIABLE_LABELS,
  PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
  PROJECT_PROPOSAL_SETTINGS_LIMITS,
  PROPOSAL_FRAME_ROLES,
  PROPOSAL_FRAME_ROLE_LABELS,
  buildProposalProjectName,
  formatProposalValue,
  projectProposalSettingsError,
  type ProjectProposalSettings as Settings,
  type ProjectProposalSettingsResponse,
  type ProposalFrameRole,
} from '@enterprise-platform/contracts-workspace';
import { toast } from '@enterprise-platform/shared-ui';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { Input } from '../ui/input';
import { Choice } from './choice';
import { Field } from './dialog';
import { ErrorToast } from './error-toast';
import { Textarea } from './form-controls';
import { Tooltip } from './tooltip';

const LIMITS = PROJECT_PROPOSAL_SETTINGS_LIMITS;

const ROLE_OPTIONS = PROPOSAL_FRAME_ROLES.map((role) => ({ value: role, label: PROPOSAL_FRAME_ROLE_LABELS[role] }));

/** Giá trị mẫu cho dòng "Ví dụ" của mẫu tên dự án. */
const SAMPLE_NAME_VALUES = {
  ten: 'Thí nghiệm mẫu dầu máy biến áp',
  khach: 'Công ty TNHH Điện mặt trời A',
  gia_tri: formatProposalValue(39193200),
  so_hd: '2011/2026/HĐDV',
};

interface GroupRow {
  /** Khoá React, chỉ dùng ở giao diện. */
  readonly key: string;
  readonly name: string;
  readonly role: ProposalFrameRole;
}

/** Biểu mẫu đang sửa: số và danh sách tên doanh nghiệp giữ ở dạng chữ để gõ tự do. */
interface Form {
  readonly groups: readonly GroupRow[];
  readonly numberGroups: boolean;
  readonly useMilestones: boolean;
  readonly suggestProjectGroup: boolean;
  readonly maxItems: string;
  readonly nameTemplate: string;
  readonly ownCompanies: string;
  readonly extraInstructions: string;
}

let rowSeed = 0;
const nextRowKey = () => `group-${++rowSeed}`;

const formOf = (settings: Settings): Form => ({
  groups: settings.groups.map((group) => ({ key: nextRowKey(), name: group.name, role: group.role })),
  numberGroups: settings.numberGroups,
  useMilestones: settings.useMilestones,
  suggestProjectGroup: settings.suggestProjectGroup,
  maxItems: String(settings.maxItems),
  nameTemplate: settings.nameTemplate,
  ownCompanies: settings.ownCompanies.join('\n'),
  extraInstructions: settings.extraInstructions,
});

/** Cài đặt gửi lên máy chủ: bỏ khoảng trắng thừa, bỏ dòng trống của danh sách doanh nghiệp. */
export function settingsOfForm(form: Form): Settings {
  return {
    groups: form.groups.map((row) => ({ name: row.name.trim(), role: row.role })),
    numberGroups: form.numberGroups,
    useMilestones: form.useMilestones,
    maxItems: form.maxItems.trim() === '' ? Number.NaN : Number(form.maxItems),
    nameTemplate: form.nameTemplate.trim(),
    suggestProjectGroup: form.suggestProjectGroup,
    ownCompanies: form.ownCompanies
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
    extraInstructions: form.extraInstructions.trim(),
  };
}

const sameSettings = (a: Settings, b: Settings) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Cài đặt "Tạo dự án từ hợp đồng": khung nhóm mà AI đặt đề xuất vào, cách đặt tên dự án, doanh nghiệp của mình và
 * hướng dẫn thêm cho AI. Mọi tuỳ chọn sửa được; chưa lưu lần nào thì dùng cấu hình mặc định. Người không có quyền
 * quản lý chỉ xem.
 */
export function ProjectProposalSettings() {
  const [loaded, setLoaded] = useState<ProjectProposalSettingsResponse>();
  const [form, setForm] = useState<Form>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    api
      .getProjectProposalSettings()
      .then((result) => {
        if (!mounted.current) return;
        setLoaded(result);
        setForm(formOf(result.settings));
      })
      .catch((cause: { message?: string }) => {
        if (mounted.current) setError(cause?.message ?? 'Không tải được cài đặt tạo dự án từ hợp đồng.');
      });
    return () => {
      mounted.current = false;
    };
  }, []);

  if (!loaded || !form) {
    return error ? (
      <p role="alert" className={styles.alert}>
        {error}
      </p>
    ) : (
      <p className={styles.muted}>Đang tải cài đặt…</p>
    );
  }

  const canEdit = loaded.canEdit;
  const draft = settingsOfForm(form);
  const dirty = !sameSettings(draft, settingsOfForm(formOf(loaded.settings)));
  const draftError = projectProposalSettingsError(draft);
  const preview = buildProposalProjectName(form.nameTemplate, SAMPLE_NAME_VALUES);

  const set = (patch: Partial<Form>) => setForm((current) => (current ? { ...current, ...patch } : current));
  const setGroups = (change: (groups: readonly GroupRow[]) => readonly GroupRow[]) =>
    setForm((current) => (current ? { ...current, groups: change(current.groups) } : current));
  const updateGroup = (key: string, patch: Partial<GroupRow>) =>
    setGroups((groups) => groups.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const removeGroup = (key: string) => setGroups((groups) => groups.filter((row) => row.key !== key));
  const moveGroup = (index: number, delta: number) =>
    setGroups((groups) => {
      const target = index + delta;
      if (target < 0 || target >= groups.length) return groups;
      const next = [...groups];
      [next[index], next[target]] = [next[target] as GroupRow, next[index] as GroupRow];
      return next;
    });
  const addGroup = () => setGroups((groups) => [...groups, { key: nextRowKey(), name: '', role: 'none' }]);

  /** Điền mặc định vào biểu mẫu, giữ tên doanh nghiệp đang có; chỉ lưu khi bấm Lưu. */
  const restoreDefaults = () =>
    setForm((current) =>
      current ? { ...formOf(PROJECT_PROPOSAL_SETTINGS_DEFAULTS), ownCompanies: current.ownCompanies } : current,
    );

  const save = async () => {
    setSaving(true);
    try {
      const result = await api.saveProjectProposalSettings(draft);
      if (!mounted.current) return;
      setLoaded(result);
      setForm(formOf(result.settings));
      setError(undefined);
      toast.success('Đã lưu cài đặt tạo dự án từ hợp đồng.');
    } catch (cause) {
      if (mounted.current) {
        setError((cause as { message?: string })?.message ?? 'Không lưu được cài đặt tạo dự án từ hợp đồng.');
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className={styles.roleSettings}>
      <div className={styles.roleSettingsHead}>
        <p className={styles.muted}>
          AI đọc hợp đồng rồi đặt đề xuất vào khung dưới đây. Mọi tuỳ chọn áp dụng cho lần đọc hợp đồng tiếp theo.
          {canEdit ? null : ' Chỉ quản lý dự án hoặc quản trị viên được sửa cài đặt này.'}
        </p>
        {loaded.saved ? null : <p className={styles.muted}>Đang dùng cấu hình mặc định.</p>}
      </div>

      <ErrorToast message={error} />

      <Field
        label="Khung dự án"
        hint='Danh sách trống thì không dùng khung. Mỗi vai trò (trừ "Để trống") chỉ gán cho một nhóm.'
      >
        <div className={styles.tableCard}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th style={{ width: 48 }}>STT</th>
                <th>Tên nhóm</th>
                <th style={{ width: 260 }}>Vai trò</th>
                {canEdit ? <th aria-label="Thao tác" /> : null}
              </tr>
            </thead>
            <tbody>
              {form.groups.map((row, index) => (
                <tr key={row.key}>
                  <td className={styles.muted}>{index + 1}</td>
                  <td>
                    <Input
                      value={row.name}
                      maxLength={LIMITS.groupNameMax}
                      disabled={!canEdit}
                      placeholder="Ví dụ: KÝ KẾT HỢP ĐỒNG"
                      aria-label={`Tên nhóm ${index + 1}`}
                      onChange={(event) => updateGroup(row.key, { name: event.target.value })}
                    />
                  </td>
                  <td>
                    <Choice
                      label={`Vai trò nhóm ${index + 1}`}
                      value={row.role}
                      options={ROLE_OPTIONS}
                      disabled={!canEdit}
                      selectOnly
                      onChange={(value) => updateGroup(row.key, { role: value as ProposalFrameRole })}
                    />
                  </td>
                  {canEdit ? (
                    <td>
                      <span className={styles.roleActions}>
                        <Tooltip content="Lên trên">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Đưa nhóm ${index + 1} lên trên`}
                            disabled={index === 0}
                            onClick={() => moveGroup(index, -1)}
                          >
                            <ArrowUp aria-hidden />
                          </Button>
                        </Tooltip>
                        <Tooltip content="Xuống dưới">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            aria-label={`Đưa nhóm ${index + 1} xuống dưới`}
                            disabled={index === form.groups.length - 1}
                            onClick={() => moveGroup(index, 1)}
                          >
                            <ArrowDown aria-hidden />
                          </Button>
                        </Tooltip>
                        <Tooltip content="Xoá nhóm">
                          <Button
                            type="button"
                            variant="outline"
                            size="icon-sm"
                            className="hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`Xoá nhóm ${index + 1}`}
                            onClick={() => removeGroup(row.key)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </Tooltip>
                      </span>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
          {form.groups.length === 0 ? (
            <p className={styles.emptyRow}>Không dùng khung: giai đoạn AI đề xuất nằm ở cấp 1.</p>
          ) : null}
        </div>
        {canEdit ? (
          <div>
            <Button
              type="button"
              variant="outline"
              onClick={addGroup}
              disabled={form.groups.length >= LIMITS.groupsMax}
            >
              <Plus aria-hidden /> Thêm nhóm
            </Button>
          </div>
        ) : null}
      </Field>

      <label className={styles.checkbox}>
        <Checkbox
          checked={form.numberGroups}
          disabled={!canEdit}
          onCheckedChange={(checked) => set({ numberGroups: Boolean(checked) })}
        />
        Đánh số tên nhóm (1. Ký kết hợp đồng)
      </label>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.useMilestones}
          disabled={!canEdit}
          onCheckedChange={(checked) => set({ useMilestones: Boolean(checked) })}
        />
        Dùng mốc (tắt thì mốc thành công việc)
      </label>
      <label className={styles.checkbox}>
        <Checkbox
          checked={form.suggestProjectGroup}
          disabled={!canEdit}
          onCheckedChange={(checked) => set({ suggestProjectGroup: Boolean(checked) })}
        />
        Gợi ý nhóm dự án theo danh mục Nhóm dự án
      </label>

      <Field
        label="Số mục gợi ý tối đa"
        hint={`AI cố viết gọn trong số mục này (từ ${LIMITS.maxItemsMin} đến ${LIMITS.maxItemsMax}, không tính nhóm khung). Không cắt bớt: vượt thì bản nháp có cảnh báo.`}
      >
        <Input
          type="number"
          min={LIMITS.maxItemsMin}
          max={LIMITS.maxItemsMax}
          step={1}
          value={form.maxItems}
          disabled={!canEdit}
          aria-label="Số mục gợi ý tối đa"
          style={{ maxWidth: 160 }}
          onChange={(event) => set({ maxItems: event.target.value })}
        />
      </Field>

      <Field label="Mẫu tên dự án">
        <Input
          className="w-full"
          value={form.nameTemplate}
          maxLength={LIMITS.nameTemplateMax}
          disabled={!canEdit}
          aria-label="Mẫu tên dự án"
          placeholder={PROJECT_PROPOSAL_SETTINGS_DEFAULTS.nameTemplate}
          onChange={(event) => set({ nameTemplate: event.target.value })}
        />
        <ul className={styles.codeTokenHelp}>
          {PROJECT_PROPOSAL_NAME_VARIABLES.map((name) => (
            <li key={name}>
              <code>{`{${name}}`}</code> {PROJECT_PROPOSAL_NAME_VARIABLE_LABELS[name]}
            </li>
          ))}
        </ul>
        <span className={styles.fieldHint}>
          Các phần cách nhau bằng &quot; - &quot;; phần có biến không có giá trị sẽ bị bỏ.
        </span>
        <span className={styles.fieldHint} data-testid="proposal-name-preview">
          Ví dụ: {preview}
        </span>
      </Field>

      <Field
        label="Tên doanh nghiệp của mình"
        hint={`Mỗi dòng một tên, tối đa ${LIMITS.ownCompaniesMax} tên. Dùng để AI không lấy nhầm doanh nghiệp mình làm khách hàng.`}
      >
        <Textarea
          rows={3}
          value={form.ownCompanies}
          disabled={!canEdit}
          aria-label="Tên doanh nghiệp của mình"
          onChange={(event) => set({ ownCompanies: event.target.value })}
        />
      </Field>

      <Field
        label="Hướng dẫn thêm cho AI"
        hint={`Nối vào cuối quy tắc đọc hợp đồng, tối đa ${LIMITS.extraInstructionsMax} ký tự.`}
      >
        <Textarea
          rows={4}
          value={form.extraInstructions}
          maxLength={LIMITS.extraInstructionsMax}
          disabled={!canEdit}
          aria-label="Hướng dẫn thêm cho AI"
          onChange={(event) => set({ extraInstructions: event.target.value })}
        />
      </Field>

      {canEdit && draftError ? (
        <p role="alert" className={styles.alert}>
          {draftError}
        </p>
      ) : null}

      {canEdit ? (
        <div className={styles.roleActions}>
          <Button type="button" onClick={() => void save()} disabled={!dirty || Boolean(draftError) || saving}>
            {saving ? 'Đang lưu…' : 'Lưu'}
          </Button>
          <Button type="button" variant="outline" onClick={restoreDefaults} disabled={saving}>
            Khôi phục mặc định
          </Button>
          {dirty ? <span className={styles.muted}>Có thay đổi chưa lưu.</span> : null}
        </div>
      ) : null}
    </div>
  );
}

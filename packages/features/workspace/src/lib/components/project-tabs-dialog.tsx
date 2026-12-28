'use client';

import { ArrowDown, ArrowUp, GripVertical, Lock, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PROJECT_TAB_ROLES,
  PROJECT_TAB_ROLE_LABELS,
  PROJECT_TAB_STATUSES,
  addCustomTab,
  moveTabTo,
  newCustomTabId,
  projectTabLabel,
  removeCustomTab,
  resolveProjectTabs,
  sameTabs,
  shiftTab,
  suggestTabName,
  toggleTab,
  updateCustomTab,
  validateCustomTab,
  MAX_CUSTOM_TAB_NAME,
  type ProjectTabRole,
  type ProjectTabStatus,
  type ResolvedProjectTab,
} from '../project-list-tabs';
import styles from '../workspace.module.scss';
import { Choice } from './choice';
import { ConfirmBox } from './confirm-box';
import { Dialog, Field } from './dialog';
import tabStyles from './project-tabs.module.scss';
import { ProjectTabConditionsEditor, type ConditionOptions } from './project-tab-conditions-editor';
import { conditionCount, type ProjectTabCondition } from '../project-tab-conditions';

export interface ProjectTabsDialogProps {
  readonly open: boolean;
  /** Danh sách tab đang lưu (mọi tab, theo thứ tự của người dùng). */
  readonly tabs: readonly ResolvedProjectTab[];
  /** Số dự án của từng tab, để hiện cạnh tên; vắng thì không hiện. */
  readonly counts: ReadonlyMap<string, number>;
  /** Nhãn trạng thái dự án của tenant. */
  readonly statusLabels: Readonly<Record<string, string>>;
  /** Lựa chọn cho điều kiện "thuộc" (trạng thái, nhóm, nhãn, khách hàng, phòng ban, người); vắng thì danh sách trống. */
  readonly conditionOptions?: ConditionOptions;
  readonly onSave: (tabs: readonly ResolvedProjectTab[]) => void;
  readonly onClose: () => void;
}

interface CustomForm {
  /** Tab tự tạo đang sửa; vắng là đang thêm mới. */
  readonly editingId?: string;
  readonly name: string;
  readonly role: ProjectTabRole;
  readonly status: ProjectTabStatus;
  readonly groups: ProjectTabCondition[][];
}

const EMPTY_FORM: CustomForm = { name: '', role: 'manage', status: 'any', groups: [] };

/**
 * Cửa sổ "Tuỳ chỉnh tab Dự án": mọi tab có sẵn và tab tự tạo, mỗi tab có công tắc bật / tắt, kéo thả (hoặc nút lên / xuống)
 * để đổi thứ tự; ổ khoá là tab cố định không tắt được. "Mặc định" đưa về bộ tab gọn ban đầu, "Thêm tab" tạo tab riêng. Mọi chỉnh
 * sửa là bản nháp tới khi bấm "Cập nhật"; đóng khi đã sửa dở thì hỏi lại.
 */
export function ProjectTabsDialog({ open, tabs, counts, statusLabels, conditionOptions = {}, onSave, onClose }: ProjectTabsDialogProps) {
  const [draft, setDraft] = useState<readonly ResolvedProjectTab[]>(tabs);
  const [form, setForm] = useState<CustomForm>();
  const [formError, setFormError] = useState<string>();
  const [dragId, setDragId] = useState<string>();
  const [overId, setOverId] = useState<string>();
  const [askDiscard, setAskDiscard] = useState(false);

  // Chỉ khởi tạo bản nháp lúc mở: `tabs` đổi khi đang mở (lưu ở nơi khác) không được ghi đè phần đang sửa.
  const latestTabs = useRef(tabs);
  latestTabs.current = tabs;
  useEffect(() => {
    if (!open) return;
    setDraft(latestTabs.current);
    setForm(undefined);
    setFormError(undefined);
    setDragId(undefined);
    setOverId(undefined);
    setAskDiscard(false);
  }, [open]);

  const dirty = useMemo(() => !sameTabs(draft, tabs), [draft, tabs]);
  const requestClose = () => {
    if (dirty) setAskDiscard(true);
    else onClose();
  };

  const roleOptions = PROJECT_TAB_ROLES.map((value) => ({ value, label: PROJECT_TAB_ROLE_LABELS[value] }));
  const statusOptions = PROJECT_TAB_STATUSES.map((value) => ({
    value,
    label:
      value === 'any'
        ? 'Mọi trạng thái'
        : value === 'open'
          ? 'Đang làm (chưa lưu trữ)'
          : value === 'archived'
            ? 'Lưu trữ'
            : (statusLabels[value] ?? value),
  }));

  /** Thêm hoặc sửa tab tự tạo vào bản nháp. Chưa gõ tên thì lấy tên gợi ý theo vai trò và trạng thái. */
  const submitForm = () => {
    if (!form) return;
    const input = {
      name: form.name.trim() || suggestTabName(form.role, form.status, statusLabels),
      role: form.role,
      status: form.status,
      groups: form.groups,
    };
    const problem = validateCustomTab(input, draft, form.editingId);
    if (problem) {
      setFormError(problem);
      return;
    }
    setDraft(
      form.editingId ? updateCustomTab(draft, form.editingId, input) : addCustomTab(draft, input, newCustomTabId(draft)),
    );
    setForm(undefined);
    setFormError(undefined);
  };

  const detail = (tab: ResolvedProjectTab): string | undefined => {
    if (tab.builtin) return undefined;
    const role = PROJECT_TAB_ROLE_LABELS[tab.role];
    const status = statusOptions.find((option) => option.value === tab.status)?.label ?? tab.status;
    const conditions = conditionCount(tab.groups);
    return [role, status, conditions ? `${conditions} điều kiện` : ''].filter(Boolean).join(' · ');
  };

  return (
    <>
      <Dialog
        open={open}
        title="Tuỳ chỉnh tab Dự án"
        size="wide"
        submitLabel="Cập nhật"
        guardDiscard={false}
        onClose={requestClose}
        onSubmit={() => {
          onSave(draft);
        }}
      >
        <div className={tabStyles.toolbar}>
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => {
              setForm(EMPTY_FORM);
              setFormError(undefined);
            }}
          >
            <Plus size={14} aria-hidden /> Thêm tab
          </button>
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => {
              setDraft(resolveProjectTabs(undefined));
              setForm(undefined);
            }}
          >
            <RotateCcw size={14} aria-hidden /> Mặc định
          </button>
        </div>

        {form ? (
          <div className={tabStyles.customBox} role="group" aria-label={form.editingId ? 'Sửa tab' : 'Thêm tab'}>
            <Field label="Tên tab" className={tabStyles.customBoxWide}>
              <input
                value={form.name}
                maxLength={MAX_CUSTOM_TAB_NAME}
                placeholder={suggestTabName(form.role, form.status, statusLabels)}
                aria-label="Tên tab"
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                onKeyDown={(event) => {
                  // Enter trong ô tên thêm tab, không gửi cả cửa sổ ("Cập nhật").
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  submitForm();
                }}
              />
            </Field>
            <Field label="Vai trò của bạn">
              <Choice
                label="Vai trò"
                selectOnly
                value={form.role}
                options={roleOptions}
                onChange={(value) => setForm({ ...form, role: value as ProjectTabRole })}
              />
            </Field>
            <Field label="Trạng thái dự án">
              <Choice
                label="Trạng thái"
                selectOnly
                value={form.status}
                options={statusOptions}
                onChange={(value) => setForm({ ...form, status: value as ProjectTabStatus })}
              />
            </Field>
            <ProjectTabConditionsEditor
              groups={form.groups}
              options={conditionOptions}
              onChange={(groups) => setForm({ ...form, groups })}
            />
            {formError ? (
              <p role="alert" className={tabStyles.customError}>
                {formError}
              </p>
            ) : null}
            <div className={tabStyles.customActions}>
              <button type="button" className={styles.buttonPrimary} onClick={submitForm}>
                {form.editingId ? 'Lưu tab' : 'Thêm vào danh sách'}
              </button>
              <button
                type="button"
                className={styles.buttonGhost}
                onClick={() => {
                  setForm(undefined);
                  setFormError(undefined);
                }}
              >
                Bỏ
              </button>
            </div>
          </div>
        ) : null}

        <ul className={tabStyles.list} aria-label="Danh sách tab">
          {draft.map((tab, index) => {
            const label = projectTabLabel(tab, statusLabels);
            const count = counts.get(tab.id);
            const meta = detail(tab);
            const classes = [
              tabStyles.row,
              tab.enabled ? '' : tabStyles.rowOff,
              dragId === tab.id ? tabStyles.rowDragging : '',
              overId === tab.id && dragId !== tab.id ? tabStyles.rowOver : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <li
                key={tab.id}
                className={classes}
                draggable
                onDragStart={(event) => {
                  setDragId(tab.id);
                  event.dataTransfer.effectAllowed = 'move';
                  // Firefox không bắt đầu kéo nếu không có dữ liệu.
                  event.dataTransfer.setData('text/plain', tab.id);
                }}
                onDragOver={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = 'move';
                  if (overId !== tab.id) setOverId(tab.id);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragId) setDraft(moveTabTo(draft, dragId, tab.id));
                  setDragId(undefined);
                  setOverId(undefined);
                }}
                onDragEnd={() => {
                  setDragId(undefined);
                  setOverId(undefined);
                }}
              >
                <span className={tabStyles.grip} aria-hidden title="Kéo để đổi thứ tự">
                  <GripVertical size={16} />
                </span>
                {tab.locked ? (
                  <span className={tabStyles.lock} title="Tab cố định, không tắt được">
                    <Lock size={15} aria-label="Tab cố định" />
                  </span>
                ) : (
                  <input
                    type="checkbox"
                    role="switch"
                    className={tabStyles.switch}
                    checked={tab.enabled}
                    aria-label={`Hiện tab ${label}`}
                    onChange={() => setDraft(toggleTab(draft, tab.id))}
                  />
                )}
                <span className={tabStyles.rowName}>
                  <span>{label}</span>
                  {meta || count !== undefined ? (
                    <span className={tabStyles.rowMeta}>
                      {[meta, count !== undefined ? `${count} dự án` : undefined].filter(Boolean).join(' · ')}
                    </span>
                  ) : null}
                </span>
                <span className={tabStyles.rowActions}>
                  {tab.builtin ? null : (
                    <>
                      <button
                        type="button"
                        className={tabStyles.iconBtn}
                        aria-label={`Sửa tab ${label}`}
                        title="Sửa"
                        onClick={() => {
                          setForm({
                            editingId: tab.id,
                            name: tab.label ?? '',
                            role: tab.role,
                            status: tab.status,
                            groups: (tab.groups ?? []).map((group) => [...group]),
                          });
                          setFormError(undefined);
                        }}
                      >
                        <Pencil size={15} aria-hidden />
                      </button>
                      <button
                        type="button"
                        className={tabStyles.iconBtn}
                        aria-label={`Xoá tab ${label}`}
                        title="Xoá"
                        onClick={() => {
                          setDraft(removeCustomTab(draft, tab.id));
                          if (form?.editingId === tab.id) setForm(undefined);
                        }}
                      >
                        <Trash2 size={15} aria-hidden />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={tabStyles.iconBtn}
                    aria-label={`Đưa tab ${label} lên`}
                    title="Lên"
                    disabled={index === 0}
                    onClick={() => setDraft(shiftTab(draft, tab.id, -1))}
                  >
                    <ArrowUp size={15} aria-hidden />
                  </button>
                  <button
                    type="button"
                    className={tabStyles.iconBtn}
                    aria-label={`Đưa tab ${label} xuống`}
                    title="Xuống"
                    disabled={index === draft.length - 1}
                    onClick={() => setDraft(shiftTab(draft, tab.id, 1))}
                  >
                    <ArrowDown size={15} aria-hidden />
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      </Dialog>
      <ConfirmBox
        open={open && askDiscard}
        title="Bạn có chắc chắn muốn đóng?"
        message="Những thay đổi về tab chưa được cập nhật sẽ mất."
        confirmLabel="Bỏ thay đổi"
        onConfirm={() => {
          setAskDiscard(false);
          onClose();
        }}
        onCancel={() => setAskDiscard(false)}
      />
    </>
  );
}

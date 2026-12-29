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
  /** "Cập nhật": lưu cả danh sách rồi đóng cửa sổ. */
  readonly onSave: (tabs: readonly ResolvedProjectTab[]) => void;
  /**
   * "Thêm vào danh sách": tab mới đã ghim (bật, nằm cuối các tab đang bật) trong `tabs`. Nơi gọi lưu NGAY, chọn tab `addedId`
   * làm tab đang xem và đóng cửa sổ, như 1Office: thêm xong thấy luôn tab trên thanh.
   */
  readonly onAdd: (tabs: readonly ResolvedProjectTab[], addedId: string) => void;
  /** "Lưu tab" (sửa tab tự tạo): nơi gọi lưu NGAY, cửa sổ vẫn mở. */
  readonly onCommit: (tabs: readonly ResolvedProjectTab[]) => void;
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

/** Form thêm / sửa tab đã có gì khác lúc mở chưa (để biết đóng cửa sổ có làm mất phần đang gõ không). */
const sameForm = (left: CustomForm, right: CustomForm): boolean =>
  left.name === right.name &&
  left.role === right.role &&
  left.status === right.status &&
  JSON.stringify(left.groups) === JSON.stringify(right.groups);

/**
 * Cửa sổ "Tuỳ chỉnh tab Dự án": mọi tab có sẵn và tab tự tạo, mỗi tab có công tắc bật / tắt, kéo thả (hoặc nút lên / xuống)
 * để đổi thứ tự; ổ khoá là tab cố định không tắt được. "Mặc định" đưa về bộ tab gọn ban đầu, "Thêm tab" tạo tab riêng.
 *
 * Như 1Office, thêm tab là lưu và ghim luôn: "Thêm vào danh sách" lưu ngay (cùng mọi chỉnh sửa đang có trong cửa sổ), tab
 * mới hiện trên thanh tab, được chọn, cửa sổ đóng. "Lưu tab" (sửa tab tự tạo) cũng lưu ngay, cửa sổ vẫn mở. Bật / tắt, đổi
 * thứ tự, xoá, "Mặc định" là bản nháp tới khi bấm "Cập nhật"; đóng khi còn sửa dở (kể cả form thêm tab đang gõ) thì hỏi lại.
 */
export function ProjectTabsDialog({
  open,
  tabs,
  counts,
  statusLabels,
  conditionOptions = {},
  onSave,
  onAdd,
  onCommit,
  onClose,
}: ProjectTabsDialogProps) {
  const [draft, setDraft] = useState<readonly ResolvedProjectTab[]>(tabs);
  const [form, setForm] = useState<CustomForm>();
  /** Form lúc vừa mở, để so xem đã gõ gì chưa. */
  const [formStart, setFormStart] = useState<CustomForm>();
  const [formError, setFormError] = useState<string>();
  /** Tab tự tạo vừa "Lưu tab": tô nổi và cuộn tới để thấy đã lưu. */
  const [savedId, setSavedId] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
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
    setFormStart(undefined);
    setFormError(undefined);
    setSavedId(undefined);
    setDragId(undefined);
    setOverId(undefined);
    setAskDiscard(false);
  }, [open]);

  const formDirty = Boolean(form && formStart && !sameForm(form, formStart));
  const dirty = useMemo(() => !sameTabs(draft, tabs), [draft, tabs]) || formDirty;

  // Dòng vừa lưu nằm trong khung nhìn của danh sách dài.
  useEffect(() => {
    if (!savedId) return;
    const row = Array.from(list.current?.children ?? []).find(
      (element) => (element as HTMLElement).dataset['tabRow'] === savedId,
    );
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [savedId]);

  const openForm = (next: CustomForm) => {
    setForm(next);
    setFormStart(next);
    setFormError(undefined);
  };
  const closeForm = () => {
    setForm(undefined);
    setFormStart(undefined);
    setFormError(undefined);
  };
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

  /**
   * Thêm (ghim luôn) hoặc sửa tab tự tạo, lưu ngay. Chưa gõ tên thì lấy tên gợi ý theo vai trò và trạng thái. Lưu cả bản nháp
   * đang có để những gì đã chỉnh trong cửa sổ không bị bỏ lại.
   */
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
    if (form.editingId) {
      const next = updateCustomTab(draft, form.editingId, input);
      setDraft(next);
      closeForm();
      setSavedId(form.editingId);
      onCommit(next);
      return;
    }
    const id = newCustomTabId(draft);
    const next = addCustomTab(draft, input, id);
    setDraft(next);
    closeForm();
    onAdd(next, id);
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
            onClick={() => openForm(EMPTY_FORM)}
          >
            <Plus size={14} aria-hidden /> Thêm tab
          </button>
          <button
            type="button"
            className={styles.buttonGhost}
            onClick={() => {
              setDraft(resolveProjectTabs(undefined));
              closeForm();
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
              <button type="button" className={styles.buttonGhost} onClick={closeForm}>
                Bỏ
              </button>
            </div>
          </div>
        ) : null}

        <ul ref={list} className={tabStyles.list} aria-label="Danh sách tab">
          {draft.map((tab, index) => {
            const label = projectTabLabel(tab, statusLabels);
            const count = counts.get(tab.id);
            const meta = detail(tab);
            const classes = [
              tabStyles.row,
              tab.enabled ? '' : tabStyles.rowOff,
              dragId === tab.id ? tabStyles.rowDragging : '',
              overId === tab.id && dragId !== tab.id ? tabStyles.rowOver : '',
              savedId === tab.id ? tabStyles.rowSaved : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <li
                key={tab.id}
                className={classes}
                data-tab-row={tab.id}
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
                        onClick={() =>
                          openForm({
                            editingId: tab.id,
                            name: tab.label ?? '',
                            role: tab.role,
                            status: tab.status,
                            groups: (tab.groups ?? []).map((group) => [...group]),
                          })
                        }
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
                          if (form?.editingId === tab.id) closeForm();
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

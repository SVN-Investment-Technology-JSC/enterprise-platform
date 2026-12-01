'use client';

import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import type {
  ProcedureApprovalException,
  ProcedureApprovalExceptionCatalog,
  ProcedureApprovalExceptionRole,
} from '@enterprise-platform/contracts-procedure-engine';
import { MinimalPopupForm, Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { useMemo, useState } from 'react';
import {
  EXCEPTION_ROLE_OPTIONS,
  buildSubjectOptions,
  moveException,
  newExceptionId,
  parseSubjectKey,
  reindexExceptions,
  subjectKey,
  validateNewException,
  type ExceptionSubjectOption,
} from './approval-exception-model';
import styles from './group-catalog-editor.module.scss';

/**
 * Danh mục ngoại lệ duyệt: mỗi ngoại lệ là một vai (R/A/C) của một chức danh hoặc người cụ thể sẽ được bỏ qua ở
 * những bước admin tick. Id ổn định nên đổi tên không làm đứt tham chiếu của quy trình đang dùng.
 */
export function ApprovalExceptionEditor({
  value,
  usedIds,
  organization,
  disabled,
  onChange,
}: {
  value: ProcedureApprovalExceptionCatalog;
  usedIds: ReadonlySet<string>;
  organization?: TenantOrganizationSnapshot;
  disabled?: boolean;
  onChange: (next: ProcedureApprovalExceptionCatalog) => void;
}) {
  const subjectOptions = useMemo(() => buildSubjectOptions(organization), [organization]);
  const [isCreateOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newRole, setNewRole] = useState<ProcedureApprovalExceptionRole | ''>('');
  const [newSubject, setNewSubject] = useState('');
  const [createError, setCreateError] = useState<string>();

  const setItems = (items: readonly ProcedureApprovalException[]) => onChange({ items: reindexExceptions(items) });
  const patch = (index: number, change: Partial<ProcedureApprovalException>) => {
    const next = [...value.items];
    const current = next[index];
    if (current) next[index] = { ...current, ...change };
    setItems(next);
  };

  const closeCreate = () => {
    setCreateOpen(false);
    setCreateError(undefined);
  };

  const createException = () => {
    const input = { name: newName, description: newDescription, role: newRole, subjectKey: newSubject };
    const error = validateNewException(input, value.items);
    if (error) {
      setCreateError(error);
      return;
    }
    const subject = parseSubjectKey(newSubject, subjectOptions);
    if (!subject || !newRole) {
      setCreateError('Chọn chức danh hoặc người dùng.');
      return;
    }
    const description = newDescription.trim();
    setItems([
      ...value.items,
      {
        id: newExceptionId(),
        name: newName.trim(),
        ...(description ? { description } : {}),
        role: newRole,
        subject,
        isActive: true,
        sortOrder: 0,
      },
    ]);
    setNewName('');
    setNewDescription('');
    setNewRole('');
    setNewSubject('');
    closeCreate();
  };

  /** Ô chọn người cho một dòng; giữ lại giá trị đã lưu dù người đó không còn trong sơ đồ tổ chức. */
  const optionsFor = (item: ProcedureApprovalException): readonly ExceptionSubjectOption[] => {
    const key = subjectKey(item.subject);
    return subjectOptions.some((option) => option.value === key)
      ? subjectOptions
      : [{ value: key, label: item.subject.subjectLabel, description: 'Không còn trong sơ đồ tổ chức' }, ...subjectOptions];
  };

  return (
    <section className={styles.catalog} aria-label="Danh mục duyệt ngoại lệ">
      <div className={styles.toolbar}>
        <p className={styles.hint}>
          Bước bật “Sử dụng duyệt ngoại lệ” sẽ bỏ qua pha của người hoặc chức danh khớp đúng vai và đúng người trong ngoại lệ được
          chọn. Pha khác của bước vẫn chạy; hết pha thì bước coi như đã duyệt.
        </p>
        <button type="button" className={styles.addButton} disabled={disabled} onClick={() => setCreateOpen(true)}>
          + Thêm ngoại lệ
        </button>
      </div>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Ngoại lệ</th>
              <th>Vai</th>
              <th>Chức danh hoặc người dùng</th>
              <th>Trạng thái</th>
              <th aria-label="Thao tác" />
            </tr>
          </thead>
          <tbody>
            {value.items.map((item, index) => {
              const inUse = usedIds.has(item.id);
              return (
                <tr key={item.id}>
                  <td>
                    <input
                      className={styles.labelInput}
                      value={item.name}
                      disabled={disabled}
                      aria-label={`Tên ngoại lệ ${item.name}`}
                      onChange={(event) => patch(index, { name: event.target.value })}
                    />
                  </td>
                  <td style={{ minWidth: 150 }}>
                    <SearchableSelect
                      options={EXCEPTION_ROLE_OPTIONS}
                      value={item.role}
                      disabled={disabled}
                      clearable={false}
                      searchInDropdown
                      hideDropdownSearch
                      onChange={(next) => patch(index, { role: next as ProcedureApprovalExceptionRole })}
                    />
                  </td>
                  <td style={{ minWidth: 240 }}>
                    <SearchableSelect
                      options={optionsFor(item)}
                      value={subjectKey(item.subject)}
                      disabled={disabled}
                      clearable={false}
                      placeholder="Chọn chức danh hoặc người dùng…"
                      onChange={(next) => {
                        const subject = parseSubjectKey(next, optionsFor(item));
                        if (subject) patch(index, { subject });
                      }}
                    />
                  </td>
                  <td>
                    <label className={styles.statusControl}>
                      <input
                        type="checkbox"
                        checked={item.isActive}
                        // Đang được quy trình dùng thì không tắt được (server cũng chặn).
                        disabled={disabled || (inUse && item.isActive)}
                        onChange={(event) => patch(index, { isActive: event.target.checked })}
                      />
                      <span>{item.isActive ? 'Đang dùng' : 'Đã tắt'}</span>
                    </label>
                  </td>
                  <td className={styles.actions}>
                    <button
                      type="button"
                      className={styles.removeButton}
                      disabled={disabled || index === 0}
                      aria-label={`Đưa ngoại lệ ${item.name} lên trên`}
                      onClick={() => setItems(moveException(value.items, index, -1))}
                    >
                      Lên
                    </button>{' '}
                    <button
                      type="button"
                      className={styles.removeButton}
                      disabled={disabled || index === value.items.length - 1}
                      aria-label={`Đưa ngoại lệ ${item.name} xuống dưới`}
                      onClick={() => setItems(moveException(value.items, index, 1))}
                    >
                      Xuống
                    </button>{' '}
                    {inUse ? (
                      <span className={styles.usedBadge}>Đang được dùng</span>
                    ) : (
                      <Popconfirm
                        title={`Xóa ngoại lệ “${item.name}”?`}
                        description="Ngoại lệ này sẽ bị loại khỏi danh mục sau khi lưu cấu hình."
                        okText="Xóa"
                        cancelText="Hủy"
                        okType="danger"
                        placement="top-end"
                        onConfirm={() => setItems(value.items.filter((_, position) => position !== index))}
                      >
                        <button type="button" className={styles.removeButton} disabled={disabled}>
                          Xóa
                        </button>
                      </Popconfirm>
                    )}
                  </td>
                </tr>
              );
            })}
            {value.items.length === 0 ? (
              <tr>
                <td className={styles.empty} colSpan={5}>
                  Chưa có ngoại lệ nào.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      <MinimalPopupForm isOpen={isCreateOpen} title="Thêm ngoại lệ duyệt" onClose={closeCreate}>
        <form
          className={styles.createForm}
          onSubmit={(event) => {
            event.preventDefault();
            createException();
          }}
        >
          <label htmlFor="procedure-exception-name">
            Tên ngoại lệ <span>*</span>
          </label>
          <input
            id="procedure-exception-name"
            value={newName}
            autoFocus
            placeholder="Ví dụ: Ngoại lệ 1"
            onChange={(event) => {
              setNewName(event.target.value);
              setCreateError(undefined);
            }}
          />
          <label htmlFor="procedure-exception-description">Mô tả</label>
          <input
            id="procedure-exception-description"
            value={newDescription}
            placeholder="Không bắt buộc"
            onChange={(event) => setNewDescription(event.target.value)}
          />
          <label>
            Vai <span>*</span>
          </label>
          <SearchableSelect
            options={EXCEPTION_ROLE_OPTIONS}
            value={newRole}
            placeholder="Chọn vai…"
            searchInDropdown
            hideDropdownSearch
            onChange={(next) => {
              setNewRole(next as ProcedureApprovalExceptionRole);
              setCreateError(undefined);
            }}
          />
          <label>
            Chức danh hoặc người dùng <span>*</span>
          </label>
          <SearchableSelect
            options={subjectOptions}
            value={newSubject}
            placeholder="Chọn chức danh hoặc người dùng…"
            onChange={(next) => {
              setNewSubject(next);
              setCreateError(undefined);
            }}
          />
          {createError ? <p className={styles.error}>{createError}</p> : null}
          <div className={styles.formActions}>
            <button type="button" className={styles.cancelButton} onClick={closeCreate}>
              Hủy
            </button>
            <button type="submit" className={styles.submitButton}>
              Thêm ngoại lệ
            </button>
          </div>
        </form>
      </MinimalPopupForm>
    </section>
  );
}

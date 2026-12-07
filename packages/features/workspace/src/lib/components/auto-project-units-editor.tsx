'use client';

import { AUTO_PROJECT_UNITS_MAX, type AutoProjectUnit } from '@enterprise-platform/contracts-workspace';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Plus, X } from 'lucide-react';
import { useMemo } from 'react';
import { orgUnitOptions } from '../org-units';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';
import { roleOptions, useProjectRoles } from './use-project-roles';

export interface AutoProjectUnitsEditorProps {
  readonly units: readonly AutoProjectUnit[];
  readonly onChange: (next: AutoProjectUnit[]) => void;
  readonly disabled?: boolean;
}

/**
 * Danh sách phòng ban tự thêm vào dự án mới: mỗi dòng chọn phòng ban (từ cây tổ chức), vai trò trong dự án (của tenant,
 * không có chủ nhiệm) và công tắc "Gồm cả đơn vị con". Chỉ sửa bản nháp; trang cha lưu.
 */
export function AutoProjectUnitsEditor({ units, onChange, disabled = false }: AutoProjectUnitsEditorProps) {
  const directory = useDirectory();
  const roles = useProjectRoles();
  const allUnits = useMemo(() => orgUnitOptions(directory.orgNodes), [directory.orgNodes]);
  const roleChoices = useMemo(() => roleOptions(roles, false), [roles]);
  /** Vai mặc định cho dòng mới: thành viên nếu có, không thì vai đầu tiên không phải chủ nhiệm. */
  const defaultRole = (roleChoices.find((role) => role.value === 'member') ?? roleChoices[0])?.value ?? 'member';
  const taken = new Set(units.map((unit) => unit.unitId).filter(Boolean));
  const atLimit = units.length >= AUTO_PROJECT_UNITS_MAX;

  const patch = (index: number, changes: Partial<AutoProjectUnit>) =>
    onChange(units.map((unit, at) => (at === index ? { ...unit, ...changes } : unit)));

  return (
    <div className={styles.autoUnitList}>
      {units.length === 0 ? (
        <p className={styles.fieldHint}>Chưa chọn phòng ban nào: dự án mới chỉ có người tạo.</p>
      ) : (
        <ul className={styles.autoUnitRows}>
          {units.map((unit, index) => {
            const options = [
              ...allUnits.filter((option) => option.value === unit.unitId || !taken.has(option.value)),
              // Phòng ban đã lưu mà cây tổ chức chưa tải xong hoặc đã bị xoá vẫn hiện, không mất lựa chọn.
              ...(unit.unitId && !allUnits.some((option) => option.value === unit.unitId)
                ? [{ value: unit.unitId, label: directory.loaded ? 'Đơn vị không còn trên cây tổ chức' : 'Đang tải…' }]
                : []),
            ];
            const roleKnown = roleChoices.some((role) => role.value === unit.projectRoleId);
            return (
              <li key={index} className={styles.autoUnitRow}>
                <div className={styles.autoUnitCell}>
                  <SearchableSelect
                    options={options}
                    value={unit.unitId}
                    placeholder="Chọn phòng ban (gõ tên để lọc)…"
                    emptyText={directory.degraded ? 'Không đọc được cây tổ chức lúc này.' : 'Không có đơn vị nào khớp.'}
                    disabled={disabled}
                    onChange={(unitId) => patch(index, { unitId })}
                  />
                </div>
                <div className={styles.autoUnitRole}>
                  <SearchableSelect
                    options={[
                      ...roleChoices,
                      ...(roleKnown || !unit.projectRoleId
                        ? []
                        : [{ value: unit.projectRoleId, label: roles.labelOf(unit.projectRoleId) }]),
                    ]}
                    value={unit.projectRoleId}
                    placeholder="Vai trò trong dự án"
                    searchInDropdown
                    hideDropdownSearch
                    disabled={disabled}
                    onChange={(projectRoleId) => patch(index, { projectRoleId })}
                  />
                </div>
                <label className={styles.autoUnitChildren}>
                  <input
                    type="checkbox"
                    checked={unit.includeChildren}
                    disabled={disabled}
                    onChange={(event) => patch(index, { includeChildren: event.target.checked })}
                  />
                  <span>Gồm cả đơn vị con</span>
                </label>
                {disabled ? null : (
                  <Tooltip content="Bỏ phòng ban này">
                    <button
                      type="button"
                      className={styles.autoUnitRemove}
                      aria-label={`Bỏ phòng ban tự thêm ${index + 1}`}
                      onClick={() => onChange(units.filter((_, at) => at !== index))}
                    >
                      <X size={15} />
                    </button>
                  </Tooltip>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {disabled ? null : (
        <div className={styles.taskTitleActions}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={atLimit}
            onClick={() => onChange([...units, { unitId: '', projectRoleId: defaultRole, includeChildren: false }])}
          >
            <Plus size={14} /> Thêm phòng ban
            {atLimit ? ` (tối đa ${AUTO_PROJECT_UNITS_MAX})` : ''}
          </Button>
        </div>
      )}
    </div>
  );
}

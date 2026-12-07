'use client';

import {
  AUTO_PROJECT_MEMBERS_MAX,
  AUTO_PROJECT_UNITS_MAX,
  type AutoProjectPreviewUnit,
  type AutoProjectUnit,
  type AutoProjectUnitsPreview,
} from '@enterprise-platform/contracts-workspace';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { orgUnitOptions } from '../org-units';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import { Button } from '../ui/button';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';
import { roleOptions, useProjectRoles } from './use-project-roles';

/** Chờ người dùng ngừng thao tác rồi mới hỏi server, để gõ/bật tắt liên tục không dồn yêu cầu. */
const PREVIEW_DEBOUNCE_MS = 300;
/** Phòng ban có không quá ngần này người thì mở sẵn danh sách. */
const OPEN_BY_DEFAULT_MAX = 20;

/** Xem trước theo cấu hình ĐANG SOẠN: đổi phòng ban/công tắc là tính lại, không cần lưu. Lỗi (kể cả 403) thì không hiện gì. */
function useAutoPreview(units: readonly AutoProjectUnit[], enabled: boolean) {
  const key = useMemo(() => {
    const seen = new Set<string>();
    return JSON.stringify(
      units.filter((unit) => {
        if (!unit.unitId || !unit.projectRoleId || seen.has(unit.unitId)) return false;
        seen.add(unit.unitId);
        return true;
      }),
    );
  }, [units]);
  // Giữ cùng một mảng khi nội dung không đổi, để hiệu ứng không chạy lại mỗi lần cha vẽ lại.
  const valid = useMemo<AutoProjectUnit[]>(() => JSON.parse(key) as AutoProjectUnit[], [key]);
  const [state, setState] = useState<{ key: string; preview?: AutoProjectUnitsPreview; failed?: boolean }>();

  useEffect(() => {
    if (!enabled || valid.length === 0) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      api
        .previewAutoProjectUnits(valid)
        .then((preview) => alive && setState({ key, preview }))
        .catch(() => alive && setState({ key, failed: true }));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, valid, enabled]);

  if (!enabled || valid.length === 0) return { preview: undefined, loading: false };
  const fresh = state?.key === key;
  return { preview: state?.preview, loading: !fresh };
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[parts.length - 1]?.[0] ?? '') + (parts.length > 1 ? (parts[0]?.[0] ?? '') : '')).toUpperCase();
}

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

  const { preview, loading } = useAutoPreview(units, !disabled);
  const [openOverride, setOpenOverride] = useState<Record<string, boolean>>({});
  const previewByUnit = new Map((preview?.units ?? []).map((item) => [item.unitId, item]));
  const unitNameById = new Map((preview?.units ?? []).map((item) => [item.unitId, item.name]));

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
                {unit.unitId && !disabled ? (
                  <UnitPeople
                    item={previewByUnit.get(unit.unitId)}
                    loading={loading}
                    open={openOverride[unit.unitId] ?? (previewByUnit.get(unit.unitId)?.count ?? 0) <= OPEN_BY_DEFAULT_MAX}
                    onToggle={(next) => setOpenOverride((current) => ({ ...current, [unit.unitId]: next }))}
                    roleLabel={roles.labelOf}
                    unitNameById={unitNameById}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {!disabled && units.some((unit) => unit.unitId) ? <PreviewTotal preview={preview} loading={loading} /> : null}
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

interface UnitPeopleProps {
  readonly item: AutoProjectPreviewUnit | undefined;
  readonly loading: boolean;
  readonly open: boolean;
  readonly onToggle: (open: boolean) => void;
  readonly roleLabel: (key: string | undefined) => string;
  readonly unitNameById: ReadonlyMap<string, string>;
}

/** Người sẽ được tự thêm của MỘT phòng ban: số người, nút thu gọn/mở rộng, và từng người kèm vai thật sự được áp. */
function UnitPeople({ item, loading, open, onToggle, roleLabel, unitNameById }: UnitPeopleProps) {
  if (!item) {
    return <div className={styles.autoUnitPeople}>{loading ? <span className={styles.fieldHint}>Đang tính danh sách…</span> : null}</div>;
  }
  const listed = item.members.length;
  return (
    <div className={styles.autoUnitPeople} data-loading={loading ? 'true' : undefined}>
      <button
        type="button"
        className={styles.autoUnitToggle}
        aria-expanded={open}
        disabled={item.count === 0}
        onClick={() => onToggle(!open)}
      >
        {open && item.count > 0 ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>{item.usable ? `${item.count} người sẽ được tự thêm` : 'Bị bỏ qua khi tạo dự án'}</span>
      </button>
      {item.count === 0 && item.usable ? (
        <span className={styles.autoUnitWarn}>Phòng ban này không có ai (đang hoạt động và có tài khoản).</span>
      ) : null}
      {open && listed > 0 ? (
        <ul className={styles.autoUnitMembers}>
          {item.members.map((member) => {
            const fromOther = member.effectiveFromUnitId !== item.unitId;
            return (
              <li key={member.userId} className={styles.autoUnitMember} data-cut={member.cut ? 'true' : undefined}>
                <span className={styles.autoUnitInitials} aria-hidden="true">
                  {initials(member.name)}
                </span>
                <span className={styles.autoUnitMemberText}>
                  <strong>{member.name}</strong>
                  <span>{[member.positionTitle, member.orgUnitName].filter(Boolean).join(' · ') || '—'}</span>
                  {member.alsoIn.length > 0 ? (
                    <span className={styles.autoUnitAlso}>
                      cũng thuộc {member.alsoIn.map((other) => other.name).join(', ')}
                    </span>
                  ) : null}
                </span>
                <span className={styles.autoUnitMemberRole}>
                  {member.cut ? (
                    <em className={styles.autoUnitWarn}>Bị cắt: vượt {AUTO_PROJECT_MEMBERS_MAX} người</em>
                  ) : (
                    <>
                      <b>Vai: {roleLabel(member.effectiveRoleId)}</b>
                      {fromOther ? (
                        <span>(lấy từ {unitNameById.get(member.effectiveFromUnitId) ?? 'phòng ban khác'})</span>
                      ) : null}
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open && item.listTruncated ? (
        <span className={styles.fieldHint}>
          Hiện {listed} trong {item.count} người đầu tiên theo tên; tất cả vẫn được tự thêm.
        </span>
      ) : null}
    </div>
  );
}

/** Dòng tổng cuối và các cảnh báo (trần, rỗng, danh bạ lỗi). */
function PreviewTotal({ preview, loading }: { readonly preview: AutoProjectUnitsPreview | undefined; readonly loading: boolean }) {
  if (!preview) return loading ? <span className={styles.fieldHint}>Đang tính danh sách…</span> : null;
  const cutNames = preview.cutMembers.map((member) => member.name).join(', ');
  return (
    <div className={styles.autoUnitTotal} data-loading={loading ? 'true' : undefined}>
      {preview.degraded ? null : <strong>Tổng: {preview.addedTotal} người duy nhất sẽ được tự thêm</strong>}
      {preview.warnings.map((warning) => (
        <span key={warning} className={styles.autoUnitWarn}>
          {warning}
        </span>
      ))}
      {preview.truncated && cutNames ? (
        <span className={styles.autoUnitWarn}>
          Không được thêm: {cutNames}
          {preview.truncatedCount > preview.cutMembers.length ? `, và ${preview.truncatedCount - preview.cutMembers.length} người nữa` : ''}.
        </span>
      ) : null}
      <span className={styles.fieldHint}>
        Chỉ người đang làm việc và có tài khoản được thêm; người đã nghỉ hoặc chưa có tài khoản không có trong danh sách.
        Người tạo dự án luôn là chủ nhiệm và không bị đổi vai. Người thuộc nhiều phòng ban lấy vai có nhiều quyền hơn; bằng
        nhau thì phòng ban đứng trước.
      </span>
    </div>
  );
}

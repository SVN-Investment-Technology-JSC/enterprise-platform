'use client';

import {
  AUTO_PROJECT_MEMBERS_MAX,
  AUTO_PROJECT_UNITS_MAX,
  AUTO_PROJECT_USERS_MAX,
  type AutoProjectPreviewUnit,
  type AutoProjectPreviewUser,
  type AutoProjectUnit,
  type AutoProjectUnitsPreview,
  type AutoProjectUser,
} from '@enterprise-platform/contracts-workspace';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { ChevronDown, ChevronRight, Plus, Undo2, UserMinus, X } from 'lucide-react';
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

/**
 * Xem trước theo cấu hình ĐANG SOẠN: đổi phòng ban/nhân viên/công tắc/người loại trừ là tính lại, không cần lưu. Lỗi (kể
 * cả 403) thì không hiện gì.
 */
function useAutoPreview(units: readonly AutoProjectUnit[], users: readonly AutoProjectUser[], enabled: boolean) {
  const key = useMemo(() => {
    const seen = new Set<string>();
    const seenUsers = new Set<string>();
    return JSON.stringify({
      units: units.filter((unit) => {
        if (!unit.unitId || !unit.projectRoleId || seen.has(unit.unitId)) return false;
        seen.add(unit.unitId);
        return true;
      }),
      users: users.filter((user) => {
        if (!user.userId || !user.projectRoleId || seenUsers.has(user.userId)) return false;
        seenUsers.add(user.userId);
        return true;
      }),
    });
  }, [units, users]);
  // Giữ cùng một mảng khi nội dung không đổi, để hiệu ứng không chạy lại mỗi lần cha vẽ lại.
  const valid = useMemo(() => JSON.parse(key) as { units: AutoProjectUnit[]; users: AutoProjectUser[] }, [key]);
  const nothing = valid.units.length === 0 && valid.users.length === 0;
  const [state, setState] = useState<{ key: string; preview?: AutoProjectUnitsPreview; failed?: boolean }>();

  useEffect(() => {
    if (!enabled || nothing) return undefined;
    let alive = true;
    const timer = setTimeout(() => {
      api
        .previewAutoProjectUnits(valid.units, valid.users)
        .then((preview) => alive && setState({ key, preview }))
        .catch(() => alive && setState({ key, failed: true }));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key, valid, enabled, nothing]);

  if (!enabled || nothing) return { preview: undefined, loading: false };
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
  /** Nhân viên cụ thể tự thêm (ngoài phòng ban). Có `onUsersChange` thì hiện khối "Nhân viên cụ thể". */
  readonly users?: readonly AutoProjectUser[];
  readonly onUsersChange?: (next: AutoProjectUser[]) => void;
  readonly disabled?: boolean;
}

/** Bỏ khoá `excludedUserIds` khi rỗng, để cấu hình không đổi hình dạng chỉ vì bấm loại rồi hoàn tác. */
function withExcluded(unit: AutoProjectUnit, excludedUserIds: readonly string[]): AutoProjectUnit {
  const base: AutoProjectUnit = {
    unitId: unit.unitId,
    projectRoleId: unit.projectRoleId,
    includeChildren: unit.includeChildren,
  };
  return excludedUserIds.length > 0 ? { ...base, excludedUserIds: [...excludedUserIds] } : base;
}

/**
 * Cấu hình tự thêm vào dự án mới. Mỗi dòng phòng ban: chọn phòng ban (từ cây tổ chức), vai trò trong dự án (của tenant,
 * không có chủ nhiệm), công tắc "Gồm cả đơn vị con", và danh sách người sẽ được thêm, trong đó bấm "Không thêm người
 * này" để loại người thừa (hoàn tác được). Bên dưới là khối "Nhân viên cụ thể": thêm đúng người cần, mỗi người một vai,
 * vai cá nhân thắng vai phòng ban. Chỉ sửa bản nháp; trang cha lưu.
 */
export function AutoProjectUnitsEditor({
  units,
  onChange,
  users = [],
  onUsersChange,
  disabled = false,
}: AutoProjectUnitsEditorProps) {
  const directory = useDirectory();
  const roles = useProjectRoles();
  const allUnits = useMemo(() => orgUnitOptions(directory.orgNodes), [directory.orgNodes]);
  const roleChoices = useMemo(() => roleOptions(roles, false), [roles]);
  /** Vai mặc định cho dòng mới: thành viên nếu có, không thì vai đầu tiên không phải chủ nhiệm. */
  const defaultRole = (roleChoices.find((role) => role.value === 'member') ?? roleChoices[0])?.value ?? 'member';
  const taken = new Set(units.map((unit) => unit.unitId).filter(Boolean));
  const atLimit = units.length >= AUTO_PROJECT_UNITS_MAX;

  /** `next` là cả dòng mới (không gộp) khi thay đổi gồm việc bỏ khoá `excludedUserIds`. */
  const patch = (index: number, changes: Partial<AutoProjectUnit>) =>
    onChange(units.map((unit, at) => (at === index ? { ...unit, ...changes } : unit)));
  const replace = (index: number, next: AutoProjectUnit) => onChange(units.map((unit, at) => (at === index ? next : unit)));

  const { preview, loading } = useAutoPreview(units, users, !disabled);
  const [openOverride, setOpenOverride] = useState<Record<string, boolean>>({});
  const previewByUnit = new Map((preview?.units ?? []).map((item) => [item.unitId, item]));
  const unitNameById = new Map((preview?.units ?? []).map((item) => [item.unitId, item.name]));
  const toggleExcluded = (index: number, userId: string, exclude: boolean) => {
    const current = units[index].excludedUserIds ?? [];
    const next = exclude ? [...current.filter((id) => id !== userId), userId] : current.filter((id) => id !== userId);
    replace(index, withExcluded(units[index], next));
  };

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
                    open={openOverride[unit.unitId] ?? (previewByUnit.get(unit.unitId)?.members.length ?? 0) <= OPEN_BY_DEFAULT_MAX}
                    onToggle={(next) => setOpenOverride((current) => ({ ...current, [unit.unitId]: next }))}
                    roleLabel={roles.labelOf}
                    unitNameById={unitNameById}
                    excludedIds={unit.excludedUserIds ?? []}
                    onExclude={(userId, exclude) => toggleExcluded(index, userId, exclude)}
                  />
                ) : null}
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
      {onUsersChange ? (
        <AutoProjectUsersSection
          users={users}
          onChange={onUsersChange}
          disabled={disabled}
          directory={directory}
          roles={roles}
          roleChoices={roleChoices}
          defaultRole={defaultRole}
          previewUsers={new Map((preview?.users ?? []).map((item) => [item.userId, item]))}
        />
      ) : null}
      {!disabled && (units.some((unit) => unit.unitId) || users.length > 0) ? (
        <PreviewTotal preview={preview} loading={loading} />
      ) : null}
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
  /** Người đã loại theo bản nháp hiện tại (đi trước kết quả xem trước, vốn đến chậm một nhịp). */
  readonly excludedIds: readonly string[];
  readonly onExclude: (userId: string, exclude: boolean) => void;
}

/**
 * Người sẽ được tự thêm của MỘT phòng ban: số người, nút thu gọn/mở rộng, và từng người kèm vai thật sự được áp. Mỗi
 * người có nút "Không thêm người này" (loại khỏi dòng); người đã loại hiện mờ, gạch tên, có nút "Hoàn tác". Danh sách dài
 * thì cuộn riêng trong khung, không kéo dài trang.
 */
function UnitPeople({ item, loading, open, onToggle, roleLabel, unitNameById, excludedIds, onExclude }: UnitPeopleProps) {
  if (!item) {
    return <div className={styles.autoUnitPeople}>{loading ? <span className={styles.fieldHint}>Đang tính danh sách…</span> : null}</div>;
  }
  const draftExcluded = new Set(excludedIds);
  const isExcluded = (member: AutoProjectPreviewUnit['members'][number]) => draftExcluded.has(member.userId);
  const listed = item.members.length;
  // Số tính lại theo bản nháp: bớt người vừa loại, cộng lại người vừa hoàn tác, không chờ máy chủ.
  const shift = item.members.reduce((sum, member) => sum + (isExcluded(member) ? 0 : 1) - (member.excluded ? 0 : 1), 0);
  const count = Math.max(0, item.count + shift);
  const excludedCount = item.members.filter(isExcluded).length;
  return (
    <div className={styles.autoUnitPeople} data-loading={loading ? 'true' : undefined}>
      <button
        type="button"
        className={styles.autoUnitToggle}
        aria-expanded={open}
        disabled={listed === 0}
        onClick={() => onToggle(!open)}
      >
        {open && listed > 0 ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <span>
          {item.usable ? `${count} người sẽ được tự thêm` : 'Bị bỏ qua khi tạo dự án'}
          {item.usable && excludedCount > 0 ? ` · ${excludedCount} đã loại` : ''}
        </span>
      </button>
      {item.count === 0 && excludedCount === 0 && item.usable ? (
        <span className={styles.autoUnitWarn}>Phòng ban này không có ai (đang hoạt động và có tài khoản).</span>
      ) : null}
      {open && listed > 0 ? (
        <ul className={styles.autoUnitMembers}>
          {item.members.map((member) => {
            const excluded = isExcluded(member);
            const fromOther = !member.effectiveFromPersonal && member.effectiveFromUnitId !== undefined && member.effectiveFromUnitId !== item.unitId;
            return (
              <li
                key={member.userId}
                className={styles.autoUnitMember}
                data-cut={member.cut && !excluded ? 'true' : undefined}
                data-excluded={excluded ? 'true' : undefined}
              >
                <span className={styles.autoUnitInitials} aria-hidden="true">
                  {initials(member.name)}
                </span>
                <span className={styles.autoUnitMemberText}>
                  <strong>{member.name}</strong>
                  <span>{[member.positionTitle, member.orgUnitName].filter(Boolean).join(' · ') || '—'}</span>
                  {member.alsoIn.length > 0 && !excluded ? (
                    <span className={styles.autoUnitAlso}>
                      cũng thuộc {member.alsoIn.map((other) => other.name).join(', ')}
                    </span>
                  ) : null}
                </span>
                <span className={styles.autoUnitMemberRole}>
                  {excluded ? (
                    <em>Không thêm từ phòng ban này</em>
                  ) : member.cut ? (
                    <em className={styles.autoUnitWarn}>Bị cắt: vượt {AUTO_PROJECT_MEMBERS_MAX} người</em>
                  ) : (
                    <>
                      <b>Vai: {roleLabel(member.effectiveRoleId)}</b>
                      {member.effectiveFromPersonal ? <span>(vai cá nhân)</span> : null}
                      {fromOther ? (
                        <span>(lấy từ {unitNameById.get(member.effectiveFromUnitId as string) ?? 'phòng ban khác'})</span>
                      ) : null}
                    </>
                  )}
                </span>
                <Tooltip content={excluded ? 'Hoàn tác: thêm lại người này' : 'Không thêm người này'}>
                  <button
                    type="button"
                    className={excluded ? styles.autoUnitUndo : styles.autoUnitRemove}
                    aria-label={excluded ? `Hoàn tác ${member.name}` : `Không thêm ${member.name}`}
                    onClick={() => onExclude(member.userId, !excluded)}
                  >
                    {excluded ? <Undo2 size={14} /> : <UserMinus size={14} />}
                    {excluded ? <span>Hoàn tác</span> : null}
                  </button>
                </Tooltip>
              </li>
            );
          })}
        </ul>
      ) : null}
      {open && item.listTruncated ? (
        <span className={styles.fieldHint}>
          Hiện {listed} trong {item.count + (item.excludedCount ?? 0)} người đầu tiên theo tên; tất cả vẫn được tự thêm.
        </span>
      ) : null}
    </div>
  );
}

interface UsersSectionProps {
  readonly users: readonly AutoProjectUser[];
  readonly onChange: (next: AutoProjectUser[]) => void;
  readonly disabled: boolean;
  readonly directory: ReturnType<typeof useDirectory>;
  readonly roles: ReturnType<typeof useProjectRoles>;
  readonly roleChoices: readonly { value: string; label: string }[];
  readonly defaultRole: string;
  readonly previewUsers: ReadonlyMap<string, AutoProjectPreviewUser>;
}

/**
 * Khối "Nhân viên cụ thể": thêm từng người (ô chọn có tìm kiếm) kèm vai riêng. Dùng khi chỉ cần vài người mà không cần cả
 * phòng ban; người đã nằm trong một phòng ban ở trên chỉ bị đổi sang vai cá nhân, không thêm hai lần.
 */
function AutoProjectUsersSection({
  users,
  onChange,
  disabled,
  directory,
  roles,
  roleChoices,
  defaultRole,
  previewUsers,
}: UsersSectionProps) {
  const chosen = new Set(users.map((user) => user.userId));
  const atLimit = users.length >= AUTO_PROJECT_USERS_MAX;
  const personOptions = useMemo(() => {
    const taken = new Set(users.map((user) => user.userId));
    return directory.people
      .filter((person) => !taken.has(person.userId))
      .map((person) => ({
        value: person.userId,
        label: person.displayName,
        description: [person.positionName, person.unitNames.join(', ')].filter(Boolean).join(' · ') || undefined,
      }));
  }, [directory.people, users]);
  const setRole = (userId: string, projectRoleId: string) =>
    onChange(users.map((user) => (user.userId === userId ? { ...user, projectRoleId } : user)));

  return (
    <section className={styles.autoUserSection} aria-label="Nhân viên cụ thể">
      <div className={styles.autoUserHead}>
        <strong>Nhân viên cụ thể</strong>
        <span className={styles.fieldHint}>
          Thêm đúng những người cần có trong mọi dự án mới, khi không cần cả phòng ban. Vai ở đây được ưu tiên hơn vai theo phòng ban.
        </span>
      </div>
      {users.length === 0 ? (
        <p className={styles.fieldHint}>Chưa chọn nhân viên nào.</p>
      ) : (
        <ul className={styles.autoUserRows}>
          {users.map((user) => {
            const person = directory.find(user.userId);
            const info = previewUsers.get(user.userId);
            const gone = directory.loaded && !directory.degraded && !person;
            const roleKnown = roleChoices.some((role) => role.value === user.projectRoleId);
            const note = info && !info.usable ? info.reason : gone ? 'đã nghỉ việc hoặc chưa có tài khoản' : undefined;
            return (
              <li key={user.userId} className={styles.autoUserRow} data-gone={note ? 'true' : undefined}>
                <span className={styles.autoUnitInitials} aria-hidden="true">
                  {initials(directory.nameOf(user.userId))}
                </span>
                <span className={styles.autoUnitMemberText}>
                  <strong>{directory.nameOf(user.userId)}</strong>
                  <span>
                    {person ? [person.positionName, person.unitNames.join(', ')].filter(Boolean).join(' · ') || '—' : '—'}
                  </span>
                  {note ? <span className={styles.autoUnitWarn}>Sẽ bị bỏ qua: {note}.</span> : null}
                  {!note && info?.cut ? (
                    <span className={styles.autoUnitWarn}>Bị cắt: vượt {AUTO_PROJECT_MEMBERS_MAX} người.</span>
                  ) : null}
                  {!note && info && info.alsoIn.length > 0 ? (
                    <span className={styles.autoUnitAlso}>
                      cũng thuộc {info.alsoIn.map((other) => other.name).join(', ')}: lấy vai cá nhân
                    </span>
                  ) : null}
                </span>
                <div className={styles.autoUnitRole}>
                  <SearchableSelect
                    options={[
                      ...roleChoices,
                      ...(roleKnown || !user.projectRoleId
                        ? []
                        : [{ value: user.projectRoleId, label: roles.labelOf(user.projectRoleId) }]),
                    ]}
                    value={user.projectRoleId}
                    placeholder="Vai trò trong dự án"
                    searchInDropdown
                    hideDropdownSearch
                    disabled={disabled}
                    onChange={(projectRoleId) => setRole(user.userId, projectRoleId)}
                  />
                </div>
                {disabled ? null : (
                  <Tooltip content="Bỏ nhân viên này">
                    <button
                      type="button"
                      className={styles.autoUnitRemove}
                      aria-label={`Bỏ nhân viên ${directory.nameOf(user.userId)}`}
                      onClick={() => onChange(users.filter((other) => other.userId !== user.userId))}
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
        <div className={styles.autoUserAdd}>
          <SearchableSelect
            options={personOptions}
            value=""
            placeholder={atLimit ? `Đã đủ ${AUTO_PROJECT_USERS_MAX} nhân viên` : '+ Thêm nhân viên (gõ tên để tìm)…'}
            emptyText={directory.degraded ? 'Không đọc được danh bạ lúc này.' : 'Không có nhân viên nào khớp.'}
            disabled={atLimit}
            onChange={(userId) => {
              if (userId && !chosen.has(userId)) onChange([...users, { userId, projectRoleId: defaultRole }]);
            }}
          />
        </div>
      )}
    </section>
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
        nhau thì phòng ban đứng trước. Nhân viên cụ thể luôn lấy vai đã chọn cho riêng họ.
      </span>
    </div>
  );
}

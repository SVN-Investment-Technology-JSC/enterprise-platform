'use client';

import type { CrmPerson } from '@enterprise-platform/contracts-crm';
import { SearchableSelect, type SearchableSelectOption } from '@enterprise-platform/shared-ui';
import type { CSSProperties } from 'react';
import styles from './kit.module.scss';

const PALETTE = ['#2563eb', '#0891b2', '#059669', '#7c3aed', '#db2777', '#ea580c', '#4f46e5', '#0d9488', '#9333ea', '#c2410c'];

/** Hai chữ cái đầu: chữ đầu của họ (từ đầu) và của tên (từ cuối), viết hoa; bỏ đuôi trong ngoặc như "(đã nghỉ)". */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? '').replace(/\s*\([^()]*\)\s*$/, '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const first = words[0][0] ?? '';
  const last = words.length > 1 ? (words[words.length - 1][0] ?? '') : (words[0][1] ?? '');
  return (first + last).toLocaleUpperCase('vi-VN');
}

/** Màu nền cố định theo người (cùng người luôn cùng màu). */
export function avatarColor(seed: string | null | undefined): string {
  let hash = 0;
  for (const char of seed ?? '') hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return PALETTE[hash % PALETTE.length];
}

export function Avatar({ name, seed, size = 24 }: { name: string | null | undefined; seed?: string | null; size?: number }) {
  const style: CSSProperties = { width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.4)), background: avatarColor(seed ?? name) };
  return (
    <span className={styles.avatar} style={style} aria-hidden>
      {initialsOf(name)}
    </span>
  );
}

/** Ảnh đại diện chữ cái + tên; thêm dòng phụ (vai trò, thời điểm) nếu có. Không có người thì ghi "Chưa giao". */
export function PersonChip({
  name,
  userId,
  sub,
  size = 24,
  emptyText = 'Chưa giao',
}: {
  name: string | null | undefined;
  userId?: string | null;
  sub?: string;
  size?: number;
  emptyText?: string;
}) {
  if (!name) return <span className={styles.personEmpty}>{emptyText}</span>;
  return (
    <span className={styles.person}>
      <Avatar name={name} seed={userId ?? name} size={size} />
      <span className={styles.personName}>
        {name}
        {sub ? <span className={styles.personSub}>{sub}</span> : null}
      </span>
    </span>
  );
}

/** Tên người theo `userId` trong danh bạ CRM; người đã nghỉ kèm "(đã nghỉ)"; không có thì "Người dùng khác". */
export function PersonById({
  people,
  userId,
  sub,
  emptyText,
  size,
  fallbackName,
}: {
  people: readonly CrmPerson[];
  userId: string | null | undefined;
  sub?: string;
  emptyText?: string;
  size?: number;
  /** Tên dùng khi danh bạ CRM không có người này (ví dụ kế toán bên Tài chính, tên ghi kèm nhật ký). */
  fallbackName?: string | null;
}) {
  if (!userId) return fallbackName ? <PersonChip name={fallbackName} sub={sub} size={size} /> : <PersonChip name={undefined} emptyText={emptyText} />;
  const person = people.find((item) => item.userId === userId);
  const name = person?.inactive ? `${person.displayName} (đã nghỉ)` : person?.displayName;
  return <PersonChip name={name ?? fallbackName ?? 'Người dùng khác'} userId={userId} sub={sub} size={size} />;
}

/** Nhiều người chồng lên nhau (tối đa `max`, còn lại "+n"), tên đủ ở tooltip. */
export function AvatarStack({ names, max = 4, size = 24 }: { names: readonly string[]; max?: number; size?: number }) {
  const shown = names.slice(0, max);
  const rest = names.length - shown.length;
  return (
    <span className={styles.avatarStack} title={names.join(', ')}>
      {shown.map((name, index) => (
        <Avatar key={`${name}-${index}`} name={name} size={size} />
      ))}
      {rest > 0 ? (
        <span className={styles.avatar} style={{ width: size, height: size, fontSize: 10, background: '#94a3b8' }}>
          +{rest}
        </span>
      ) : null}
    </span>
  );
}

/** Tuỳ chọn người cho `SearchableSelect`: tên, kèm chữ cái đầu ở ô huy hiệu để dễ nhận ra. Bỏ người đã nghỉ. */
export function personOptions(people: readonly CrmPerson[], currentUserId?: string): SearchableSelectOption[] {
  const options = people.filter((person) => !person.inactive).map((person) => ({
    value: person.userId,
    label: person.displayName,
    description: person.userId === currentUserId ? 'Tôi' : undefined,
  }));
  if (!currentUserId) return options;
  // Đưa "Tôi" lên đầu: người dùng hay tự giao cho mình nhất.
  return [...options.filter((option) => option.value === currentUserId), ...options.filter((option) => option.value !== currentUserId)];
}

/**
 * Ô chọn một người (người phụ trách, người được giao, người duyệt): gõ tên không dấu để lọc, mỗi dòng có ảnh chữ
 * cái, "Tôi" nằm đầu danh sách.
 */
export function PersonSelect({
  people,
  value,
  onChange,
  currentUserId,
  placeholder = 'Chọn người',
  clearable = true,
  disabled,
  className,
  height,
  'aria-label': ariaLabel,
}: {
  people: readonly CrmPerson[];
  value: string;
  onChange: (userId: string) => void;
  currentUserId?: string;
  placeholder?: string;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
  height?: number;
  'aria-label'?: string;
}) {
  return (
    <SearchableSelect
      className={className}
      options={personOptions(people, currentUserId)}
      value={value}
      placeholder={placeholder}
      emptyText="Không tìm thấy người phù hợp"
      clearable={clearable}
      disabled={disabled}
      height={height}
      name={ariaLabel}
      onChange={onChange}
      renderOption={(option) => (
        <span className={styles.person}>
          <Avatar name={option.label} seed={option.value} size={22} />
          <span className={styles.personName}>
            {option.label}
            {option.description ? <span className={styles.personSub}>{option.description}</span> : null}
          </span>
        </span>
      )}
    />
  );
}

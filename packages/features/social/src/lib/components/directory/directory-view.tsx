'use client';

import type { SocialDirectory, SocialDirectoryPerson } from '@enterprise-platform/contracts-social';
import { AppIcon } from '@enterprise-platform/shared-ui';
import {
  BookUser,
  Building2,
  ChevronDown,
  ChevronsUpDown,
  ChevronUp,
  LayoutGrid,
  RefreshCw,
  Search,
  SearchX,
  Table2,
  UserX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cn } from '../../utils';
import { errorMessage } from '../../social-api';
import { loadDirectory } from '../../social-discovery-api';
import { SocialLink } from '../../social-navigation';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { UserAvatar } from '../user-avatar';
import { PersonActions, useCopyFeedback } from './directory-actions';
import {
  DIRECTORY_VIEW_KEY,
  NO_UNIT,
  allUnitOptions,
  countLabel,
  filterDirectory,
  readStoredView,
  sortDirectory,
  unitOptions,
  type DirectorySortKey,
  type DirectoryView,
  type SortDirection,
} from './directory.model';

const GRID = 'grid grid-cols-[repeat(auto-fill,minmax(17rem,1fr))] gap-3 m-0 list-none p-0';
const MISSING = <span className="text-[12.5px] text-slate-400 italic">Chưa cập nhật</span>;

const userRef = (person: SocialDirectoryPerson) => ({
  id: person.userId,
  name: person.displayName,
  ...(person.position ? { position: person.position } : {}),
  ...(person.unitName ? { unitName: person.unitName } : {}),
});

function PersonCard({
  person,
  copied,
  onCopy,
}: {
  readonly person: SocialDirectoryPerson;
  readonly copied: boolean;
  readonly onCopy: (person: SocialDirectoryPerson) => void;
}) {
  return (
    <li className="group flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-slate-300 hover:shadow-md">
      <div className="flex items-start gap-3">
        <UserAvatar user={userRef(person)} size={44} link={false} hover={false} />
        <div className="min-w-0 flex-1">
          <SocialLink
            to={{ name: 'profile', userId: person.userId }}
            className="block text-[14.5px] leading-snug font-semibold break-words text-slate-900 no-underline hover:text-blue-700 hover:underline focus-visible:outline-none"
          >
            {person.displayName}
          </SocialLink>
          <p className="m-0 mt-0.5 text-[12.5px] leading-snug break-words text-slate-500">
            {person.position ?? <span className="text-slate-400 italic">Chưa có chức danh</span>}
          </p>
        </div>
      </div>
      {person.unitName ? (
        <span className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-1 text-[12px] font-medium text-blue-700">
          <Building2 size={12} className="flex-none" aria-hidden="true" />
          <span className="break-words">{person.unitName}</span>
        </span>
      ) : null}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
        <div className="min-w-0">
          {person.phone ? (
            <span className="text-[16px] font-bold tracking-wide text-slate-900 tabular-nums">{person.phone}</span>
          ) : (
            MISSING
          )}
          {person.employeeCode ? (
            <p className="m-0 text-[11.5px] text-slate-400">Mã NV {person.employeeCode}</p>
          ) : null}
        </div>
        <PersonActions person={person} copied={copied} onCopy={onCopy} />
      </div>
    </li>
  );
}

interface Column {
  readonly key: DirectorySortKey | 'actions';
  readonly label: string;
  readonly width: number;
}

const COLUMNS: readonly Column[] = [
  { key: 'name', label: 'Họ tên', width: 240 },
  { key: 'unit', label: 'Phòng ban', width: 200 },
  { key: 'position', label: 'Chức danh', width: 190 },
  { key: 'phone', label: 'Số điện thoại', width: 160 },
  { key: 'email', label: 'Email', width: 230 },
  { key: 'actions', label: '', width: 150 },
];
const MIN_COLUMN = 90;

function PersonTable({
  people,
  copiedId,
  onCopy,
}: {
  readonly people: readonly SocialDirectoryPerson[];
  readonly copiedId: string | undefined;
  readonly onCopy: (person: SocialDirectoryPerson) => void;
}) {
  const [sort, setSort] = useState<{ key: DirectorySortKey; direction: SortDirection }>({ key: 'name', direction: 'asc' });
  const [widths, setWidths] = useState<number[]>(() => COLUMNS.map((column) => column.width));
  const rows = useMemo(() => sortDirectory(people, sort.key, sort.direction), [people, sort]);

  const toggleSort = (key: DirectorySortKey) =>
    setSort((current) => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }));

  const startResize = (index: number) => (event: ReactPointerEvent<HTMLSpanElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const startX = event.clientX;
    const startWidth = widths[index] ?? MIN_COLUMN;
    const move = (next: PointerEvent) => {
      const width = Math.max(MIN_COLUMN, startWidth + next.clientX - startX);
      setWidths((current) => current.map((value, i) => (i === index ? width : value)));
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="w-full table-fixed border-collapse text-left text-[13.5px]" style={{ minWidth: widths.reduce((a, b) => a + b, 0) }}>
        <colgroup>
          {widths.map((width, index) => (
            <col key={COLUMNS[index]?.key} style={{ width }} />
          ))}
        </colgroup>
        <thead className="bg-slate-50 text-[12px] font-bold tracking-wide text-slate-500 uppercase">
          <tr>
            {COLUMNS.map((column, index) => {
              const sortable = column.key !== 'actions';
              const active = sortable && sort.key === column.key;
              return (
                <th
                  key={column.key}
                  scope="col"
                  className="relative border-b border-slate-200 px-3 py-2.5 select-none"
                  aria-sort={active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : sortable ? 'none' : undefined}
                >
                  {sortable ? (
                    <button
                      type="button"
                      className="inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-inherit uppercase hover:text-slate-900"
                      onClick={() => toggleSort(column.key as DirectorySortKey)}
                    >
                      {column.label}
                      {active ? (
                        sort.direction === 'asc' ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />
                      ) : (
                        <ChevronsUpDown size={13} className="text-slate-300" aria-hidden="true" />
                      )}
                    </button>
                  ) : (
                    <span className="sr-only">Thao tác</span>
                  )}
                  {index < COLUMNS.length - 1 ? (
                    <span
                      role="separator"
                      aria-orientation="vertical"
                      aria-label={`Đổi độ rộng cột ${column.label}`}
                      className="absolute top-0 right-0 h-full w-2 cursor-col-resize touch-none hover:bg-blue-200/60"
                      onPointerDown={startResize(index)}
                    />
                  ) : null}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((person) => (
            <tr key={person.userId} className="border-b border-slate-100 last:border-b-0 hover:bg-slate-50/70">
              <td className="px-3 py-2.5 align-top">
                <span className="flex items-start gap-2.5">
                  <UserAvatar user={userRef(person)} size={30} link={false} hover={false} />
                  <SocialLink
                    to={{ name: 'profile', userId: person.userId }}
                    className="font-semibold break-words text-slate-900 no-underline hover:text-blue-700 hover:underline"
                  >
                    {person.displayName}
                  </SocialLink>
                </span>
              </td>
              <td className="px-3 py-2.5 align-top break-words text-slate-700">{person.unitName ?? MISSING}</td>
              <td className="px-3 py-2.5 align-top break-words text-slate-700">{person.position ?? MISSING}</td>
              <td className="px-3 py-2.5 align-top font-semibold tracking-wide text-slate-900 tabular-nums">{person.phone ?? MISSING}</td>
              <td className="px-3 py-2.5 align-top break-all text-slate-700">{person.email ?? MISSING}</td>
              <td className="px-3 py-2.5 align-top">
                <PersonActions person={person} copied={copiedId === person.userId} onCopy={onCopy} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const CHIP =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[12.5px] font-medium transition focus-visible:ring-3 focus-visible:ring-blue-500/30 focus-visible:outline-none';

/** Trang `/directory`: danh bạ nhân viên, tra nhanh số điện thoại theo tên, phòng ban, chức danh. */
export function DirectoryView() {
  const [data, setData] = useState<SocialDirectory>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [unit, setUnit] = useState<string>();
  const [view, setView] = useState<DirectoryView>(() =>
    readStoredView(typeof window === 'undefined' ? undefined : window.localStorage),
  );
  const searchRef = useRef<HTMLInputElement>(null);
  const { copiedId, copy } = useCopyFeedback();

  const reload = useCallback(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    loadDirectory()
      .then((result) => {
        if (active) setData(result);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause, 'Không tải được danh bạ.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => reload(), [reload]);

  // Phím "/" đưa con trỏ vào ô tìm (như nhiều trang tra cứu), trừ khi đang gõ ở ô khác.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const people = useMemo(() => data?.people ?? [], [data]);
  const allUnits = useMemo(() => allUnitOptions(people), [people]);
  const counted = useMemo(() => new Map(unitOptions(people, query).map((option) => [option.value, option.count])), [people, query]);
  const shown = useMemo(() => filterDirectory(people, { query, unit }), [people, query, unit]);
  const unitCount = allUnits.filter((option) => option.value !== NO_UNIT).length;

  const chooseView = (next: DirectoryView) => {
    setView(next);
    try {
      window.localStorage.setItem(DIRECTORY_VIEW_KEY, next);
    } catch {
      /* Bộ nhớ trình duyệt bị chặn: chỉ không nhớ lựa chọn lần sau. */
    }
  };
  const onCopy = useCallback((person: SocialDirectoryPerson) => void (person.phone && copy(person.userId, person.phone)), [copy]);
  const filtering = Boolean(query.trim() || unit);

  return (
    <section
      className="overflow-hidden rounded-[var(--ep-radius-xl)] border border-slate-200 bg-white shadow-xs"
      aria-label="Danh bạ nhân viên"
    >
      <header className="flex flex-col gap-4 border-b border-slate-200 bg-gradient-to-r from-sky-50 via-white to-white px-5 py-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <span className="grid size-10 flex-none place-items-center rounded-xl bg-sky-100 text-sky-700 has-[>svg[data-brand-slot]]:overflow-hidden has-[>svg[data-brand-slot]]:bg-transparent [&>svg[data-brand-slot]]:size-full">
            <AppIcon slot="sidebar.social.directory" fallback={BookUser} size={21} />
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="m-0 text-[18px] leading-tight font-bold text-slate-900">Danh bạ</h1>
            <p className="m-0 mt-0.5 text-[12.5px] text-slate-500">
              {data ? `${countLabel(shown.length, people.length)} · ${unitCount} phòng ban` : 'Tra cứu số điện thoại đồng nghiệp'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5" role="group" aria-label="Kiểu hiển thị">
            {(
              [
                ['cards', 'Thẻ', LayoutGrid],
                ['table', 'Bảng', Table2],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                className={cn(
                  'inline-flex cursor-pointer items-center gap-1.5 rounded-md border-0 px-3 py-1.5 text-[12.5px] font-medium transition',
                  view === id ? 'bg-slate-900 text-white' : 'bg-transparent text-slate-600 hover:bg-slate-100',
                )}
                onClick={() => chooseView(id)}
              >
                <Icon size={14} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          <Search size={17} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-slate-400" aria-hidden="true" />
          <Input
            ref={searchRef}
            className="h-11 rounded-lg pr-11 pl-10 text-[14.5px]!"
            placeholder="Gõ tên, số điện thoại, phòng ban hoặc chức danh…   (phím /)"
            aria-label="Tìm trong danh bạ"
            maxLength={80}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-500"
              aria-label="Xoá tìm kiếm"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {allUnits.length > 1 ? (
          <div className="flex flex-wrap gap-2" role="group" aria-label="Lọc theo phòng ban">
            <button
              type="button"
              aria-pressed={!unit}
              className={cn(CHIP, !unit ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50')}
              onClick={() => setUnit(undefined)}
            >
              Tất cả
              <span className="text-[11px] opacity-70">{unitOptions(people, query).reduce((sum, option) => sum + option.count, 0)}</span>
            </button>
            {allUnits.map((option) => {
              const active = unit === option.value;
              const count = counted.get(option.value) ?? 0;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  className={cn(
                    CHIP,
                    active
                      ? 'border-blue-600 bg-blue-600 text-white'
                      : count === 0
                        ? 'border-slate-200 bg-white text-slate-400 hover:bg-slate-50'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50',
                  )}
                  onClick={() => setUnit(active ? undefined : option.value)}
                >
                  {option.label}
                  <span className="text-[11px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </header>

      <div className="px-5 py-5">
        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-[13.5px] text-red-700">
            <span className="min-w-0 flex-1">{error}</span>
            <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>
              <RefreshCw size={13} aria-hidden="true" />
              Thử lại
            </Button>
          </div>
        ) : loading && !data ? (
          <ul className={GRID} aria-busy="true" aria-label="Đang tải danh bạ">
            {Array.from({ length: 9 }, (_, index) => (
              <li key={index} className="h-36 animate-pulse rounded-xl bg-slate-100" />
            ))}
          </ul>
        ) : shown.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-14 text-center text-slate-500">
            <span className="grid size-12 place-items-center rounded-full bg-slate-100 text-slate-400">
              {filtering ? <SearchX size={22} aria-hidden="true" /> : <UserX size={22} aria-hidden="true" />}
            </span>
            <p className="m-0 text-[13.5px]">{filtering ? 'Không có ai khớp với tìm kiếm.' : 'Danh bạ chưa có ai.'}</p>
            {filtering ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery('');
                  setUnit(undefined);
                }}
              >
                Xoá bộ lọc
              </Button>
            ) : null}
          </div>
        ) : view === 'table' ? (
          <PersonTable people={shown} copiedId={copiedId} onCopy={onCopy} />
        ) : (
          <ul className={GRID}>
            {shown.map((person) => (
              <PersonCard key={person.userId} person={person} copied={copiedId === person.userId} onCopy={onCopy} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

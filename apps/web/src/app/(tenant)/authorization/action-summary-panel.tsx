'use client';

import { useDeferredValue, useMemo, useState } from 'react';
import { Check, ChevronRight, Search, X } from 'lucide-react';
import { splitGroup } from './action-picker-model';
import { searchText } from './authorization-client';

interface SummaryAction {
  readonly key: string;
  readonly label: string;
  readonly group: string;
}

interface ActionSummaryPanelProps {
  readonly actions: readonly SummaryAction[];
  readonly itemId: string;
}

export function ActionSummaryPanel({ actions, itemId }: ActionSummaryPanelProps) {
  const [search, setSearch] = useState('');
  const [stateItemId, setStateItemId] = useState(itemId);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const deferredSearch = useDeferredValue(search);

  if (stateItemId !== itemId) {
    setStateItemId(itemId);
    setOverrides({});
    setSearch('');
  }

  const modules = useMemo(() => {
    const map = new Map<string, SummaryAction[]>();
    for (const action of actions) {
      const { module } = splitGroup(action.group);
      const list = map.get(module);
      if (list) list.push(action);
      else map.set(module, [action]);
    }
    return Array.from(map, ([name, items]) => ({ name, items }));
  }, [actions]);

  const q = searchText(deferredSearch).trim();
  const visibleModules = useMemo(() => {
    if (!q) return modules;
    return modules
      .map((mod) => ({
        name: mod.name,
        items: mod.items.filter((a) =>
          searchText(`${a.label} ${a.key} ${a.group}`).includes(q),
        ),
      }))
      .filter((mod) => mod.items.length > 0);
  }, [modules, q]);

  const defaultOpen = q !== '' || modules.length <= 2;
  const allOpen =
    visibleModules.length > 0 &&
    visibleModules.every((m) => overrides[m.name] ?? defaultOpen);

  const toggleAll = () => {
    const next = !allOpen;
    setOverrides(Object.fromEntries(visibleModules.map((m) => [m.name, next])));
  };

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-bold tracking-[0.7px] text-slate-500">
          HÀNH ĐỘNG &amp; QUYỀN THAO TÁC ({actions.length})
        </span>
        {actions.length > 6 && (
          <div className="flex items-center gap-1.5">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Tìm quyền..."
                aria-label="Tìm quyền thao tác"
                className="h-7 w-44 rounded-[7px] border border-[#e2e8f0] bg-white pl-7 pr-6 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Xóa tìm kiếm quyền"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={toggleAll}
              className="h-7 cursor-pointer rounded-[7px] border border-[#eef0f3] bg-white px-2.5 text-xs font-semibold text-slate-700 hover:bg-[#f4f6f9]"
            >
              {allOpen ? 'Thu hết' : 'Mở hết'}
            </button>
          </div>
        )}
      </div>

      {actions.length === 0 ? (
        <p className="m-0 rounded-[10px] border border-dashed border-[#e5e7eb] p-3.5 text-center text-[14px] text-slate-500">
          Không cấp quyền thao tác Core hoặc module.
        </p>
      ) : visibleModules.length === 0 ? (
        <p className="m-0 rounded-[10px] border border-dashed border-[#e5e7eb] p-3.5 text-center text-xs text-slate-500">
          Không có quyền nào khớp với &ldquo;{search}&rdquo;.
        </p>
      ) : (
        <div className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto pr-1 [scrollbar-width:thin]">
          {visibleModules.map((mod) => {
            const open = overrides[mod.name] ?? defaultOpen;
            return (
              <div
                key={mod.name}
                className="rounded-[10px] border border-[#eef0f3] bg-[#fafbfc]"
              >
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() =>
                    setOverrides((prev) => ({ ...prev, [mod.name]: !open }))
                  }
                  className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left hover:bg-[#f4f6f9]"
                >
                  <ChevronRight
                    aria-hidden="true"
                    className={`size-3.5 shrink-0 text-slate-500 transition-transform ${
                      open ? 'rotate-90' : ''
                    }`}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-bold uppercase tracking-[0.4px] text-slate-700">
                    {mod.name}
                  </span>
                  <span className="rounded-full bg-[#f1f3f6] px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                    {mod.items.length}
                  </span>
                </button>
                {open && (
                  <div className="flex flex-wrap gap-1.5 border-t border-[#eef0f3] bg-white px-3 py-2.5">
                    {mod.items.map((action) => (
                      <span
                        key={action.key}
                        title={action.key}
                        className="flex items-center gap-1.5 rounded-[7px] border border-[#eef0f3] bg-[#fafbfc] px-2 py-[3px] text-xs text-slate-800"
                      >
                        <Check className="size-3 shrink-0 stroke-[3] text-emerald-600" />
                        <span>{action.label}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

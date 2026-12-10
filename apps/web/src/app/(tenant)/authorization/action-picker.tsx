'use client';

import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Check, ChevronRight, Search, SearchX, X } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  applyModulePreset,
  countHiddenAdvanced,
  filterModules,
  groupActions,
  moduleState,
  toggleKey,
  toggleMany,
  unknownActions,
  type ActionModule,
  type ActionModulePreset,
  type PickerAction,
} from './action-picker-model';

interface ActionPickerProps {
  readonly actions: readonly PickerAction[];
  readonly values: readonly string[];
  readonly onChange: (values: string[]) => void;
  readonly presets?: readonly ActionModulePreset[];
  readonly impliedBy?: ReadonlyMap<string, string>;
  readonly readOnly?: boolean;
}

interface ActionRowProps {
  readonly action: PickerAction;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly impliedByManager?: string;
  readonly inputId: string;
  readonly onToggle: (key: string, checked: boolean) => void;
}

// Hàng là phần tử relative và chiều cao không đổi khi tích: ô checkbox ẩn nằm
// trong hàng nên focus không bao giờ kéo cuộn trang.
const ActionRow = memo(function ActionRow({
  action,
  checked,
  disabled,
  impliedByManager,
  inputId,
  onToggle,
}: ActionRowProps) {
  return (
    <label
      htmlFor={inputId}
      className={`group relative flex items-start gap-2.5 rounded-lg border px-2.5 py-2 text-[13px] transition-colors ${
        checked
          ? 'border-amber-300 bg-[#fffbeb]'
          : 'border-[#eef0f3] bg-white hover:border-slate-300 hover:bg-[#f4f6f9]'
      } ${disabled ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
    >
      <input
        id={inputId}
        type="checkbox"
        className="peer sr-only scroll-mt-24 scroll-mb-24"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onToggle(action.key, event.target.checked)}
      />
      <span
        aria-hidden="true"
        className={`mt-0.5 flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.5px] transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-blue-600 peer-focus-visible:ring-offset-1 ${
          checked
            ? 'border-[#ffc90a] bg-[#ffc90a] text-[#18181b]'
            : 'border-slate-300 bg-white group-hover:border-slate-400'
        }`}
      >
        {checked && <Check className="size-3.5 stroke-[3]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium leading-tight text-slate-900">
          {action.label}
        </span>
        <span className="mt-0.5 block truncate font-mono text-[11px] leading-tight text-slate-500">
          {action.key}
        </span>
        {!checked && impliedByManager && (
          <span className="mt-0.5 block text-[11px] leading-tight text-amber-700">
            Đã bao gồm qua {impliedByManager}
          </span>
        )}
        {action.note && (
          <span className="mt-0.5 block text-[11px] leading-tight text-slate-500">
            {action.note}
          </span>
        )}
      </span>
    </label>
  );
});

interface ModuleSectionProps {
  readonly module: ActionModule;
  /** Phân hệ đầy đủ (chưa lọc): ô chọn cả nhóm và số đếm luôn tính trên toàn nhóm. */
  readonly fullModule: ActionModule;
  readonly selected: ReadonlySet<string>;
  readonly open: boolean;
  readonly showSubGroups: boolean;
  readonly disabled: boolean;
  readonly baseId: string;
  readonly presets?: readonly ActionModulePreset[];
  readonly impliedBy?: ReadonlyMap<string, string>;
  readonly onToggleOpen: (name: string) => void;
  readonly onToggleModule: (module: ActionModule, checked: boolean) => void;
  readonly onApplyPreset?: (module: ActionModule, presetKeys: readonly string[]) => void;
  readonly onToggleKey: (key: string, checked: boolean) => void;
}

function ModuleSection({
  module,
  fullModule,
  selected,
  open,
  showSubGroups,
  disabled,
  baseId,
  presets,
  impliedBy,
  onToggleOpen,
  onToggleModule,
  onApplyPreset,
  onToggleKey,
}: ModuleSectionProps) {
  const checkboxRef = useRef<HTMLInputElement>(null);
  const { state, selected: count, total } = moduleState(
    fullModule,
    Array.from(selected),
  );
  const panelId = `${baseId}-panel`;

  useEffect(() => {
    if (checkboxRef.current) {
      checkboxRef.current.indeterminate = state === 'some';
    }
  }, [state]);

  return (
    <section className="rounded-lg border border-[#e2e8f0] bg-white">
      <div className="relative flex items-center gap-2 px-2.5 py-1.5">
        <input
          ref={checkboxRef}
          type="checkbox"
          aria-label={`Chọn cả nhóm ${module.name}`}
          className="size-4 shrink-0 scroll-mt-24 scroll-mb-24 cursor-pointer accent-[#ca8a04] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:cursor-not-allowed"
          checked={state === 'all'}
          disabled={disabled}
          onChange={() => onToggleModule(fullModule, state !== 'all')}
        />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          data-module-header={module.name}
          onClick={() => onToggleOpen(module.name)}
          className="flex min-w-0 flex-1 scroll-mt-24 scroll-mb-24 items-center gap-2 rounded-md py-1 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
        >
          <ChevronRight
            aria-hidden="true"
            className={`size-4 shrink-0 text-slate-500 transition-transform ${
              open ? 'rotate-90' : ''
            }`}
          />
          <span className="min-w-0 flex-1 truncate text-[12px] font-bold uppercase tracking-wider text-slate-700">
            {module.name}
          </span>
          <span
            className={`shrink-0 rounded-full px-2 text-xs font-semibold ${
              count > 0
                ? 'bg-[#fff3c4] text-[#7a5a00]'
                : 'bg-[#f1f3f6] text-slate-600'
            }`}
          >
            {count}/{total}
          </span>
        </button>
      </div>
      <div id={panelId} hidden={!open}>
        {open && (
          <div className="space-y-2 border-t border-[#eef0f3] p-2.5">
            {!disabled && presets && presets.length > 0 && onApplyPreset && (
              <div className="flex flex-wrap items-center gap-1.5 border-b border-[#eef0f3] pb-2">
                <span className="text-[11px] font-medium text-slate-500">Chọn nhanh:</span>
                {presets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onApplyPreset(fullModule, preset.actionKeys)}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-700 transition-colors hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
            {module.subGroups.map((sub) => (
              <div key={sub.name || '_'} className="space-y-1.5">
                {showSubGroups && sub.name && (
                  <h4 className="px-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    {sub.name}
                  </h4>
                )}
                <div className="grid grid-cols-1 gap-1.5 2xl:grid-cols-2">
                  {sub.actions.map((action) => (
                    <ActionRow
                      key={action.key}
                      action={action}
                      checked={selected.has(action.key)}
                      disabled={disabled}
                      impliedByManager={impliedBy?.get(action.key)}
                      inputId={`${baseId}-${action.key}`}
                      onToggle={onToggleKey}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

export function ActionPicker({
  actions: catalog,
  values,
  onChange,
  presets,
  impliedBy,
  readOnly = false,
}: ActionPickerProps) {
  const baseId = useId();
  const [query, setQuery] = useState('');
  const [onlySelected, setOnlySelected] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});

  // Khoá đang giữ mà không còn trong danh mục: chụp lúc mở để dòng không biến mất khi vừa bỏ chọn.
  const [extras] = useState(() => unknownActions(catalog, values));
  const actions = useMemo(() => [...catalog, ...extras], [catalog, extras]);

  const modules = useMemo(() => groupActions(actions), [actions]);
  const moduleByName = useMemo(
    () => new Map(modules.map((m) => [m.name, m])),
    [modules],
  );
  const moduleOfKey = useMemo(
    () => new Map(modules.flatMap((m) => m.actions.map((a) => [a.key, m.name]))),
    [modules],
  );
  const subGroupCounts = useMemo(
    () => new Map(modules.map((m) => [m.name, m.subGroups.length])),
    [modules],
  );
  // Phân hệ đang có mục chọn lúc mở thì mở sẵn; chụp một lần để bỏ chọn hết không làm nhóm tự đóng.
  const [initiallyOpen] = useState(() => {
    const chosen = new Set(values);
    return new Set(
      groupActions(actions)
        .filter((m) => m.actions.some((a) => chosen.has(a.key)))
        .map((m) => m.name),
    );
  });

  const selected = useMemo(() => new Set(values), [values]);
  const hasAdvanced = useMemo(() => actions.some((a) => a.tier === 'advanced'), [actions]);
  const hiddenAdvancedCount = useMemo(
    () => (hasAdvanced ? countHiddenAdvanced(actions, values) : 0),
    [hasAdvanced, actions, values],
  );
  // Quyền "nâng cao" đang ẩn (xoá vĩnh viễn, đảo bút toán, khoá sổ...) và chưa được chọn thì KHÔNG bị cấp theo khi bấm chọn cả
  // nhóm hay chọn tất cả: quản trị chỉ cấp thứ mình nhìn thấy. Muốn cấp thì bấm "Hiện nâng cao" rồi chọn từng quyền.
  const hiddenFromBulk = hasAdvanced && !showAdvanced ? hiddenAdvancedCount : 0;
  const bulkModule = (full: ActionModule): ActionModule => {
    if (!hasAdvanced || showAdvanced) return full;
    const actionsInScope = full.actions.filter((a) => a.tier !== 'advanced' || selected.has(a.key));
    const keep = new Set(actionsInScope.map((a) => a.key));
    return {
      ...full,
      actions: actionsInScope,
      subGroups: full.subGroups.map((s) => ({ ...s, actions: s.actions.filter((a) => keep.has(a.key)) })),
    };
  };
  const deferredQuery = useDeferredValue(query);
  const filtering = query.trim() !== '' || onlySelected;
  const visible = useMemo(
    () => filterModules(modules, deferredQuery, onlySelected, values, !hasAdvanced || showAdvanced),
    [modules, deferredQuery, onlySelected, values, hasAdvanced, showAdvanced],
  );
  const visibleKeys = useMemo(
    () => visible.flatMap((m) => m.actions.map((a) => a.key)),
    [visible],
  );
  const selectedTotal = useMemo(
    () => actions.filter((a) => selected.has(a.key)).length,
    [actions, selected],
  );
  const visibleSelected = visibleKeys.filter((k) => selected.has(k)).length;

  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Tên phân hệ vừa mất hàng đang focus (do bỏ chọn khi lọc "đã chọn"): trả focus về tiêu đề phân hệ.
  const refocusModule = useRef<string | null>(null);
  const onlySelectedRef = useRef(onlySelected);
  onlySelectedRef.current = onlySelected;

  useEffect(() => {
    const name = refocusModule.current;
    if (name === null) return;
    refocusModule.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const header = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>('[data-module-header]') ?? [],
    ).find((el) => el.dataset.moduleHeader === name);
    (header ?? searchRef.current)?.focus({ preventScroll: true });
  }, [values]);

  const valuesRef = useRef(values);
  valuesRef.current = values;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const handleToggleKey = useCallback(
    (key: string, checked: boolean) => {
      if (readOnly) return;
      if (!checked && onlySelectedRef.current) {
        refocusModule.current = moduleOfKey.get(key) ?? null;
      }
      onChangeRef.current(toggleKey(valuesRef.current, key, checked));
    },
    [readOnly, moduleOfKey],
  );
  const handleToggleModule = useCallback(
    (module: ActionModule, checked: boolean) => {
      if (readOnly) return;
      if (!checked && onlySelectedRef.current) refocusModule.current = module.name;
      onChangeRef.current(
        toggleMany(
          valuesRef.current,
          module.actions.map((a) => a.key),
          checked,
        ),
      );
    },
    [readOnly],
  );
  const handleApplyPreset = useCallback(
    (module: ActionModule, presetKeys: readonly string[]) => {
      if (readOnly) return;
      onChangeRef.current(
        applyModulePreset(
          valuesRef.current,
          module.actions.map((a) => a.key),
          presetKeys,
        ),
      );
    },
    [readOnly],
  );
  const handleToggleOpen = useCallback(
    (name: string) => {
      setOverrides((prev) => {
        const current = prev[name] ?? (filtering || initiallyOpen.has(name));
        return { ...prev, [name]: !current };
      });
    },
    [filtering, initiallyOpen],
  );

  const setAllOpen = (open: boolean) => {
    setOverrides(Object.fromEntries(visible.map((m) => [m.name, open])));
  };

  const handleQuery = (next: string) => {
    setQuery(next);
    setOverrides({});
  };

  // Khoá không còn trong danh mục chỉ để gỡ, không bao giờ được chọn hàng loạt.
  const unknownKeys = new Set(extras.map((a) => a.key));
  const selectableKeys = visibleKeys.filter((k) => !unknownKeys.has(k));
  const allOpen =
    visible.length > 0 &&
    visible.every((m) => overrides[m.name] ?? (filtering || initiallyOpen.has(m.name)));
  const allVisibleSelected =
    (selectableKeys.length > 0 && selectableKeys.every((k) => selected.has(k))) ||
    (selectableKeys.length === 0 && visibleSelected > 0);
  const selectLabel = filtering
    ? `Chọn ${selectableKeys.length} mục đang hiện`
    : `Chọn tất cả (${catalog.length - hiddenFromBulk})`;
  const clearLabel = filtering ? 'Bỏ chọn mục đang hiện' : 'Bỏ chọn tất cả';

  return (
    <div ref={rootRef} className="rounded-[10px] border border-[#eef0f3] bg-[#fafbfc]">
      {/* Chỉ ô tìm và số đã chọn dính khi cuộn (một hàng); các nút lọc cuộn đi cùng danh sách để không che hàng đang focus. */}
      <div className="sticky top-0 z-10 flex items-center gap-2 rounded-t-[10px] border-b border-[#e2e8f0] bg-white px-3 py-2">
        <div className="relative min-w-0 flex-1">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
          />
          <Input
            ref={searchRef}
            aria-label="Tìm hành động"
            value={query}
            onChange={(event) => handleQuery(event.target.value)}
            placeholder={`Tìm trong ${actions.length} hành động (không cần gõ dấu)...`}
            className="h-9 bg-white pl-9 pr-8 text-sm"
          />
          {query && (
            <button
              type="button"
              onClick={() => handleQuery('')}
              aria-label="Xóa từ khóa tìm kiếm"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded text-slate-400 hover:text-slate-600 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <X aria-hidden="true" className="size-4" />
            </button>
          )}
        </div>
        <span
          aria-live="polite"
          className="shrink-0 whitespace-nowrap rounded-full bg-[#f1f3f6] px-2.5 py-0.5 text-xs font-semibold text-slate-700"
        >
          Đã chọn {selectedTotal} / {actions.length}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-[#e2e8f0] bg-white px-3 py-2">
        <label className="relative flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            className="peer sr-only"
            checked={onlySelected}
            onChange={(event) => {
              setOnlySelected(event.target.checked);
              setOverrides({});
            }}
          />
          <span
            aria-hidden="true"
            className="relative h-4 w-7 rounded-full bg-slate-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:size-3 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-blue-600 peer-checked:after:translate-x-3 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-600 peer-focus-visible:ring-offset-1"
          />
          Chỉ hiện đã chọn
        </label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs font-semibold text-slate-700"
          onClick={() => setAllOpen(!allOpen)}
        >
          {allOpen ? 'Thu hết' : 'Mở hết'}
        </Button>
        {hasAdvanced && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs font-semibold text-amber-800 hover:bg-amber-50"
            onClick={() => setShowAdvanced((prev) => !prev)}
          >
            {showAdvanced
              ? 'Thu gọn nâng cao'
              : `Hiện nâng cao${hiddenAdvancedCount > 0 ? ` (+${hiddenAdvancedCount})` : ''}`}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto h-7 px-2.5 text-xs font-semibold"
          disabled={readOnly || (allVisibleSelected ? visibleSelected === 0 : selectableKeys.length === 0)}
          onClick={() =>
            onChange(
              allVisibleSelected
                ? toggleMany(values, visibleKeys, false)
                : toggleMany(values, selectableKeys, true),
            )
          }
        >
          {allVisibleSelected ? clearLabel : selectLabel}
        </Button>
      </div>

      <div className="max-h-[calc(100vh-360px)] min-h-[280px] space-y-2 overflow-y-auto p-3 [scrollbar-width:thin]">
        {visible.map((module) => (
          <ModuleSection
            key={module.name}
            module={module}
            fullModule={bulkModule(moduleByName.get(module.name) ?? module)}
            selected={selected}
            open={
              overrides[module.name] ??
              (filtering || initiallyOpen.has(module.name))
            }
            showSubGroups={(subGroupCounts.get(module.name) ?? 0) > 1}
            disabled={readOnly}
            baseId={`${baseId}-${modules.findIndex((m) => m.name === module.name)}`}
            presets={presets?.filter((p) => p.moduleName === module.name)}
            impliedBy={impliedBy}
            onToggleOpen={handleToggleOpen}
            onToggleModule={handleToggleModule}
            onApplyPreset={handleApplyPreset}
            onToggleKey={handleToggleKey}
          />
        ))}
        {visible.length === 0 && (
          <div
            role="status"
            className="flex flex-col items-center justify-center py-8 text-center text-slate-500"
          >
            <SearchX aria-hidden="true" className="mb-2 size-7 opacity-50" />
            <p className="text-sm font-medium">
              {onlySelected && !query.trim()
                ? 'Chưa chọn hành động nào.'
                : 'Không tìm thấy hành động nào phù hợp.'}
            </p>
            <p className="mt-0.5 text-xs">
              Thử từ khóa khác hoặc tắt bộ lọc đang bật.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

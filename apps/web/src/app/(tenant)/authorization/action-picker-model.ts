import { searchText } from './authorization-client';

export interface PickerAction {
  readonly key: string;
  readonly label: string;
  readonly group: string;
  readonly tier?: 'basic' | 'advanced';
  /** Ghi chú ngắn hiện dưới khoá (dùng cho khoá không còn trong danh mục). */
  readonly note?: string;
}

export interface ActionModulePreset {
  readonly id: string;
  readonly label: string;
  readonly moduleName: string;
  readonly actionKeys: readonly string[];
}

export interface ActionSubGroup {
  readonly name: string;
  readonly actions: readonly PickerAction[];
}

export interface ActionModule {
  readonly name: string;
  readonly subGroups: readonly ActionSubGroup[];
  readonly actions: readonly PickerAction[];
}

export type ModuleState = {
  readonly state: 'none' | 'some' | 'all';
  readonly selected: number;
  readonly total: number;
};

export const UNKNOWN_GROUP = 'Không còn trong danh mục';
export const UNKNOWN_NOTE =
  'Khóa này không còn được hệ thống hỗ trợ; bỏ chọn để gỡ khỏi permission';

const GROUP_SEPARATOR = ' · ';

export function splitGroup(group: string): { module: string; subGroup: string } {
  const index = group.indexOf(GROUP_SEPARATOR);
  if (index < 0) return { module: group, subGroup: '' };
  return {
    module: group.slice(0, index),
    subGroup: group.slice(index + GROUP_SEPARATOR.length),
  };
}

/** Gom action theo phân hệ rồi nhóm con, giữ nguyên thứ tự xuất hiện ban đầu. */
export function groupActions(actions: readonly PickerAction[]): ActionModule[] {
  const modules = new Map<
    string,
    { subGroups: Map<string, PickerAction[]>; actions: PickerAction[] }
  >();
  for (const action of actions) {
    const { module, subGroup } = splitGroup(action.group);
    let entry = modules.get(module);
    if (!entry) {
      entry = { subGroups: new Map(), actions: [] };
      modules.set(module, entry);
    }
    let list = entry.subGroups.get(subGroup);
    if (!list) {
      list = [];
      entry.subGroups.set(subGroup, list);
    }
    list.push(action);
    entry.actions.push(action);
  }
  return Array.from(modules, ([name, entry]) => ({
    name,
    actions: entry.actions,
    subGroups: Array.from(entry.subGroups, ([subName, list]) => ({
      name: subName,
      actions: list,
    })),
  }));
}

function buildModule(
  source: ActionModule,
  keep: (action: PickerAction) => boolean,
): ActionModule | null {
  const subGroups = source.subGroups
    .map((sub) => ({ name: sub.name, actions: sub.actions.filter(keep) }))
    .filter((sub) => sub.actions.length > 0);
  if (!subGroups.length) return null;
  return {
    name: source.name,
    subGroups,
    actions: subGroups.flatMap((sub) => sub.actions),
  };
}

/** Lọc theo từ khoá (không phân biệt dấu), chế độ cơ bản/nâng cao và/hoặc chỉ giữ mục đã chọn; bỏ phân hệ rỗng. */
export function filterModules(
  modules: readonly ActionModule[],
  query: string,
  onlySelected: boolean,
  values: readonly string[],
  showAdvanced = true,
): ActionModule[] {
  const q = searchText(query).trim();
  if (!q && !onlySelected && showAdvanced) return [...modules];
  const selected = new Set(values);
  const keep = (action: PickerAction) => {
    if (onlySelected && !selected.has(action.key)) return false;
    if (!showAdvanced && !q && action.tier === 'advanced' && !selected.has(action.key)) {
      return false;
    }
    if (!q) return true;
    return searchText(`${action.label} ${action.key} ${action.group}`).includes(q);
  };
  return modules
    .map((module) => buildModule(module, keep))
    .filter((module): module is ActionModule => module !== null);
}

export function countHiddenAdvanced(
  actions: readonly PickerAction[],
  values: readonly string[],
): number {
  const selected = new Set(values);
  return actions.filter((a) => a.tier === 'advanced' && !selected.has(a.key)).length;
}

export function applyModulePreset(
  values: readonly string[],
  moduleActionKeys: readonly string[],
  presetKeys: readonly string[],
): string[] {
  const inModule = new Set(moduleActionKeys);
  const kept = values.filter((key) => !inModule.has(key));
  const seen = new Set(kept);
  for (const key of presetKeys) {
    if (!seen.has(key)) {
      seen.add(key);
      kept.push(key);
    }
  }
  return kept;
}

export function toggleKey(
  values: readonly string[],
  key: string,
  checked: boolean,
): string[] {
  const has = values.includes(key);
  if (checked) return has ? [...values] : [...values, key];
  return has ? values.filter((value) => value !== key) : [...values];
}

/** Thêm hoặc bỏ nhiều khoá một lượt; giữ thứ tự hiện có, khoá mới nối cuối, không trùng. */
export function toggleMany(
  values: readonly string[],
  keys: readonly string[],
  checked: boolean,
): string[] {
  if (!checked) {
    const remove = new Set(keys);
    return values.filter((value) => !remove.has(value));
  }
  const seen = new Set(values);
  const result = [...values];
  for (const key of keys) {
    if (!seen.has(key)) {
      seen.add(key);
      result.push(key);
    }
  }
  return result;
}

export function moduleState(
  module: Pick<ActionModule, 'actions'>,
  values: readonly string[],
): ModuleState {
  const selectedSet = new Set(values);
  const total = module.actions.length;
  const selected = module.actions.filter((a) => selectedSet.has(a.key)).length;
  const state = selected === 0 ? 'none' : selected === total ? 'all' : 'some';
  return { state, selected, total };
}

export function diffSelection(
  initial: readonly string[],
  current: readonly string[],
): { added: string[]; removed: string[] } {
  const before = new Set(initial);
  const after = new Set(current);
  return {
    added: [...after].filter((key) => !before.has(key)),
    removed: [...before].filter((key) => !after.has(key)),
  };
}

/** Các khoá đang giữ nhưng không còn trong danh mục: mỗi khoá một dòng, nhãn là chính khoá, không trùng. */
export function unknownActions(
  actions: readonly PickerAction[],
  values: readonly string[],
): PickerAction[] {
  const known = new Set(actions.map((a) => a.key));
  const seen = new Set<string>();
  const result: PickerAction[] = [];
  for (const key of values) {
    if (known.has(key) || seen.has(key)) continue;
    seen.add(key);
    result.push({ key, label: key, group: UNKNOWN_GROUP, note: UNKNOWN_NOTE });
  }
  return result;
}

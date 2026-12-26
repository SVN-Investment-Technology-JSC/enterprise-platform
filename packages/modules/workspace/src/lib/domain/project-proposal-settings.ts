import {
  PROJECT_PROPOSAL_SETTINGS_DEFAULTS,
  PROPOSAL_FRAME_ROLES,
  projectProposalSettingsError,
  type ProjectProposalSettings,
  type ProposalFrameGroup,
  type ProposalFrameRole,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceValidationError } from './workspace.error.js';

/** Khoá của cài đặt "Tạo dự án từ hợp đồng" trong `workspace_settings`. */
export const PROJECT_PROPOSAL_SETTINGS_KEY = 'project_proposal_settings';

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [];

function groupsOf(value: unknown): ProposalFrameGroup[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((entry) => {
    const node = record(entry);
    const name = typeof node?.['name'] === 'string' ? node['name'].replace(/\s+/g, ' ').trim() : '';
    const role = node?.['role'];
    if (!name) return [];
    return [{ name, role: PROPOSAL_FRAME_ROLES.includes(role as ProposalFrameRole) ? (role as ProposalFrameRole) : 'none' }];
  });
}

/**
 * Cài đặt đã lưu (JSON, có thể cũ hoặc thiếu trường) thành cài đặt đủ trường: trường thiếu hay sai kiểu lấy mặc định.
 * `envOwnCompanies` (biến `PROJECT_PROPOSAL_OWN_COMPANIES`) chỉ dùng khi chưa lưu tên doanh nghiệp lần nào.
 */
export function normalizeProposalSettings(raw: unknown, envOwnCompanies: readonly string[] = []): ProjectProposalSettings {
  const defaults = PROJECT_PROPOSAL_SETTINGS_DEFAULTS;
  const node = record(raw);
  if (!node) return { ...defaults, ownCompanies: [...envOwnCompanies] };
  const bool = (key: keyof ProjectProposalSettings, fallback: boolean) => (typeof node[key] === 'boolean' ? (node[key] as boolean) : fallback);
  const settings: ProjectProposalSettings = {
    groups: groupsOf(node['groups']) ?? defaults.groups,
    numberGroups: bool('numberGroups', defaults.numberGroups),
    useMilestones: bool('useMilestones', defaults.useMilestones),
    maxItems: typeof node['maxItems'] === 'number' ? node['maxItems'] : defaults.maxItems,
    nameTemplate: typeof node['nameTemplate'] === 'string' && node['nameTemplate'].trim() ? node['nameTemplate'].trim() : defaults.nameTemplate,
    suggestProjectGroup: bool('suggestProjectGroup', defaults.suggestProjectGroup),
    ownCompanies: Array.isArray(node['ownCompanies']) ? strings(node['ownCompanies']) : [...envOwnCompanies],
    extraInstructions: typeof node['extraInstructions'] === 'string' ? node['extraInstructions'].trim() : defaults.extraInstructions,
  };
  // Dữ liệu cũ hỏng (sửa tay DB, đổi giới hạn) thì dùng mặc định thay vì làm hỏng tính năng.
  return projectProposalSettingsError(settings) ? { ...defaults, ownCompanies: settings.ownCompanies.slice(0, 10) } : settings;
}

/** Kiểm thân `PUT /v1/project-proposal-settings`: sai kiểu hay vượt giới hạn thì báo lỗi, không tự sửa. */
export function readProposalSettingsBody(input: unknown): ProjectProposalSettings {
  const node = record(input);
  if (!node) throw new WorkspaceValidationError('Cài đặt không hợp lệ.');
  const groups = node['groups'];
  if (!Array.isArray(groups) || groups.some((group) => !record(group))) throw new WorkspaceValidationError('Khung dự án không hợp lệ.');
  for (const key of ['numberGroups', 'useMilestones', 'suggestProjectGroup'] as const) {
    if (typeof node[key] !== 'boolean') throw new WorkspaceValidationError('Cài đặt không hợp lệ.');
  }
  if (typeof node['maxItems'] !== 'number') throw new WorkspaceValidationError('Số mục gợi ý tối đa không hợp lệ.');
  if (typeof node['nameTemplate'] !== 'string') throw new WorkspaceValidationError('Mẫu tên dự án không hợp lệ.');
  if (!Array.isArray(node['ownCompanies']) || node['ownCompanies'].some((name) => typeof name !== 'string')) {
    throw new WorkspaceValidationError('Tên doanh nghiệp không hợp lệ.');
  }
  if (typeof node['extraInstructions'] !== 'string') throw new WorkspaceValidationError('Hướng dẫn thêm không hợp lệ.');
  const settings: ProjectProposalSettings = {
    groups: groups.map((group) => {
      const item = record(group) ?? {};
      return { name: typeof item['name'] === 'string' ? item['name'].replace(/\s+/g, ' ').trim() : '', role: item['role'] as ProposalFrameRole };
    }),
    numberGroups: node['numberGroups'] as boolean,
    useMilestones: node['useMilestones'] as boolean,
    maxItems: node['maxItems'],
    nameTemplate: node['nameTemplate'].trim(),
    suggestProjectGroup: node['suggestProjectGroup'] as boolean,
    ownCompanies: strings(node['ownCompanies']),
    extraInstructions: node['extraInstructions'].trim(),
  };
  const error = projectProposalSettingsError(settings);
  if (error) throw new WorkspaceValidationError(error);
  return settings;
}

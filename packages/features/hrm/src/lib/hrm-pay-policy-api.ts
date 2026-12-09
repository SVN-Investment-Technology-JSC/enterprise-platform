import type {
  AddHrmPayrollEmployeeGroupMemberPayload,
  CreateHrmPayItemPayload,
  CreateHrmPayPolicyAssignmentPayload,
  CreateHrmPayPolicyPayload,
  CreateHrmPayPolicyTemplatePayload,
  CreateHrmPayPolicyVersionPayload,
  CreateHrmPayrollEmployeeGroupPayload,
  HrmPayItem,
  HrmPayPolicy,
  HrmPayPolicyAssignment,
  HrmPayPolicyPreview,
  HrmPayPolicyScopeOptions,
  HrmPayPolicyTemplateResult,
  HrmPayrollEmployeeGroup,
  UpdateHrmPayItemPayload,
  UpdateHrmPayPolicyAssignmentPayload,
  UpdateHrmPayPolicyPayload,
  UpdateHrmPayPolicyVersionPayload,
  UpdateHrmPayrollEmployeeGroupMemberPayload,
  UpdateHrmPayrollEmployeeGroupPayload,
} from '@enterprise-platform/contracts-hrm';
import { hrmFetch } from './hrm-api';

/** Gọi API chính sách lương chọn sẵn (tab Tiền lương → Chính sách lương và hồ sơ lương nhân viên). */

const send = <T>(path: string, method: string, body?: unknown) =>
  hrmFetch<{ data: T }>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.data);
const get = <T>(path: string) => hrmFetch<{ data: T }>(path).then((r) => r.data);

export const payPolicyApi = {
  items: () => get<HrmPayItem[]>('/pay-items'),
  createItem: (body: CreateHrmPayItemPayload) => send<HrmPayItem>('/pay-items', 'POST', body),
  updateItem: (id: string, body: UpdateHrmPayItemPayload) => send<HrmPayItem>(`/pay-items/${id}`, 'PATCH', body),

  policies: () => get<HrmPayPolicy[]>('/pay-policies'),
  createPolicy: (body: CreateHrmPayPolicyPayload) => send<HrmPayPolicy>('/pay-policies', 'POST', body),
  updatePolicy: (id: string, body: UpdateHrmPayPolicyPayload) => send<HrmPayPolicy>(`/pay-policies/${id}`, 'PATCH', body),
  addVersion: (id: string, body: CreateHrmPayPolicyVersionPayload) =>
    send<HrmPayPolicy>(`/pay-policies/${id}/versions`, 'POST', body),
  updateVersion: (id: string, versionId: string, body: UpdateHrmPayPolicyVersionPayload) =>
    send<HrmPayPolicy>(`/pay-policies/${id}/versions/${versionId}`, 'PATCH', body),
  fromTemplate: (body: CreateHrmPayPolicyTemplatePayload) =>
    send<HrmPayPolicyTemplateResult>('/pay-policies/templates', 'POST', body),

  assignments: () => get<HrmPayPolicyAssignment[]>('/pay-policy-assignments'),
  scopeOptions: () => get<HrmPayPolicyScopeOptions>('/pay-policy-scope-options'),
  assign: (body: CreateHrmPayPolicyAssignmentPayload) => send<HrmPayPolicyAssignment>('/pay-policy-assignments', 'POST', body),
  updateAssignment: (id: string, body: UpdateHrmPayPolicyAssignmentPayload) =>
    send<HrmPayPolicyAssignment>(`/pay-policy-assignments/${id}`, 'PATCH', body),
  cancelAssignment: (id: string, reason?: string) =>
    send<HrmPayPolicyAssignment>(`/pay-policy-assignments/${id}/cancel`, 'POST', { reason: reason ?? null }),

  groups: () => get<HrmPayrollEmployeeGroup[]>('/payroll-employee-groups'),
  createGroup: (body: CreateHrmPayrollEmployeeGroupPayload) =>
    send<HrmPayrollEmployeeGroup>('/payroll-employee-groups', 'POST', body),
  updateGroup: (id: string, body: UpdateHrmPayrollEmployeeGroupPayload) =>
    send<HrmPayrollEmployeeGroup>(`/payroll-employee-groups/${id}`, 'PATCH', body),
  addMember: (id: string, body: AddHrmPayrollEmployeeGroupMemberPayload) =>
    send<HrmPayrollEmployeeGroup>(`/payroll-employee-groups/${id}/members`, 'POST', body),
  updateMember: (id: string, body: UpdateHrmPayrollEmployeeGroupMemberPayload) =>
    send<HrmPayrollEmployeeGroup>(`/payroll-employee-groups/${id}/members`, 'PATCH', body),
  removeMember: (id: string, employeeId: string, effectiveFrom: string) =>
    send<HrmPayrollEmployeeGroup>(
      `/payroll-employee-groups/${id}/members?${new URLSearchParams({ employeeId, effectiveFrom }).toString()}`,
      'DELETE',
    ),

  preview: (employeeId: string, month: string) =>
    get<HrmPayPolicyPreview>(`/pay-policy-preview?${new URLSearchParams({ employeeId, month }).toString()}`),
};

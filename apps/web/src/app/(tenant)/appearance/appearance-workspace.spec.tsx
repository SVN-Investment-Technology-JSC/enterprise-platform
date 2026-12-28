/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { AppearanceWorkspace } from './appearance-workspace';

jest.mock('./appearance-editor', () => ({ AppearanceEditor: () => <div>system-editor</div> }));
jest.mock('./home-hero-editor', () => ({ HomeHeroEditor: () => <div>hero-editor</div> }));
jest.mock('../../_components/assistant-identity-editor', () => ({
  AssistantIdentityEditor: ({ endpoint }: { endpoint: string }) => <div>assistant-editor {endpoint}</div>,
}));

describe('Giao diện: mục Trợ lý AI', () => {
  it('quản trị công ty: có tab Trợ lý AI, mở bằng ?tab=assistant, sửa qua API của công ty', () => {
    render(<AppearanceWorkspace canManage canManageAssistant displayName="A" initialView="assistant" />);
    expect(screen.getByRole('tab', { name: 'Trợ lý AI' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('assistant-editor /api/platform/v1/assistant-identity')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Giao diện hệ thống' }));
    expect(screen.getByText('system-editor')).toBeTruthy();
  });

  it('người có quyền giao diện nhưng không phải quản trị công ty: không có tab Trợ lý AI', () => {
    render(<AppearanceWorkspace canManage displayName="A" initialView="assistant" />);
    expect(screen.queryByRole('tab', { name: 'Trợ lý AI' })).toBeNull();
    expect(screen.getByText('system-editor')).toBeTruthy();
  });

  it('nhân viên thường: chỉ khối chào, không có thanh tab', () => {
    render(<AppearanceWorkspace canManage={false} displayName="A" />);
    expect(screen.queryByRole('tablist')).toBeNull();
    expect(screen.getByText('hero-editor')).toBeTruthy();
  });
});

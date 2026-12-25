/** @jest-environment jsdom */
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import {
  AssistantAvatar,
  notifyAssistantIdentityChanged,
  resetAssistantIdentityForTest,
  toAssistantIdentityView,
  useAssistantIdentity,
} from './assistant-identity';

function mockFetch(body: unknown, ok = true) {
  const fetchMock = jest.fn(async () => ({ ok, json: async () => body }));
  (globalThis as { fetch?: unknown }).fetch = fetchMock;
  return fetchMock;
}

afterEach(() => {
  resetAssistantIdentityForTest();
  window.localStorage.clear();
  jest.restoreAllMocks();
});

describe('toAssistantIdentityView', () => {
  it('tên sai / quá dài thì về ERP AI; chỉ nhận ảnh của API trợ lý', () => {
    expect(toAssistantIdentityView(null)).toEqual({ name: 'ERP AI', avatarUrl: null });
    expect(toAssistantIdentityView({ name: 'x'.repeat(31) }).name).toBe('ERP AI');
    expect(toAssistantIdentityView({ name: 'Savi', avatarUrl: '/api/platform/v1/assistant-identity/avatar?v=2' })).toEqual({
      name: 'Savi',
      avatarUrl: '/api/platform/v1/assistant-identity/avatar?v=2',
    });
    expect(toAssistantIdentityView({ name: 'Savi', avatarUrl: 'https://evil.example/x.png' }).avatarUrl).toBeNull();
  });
});

describe('useAssistantIdentity', () => {
  it('mặc định ERP AI, rồi lấy tên của công ty từ máy chủ và lưu cache', async () => {
    mockFetch({ name: 'Posotec AI', avatarUrl: null });
    const { result } = renderHook(() => useAssistantIdentity());
    expect(result.current.name).toBe('ERP AI');
    await waitFor(() => expect(result.current.name).toBe('Posotec AI'));
    expect(JSON.parse(window.localStorage.getItem('ep_assistant_identity_v1') ?? '{}').name).toBe('Posotec AI');
  });

  it('dùng cache ngay; máy chủ lỗi thì giữ cache', async () => {
    window.localStorage.setItem('ep_assistant_identity_v1', JSON.stringify({ name: 'Savi', avatarUrl: null }));
    mockFetch({}, false);
    const { result } = renderHook(() => useAssistantIdentity());
    await waitFor(() => expect(result.current.name).toBe('Savi'));
  });

  it('quản trị lưu xong (notify) thì nạp lại', async () => {
    const fetchMock = mockFetch({ name: 'A' });
    const { result } = renderHook(() => useAssistantIdentity());
    await waitFor(() => expect(result.current.name).toBe('A'));
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => ({ name: 'B' }) }));
    act(() => notifyAssistantIdentityChanged());
    await waitFor(() => expect(result.current.name).toBe('B'));
  });
});

describe('AssistantAvatar', () => {
  it('có ảnh thì hiện ảnh, chưa có thì hiện icon mặc định', () => {
    const { container, rerender } = render(<AssistantAvatar src={null} size={20} fallback={<span>icon</span>} />);
    expect(screen.getByText('icon')).toBeTruthy();
    rerender(<AssistantAvatar src="/api/platform/v1/assistant-identity/avatar?v=1" size={20} fallback={<span>icon</span>} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/api/platform/v1/assistant-identity/avatar?v=1');
  });
});

/** @jest-environment jsdom */
import type { AssistantIdentity } from '@enterprise-platform/contracts-identity';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AssistantIdentityEditor } from './assistant-identity-editor';

const mockAuthFetch = jest.fn();
const mockNotify = jest.fn();
const mockPrepare = jest.fn(async (file: File) => new Blob([file.name], { type: 'image/webp' }));

jest.mock('@enterprise-platform/shared-ui', () => ({
  AppIcon: () => <span data-testid="default-icon" />,
  AssistantAvatar: ({ src, fallback }: { src: string | null; fallback: unknown }) => (src ? <img alt="" data-testid="avatar" src={src} /> : fallback),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
  notifyAssistantIdentityChanged: () => mockNotify(),
}));
jest.mock('@enterprise-platform/feature-chat', () => ({ prepareAvatarImage: (file: File) => mockPrepare(file) }));

const identity = (patch: Partial<AssistantIdentity> = {}): AssistantIdentity => ({
  name: 'ERP AI',
  customName: false,
  avatarUrl: null,
  avatarVersion: null,
  updatedAt: null,
  ...patch,
});
const reply = (body: unknown, ok = true) => ({ ok, json: async () => body });

beforeEach(() => jest.clearAllMocks());

describe('AssistantIdentityEditor', () => {
  it('chưa đặt: ô tên trống (gợi ý ERP AI), xem trước ERP AI + icon mặc định; lưu tên thì gửi PUT và báo các tab nạp lại', async () => {
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string; body?: string }) =>
      init?.method === 'PUT' ? reply(identity({ name: 'Posotec AI', customName: true })) : reply(identity()),
    );
    render(<AssistantIdentityEditor endpoint="/api/platform/v1/assistant-identity" />);
    const input = (await screen.findByLabelText('Tên trợ lý')) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('ERP AI');
    expect(input.maxLength).toBe(30);
    expect(screen.getByTestId('assistant-preview').textContent).toContain('ERP AI');
    expect(screen.getByTestId('default-icon')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gỡ ảnh' })).toBeNull();

    fireEvent.change(input, { target: { value: 'Posotec AI' } });
    expect(screen.getByTestId('assistant-preview').textContent).toContain('Posotec AI');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await screen.findByText('Đã lưu');
    const put = mockAuthFetch.mock.calls.find(([, init]) => init?.method === 'PUT');
    expect(put?.[0]).toBe('/api/platform/v1/assistant-identity');
    expect(JSON.parse(put?.[1].body)).toEqual({ name: 'Posotec AI' });
    expect(mockNotify).toHaveBeenCalledTimes(1);
  });

  it('tải ảnh: thu nhỏ trên trình duyệt rồi PUT multipart lên …/avatar; có ảnh thì hiện ảnh và nút Gỡ ảnh', async () => {
    const withAvatar = identity({ avatarUrl: '/api/platform/v1/tenants/t/assistant-identity/avatar?v=1', avatarVersion: 1 });
    mockAuthFetch.mockImplementation(async (url: string, init?: { method?: string }) =>
      url.endsWith('/avatar') && init?.method === 'PUT' ? reply(withAvatar) : reply(identity()),
    );
    render(<AssistantIdentityEditor endpoint="/api/platform/v1/tenants/t/assistant-identity" notify={false} />);
    await waitFor(() => expect((screen.getByLabelText('Tên trợ lý') as HTMLInputElement).disabled).toBe(false));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('Chọn ảnh đại diện'), { target: { files: [file] } });
    await screen.findByTestId('avatar');
    const put = mockAuthFetch.mock.calls.find(([url, init]) => String(url).endsWith('/avatar') && init?.method === 'PUT');
    expect(put?.[1].body).toBeInstanceOf(FormData);
    expect(screen.getByRole('button', { name: 'Gỡ ảnh' })).toBeTruthy();
    expect(mockNotify).not.toHaveBeenCalled();
  });

  it('máy chủ từ chối (không phải quản trị): hiện lỗi của máy chủ', async () => {
    mockAuthFetch.mockImplementation(async (_url: string, init?: { method?: string }) =>
      init?.method === 'PUT' ? reply({ message: 'Bạn không có quyền đổi Trợ lý AI của công ty.' }, false) : reply(identity()),
    );
    render(<AssistantIdentityEditor endpoint="/api/platform/v1/assistant-identity" />);
    await waitFor(() => expect((screen.getByLabelText('Tên trợ lý') as HTMLInputElement).disabled).toBe(false));
    fireEvent.change(screen.getByLabelText('Tên trợ lý'), { target: { value: 'X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Bạn không có quyền đổi Trợ lý AI của công ty.');
  });
});

/** @jest-environment jsdom */
import { ASSISTANT_MESSAGE } from '@enterprise-platform/contracts-assistant';
import { act, render, screen } from '@testing-library/react';
import { AssistantPane, assistantFrameSrc, loadAssistantAvailable, resetAssistantAvailableForTest } from './assistant-pane';

const mockFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  authFetch: (...args: unknown[]) => mockFetch(...args),
  useAssistantIdentity: () => ({ name: 'ERP AI', avatarUrl: null }),
  useRealtimeEvent: () => undefined,
}));

describe('tab Trợ lý AI trong khung chat', () => {
  beforeEach(() => {
    resetAssistantAvailableForTest();
    mockFetch.mockReset();
  });

  it('chỉ có khi danh mục phân hệ có Trợ lý đang bật; tải một lần cho cả trang', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ modules: [{ key: 'assistant', entitlementStatus: 'active' }] }) });
    await expect(loadAssistantAvailable()).resolves.toBe(true);
    await expect(loadAssistantAvailable()).resolves.toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    resetAssistantAvailableForTest();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ modules: [{ key: 'assistant', entitlementStatus: 'suspended' }, { key: 'hrm', entitlementStatus: 'active' }] }) });
    await expect(loadAssistantAvailable()).resolves.toBe(false);
  });

  it('lỗi mạng: coi như không có, lần sau thử lại', async () => {
    mockFetch.mockRejectedValueOnce(new Error('mạng'));
    await expect(loadAssistantAvailable()).resolves.toBe(false);
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ modules: [{ key: 'assistant', entitlementStatus: 'active' }] }) });
    await expect(loadAssistantAvailable()).resolves.toBe(true);
  });

  it('nhúng đúng khung chat của Trợ lý (cùng địa chỉ với nút ở thanh đầu trang), báo trang đang mở', () => {
    expect(assistantFrameSrc('/modules/hrm/approvals?request=1#x')).toBe('/modules/assistant/?embed=1&page=%2Fmodules%2Fhrm%2Fapprovals%3Frequest%3D1%23x');
    window.history.replaceState(null, '', '/desktop/chat?tab=assistant');
    render(<AssistantPane hidden={false} />);
    const frame = screen.getByTitle('ERP AI') as HTMLIFrameElement;
    expect(frame.getAttribute('src')).toBe(assistantFrameSrc('/desktop/chat?tab=assistant'));
  });

  it('chỉ nhận "close" từ đúng khung Trợ lý cùng gốc', () => {
    const onClose = jest.fn();
    render(<AssistantPane hidden={false} onClose={onClose} />);
    const frame = screen.getByTitle('ERP AI') as HTMLIFrameElement;
    // Khác nguồn (cửa sổ khác) hay khác gốc: bỏ.
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: ASSISTANT_MESSAGE.close }, origin: window.location.origin, source: window }));
      window.dispatchEvent(new MessageEvent('message', { data: { type: ASSISTANT_MESSAGE.close }, origin: 'https://evil.test', source: frame.contentWindow }));
    });
    expect(onClose).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: ASSISTANT_MESSAGE.close }, origin: window.location.origin, source: frame.contentWindow }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

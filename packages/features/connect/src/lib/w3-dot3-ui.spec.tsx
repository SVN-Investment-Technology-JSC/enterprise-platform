/** @jest-environment jsdom */
import type { CustomerGroupOptions } from '@enterprise-platform/contracts-connect';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CustomerDirectoryPicker, directorySummary } from './group-w3-sections';
import { NewCustomerGroupSheet, staffPeople } from './new-customer-group';

jest.mock('./connect-realtime', () => ({ useConnectRealtime: () => undefined }));

function mockFetch(route: (url: string, method: string) => unknown) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  globalThis.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body as string) : undefined });
    const value = route(url, method);
    const response = { ok: true, status: value === undefined ? 204 : 200, json: async () => value, clone: () => response } as unknown as Response;
    return response;
  }) as unknown as typeof fetch;
  return calls;
}

describe('Đợt 3: khách tạo nhóm thấy người phụ trách và danh bạ', () => {
  const options: CustomerGroupOptions = {
    allowed: true, reason: null, tenantName: 'ABC', companyName: 'Minh Phát', maxMembers: 50, canInvite: false, colleagues: [],
    staff: [{ id: 's1', displayName: 'Anh Bình' }],
    owner: { id: 'o1', displayName: 'Chị Lan', jobTitle: 'Sale', unitName: 'Kinh doanh' },
    directory: [{ id: 'd1', displayName: 'Anh Tú', jobTitle: 'Kế toán công nợ', unitName: 'Kế toán' }],
    canAskOwner: true,
  };

  it('gộp người đang trao đổi, người phụ trách, danh bạ (chức danh · phòng ban), không trùng', () => {
    expect(staffPeople(options).map((p) => [p.id, p.sub])).toEqual([['s1', null], ['o1', 'Người phụ trách'], ['d1', 'Kế toán công nợ · Kế toán']]);
    expect(staffPeople({ ...options, owner: null, directory: undefined })).toHaveLength(1);
  });

  it('"Thêm người" tạo nhóm với người phụ trách (askOwner); danh bạ chọn được', async () => {
    const calls = mockFetch((url) => (url.endsWith('/groups/new-options') ? options : url.endsWith('/groups') ? { id: 'g1' } : undefined));
    const onCreated = jest.fn();
    render(<NewCustomerGroupSheet meName="Anh Hùng" onClose={() => undefined} onCreated={onCreated} />);
    expect(await screen.findByText('Chị Lan')).toBeTruthy();
    expect(screen.getByText(/Kế toán công nợ · Kế toán/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tên nhóm'), { target: { value: 'Công nợ' } });
    fireEvent.click(screen.getByLabelText('Chọn Anh Tú'));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm người' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'g1' }));
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ title: 'Công nợ', staffIds: ['s1', 'o1', 'd1'], askOwner: true });
  });

  it('không có người phụ trách (hoặc công ty ẩn): vẫn có "Thêm người", gửi askOwner để Hộp thư chung nhận', async () => {
    const calls = mockFetch((url) => (url.endsWith('/groups/new-options') ? { ...options, owner: null, askVia: 'inbox' } : url.endsWith('/groups') ? { id: 'g2' } : undefined));
    const onCreated = jest.fn();
    render(<NewCustomerGroupSheet meName="Anh Hùng" onClose={() => undefined} onCreated={onCreated} />);
    fireEvent.change(await screen.findByLabelText('Tên nhóm'), { target: { value: 'Báo giá' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm người' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ id: 'g2' }));
    expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ title: 'Báo giá', staffIds: ['s1'], askOwner: true });
  });

  it('cài đặt "Danh bạ cho khách": tóm tắt, chọn phòng ban/người có ô tìm, lưu', async () => {
    expect(directorySummary({ customerDirectory: { unitIds: [], userIds: [] } })).toBe('Chưa chọn');
    expect(directorySummary({ customerDirectory: { unitIds: ['u1', 'u2'], userIds: ['p1'] } })).toBe('2 phòng ban · 1 người');
    mockFetch(() => ({ units: [{ id: 'u1', name: 'Kế toán', parentId: null }, { id: 'u2', name: 'Kinh doanh', parentId: null }], people: [{ id: 'p1', displayName: 'Anh Tú', jobTitle: 'Kế toán công nợ', unitName: 'Kế toán' }] }));
    const onSave = jest.fn();
    render(<CustomerDirectoryPicker value={{ unitIds: [], userIds: [] }} onClose={() => undefined} onSave={onSave} />);
    expect(await screen.findByText('Kinh doanh')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Tìm phòng ban hoặc nhân viên'), { target: { value: 'ke toan' } });
    expect(screen.queryByText('Kinh doanh')).toBeNull();
    fireEvent.click(screen.getByLabelText('Chọn Kế toán'));
    fireEvent.click(screen.getByLabelText('Chọn Anh Tú'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    });
    expect(onSave).toHaveBeenCalledWith({ unitIds: ['u1'], userIds: ['p1'] });
  });
});

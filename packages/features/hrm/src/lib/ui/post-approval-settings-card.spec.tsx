/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { hrmFetch } from '../hrm-api';
import { PostApprovalSettingsCard } from './post-approval-settings-card';

jest.mock('../hrm-api', () => ({ hrmFetch: jest.fn() }));
const fetchMock = hrmFetch as jest.MockedFunction<typeof hrmFetch>;

describe('công tắc cho phép sửa sau khi duyệt', () => {
  it('hiện từng loại đơn, tắt một loại thì gửi đúng loại và giá trị mới', async () => {
    let state = [
      { requestKind: 'leave', approversMayEdit: true },
      { requestKind: 'ot', approversMayEdit: true },
    ];
    fetchMock.mockImplementation((async (_path: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body));
        state = state.map((i) => (i.requestKind === body.requestKind ? { ...i, approversMayEdit: body.approversMayEdit } : i));
      }
      return { data: { items: state } };
    }) as never);
    render(<PostApprovalSettingsCard />);
    const box = (await screen.findByLabelText(/Làm thêm giờ/)) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect((screen.getByLabelText(/Làm thêm giờ/) as HTMLInputElement).checked).toBe(false));
    const put = fetchMock.mock.calls.find((c) => (c[1] as RequestInit | undefined)?.method === 'PUT');
    expect(JSON.parse(String((put?.[1] as RequestInit).body))).toEqual({ requestKind: 'ot', approversMayEdit: false });
    expect((screen.getByLabelText(/Nghỉ phép/) as HTMLInputElement).checked).toBe(true);
  });
});

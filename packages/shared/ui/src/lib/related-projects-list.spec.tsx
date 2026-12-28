/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import { RelatedProjectsList, relatedProjectHref } from './related-projects-list';

const mockAuthFetch = jest.fn();
jest.mock('./auth-fetch', () => ({ authFetch: (...args: unknown[]) => mockAuthFetch(...args) }));

const reply = (status: number, body: unknown = {}) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('RelatedProjectsList (Dự án liên quan, chỉ đọc)', () => {
  beforeEach(() => mockAuthFetch.mockReset());

  it('hiện dự án và công việc đã gắn, đọc tra ngược của Không gian làm việc theo loại + id', async () => {
    mockAuthFetch.mockResolvedValue(
      reply(200, {
        items: [
          { id: 'l1', entityType: 'project', entityId: 'p1', projectId: 'p1', projectCode: 'DA01', projectName: 'Thí nghiệm A' },
          { id: 'l2', entityType: 'work_item', entityId: 'w1', entityLabel: 'Lấy mẫu dầu', projectId: 'p2', projectCode: 'DA02', projectName: 'Lọc dầu' },
        ],
      }),
    );
    render(<RelatedProjectsList kind="finance.receipt" objectId="v 1" />);
    expect(await screen.findByText('DA01 · Thí nghiệm A')).toBeTruthy();
    expect(screen.getByText('Lấy mẫu dầu')).toBeTruthy();
    expect(mockAuthFetch.mock.calls[0]?.[0]).toBe('/api/workspace/v1/related-objects/by-object?kind=finance.receipt&objectId=v%201');
    expect(screen.getByRole('link', { name: 'DA02 · Lọc dầu' }).getAttribute('href')).toBe(
      relatedProjectHref({ entityType: 'work_item', entityId: 'w1', projectId: 'p2' }),
    );
  });

  it('không có liên kết, không dùng được Dự án (403) hay máy chủ cũ (404): không vẽ gì', async () => {
    for (const response of [reply(200, { items: [] }), reply(403), reply(404)]) {
      mockAuthFetch.mockResolvedValueOnce(response);
      const { container, unmount } = render(<RelatedProjectsList kind="inventory.issue" objectId="d1" />);
      await waitFor(() => expect(mockAuthFetch).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(container.innerHTML).toBe('');
      unmount();
      mockAuthFetch.mockClear();
    }
  });

  it('lỗi máy chủ: báo một dòng', async () => {
    mockAuthFetch.mockResolvedValue(reply(500));
    render(<RelatedProjectsList kind="hrm.leave-request" objectId="r1" />);
    expect(await screen.findByText('Không tải được dự án liên quan.')).toBeTruthy();
  });
});

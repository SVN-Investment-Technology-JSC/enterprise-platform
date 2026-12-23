/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { placementHref, useContractPlacements, type RelatedPlacementLite } from './related-projects';
import { RelatedProjectsPanel } from './related-projects-panel';

const mockFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  authFetch: (...args: unknown[]) => mockFetch(...args),
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../crm-api', () => ({ errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback }));

const placement = (extra: Partial<RelatedPlacementLite> = {}): RelatedPlacementLite => ({
  id: 'r1',
  entityType: 'project',
  entityId: 'p1',
  projectId: 'p1',
  projectCode: 'DA-1',
  projectName: 'Nhà máy A',
  canRemove: true,
  createdByName: 'Nguyễn An',
  createdAt: '2026-12-01T00:00:00Z',
  ...extra,
});
const reply = (status: number, body: unknown = {}) => ({ ok: status < 400, status, json: async () => body });
const calls = (method: string) => mockFetch.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === method);

function Host() {
  const { placements, reload } = useContractPlacements('k1');
  return (
    <>
      <output>{placements.state}</output>
      <RelatedProjectsPanel contractId="k1" placements={placements} onReload={reload} />
    </>
  );
}

function serve(items: readonly RelatedPlacementLite[]) {
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return reply(201);
    if (init?.method === 'DELETE') return reply(204);
    if (url.includes('/by-object')) return reply(200, { items });
    if (url.includes('/work-items')) return reply(200, { items: [{ id: 'w1', code: 'CV-1', title: 'Lắp tủ điện' }] });
    return reply(200, { items: [{ id: 'p1', code: 'DA-1', name: 'Nhà máy A' }] });
  });
}
beforeEach(() => mockFetch.mockReset());

// antd Table cần ResizeObserver, matchMedia và getComputedStyle có tham số thứ hai; jsdom thiếu cả hai.
beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe = jest.fn();
    unobserve = jest.fn();
    disconnect = jest.fn();
  } as unknown as typeof ResizeObserver;
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
    addListener: jest.fn(),
    removeListener: jest.fn(),
  })) as unknown as typeof window.matchMedia;
  const original = window.getComputedStyle.bind(window);
  window.getComputedStyle = ((element: Element) => original(element)) as typeof window.getComputedStyle;
});

async function choose(dialog: HTMLElement, placeholder: string, option: RegExp) {
  fireEvent.click(within(dialog).getByPlaceholderText(placeholder));
  fireEvent.click(await screen.findByRole('option', { name: option }));
}

describe('tab Liên quan của hợp đồng', () => {
  it('hiện dự án, công việc đang gắn; chỉ liên kết được gỡ mới có nút Gỡ', async () => {
    serve([placement(), placement({ id: 'r2', entityType: 'work_item', entityId: 'w1', entityLabel: 'CV-1 Lắp tủ điện', canRemove: false })]);
    render(<Host />);
    expect(await screen.findByText('CV-1 Lắp tủ điện')).toBeTruthy();
    expect(screen.getAllByText('DA-1 · Nhà máy A')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Gỡ liên kết' })).toHaveLength(1);
    expect(mockFetch.mock.calls[0][0]).toBe('/api/workspace/v1/related-objects/by-object?kind=crm.contract&objectId=k1');
  });

  it('không vào được Không gian làm việc (403): ẩn', async () => {
    mockFetch.mockResolvedValue(reply(403, { message: 'Không có quyền' }));
    render(<Host />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText('hidden')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lỗi tạm thời: báo lỗi và thử lại được', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('network'));
    render(<Host />);
    expect((await screen.findByRole('alert')).textContent).toContain('Không kết nối được Không gian làm việc');
    serve([placement()]);
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'));
    expect(await screen.findByText('DA-1 · Nhà máy A')).toBeTruthy();
  });

  it.each([
    ['dự án', false, '/api/workspace/v1/projects/p1/related-objects'],
    ['công việc', true, '/api/workspace/v1/work-items/w1/related-objects'],
  ])('gắn vào %s', async (_label, withWorkItem, url) => {
    serve([]);
    render(<Host />);
    fireEvent.click(await screen.findByRole('button', { name: /Gắn dự án, công việc/ }));
    const dialog = await screen.findByRole('dialog', { name: /Gắn dự án, công việc/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gắn' }));
    expect(dialog.textContent).toContain('Vui lòng chọn dự án.');
    await choose(dialog, 'Chọn dự án', /Nhà máy A/);
    if (withWorkItem) await choose(dialog, 'Cả dự án', /Lắp tủ điện/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Gắn' }));
    await waitFor(() => expect(calls('POST')).toHaveLength(1));
    expect(calls('POST')[0][0]).toBe(url);
    expect(JSON.parse(calls('POST')[0][1].body)).toEqual({ kind: 'crm.contract', objectId: 'k1' });
  });

  it('đường dẫn mở dự án, công việc', () => {
    expect(placementHref(placement())).toBe('/modules/workspace?project=p1#projects/project/p1');
    expect(placementHref(placement({ entityType: 'work_item', entityId: 'w1' }))).toBe('/modules/workspace?project=p1#projects/work-item/w1');
  });
});

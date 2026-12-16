/**
 * @jest-environment jsdom
 */
import type { OpportunityDetail } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EstimatePanel } from './estimate-panel';

jest.mock('../sales.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));
jest.mock('../ui', () => ({
  Card: ({ title, extra, children }: { title: string; extra: unknown; children: unknown }) => (
    <section aria-label={title}>
      {extra as never}
      {children as never}
    </section>
  ),
  InfoList: ({ children }: { children: unknown }) => <dl>{children as never}</dl>,
  InfoItem: ({ label, children }: { label: string; children: unknown }) => (
    <div>
      <dt>{label}</dt>
      <dd>{children as never}</dd>
    </div>
  ),
  Callout: ({ title, children }: { title: string; children: unknown }) => (
    <aside>
      <b>{title}</b>
      {children as never}
    </aside>
  ),
}));
jest.mock('../components/crm-ui', () => ({
  CrmDialog: ({ children, onSubmit }: { children: unknown; onSubmit: () => void }) => (
    <div role="dialog">
      {children as never}
      <button type="button" onClick={onSubmit}>
        Lưu
      </button>
    </div>
  ),
  Field: ({ label, children }: { label: string; children: unknown }) => (
    <label>
      {label}
      {children as never}
    </label>
  ),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  VnNumberInput: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <input value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
const mockUpdate = jest.fn();
jest.mock('../crm-api', () => ({
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message ?? fallback,
  updateOpportunity: (...args: unknown[]) => mockUpdate(...args),
}));

const opportunity = { id: 'o1', name: 'Dự án A', version: 3, estimateTotalValue: 900, estimateCostValue: 600, latestBusinessPlan: null } as unknown as OpportunityDetail;

describe('EstimatePanel: giá vốn dự kiến theo quyền xem giá vốn', () => {
  beforeEach(() => jest.clearAllMocks());

  it('có quyền: hiện giá vốn dự kiến, lợi nhuận và đối chiếu', () => {
    render(<EstimatePanel opportunity={opportunity} canEdit costVisible onSaved={() => undefined} />);
    expect(screen.getByText('Giá vốn dự kiến')).toBeTruthy();
    expect(screen.getByText('Lợi nhuận dự kiến')).toBeTruthy();
  });

  it('không có quyền: không hiện giá vốn, lợi nhuận, đối chiếu; vẫn thấy tổng giá trị dự toán', () => {
    render(<EstimatePanel opportunity={{ ...opportunity, estimateCostValue: null }} canEdit costVisible={false} onSaved={() => undefined} />);
    expect(screen.queryByText('Giá vốn dự kiến')).toBeNull();
    expect(screen.queryByText('Lợi nhuận dự kiến')).toBeNull();
    expect(screen.getByText('Tổng giá trị dự toán')).toBeTruthy();
  });

  it('không có quyền: hộp sửa dự toán không có ô giá vốn và không gửi estimateCostValue (server giữ giá trị đang lưu)', async () => {
    mockUpdate.mockResolvedValue(opportunity);
    render(<EstimatePanel opportunity={{ ...opportunity, estimateCostValue: null }} canEdit costVisible={false} onSaved={() => undefined} />);
    fireEvent.click(screen.getByText(/Sửa dự toán/));
    expect(screen.queryByText(/Giá vốn dự kiến của dự toán/)).toBeNull();
    fireEvent.click(screen.getByText('Lưu'));
    await waitFor(() => expect(mockUpdate).toHaveBeenCalled());
    expect(mockUpdate.mock.calls[0]?.[1]).not.toHaveProperty('estimateCostValue');
  });
});

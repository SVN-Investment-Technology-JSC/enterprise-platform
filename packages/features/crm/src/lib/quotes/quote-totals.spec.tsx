/**
 * @jest-environment jsdom
 */
import { cleanup, render, screen } from '@testing-library/react';
import { fixtureLine, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { QuoteTotals } from './quote-totals';

jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

afterEach(cleanup);

const withTotals = (marginPercent: number | null) => ({ ...fixtureVersion().totals, estCost: 0, profit: 1_000_000, marginPercent });

describe('QuoteTotals: biên lợi nhuận', () => {
  it('mọi dòng đã có giá vốn: hiện biên, không có cảnh báo', () => {
    render(<QuoteTotals version={{ ...fixtureVersion(), costHidden: false, lines: [fixtureLine({ estUnitCost: 400_000 })], totals: withTotals(55) }} />);
    expect(screen.getByText(/\(biên 55/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('còn dòng chưa có giá vốn: không hiện biên 100%, có cảnh báo', () => {
    render(<QuoteTotals version={{ ...fixtureVersion(), costHidden: false, lines: [fixtureLine({ estUnitCost: null })], totals: withTotals(100) }} />);
    expect(screen.queryByText(/\(biên/)).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('chưa có giá vốn');
  });

  it('người không được xem giá vốn thì không thấy biên lẫn cảnh báo', () => {
    render(<QuoteTotals version={{ ...fixtureVersion(), costHidden: true, lines: [fixtureLine({ estUnitCost: null })], totals: withTotals(100) }} />);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByText(/\(biên/)).toBeNull();
  });
});

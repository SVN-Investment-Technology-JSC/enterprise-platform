/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import { fixtureLine, fixtureVersion } from '../quote-layout/quote-layout.fixtures';
import { QuoteTotals } from './quote-totals';

jest.mock('./quote-workspace.module.scss', () => ({ __esModule: true, default: new Proxy({}, { get: (_t, key) => String(key) }) }));

describe('QuoteTotals: E-03 thiếu giá vốn', () => {
  it('còn dòng hàng chưa có giá vốn: không báo biên 100%, hiện cảnh báo ngắn', () => {
    const base = fixtureVersion();
    const version = {
      ...base,
      totals: { ...base.totals, marginPercent: 100, profit: base.totals.netAmount },
      lines: [fixtureLine({ estUnitCost: null, estCost: 0, margin: null })],
    };
    render(<QuoteTotals version={version} />);
    expect(screen.getByText('Chưa đủ giá vốn để tính biên')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toContain('1 dòng hàng chưa có giá vốn');
    expect(screen.queryByText(/biên 100/)).toBeNull();
  });

  it('đủ giá vốn: hiện lợi nhuận và biên như cũ', () => {
    const base = fixtureVersion();
    const version = { ...base, totals: { ...base.totals, marginPercent: 22.2, profit: 400_000 }, lines: [fixtureLine()] };
    render(<QuoteTotals version={version} />);
    expect(screen.getByText(/biên 22,2/)).toBeTruthy();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

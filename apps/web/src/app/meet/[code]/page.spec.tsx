import { render, screen } from '@testing-library/react';
import MeetingPage from './page';

jest.mock('@enterprise-platform/feature-chat', () => ({
  MeetingApp: ({ code, org }: { code: string; org?: string }) => (
    <div>
      họp {code}
      {org ? ` khách ${org}` : ''}
    </div>
  ),
}));

describe('trang /meet/<mã>', () => {
  it('truyền mã trong đường dẫn cho trang họp', async () => {
    render(await MeetingPage({ params: Promise.resolve({ code: 'k7m2x9qp4t' }), searchParams: Promise.resolve({}) }));
    expect(screen.getByText('họp k7m2x9qp4t')).toBeTruthy();
  });

  it('link khách: truyền cả mã công ty (?org=) để khách vào họp không cần đăng nhập', async () => {
    render(await MeetingPage({ params: Promise.resolve({ code: 'k7m2x9qp4t' }), searchParams: Promise.resolve({ org: 'abc' }) }));
    expect(screen.getByText('họp k7m2x9qp4t khách abc')).toBeTruthy();
  });
});

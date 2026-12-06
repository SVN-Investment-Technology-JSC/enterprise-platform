import { render, screen } from '@testing-library/react';
import MeetingPage from './page';

jest.mock('@enterprise-platform/feature-chat', () => ({ MeetingApp: ({ code }: { code: string }) => <div>họp {code}</div> }));

describe('trang /meet/<mã>', () => {
  it('truyền mã trong đường dẫn cho trang họp', async () => {
    render(await MeetingPage({ params: Promise.resolve({ code: 'k7m2x9qp4t' }) }));
    expect(screen.getByText('họp k7m2x9qp4t')).toBeTruthy();
  });
});

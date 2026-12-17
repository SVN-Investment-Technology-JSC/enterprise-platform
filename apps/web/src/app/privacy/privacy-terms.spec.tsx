import { render, screen } from '@testing-library/react';
import PrivacyPage from './page';
import TermsPage from '../terms/page';

describe('trang pháp lý công khai', () => {
  it('Chính sách riêng tư có phần Google Drive và câu Sử dụng giới hạn của Google', () => {
    render(<PrivacyPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Chính sách riêng tư' })).toBeTruthy();
    expect(screen.getByText(/Kết nối Google Drive cá nhân/)).toBeTruthy();
    expect(screen.getByText(/Google API Services User Data Policy, including the Limited Use requirements/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Chính sách dữ liệu người dùng của Dịch vụ API Google/ }).getAttribute('href')).toBe(
      'https://developers.google.com/terms/api-services-user-data-policy',
    );
  });

  it('Điều khoản sử dụng trỏ về Chính sách riêng tư và hai trang liên kết chéo trong thanh điều hướng', () => {
    render(<TermsPage />);
    expect(screen.getByRole('heading', { level: 1, name: 'Điều khoản sử dụng' })).toBeTruthy();
    expect(screen.getAllByRole('link', { name: 'Chính sách riêng tư' }).length).toBeGreaterThan(0);
  });

  it('có email liên hệ khi đặt biến môi trường, không có thì không hiện dòng email', () => {
    const old = process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'];
    delete process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'];
    const { unmount } = render(<PrivacyPage />);
    expect(screen.queryByText(/mailto/)).toBeNull();
    expect(document.querySelector('a[href^="mailto:"]')).toBeNull();
    unmount();
    process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'] = 'privacy@example.test';
    render(<PrivacyPage />);
    expect(document.querySelector('a[href="mailto:privacy@example.test"]')).not.toBeNull();
    if (old === undefined) delete process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'];
    else process.env['NEXT_PUBLIC_LEGAL_CONTACT_EMAIL'] = old;
  });
});

import { render, screen } from '@testing-library/react';
import { APP_STORE_URL, GOOGLE_PLAY_URL, MobileAppLinks } from './mobile-app-links';

describe('MobileAppLinks', () => {
  it('có đúng hai liên kết tải app, mở ở tab mới và không lộ trang gốc', () => {
    render(<MobileAppLinks />);
    expect(screen.getByText('Cài đặt ứng dụng trên điện thoại')).toBeTruthy();
    const play = screen.getByRole('link', { name: /Google Play/ });
    const apple = screen.getByRole('link', { name: /App Store/ });
    expect(play.getAttribute('href')).toBe(GOOGLE_PLAY_URL);
    expect(apple.getAttribute('href')).toBe(APP_STORE_URL);
    for (const link of [play, apple]) {
      expect(link.getAttribute('target')).toBe('_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    }
  });

  it('liên kết đúng gói và mã app đã chốt', () => {
    expect(GOOGLE_PLAY_URL).toBe('https://play.google.com/store/apps/details?id=com.savina.enterprise.platform');
    expect(APP_STORE_URL).toBe('https://apps.apple.com/app/svn-erp/id6833822060');
  });
});

import { DESKTOP_CHAT_PATH, safeDesktopNext } from './desktop-devices';

const ID = '6e62ba50-1fee-405e-8e12-6eaee0603849';

describe('safeDesktopNext (đường dẫn đích của phiên web trợ lý)', () => {
  it.each([
    '/desktop/chat',
    '/desktop/chat?tab=work&work=abc',
    `/modules/procedure/desktop/xu-ly/${ID}?embed=1`,
    `/modules/workspace/desktop/cong-viec/${ID}`,
    `/modules/workspace/desktop/cong-viec/${ID}?embed=1`,
    `/modules/workspace/desktop/cong-viec/${ID}#x`,
  ])('cho qua %s', (value) => {
    expect(safeDesktopNext(value)).toBe(value);
  });

  it.each([
    undefined,
    null,
    'https://evil.test',
    '//evil.test/desktop/chat',
    '/dashboard',
    '/desktop/chatx',
    '/desktop/cong-viec/6e62ba50-1fee-405e-8e12-6eaee0603849',
    '/modules/workspace/desktop/cong-viec/',
    '/modules/workspace/desktop/cong-viec/x',
    `/modules/workspace/desktop/cong-viec/${ID}/../../account`,
    `/modules/workspace/desktop/cong-viec/${ID}x/y`,
    '/modules/workspace/desktop/cong-viec/..%2F..',
    '/modules/workspace/other',
    `/modules/workspace/desktop/cong-viec/${ID}\\x`,
    `/modules/workspace/desktop/cong-viec/${ID}\n`,
    `/modules/workspace/desktop/cong-viec/${ID}?${'a'.repeat(300)}`,
  ])('đưa về trang chat với %p', (value) => {
    expect(safeDesktopNext(value)).toBe(DESKTOP_CHAT_PATH);
  });
});

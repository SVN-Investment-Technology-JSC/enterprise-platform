/** @jest-environment jsdom */
import { authFetch } from '@enterprise-platform/shared-ui';
import { nasTrail, parseNasLink, previewNasLink, resetNasLinkCache } from './nas-link';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));

const ORIGIN = 'https://erp.example.vn';
const fetchMock = authFetch as jest.Mock;
const json = (body: unknown, ok = true) => ({ ok, json: async () => body });

describe('nhận diện liên kết Kho NAS trong tin (khớp parseNasLink của contracts-shared)', () => {
  it('nhận liên kết cùng gốc, giải mã chữ có dấu, dấu cách; bỏ path = gốc thư mục chia sẻ', () => {
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG/H%C4%90%2001.pdf`, ORIGIN)).toEqual({
      share: 'SAVINA',
      path: '01. HỢP ĐỒNG/HĐ 01.pdf',
    });
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas?share=PH%C3%92NG%20OM`, ORIGIN)).toEqual({ share: 'PHÒNG OM', path: '' });
    expect(parseNasLink(`${ORIGIN}/modules/shared/nas/?share=X&path=a%2Fb%2F`, ORIGIN)).toEqual({ share: 'X', path: 'a/b' });
  });

  it('không nhận: khác gốc, sai đường dẫn, thiếu share, path traversal, ký tự điều khiển, mã hoá hỏng, giao thức lạ', () => {
    for (const bad of [
      `https://khac.example.vn/modules/shared/nas?share=X`,
      `${ORIGIN}/modules/shared?share=X`,
      `${ORIGIN}/modules/shared/nasx?share=X`,
      `${ORIGIN}/modules/shared/nas`,
      `${ORIGIN}/modules/shared/nas?share=X&path=../Y`,
      `${ORIGIN}/modules/shared/nas?share=X&path=a/./b`,
      `${ORIGIN}/modules/shared/nas?share=X&path=a%5Cb`,
      `${ORIGIN}/modules/shared/nas?share=X&path=a%00b`,
      `${ORIGIN}/modules/shared/nas?share=X&path=%E0%A4%A`,
      `${ORIGIN}/modules/shared/nas?share=..`,
      `${ORIGIN}/modules/shared/nas?share=a%2Fb`,
      `javascript:alert(1)`,
      `ftp://erp.example.vn/modules/shared/nas?share=X`,
    ]) {
      expect(parseNasLink(bad, ORIGIN)).toBeUndefined();
    }
  });

  it('dòng đường dẫn rút gọn', () => {
    expect(nasTrail('SAVINA', '01. HỢP ĐỒNG 2025')).toBe('SAVINA › 01. HỢP ĐỒNG 2025');
    expect(nasTrail('SAVINA', '')).toBe('SAVINA');
    expect(nasTrail('SAVINA', 'A/B/C/D')).toBe('SAVINA › … › C › D');
  });
});

describe('previewNasLink: nhớ ngắn, gộp lần hỏi trùng, giới hạn đồng thời, lỗi không nhớ', () => {
  beforeEach(() => {
    resetNasLinkCache();
    fetchMock.mockReset();
  });

  it('hỏi đúng API với share, path; hai lần hỏi cùng liên kết chỉ gọi máy chủ một lần', async () => {
    fetchMock.mockResolvedValue(json({ status: 'ok', name: 'a.pdf' }));
    const target = { share: 'SAVINA', path: 'A/Báo giá.pdf' };
    const [first, second] = await Promise.all([previewNasLink(target), previewNasLink(target)]);
    expect(first).toEqual({ status: 'ok', name: 'a.pdf' });
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'https://x');
    expect(url.pathname).toBe('/api/shared/v1/nas/link-preview');
    expect(url.searchParams.get('share')).toBe('SAVINA');
    expect(url.searchParams.get('path')).toBe('A/Báo giá.pdf');
  });

  it('lỗi mạng hoặc máy chủ lỗi trả undefined và không nhớ (lần sau hỏi lại)', async () => {
    fetchMock.mockResolvedValueOnce(json({}, false)).mockRejectedValueOnce(new Error('mạng')).mockResolvedValueOnce(json({ status: 'no_access' }));
    const target = { share: 'S', path: 'x' };
    await expect(previewNasLink(target)).resolves.toBeUndefined();
    await expect(previewNasLink(target)).resolves.toBeUndefined();
    await expect(previewNasLink(target)).resolves.toEqual({ status: 'no_access' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('tối đa 3 lần hỏi cùng lúc khi có nhiều liên kết', async () => {
    let inFlight = 0;
    let peak = 0;
    const releases: (() => void)[] = [];
    fetchMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          inFlight += 1;
          peak = Math.max(peak, inFlight);
          releases.push(() => {
            inFlight -= 1;
            resolve(json({ status: 'ok' }));
          });
        }),
    );
    const all = Promise.all(Array.from({ length: 8 }, (_, index) => previewNasLink({ share: 'S', path: `f${index}` })));
    for (let round = 0; round < 20 && releases.length < 8; round += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      releases.splice(0).forEach((release) => release());
    }
    await all;
    expect(peak).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(8);
  });
});

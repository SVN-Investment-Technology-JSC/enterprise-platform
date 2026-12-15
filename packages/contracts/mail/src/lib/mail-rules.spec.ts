import {
  defaultMailPort,
  isMailAddress,
  mailDisplayName,
  mailDomainOf,
  mailFrameDocument,
  mailSettingsProblem,
  normalizeMailSubject,
  splitMailAddresses,
  suggestMailServers,
  conversationKey,
  MAIL_CATEGORIES,
} from './mail-rules.js';
import type { SaveMailServerSettingsRequest } from './mail-contracts.js';

const valid: SaveMailServerSettingsRequest = {
  enabled: true,
  imap: { host: 'mail.congty.vn', port: 993, security: 'ssl' },
  smtp: { host: 'mail.congty.vn', port: 465, security: 'ssl' },
  emailDomain: 'congty.vn',
  tlsServername: '',
  usernameMode: 'email',
  allowInvalidCertificate: false,
  maxAttachmentMb: 20,
  maxAccountsPerUser: 10,
  allowServerOverride: false,
  saveSentCopy: true,
};

describe('mail rules', () => {
  it('nhận địa chỉ email hợp lệ và tách tên miền', () => {
    expect(isMailAddress('ten@posotec.vn')).toBe(true);
    expect(isMailAddress('ten@localhost')).toBe(false);
    expect(isMailAddress('a b@c.vn')).toBe(false);
    expect(mailDomainOf('Ten@SavinaJSC.com')).toBe('savinajsc.com');
    expect(mailDomainOf('khong-hop-le')).toBe('');
  });

  it('gợi ý máy chủ mail.{tên miền} với cổng SSL, chưa đoán khi thiếu tên miền', () => {
    expect(suggestMailServers('posotec.vn')).toEqual({
      imap: { host: 'mail.posotec.vn', port: 993, security: 'ssl' },
      smtp: { host: 'mail.posotec.vn', port: 465, security: 'ssl' },
    });
    expect(suggestMailServers('').imap.host).toBe('');
    expect(defaultMailPort('smtp', 'starttls')).toBe(587);
    expect(defaultMailPort('imap', 'starttls')).toBe(143);
  });

  it('kiểm cấu hình máy chủ', () => {
    expect(mailSettingsProblem(valid)).toBeUndefined();
    expect(mailSettingsProblem({ ...valid, imap: { ...valid.imap, host: '' } })).toContain('IMAP');
    expect(mailSettingsProblem({ ...valid, smtp: { ...valid.smtp, host: 'https://mail.x.vn/' } })).toContain('SMTP');
    expect(mailSettingsProblem({ ...valid, imap: { ...valid.imap, port: 70000 } })).toContain('Cổng');
    expect(mailSettingsProblem({ ...valid, maxAttachmentMb: 500 })).toContain('MB');
    expect(mailSettingsProblem({ ...valid, maxAccountsPerUser: 0 })).toContain('hộp thư');
    expect(mailSettingsProblem({ ...valid, tlsServername: 'a b' })).toContain('chứng chỉ');
  });

  it('tách danh sách địa chỉ, bỏ trùng, nhận dạng "Tên <địa chỉ>"', () => {
    expect(splitMailAddresses('a@x.vn; B <b@x.vn>, a@X.vn\nc@x.vn')).toEqual(['a@x.vn', 'b@x.vn', 'c@x.vn']);
  });

  it('chủ đề trả lời / chuyển tiếp không lặp tiền tố', () => {
    expect(normalizeMailSubject('Báo giá', 'Re')).toBe('Re: Báo giá');
    expect(normalizeMailSubject('RE: Báo giá', 'Re')).toBe('RE: Báo giá');
    expect(normalizeMailSubject('Fwd: x', 'Fwd')).toBe('Fwd: x');
    expect(mailDisplayName({ name: '', address: 'a@x.vn' })).toBe('a@x.vn');
  });

  it('tài liệu iframe có CSP chặn tải ngoài, ảnh ngoài chỉ khi cho phép', () => {
    expect(mailFrameDocument('<p>a</p>', false)).toContain("img-src data:;");
    expect(mailFrameDocument('<p>a</p>', false)).toContain("default-src 'none'");
    expect(mailFrameDocument('<p>a</p>', true)).toContain('img-src data: https: http:');
  });

  it('gom hội thoại theo chủ đề, bỏ tiền tố Re/Fwd lặp lại', () => {
    expect(conversationKey('RE: Re: Fwd: Báo giá  tháng 12')).toBe('báo giá tháng 12');
    expect(conversationKey('Trả lời: Chuyển tiếp: Họp')).toBe('họp');
    expect(conversationKey('Report: Q4')).toBe('report: q4');
  });

  it('6 danh mục màu cố định, mã 1..6', () => {
    expect(MAIL_CATEGORIES.map((category) => category.id)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

import { explainMailError } from './mail-errors.js';

describe('explainMailError', () => {
  it('sai mật khẩu trả 422 (không phải 401 để web không đăng xuất)', () => {
    const failure = explainMailError({ authenticationFailed: true }, 'IMAP');
    expect(failure.code).toBe('MAIL_AUTH_FAILED');
    expect(failure.getStatus()).toBe(422);
    expect(explainMailError({ code: 'EAUTH' }, 'SMTP').code).toBe('MAIL_AUTH_FAILED');
  });

  it('lỗi chứng chỉ nêu tên trong chứng chỉ và hướng dẫn cấu hình', () => {
    const failure = explainMailError(
      { code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: "Hostname/IP does not match certificate's altnames: Host: mail.a.vn. is not in the cert's altnames: DNS:*.hosting.vn, DNS:hosting.vn" },
      'IMAP',
    );
    expect(failure.code).toBe('MAIL_CERTIFICATE');
    expect(failure.message).toContain('*.hosting.vn');
    expect(failure.message).toContain('Tên máy chủ trong chứng chỉ');
  });

  it('sai cổng hoặc kiểu bảo mật, không tìm thấy máy chủ, từ chối, hết thời gian', () => {
    expect(explainMailError({ message: 'error:0A00010B:SSL routines::wrong version number' }, 'IMAP').code).toBe('MAIL_TLS_MISMATCH');
    expect(explainMailError({ code: 'ENOTFOUND' }, 'SMTP').message).toContain('Không tìm thấy máy chủ SMTP');
    expect(explainMailError({ code: 'ECONNREFUSED' }, 'IMAP').code).toBe('MAIL_SERVER_UNREACHABLE');
    expect(explainMailError({ code: 'ETIMEDOUT' }, 'IMAP').message).toContain('không phản hồi');
  });

  it('SMTP từ chối thư kèm lý do của máy chủ', () => {
    const failure = explainMailError({ responseCode: 554, response: '554 5.7.1 Spam detected' }, 'SMTP');
    expect(failure.message).toContain('Spam detected');
  });
  it('IMAP NO với mã quen thuộc được dịch sang tiếng Việt; mã lạ giữ câu của máy chủ', () => {
    const same = explainMailError({ responseStatus: 'NO', serverResponseCode: 'ALREADYEXISTS', response: "20 NO [ALREADYEXISTS] Can't rename mailbox to itself (0.001 + 0.000 secs)." }, 'IMAP');
    expect(same.message).toBe('Tên thư mục chưa thay đổi.');
    const exists = explainMailError({ responseStatus: 'NO', response: '21 NO [ALREADYEXISTS] Mailbox already exists' }, 'IMAP');
    expect(exists.message).toBe('Đã có thư mục tên này. Chọn tên khác.');
    expect(explainMailError({ responseStatus: 'NO', response: '5 NO [NONEXISTENT] Mailbox does not exist' }, 'IMAP').message).toContain('Không tìm thấy thư mục');
    const perm = explainMailError({ responseStatus: 'NO', response: '6 NO [NOPERM] Permission denied' }, 'IMAP');
    expect(perm.message).toContain('Không có quyền');
    expect(perm.getStatus()).toBe(403);
    expect(explainMailError({ responseStatus: 'NO', response: '7 NO [OVERQUOTA] Quota exceeded' }, 'IMAP').message).toContain('đầy dung lượng');
    expect(explainMailError({ responseStatus: 'NO', response: '8 NO Something weird' }, 'IMAP').message).toContain('Something weird');
  });
});

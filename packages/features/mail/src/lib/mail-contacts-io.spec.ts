import type { MailContact } from '@enterprise-platform/contracts-mail';
import { contactsFromCsv, contactsFromVcf, contactsToCsv, contactsToVcf, domainOf, parseCsv } from './mail-contacts-io';

const card = (over: Partial<MailContact> = {}): MailContact => ({ id: 'c1', name: 'Trần Bình', emails: ['binh@khach.vn', 'binh2@khach.vn'], phones: ['0901 234 567'], company: 'Công ty, "Khách A"', title: 'Giám đốc', note: 'Dòng 1\nDòng 2', ...over });

describe('danh bạ: nhập/xuất CSV và vCard', () => {
  it('CSV xuất rồi nhập lại giữ nguyên (dấu phẩy, ngoặc kép, xuống dòng trong ô, tiếng Việt)', () => {
    const csv = contactsToCsv([card()]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const [back] = contactsFromCsv(csv);
    expect(back).toMatchObject({ name: 'Trần Bình', emails: ['binh@khach.vn', 'binh2@khach.vn'], phones: ['0901 234 567'], company: 'Công ty, "Khách A"', title: 'Giám đốc', note: 'Dòng 1\nDòng 2' });
  });

  it('nhận CSV kiểu Outlook/Google (họ, tên riêng, nhiều email) và dấu chấm phẩy', () => {
    const outlook = 'First Name,Last Name,E-mail Address,E-mail 2 Address,Mobile Phone,Company,Job Title\nAn,Nguyễn,an@x.vn,an2@x.vn,0988,ABC,Kế toán\n,,,,,,\n';
    expect(contactsFromCsv(outlook)).toEqual([{ name: 'An Nguyễn', emails: ['an@x.vn'], phones: ['0988'], company: 'ABC', title: 'Kế toán', note: '' }]);
    const semi = 'Tên;Email;Điện thoại\nLê Hà;ha@x.vn;0911\n';
    expect(contactsFromCsv(semi)).toEqual([{ name: 'Lê Hà', emails: ['ha@x.vn'], phones: ['0911'], company: '', title: '', note: '' }]);
    expect(parseCsv('a,b\n"x\ny",z').length).toBe(2);
  });

  it('dòng không tên lẫn email bị bỏ; chỉ có email thì lấy email làm tên', () => {
    expect(contactsFromCsv('Tên,Email\n,\nA,\n,b@x.vn\n')).toEqual([
      { name: 'A', emails: [], phones: [], company: '', title: '', note: '' },
      { name: 'b@x.vn', emails: ['b@x.vn'], phones: [], company: '', title: '', note: '' },
    ]);
  });

  it('vCard xuất rồi nhập lại; đọc được N, ORG, dòng gập', () => {
    const [back] = contactsFromVcf(contactsToVcf([card()]));
    expect(back).toMatchObject({ name: 'Trần Bình', emails: ['binh@khach.vn', 'binh2@khach.vn'], phones: ['0901 234 567'], company: 'Công ty, "Khách A"', title: 'Giám đốc', note: 'Dòng 1\nDòng 2' });
    const raw = 'BEGIN:VCARD\nVERSION:2.1\nN:Nguyễn;Văn An;;;\nEMAIL;INTERNET:An@X.vn\nTEL;CELL:0909\nORG:ABC;Phòng 1\nNOTE:Ghi chú rất dài\n  nối tiếp\nEND:VCARD\n';
    expect(contactsFromVcf(raw)).toEqual([{ name: 'Văn An Nguyễn', emails: ['an@x.vn'], phones: ['0909'], company: 'ABC', title: '', note: 'Ghi chú rất dài nối tiếp' }]);
  });

  it('miền của địa chỉ', () => {
    expect(domainOf('A@Khach.VN')).toBe('khach.vn');
  });
});

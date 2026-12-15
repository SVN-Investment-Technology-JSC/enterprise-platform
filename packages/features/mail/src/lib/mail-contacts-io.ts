import type { MailContact, SaveMailContactRequest } from '@enterprise-platform/contracts-mail';

/** Đọc CSV (dấu phẩy hoặc chấm phẩy, có ngoặc kép, xuống dòng trong ô); bỏ BOM. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(cell);
      cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
    } else cell += char;
  }
  row.push(cell);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
}

const normalize = (header: string): string =>
  header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

type Field = 'name' | 'first' | 'last' | 'email' | 'phone' | 'company' | 'title' | 'note';
const ALIASES: Record<string, Field> = {
  ten: 'name', hoten: 'name', name: 'name', fullname: 'name', displayname: 'name',
  givenname: 'first', firstname: 'first', ho: 'last', familyname: 'last', lastname: 'last', surname: 'last',
  email: 'email', emailaddress: 'email', email1value: 'email', email2value: 'email', email2: 'email', email3: 'email', diachiemail: 'email', thudientu: 'email', emailaddress2: 'email', emailaddress3: 'email',
  dienthoai: 'phone', sodienthoai: 'phone', phone: 'phone', primaryphone: 'phone', mobilephone: 'phone', mobile: 'phone', phone1value: 'phone', phone2value: 'phone', businessphone: 'phone', homephone: 'phone', sdt: 'phone',
  congty: 'company', company: 'company', organization: 'company', organization1name: 'company',
  chucvu: 'title', jobtitle: 'title', title: 'title', organization1title: 'title',
  ghichu: 'note', notes: 'note', note: 'note',
};

/** Chuyển bảng CSV (dòng đầu là tiêu đề; nhận cả tiêu đề tiếng Việt, Outlook và Google) thành liên hệ. Dòng không có tên lẫn email bị bỏ. */
export function contactsFromCsv(input: string): SaveMailContactRequest[] {
  const rows = parseCsv(input);
  const header = rows[0];
  if (!header) return [];
  const fields = header.map((title) => ALIASES[normalize(title)]);
  const out: SaveMailContactRequest[] = [];
  for (const row of rows.slice(1)) {
    const emails: string[] = [];
    const phones: string[] = [];
    let name = '';
    let first = '';
    let last = '';
    let company = '';
    let title = '';
    let note = '';
    row.forEach((value, index) => {
      const text = value.trim();
      if (!text) return;
      switch (fields[index]) {
        case 'name': name = name || text; break;
        case 'first': first = text; break;
        case 'last': last = text; break;
        case 'email': for (const part of text.split(/[;,\s]+/)) if (part.includes('@')) emails.push(part.toLowerCase()); break;
        case 'phone': phones.push(text); break;
        case 'company': company = text; break;
        case 'title': title = text; break;
        case 'note': note = text; break;
        default: break;
      }
    });
    const display = name || [first, last].filter(Boolean).join(' ').trim();
    if (!display && emails.length === 0) continue;
    out.push({ name: display || (emails[0] ?? ''), emails: [...new Set(emails)], phones: [...new Set(phones)], company, title, note });
  }
  return out;
}

const quote = (value: string): string => (/[",;\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);

/** Xuất CSV (UTF-8 có BOM để Excel đọc đúng tiếng Việt). */
export function contactsToCsv(contacts: readonly MailContact[]): string {
  const lines = [['Tên', 'Email', 'Email 2', 'Điện thoại', 'Công ty', 'Chức vụ', 'Ghi chú'].join(',')];
  for (const contact of contacts) lines.push([contact.name, contact.emails[0] ?? '', contact.emails.slice(1).join(' '), contact.phones.join(' / '), contact.company, contact.title, contact.note].map(quote).join(','));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

const vEscape = (value: string): string => value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const vUnescape = (value: string): string => value.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');

/** Xuất vCard 3.0. */
export function contactsToVcf(contacts: readonly MailContact[]): string {
  return contacts
    .map((contact) =>
      [
        'BEGIN:VCARD',
        'VERSION:3.0',
        `FN:${vEscape(contact.name)}`,
        `N:${vEscape(contact.name)};;;;`,
        ...contact.emails.map((email) => `EMAIL;TYPE=INTERNET:${email}`),
        ...contact.phones.map((phone) => `TEL:${vEscape(phone)}`),
        ...(contact.company ? [`ORG:${vEscape(contact.company)}`] : []),
        ...(contact.title ? [`TITLE:${vEscape(contact.title)}`] : []),
        ...(contact.note ? [`NOTE:${vEscape(contact.note)}`] : []),
        'END:VCARD',
      ].join('\r\n'),
    )
    .join('\r\n') + '\r\n';
}

/** Đọc vCard (2.1/3.0/4.0, nối dòng gập, FN/N, EMAIL, TEL, ORG, TITLE, NOTE). */
export function contactsFromVcf(input: string): SaveMailContactRequest[] {
  const lines = input.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: SaveMailContactRequest[] = [];
  let current: { name: string; n: string; emails: string[]; phones: string[]; company: string; title: string; note: string } | null = null;
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VCARD') current = { name: '', n: '', emails: [], phones: [], company: '', title: '', note: '' };
    else if (upper === 'END:VCARD') {
      if (current) {
        const name = current.name || current.n;
        if (name || current.emails.length) out.push({ name: name || (current.emails[0] ?? ''), emails: [...new Set(current.emails)], phones: [...new Set(current.phones)], company: current.company, title: current.title, note: current.note });
      }
      current = null;
    } else if (current) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const key = (line.slice(0, colon).split(';')[0] ?? '').toUpperCase().replace(/^ITEM\d+\./, '');
      const value = line.slice(colon + 1);
      if (key === 'FN') current.name = vUnescape(value).trim();
      else if (key === 'N') current.n = vUnescape(value.split(';').filter(Boolean).reverse().join(' ')).trim();
      else if (key === 'EMAIL') current.emails.push(value.trim().toLowerCase());
      else if (key === 'TEL') current.phones.push(vUnescape(value).trim());
      else if (key === 'ORG') current.company = vUnescape(value.split(';')[0] ?? '').trim();
      else if (key === 'TITLE') current.title = vUnescape(value).trim();
      else if (key === 'NOTE') current.note = vUnescape(value).trim();
    }
  }
  return out;
}

/** Tên miền của địa chỉ (để luật "miền này"). */
export const domainOf = (address: string): string => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

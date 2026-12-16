/** @jest-environment jsdom */
import type { MailFolder } from '@enterprise-platform/contracts-mail';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MailQuickRuleDialog, ruleConditionFor, ruleNameFor, subjectCore } from './mail-quick-rule';

const folders: MailFolder[] = [
  { path: 'INBOX', name: 'Hộp thư đến', role: 'inbox', total: 5, unseen: 1, delimiter: '.' },
  { path: 'INBOX.Khách', name: 'Khách', role: 'other', total: 2, unseen: 0, delimiter: '.' },
];

jest.mock('@enterprise-platform/shared-ui', () => {
  const actual = jest.requireActual('@enterprise-platform/shared-ui');
  const react = jest.requireActual('react');
  return {
    ...actual,
    SearchableSelect: ({ options, value, onChange }: { options: { value: string; label: string }[]; value: string; onChange: (v: string) => void }) =>
      react.createElement('select', { 'aria-label': options[0]?.label ?? 'chọn', value, onChange: (event: { target: { value: string } }) => onChange(event.target.value) }, options.map((o) => react.createElement('option', { key: o.value, value: o.value }, o.label))),
    toast: { error: jest.fn(), success: jest.fn(), info: jest.fn() },
  };
});

const mockApi = {
  list: jest.fn(async () => ({ accountId: 'a1', folder: 'INBOX', total: 7, page: 1, pageSize: 1, items: [] })),
  saveRule: jest.fn(async () => undefined),
  runRules: jest.fn(async () => ({ checked: 7, matched: 7 })),
  createFolder: jest.fn(async () => undefined),
  folders: jest.fn(async () => [...folders, { path: 'INBOX.Hà Nội', name: 'Hà Nội', role: 'other', total: 0, unseen: 0, delimiter: '.' }]),
};
jest.mock('./mail-api', () => ({ mailApi: new Proxy({}, { get: (_t, key: string) => (mockApi as Record<string, unknown>)[key] }), MAIL_BASE: '/x' }));

beforeEach(() => jest.clearAllMocks());

describe('luật tự động một bước', () => {
  it('điều kiện, tên luật và bỏ tiền tố Re:', () => {
    expect(ruleConditionFor('sender', ' a@khach.vn ')).toEqual({ from: 'a@khach.vn' });
    expect(ruleConditionFor('domain', 'khach.vn')).toEqual({ from: '@khach.vn' });
    expect(ruleConditionFor('subject', 'Báo giá')).toEqual({ subject: 'Báo giá' });
    expect(ruleNameFor('domain', 'khach.vn', 'Khách')).toBe('Miền khach.vn -> Khách');
    expect(subjectCore('Re: Fwd: TR: Báo giá 12')).toBe('Báo giá 12');
  });

  it('xem trước số thư khớp; tạo luật chuyển vào thư mục có sẵn và áp cho thư hiện có', async () => {
    const onDone = jest.fn();
    render(<MailQuickRuleDialog accountId="a1" kind="sender" value="an@khach.vn" folders={folders} currentFolder="INBOX" onClose={() => undefined} onDone={onDone} />);
    expect(await screen.findByText('Khớp 7 thư trong thư mục đang xem.')).toBeTruthy();
    expect(mockApi.list).toHaveBeenCalledWith(expect.objectContaining({ account: 'a1', folder: 'INBOX', q: 'an@khach.vn', scope: 'from' }));
    fireEvent.change(screen.getByLabelText('Giữ nguyên thư mục'), { target: { value: 'INBOX.Khách' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo luật' }));
    await waitFor(() => expect(mockApi.saveRule).toHaveBeenCalledWith('a1', expect.objectContaining({ conditions: { from: 'an@khach.vn' }, actions: { moveTo: 'INBOX.Khách' } })));
    await waitFor(() => expect(mockApi.runRules).toHaveBeenCalledWith('a1', 'INBOX'));
    expect(onDone).toHaveBeenCalled();
  });

  it('thư mục mới tên có dấu: tạo thật trên máy chủ rồi luật chuyển vào đường dẫn do máy chủ trả; không áp thì không chạy luật', async () => {
    render(<MailQuickRuleDialog accountId="a1" kind="domain" value="khach.vn" folders={folders} currentFolder="INBOX" onClose={() => undefined} onDone={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Giữ nguyên thư mục'), { target: { value: '__new__' } });
    fireEvent.change(screen.getByLabelText('Tên thư mục mới'), { target: { value: 'Hà Nội' } });
    fireEvent.click(screen.getByLabelText(/Áp dụng cho thư hiện có/));
    fireEvent.click(screen.getByRole('button', { name: 'Tạo luật' }));
    await waitFor(() => expect(mockApi.createFolder).toHaveBeenCalledWith('a1', 'Hà Nội'));
    await waitFor(() => expect(mockApi.saveRule).toHaveBeenCalledWith('a1', expect.objectContaining({ conditions: { from: '@khach.vn' }, actions: { moveTo: 'INBOX.Hà Nội' } })));
    expect(mockApi.runRules).not.toHaveBeenCalled();
  });

  it('chưa chọn việc gì thì báo lỗi, không gọi API', async () => {
    render(<MailQuickRuleDialog accountId="a1" kind="sender" value="an@khach.vn" folders={folders} currentFolder="INBOX" onClose={() => undefined} onDone={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: 'Tạo luật' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Chọn ít nhất một việc');
    expect(mockApi.saveRule).not.toHaveBeenCalled();
  });
});

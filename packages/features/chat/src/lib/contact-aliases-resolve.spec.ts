import { chatAliasApi } from './chat-alias-api';
import { ensureAliases, getAliasSnapshot, resetAliasesForTest, resolvePersonName } from './contact-aliases';

jest.mock('./chat-alias-api', () => ({ chatAliasApi: { list: jest.fn(), set: jest.fn() } }));
const list = chatAliasApi.list as jest.Mock;
const AN = 'AAAAAAAA-0000-4000-8000-000000000002';

describe('resolvePersonName', () => {
  it('tên gợi nhớ nếu có, không thì tên thật; id không phân biệt hoa thường', () => {
    const aliases = new Map([[AN.toLowerCase(), 'Anh Hai']]);
    expect(resolvePersonName(aliases, AN, 'Nguyễn Văn An')).toBe('Anh Hai');
    expect(resolvePersonName(aliases, 'khac', 'Lê Bình')).toBe('Lê Bình');
    expect(resolvePersonName(aliases, null, 'Lê Bình')).toBe('Lê Bình');
  });
});

describe('ensureAliases', () => {
  beforeEach(() => {
    list.mockReset();
    resetAliasesForTest();
  });

  it('tải ép khi đang có lần tải dở: lần tải sau thắng, không giữ kết quả cũ', async () => {
    let first!: (value: unknown) => void;
    list.mockImplementationOnce(() => new Promise((resolve) => (first = resolve)));
    list.mockResolvedValueOnce({ aliases: [{ userId: AN, alias: 'Mới' }] });
    const pending = ensureAliases();
    const forced = ensureAliases(true);
    first({ aliases: [{ userId: AN, alias: 'Cũ' }] });
    await pending;
    await forced;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(list).toHaveBeenCalledTimes(2);
    expect(getAliasSnapshot().get(AN.toLowerCase())).toBe('Mới');
  });
});

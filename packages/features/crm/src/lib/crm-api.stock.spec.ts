import { authFetch } from '@enterprise-platform/shared-ui';
import { loadMaterialStock } from './crm-api';

jest.mock('@enterprise-platform/shared-ui', () => ({ authFetch: jest.fn() }));

const mockFetch = authFetch as jest.Mock;
const askedIds = (url: string) => new URLSearchParams(url.split('?')[1]).get('materialIds')?.split(',') ?? [];

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string) => ({ ok: true, status: 200, json: async () => askedIds(url).map((materialId) => ({ materialId })) }));
});

describe('loadMaterialStock', () => {
  it('hỏi từng lô tối đa 100 mã không trùng rồi gộp kết quả', async () => {
    const ids = Array.from({ length: 250 }, (_, index) => `m${index}`);
    const stock = await loadMaterialStock([...ids, ...ids.slice(0, 30)]);
    expect(mockFetch.mock.calls.map(([url]) => askedIds(url as string).length)).toEqual([100, 100, 50]);
    expect(stock.map((item) => item.materialId)).toEqual(ids);
  });

  it('không có mã nào thì không gọi máy chủ', async () => {
    await expect(loadMaterialStock([])).resolves.toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

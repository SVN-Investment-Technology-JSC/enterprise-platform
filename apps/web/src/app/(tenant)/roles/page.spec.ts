import TenantRolesPage from './page';

const redirect = jest.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
jest.mock('next/navigation', () => ({ redirect: (url: string) => redirect(url) }));

describe('Trang /roles cũ', () => {
  it('chuyển sang Vai trò & phân quyền thay vì dựng màn hình cũ dễ sập', () => {
    expect(() => TenantRolesPage()).toThrow('NEXT_REDIRECT:/authorization');
    expect(redirect).toHaveBeenCalledWith('/authorization');
  });
});

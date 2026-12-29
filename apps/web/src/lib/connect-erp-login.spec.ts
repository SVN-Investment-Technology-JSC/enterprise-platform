import { connectErpLoginUrl, connectErpOrigin, DEFAULT_ERP_ORIGIN } from './connect-erp-login';

const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;

describe('connectErpLoginUrl (nút "Đăng nhập" của cổng khách)', () => {
  it('lấy origin từ CONNECT_ERP_ORIGIN (bỏ đường dẫn, dấu / thừa), thêm /login', () => {
    expect(connectErpLoginUrl(env({ CONNECT_ERP_ORIGIN: 'https://erp.example.vn/' }))).toBe('https://erp.example.vn/login');
    expect(connectErpLoginUrl(env({ CONNECT_ERP_ORIGIN: ' https://erp.example.vn/abc?x=1 ' }))).toBe('https://erp.example.vn/login');
    expect(connectErpLoginUrl(env({ CONNECT_ERP_ORIGIN: 'http://localhost:3000' }))).toBe('http://localhost:3000/login');
  });

  it('vắng hoặc sai (không phải http/https) thì dùng tên miền ERP mặc định', () => {
    expect(connectErpLoginUrl(env({}))).toBe(`${DEFAULT_ERP_ORIGIN}/login`);
    expect(connectErpLoginUrl(env({ CONNECT_ERP_ORIGIN: 'javascript:alert(1)' }))).toBe(`${DEFAULT_ERP_ORIGIN}/login`);
    expect(connectErpLoginUrl(env({ CONNECT_ERP_ORIGIN: 'không phải url' }))).toBe(`${DEFAULT_ERP_ORIGIN}/login`);
  });
});

describe('connectErpOrigin (nút "Vào bằng tài khoản ERP" ở trang mời)', () => {
  it('chỉ phần origin của ERP, cùng nguồn với trang đăng nhập; sai thì mặc định', () => {
    expect(connectErpOrigin(env({ CONNECT_ERP_ORIGIN: 'https://erp.example.vn/abc' }))).toBe('https://erp.example.vn');
    expect(connectErpOrigin(env({}))).toBe(DEFAULT_ERP_ORIGIN);
  });
});

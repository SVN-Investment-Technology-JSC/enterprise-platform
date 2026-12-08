import { MODULE_SECTIONS } from '@enterprise-platform/feature-module-shell';
import { financeNavigation } from './finance-navigation';

/** Mục con Tài chính trong ô tìm nhanh của Portal (`MODULE_SECTIONS.finance`) là bản sao của menu này; lệch là báo đỏ. */
describe('Mục con Tài chính trong ô tìm nhanh khớp menu thật', () => {
  it('cùng đường dẫn, cùng nhãn, cùng thứ tự', () => {
    expect(MODULE_SECTIONS['finance'].map((section) => [section.path, section.label])).toEqual(
      financeNavigation.map((item) => [item.href, item.label]),
    );
  });
});

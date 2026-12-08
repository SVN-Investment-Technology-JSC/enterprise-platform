import { MODULE_SECTIONS } from '@enterprise-platform/feature-module-shell';
import { CRM_PAGES } from './crm-nav.model';

/** Mục con Kinh doanh trong ô tìm nhanh của Portal (`MODULE_SECTIONS.crm`) là bản sao của menu này; lệch là báo đỏ. */
describe('Mục con Kinh doanh trong ô tìm nhanh khớp menu thật', () => {
  it('mọi trang có mặt với hash là id, đúng nhãn, đúng nhóm, đúng thứ tự', () => {
    expect(MODULE_SECTIONS['crm'].map((section) => [section.path, section.label, section.hint])).toEqual(
      CRM_PAGES.map((page) => [`#${page.id}`, page.label, page.group]),
    );
  });
});

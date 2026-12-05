/**
 * Menu chuột phải dùng chung, tách đường nhập riêng (`@enterprise-platform/shared-ui/context-menu`) để màn hình gắn menu
 * mà test của màn (thường giả lập cả `@enterprise-platform/shared-ui`) vẫn chạy menu thật. Cùng một mô-đun với bản xuất
 * ở gốc gói nên chung trạng thái với `ContextMenuRoot`.
 */
export * from './lib/context-menu';

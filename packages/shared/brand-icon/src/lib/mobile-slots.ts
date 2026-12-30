import { APP_SHARED_MOBILE_USAGE } from './app-slots';
import type { IconSlotMeta } from './slots';

/**
 * Vị trí icon của ứng dụng di động (app Flutter `erp-mobile`).
 *
 * - `MOBILE_ICON_SLOTS`: vị trí CHỈ có trên mobile (mã `mobile.*`, nhóm `mobile`). Chưa gán icon thì mobile vẽ icon Lucide
 *   hoặc ảnh sẵn có trong app như cũ.
 * - `MOBILE_SHARED_SLOTS`: vị trí web có sẵn mà mobile dùng lại cho cùng chức năng; đổi icon ở web là đổi cả hai.
 *
 * Danh sách mã được chép sang mobile qua `mobile/mobile-icon-slots.json` (spec cạnh tệp này báo khi lệch). Mobile giữ một bản
 * sao tệp JSON đó và test của mobile báo khi mã dùng trong code không có trong danh sách.
 */

/** Nhóm của vị trí chỉ có trên mobile. */
export const MOBILE_SLOT_GROUP = 'mobile';

/** Tiền tố mã dành riêng cho vị trí mobile có sẵn; vị trí tùy chỉnh không được dùng. */
export const MOBILE_SLOT_PREFIX = 'mobile.';

const tile = <I extends string>(
  id: I,
  label: string,
  description: string,
  recommendedSize = 26,
) => ({ id, group: MOBILE_SLOT_GROUP, label, description, colorMode: 'mono', recommendedSize, platforms: ['mobile'] }) as const;

export const MOBILE_ICON_SLOTS = [
  // Trang chủ
  {
    id: 'mobile.hrm.punch',
    group: MOBILE_SLOT_GROUP,
    label: 'Chấm công GPS (mobile)',
    description:
      'Nút tròn Chấm công nổi giữa thanh điều hướng dưới, nút nhanh "Chấm công GPS" ở khối chào Trang chủ và ô "Chấm công GPS" trong Menu phân hệ.',
    colorMode: 'mono',
    recommendedSize: 30,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.metric-users',
    group: MOBILE_SLOT_GROUP,
    label: 'Chỉ số Người dùng hoạt động (mobile)',
    description: 'Ô biểu tượng nhỏ ở thẻ chỉ số "Người dùng hoạt động" trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 16,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.metric-apps',
    group: MOBILE_SLOT_GROUP,
    label: 'Chỉ số Ứng dụng đang bật (mobile)',
    description: 'Ô biểu tượng nhỏ ở thẻ chỉ số "Ứng dụng đang bật" trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 16,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.home.attention',
    group: MOBILE_SLOT_GROUP,
    label: 'Khối Điểm cần chú ý (mobile)',
    description: 'Biểu tượng góc phải tiêu đề khối "Điểm cần chú ý" (hồ sơ quy trình cần xử lý) trên Trang chủ mobile.',
    colorMode: 'mono',
    recommendedSize: 20,
    platforms: ['mobile'],
  },
  {
    id: 'mobile.account.support',
    group: MOBILE_SLOT_GROUP,
    label: 'Hỗ trợ kỹ thuật (mobile)',
    description: 'Dòng "Hỗ trợ kỹ thuật" trong khối Ứng dụng ở tab Tài khoản của mobile.',
    colorMode: 'mono',
    recommendedSize: 18,
    platforms: ['mobile'],
  },

  // Menu phân hệ: ô chức năng chưa có vị trí tương ứng trên web
  tile('mobile.workspace.reports', 'Workspace: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Công việc trong Menu phân hệ mobile.'),
  tile('mobile.workspace.customers', 'Workspace: Khách hàng & HĐ (mobile)', 'Ô "Khách hàng & HĐ" của nhóm Công việc trong Menu phân hệ mobile.'),
  tile('mobile.hrm.dashboard', 'Nhân sự: Bàn làm việc (mobile)', 'Ô "Bàn làm việc" (tổng quan Nhân sự) trong Menu phân hệ mobile.'),
  tile('mobile.hrm.my-leave', 'Nhân sự: Phép của tôi (mobile)', 'Ô "Phép của tôi" (quỹ phép cá nhân) trong Menu phân hệ mobile.'),
  tile('mobile.hrm.employees', 'Nhân sự: Danh sách nhân sự (mobile)', 'Ô "Nhân sự" (hồ sơ nhân viên, nhóm Quản lý) trong Menu phân hệ mobile.'),
  tile('mobile.procedure.overview', 'Quy trình: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Quy trình trong Menu phân hệ mobile.'),
  tile('mobile.finance.overview', 'Tài chính: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Tài chính trong Menu phân hệ mobile.'),
  tile('mobile.finance.reports', 'Tài chính: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Tài chính trong Menu phân hệ mobile.'),
  tile('mobile.correspondence.overview', 'Văn thư: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Văn thư trong Menu phân hệ mobile.'),
  tile('mobile.correspondence.reports', 'Văn thư: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Văn thư trong Menu phân hệ mobile.'),
  tile('mobile.inventory.overview', 'Kho: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Kho & Tài sản trong Menu phân hệ mobile.'),
  tile('mobile.inventory.reports', 'Kho: Báo cáo kho (mobile)', 'Ô "Báo cáo kho" của nhóm Kho & Tài sản trong Menu phân hệ mobile.'),
  tile('mobile.crm.customers', 'CRM: Khách hàng (mobile)', 'Ô "Khách hàng" của nhóm Quản lý khách hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.overview', 'CRM: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Bán hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.reports', 'CRM: Báo cáo (mobile)', 'Ô "Báo cáo" của nhóm Bán hàng (CRM) trong Menu phân hệ mobile.'),
  tile('mobile.crm.settings', 'CRM: Cấu hình (mobile)', 'Ô "Cấu hình" CRM (bản xem bảng giá, chiết khấu, luồng bán hàng) trong Menu phân hệ mobile.'),
  tile('mobile.maintenance.overview', 'Bảo trì: Tổng quan (mobile)', 'Ô "Tổng quan" của nhóm Bảo trì trong Menu phân hệ mobile.'),
  tile('mobile.connect.inbox', 'Khách hàng: Hộp thư (mobile)', 'Ô "Hộp thư khách hàng" (SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.customers', 'Khách hàng: Danh bạ (mobile)', 'Ô "Danh sách khách hàng" (SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.invite', 'Khách hàng: Mời khách (mobile)', 'Ô "Mời khách hàng" (mã QR, SVN Connect) trong Menu phân hệ mobile.'),
  tile('mobile.connect.settings', 'Khách hàng: Cài đặt (mobile)', 'Ô "Cài đặt" SVN Connect trong Menu phân hệ mobile.'),

  // Trò chuyện
  tile('mobile.chat.internal', 'Chat: tab Nội bộ (mobile)', 'Biểu tượng tab "Nội bộ" ở đầu màn Trò chuyện mobile.', 16),
  tile('mobile.chat.work', 'Chat: tab Công việc (mobile)', 'Biểu tượng tab "Công việc" ở đầu màn Trò chuyện mobile.', 16),
  tile('mobile.chat.customers', 'Chat: tab Khách hàng (mobile)', 'Biểu tượng tab "Khách hàng" (SVN Connect) ở đầu màn Trò chuyện mobile.', 16),

  // Mạng nội bộ
  tile('mobile.social.wall', 'Mạng nội bộ: Tường công ty (mobile)', 'Mục "Tường công ty" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.pending', 'Mạng nội bộ: Bài chờ duyệt (mobile)', 'Mục "Bài viết chờ duyệt" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.scheduled', 'Mạng nội bộ: Bài hẹn giờ (mobile)', 'Mục "Bài viết hẹn giờ" trong ngăn menu Mạng nội bộ mobile.', 18),
  tile('mobile.social.directory', 'Mạng nội bộ: Danh bạ (mobile)', 'Mục Danh bạ trong ngăn menu Mạng nội bộ mobile.', 18),

  // Mail
  tile('mobile.mail.unified', 'Mail: Hộp thư chung (mobile)', 'Dòng "Hộp thư chung" (gộp mọi tài khoản) ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.inbox', 'Mail: Hộp thư đến (mobile)', 'Thư mục Hộp thư đến ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.drafts', 'Mail: Thư nháp (mobile)', 'Thư mục Thư nháp ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.sent', 'Mail: Đã gửi (mobile)', 'Thư mục Đã gửi ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.archive', 'Mail: Lưu trữ (mobile)', 'Thư mục Lưu trữ ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.junk', 'Mail: Thư rác (mobile)', 'Thư mục Thư rác ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.trash', 'Mail: Thùng rác (mobile)', 'Thư mục Thùng rác ở ngăn thư mục Mail mobile.', 18),
  tile('mobile.mail.folder', 'Mail: Thư mục khác (mobile)', 'Thư mục do người dùng tạo ở ngăn thư mục Mail mobile.', 18),

  // Thông báo
  {
    id: 'mobile.notification.identity',
    group: MOBILE_SLOT_GROUP,
    label: 'Thông báo: Bảo mật (mobile)',
    description:
      'Ô icon bên trái mỗi thông báo nhóm Bảo mật/Tài khoản trong Trung tâm thông báo mobile (chưa gán thì giữ icon cũ).',
    colorMode: 'brand',
    recommendedSize: 36,
    platforms: ['mobile'],
  },

  // ---- Bổ sung khi rà toàn bộ app mobile 24/12: chỗ còn vẽ icon cứng, web không có chức năng tương ứng ----
  // Trò chuyện
  tile('mobile.chat.message.share', 'Chat: Chia sẻ tệp (mobile)', 'Mục "Chia sẻ tệp" trong menu nhấn giữ tin có tệp (mở bảng Chia sẻ). Mặc định: share.', 18),
  tile('mobile.chat.share-out', 'Chat: Chia sẻ ra ứng dụng khác (mobile)', 'Mục "Chia sẻ ra ứng dụng khác" trong bảng Chia sẻ tệp của tin. Nút "Chia sẻ" (ra ứng dụng khác) ở thanh dưới màn xem ảnh. Mặc định: layout-grid / share.', 18),
  tile('mobile.chat.composer.voice-cancel', 'Chat: Huỷ ghi âm (mobile)', 'Nút thùng rác "bỏ" trên dải đang ghi âm ở ô soạn tin. Mặc định: trash-2.', 18),
  tile('mobile.chat.composer.camera', 'Chat: Chụp ảnh gửi (mobile)', 'Ô "Chụp ảnh" trong bảng ⋯ của ô soạn tin. Mặc định: camera.', 18),
  tile('mobile.chat.composer.contact-card', 'Chat: Gửi danh thiếp (mobile)', 'Ô "Danh thiếp" trong bảng ⋯ của ô soạn tin. Mặc định: contact.', 18),
  tile('mobile.chat.contact-card.call', 'Chat: Danh thiếp · Gọi (mobile)', 'Nút "Gọi" trên thẻ danh thiếp trong bong bóng tin. Mặc định: phone.', 16),
  tile('mobile.chat.contact-card.copy', 'Chat: Danh thiếp · Sao chép số (mobile)', 'Nút "Sao chép" số trên thẻ danh thiếp trong bong bóng tin. Mặc định: copy.', 16),
  tile('mobile.chat.contact-card.phone', 'Chat: Danh thiếp · Chọn số điện thoại (mobile)', 'Dòng số điện thoại trong bảng "Chọn số" khi gửi danh thiếp. Mặc định: phone.', 18),
  // Khách hàng (ERP Connect)
  tile('mobile.connect.biometric', 'Khách hàng: Mở khoá Face ID / vân tay (mobile)', 'Nút "Mở khoá bằng Face ID / vân tay" ở màn mở khoá tài khoản khách đã lưu trên máy. Ô biểu tượng đầu hộp mời bật đăng nhập sinh trắc học sau khi khách đăng nhập. Mặc định: scan-face.', 20),
  tile('mobile.connect.entry.paste-link', 'Khách hàng: Dán link mời (mobile)', 'Nút "Dán link" dưới khung camera của màn quét QR (vào kênh khách, duyệt thiết bị mới). Biểu tượng của dải "Dùng link đã sao chép? Dán link" ở màn Vào kênh của khách. Nút dán ở cuối ô nhập link mời trên màn Vào kênh của khách. Mặc định: clipboard-paste / link-2.', 22),
  tile('mobile.connect.reminder.delete', 'Khách hàng: Huỷ nhắc hẹn (mobile)', 'Nút thùng rác trên từng nhắc hẹn trong hộp "Nhắc hẹn" của khung chat khách. Mặc định: trash-2.', 18),
  tile('mobile.connect.entry.help', 'Khách hàng: Nút gợi ý (?) màn đăng nhập khách (mobile)', 'Nút ? trên thanh tiêu đề màn Đăng nhập bằng SĐT và Đăng nhập thiết bị mới của khách. Mặc định: circle-help.', 22),
  tile('mobile.connect.portal.more', 'Khách hàng: Menu ⋮ danh sách tin của khách (mobile)', 'Nút ⋮ trên thanh Tin nhắn của cổng khách (mở "Tin nhắn đã lưu" của mọi doanh nghiệp). Mặc định: ellipsis-vertical.', 21),
  // Gọi & họp
  tile('mobile.call.host-menu', 'Gọi: Menu quyền chủ phòng (mobile)', 'Nút "Quyền chủ phòng" mở menu mời thêm / người tham gia / kết thúc cho tất cả. Mặc định: shield-check.', 18),
  tile('mobile.call.allow-media', 'Gọi: Cho phép micro/camera (mobile)', 'Nút "Cho phép micro/camera" trên màn giải thích quyền trước khi gọi. Mặc định: check.', 18),
  tile('mobile.call.audio-speaker', 'Gọi: Loa ngoài (mobile)', 'Mục "Loa ngoài" trong menu Âm thanh cuộc gọi; cũng là icon nút Loa khi đang bật loa ngoài. Mặc định: volume-2.', 18),
  tile('mobile.call.audio-earpiece', 'Gọi: Loa trong (mobile)', 'Mục "Loa trong" (ống nghe) trong menu Âm thanh cuộc gọi. Mặc định: phone-call.', 18),
  tile('mobile.call.audio-wired', 'Gọi: Tai nghe có dây (mobile)', 'Mục "Tai nghe có dây" trong menu Âm thanh cuộc gọi, icon nút Loa khi đang cắm. Mặc định: headphones.', 18),
  tile('mobile.call.audio-bluetooth', 'Gọi: Tai nghe Bluetooth (mobile)', 'Mục "Tai nghe Bluetooth" trong menu Âm thanh cuộc gọi, icon nút Loa khi đang dùng. Mặc định: bluetooth.', 18),
  tile('mobile.call.audio-off', 'Gọi: Tắt loa (mobile)', 'Mục "Tắt loa" trong menu Âm thanh cuộc gọi, icon nút Loa khi đang tắt loa. Mặc định: volume-x.', 18),
  tile('mobile.call.push-guide', 'Gọi: Nhận cuộc gọi khi tắt app (mobile)', 'Thẻ mở rộng "Nhận cuộc gọi khi tắt app" trong Cấu hình nhận thông báo. Mặc định: phone-call.', 20),
  tile('mobile.call.push-guide-show', 'Gọi: Xem hướng dẫn cho máy này (mobile)', 'Nút "Xem hướng dẫn cho máy này" trong thẻ Nhận cuộc gọi khi tắt app. Mặc định: book-open.', 16),
  tile('mobile.call.push-guide-test', 'Gọi: Thử cuộc gọi đến (mobile)', 'Nút "Thử cuộc gọi đến" trong thẻ Nhận cuộc gọi khi tắt app. Mặc định: phone-incoming.', 16),
  // Lịch
  tile('mobile.calendar.refresh', 'Lịch: Tải lại (mobile)', 'Nút tải lại ở góc phải thanh tiêu đề màn Lịch biểu. Mặc định: refresh-cw.', 20),
  tile('mobile.calendar.sync', 'Lịch: Đồng bộ điện thoại (mobile)', 'Nút đồng bộ lịch vào lịch điện thoại trên thanh tiêu đề màn Lịch biểu. Mặc định: calendar-sync.', 20),
  // Phân hệ chỉ có trên mobile
  tile('mobile.module.power-quality', 'Phân hệ: Chất lượng điện (mobile)', 'Lối tắt "Chất lượng điện (Analysis)" ở thanh bên máy tính bảng (key power-quality, web không có phân hệ này). Dòng phân hệ Chất lượng điện trong thẻ "Ứng dụng của tôi" ở Dashboard máy tính bảng. Mặc định: chart-column.', 20),
  // Bố cục máy tính bảng
  tile('mobile.tablet.settings', 'Máy tính bảng: Cài đặt Không gian làm việc (mobile)', 'Mục "Cài đặt" ở thanh bên máy tính bảng (trang Cài đặt Không gian làm việc, chưa có nội dung). Mặc định: settings.', 18),
  tile('mobile.tablet.refresh', 'Máy tính bảng: Tải lại dữ liệu (mobile)', 'Nút "Tải lại dữ liệu" ở đầu trang (header) của bố cục máy tính bảng. Mặc định: refresh-cw.', 20),
  // Trang chủ
  tile('mobile.home.menu', 'Trang chủ: Nút mở ngăn menu (mobile)', 'Nút ☰ góc trái đầu tab Trang chủ, bấm mở ngăn menu trái. Nút ☰ cạnh tiêu đề "Menu Phân hệ" ở đầu tab Phân hệ, bấm mở ngăn menu trái. Mặc định: menu.', 20),
  // Menu phân hệ
  tile('mobile.modules.view-grid', 'Menu phân hệ: Xem dạng lưới (mobile)', 'Nút chọn "Ứng dụng" (xem dạng lưới ô) ở đầu tab Menu phân hệ. Mặc định: layout-grid.', 18),
  tile('mobile.modules.view-list', 'Menu phân hệ: Xem dạng danh sách (mobile)', 'Nút chọn "Danh sách" (xem dạng dòng) ở đầu tab Menu phân hệ. Mặc định: layout-list.', 18),
  // Tài khoản
  tile('mobile.account.plan', 'Tài khoản: Gói dịch vụ (mobile)', 'Dòng "Gói dịch vụ" trong khối Thông tin doanh nghiệp của tab Tài khoản. Mặc định: badge-check.', 18),
  tile('mobile.account.security-policy', 'Tài khoản: Chính sách bảo mật (mobile)', 'Dòng "Chính sách bảo mật" trong khối Thông tin doanh nghiệp của tab Tài khoản. Mặc định: shield.', 18),
  tile('mobile.account.version', 'Tài khoản: Phiên bản ứng dụng (mobile)', 'Dòng "Phiên bản" (kèm Kiểm tra cập nhật) trong khối Ứng dụng của tab Tài khoản. Mặc định: info.', 18),
  tile('mobile.account.language', 'Tài khoản: Ngôn ngữ ứng dụng (mobile)', 'Ô "Ngôn ngữ ứng dụng" ở tab Tài khoản và ở màn Tài khoản của tôi (widget LanguageSelectorTile). Mặc định: globe.', 22),
  // Cập nhật ứng dụng
  tile('mobile.app-update.notice', 'Cập nhật ứng dụng: Thông báo có bản mới (mobile)', 'Biểu tượng đầu dải thông báo "Có bản mới / Đã tải xong" nổi trên màn hình. Biểu tượng tròn đầu màn chặn "Cần cập nhật" (bắt buộc cập nhật mới dùng tiếp). Mặc định: smartphone.', 20),
  tile('mobile.app-update.install', 'Cập nhật ứng dụng: Nút Cập nhật (mobile)', 'Nút "Cập nhật" ở màn chặn "Cần cập nhật". Mặc định: download.', 18),
  // Ứng dụng phân hệ
  tile('mobile.applications.value', 'Ứng dụng phân hệ: Giá trị mang lại (mobile)', 'Tiêu đề khối "Giá trị mang lại cho doanh nghiệp" trong bảng chi tiết một phân hệ ở màn Ứng dụng Doanh nghiệp. Mặc định: sparkles.', 16),
  // Người dùng (máy tính bảng)
  tile('mobile.users.row-menu', 'Người dùng: Menu thao tác dòng (mobile)', 'Nút ⋮ cuối mỗi dòng người dùng ở tab Người dùng của bố cục máy tính bảng. Mặc định: ellipsis-vertical.', 16),
  tile('mobile.users.org-profile', 'Người dùng: Hồ sơ tổ chức (mobile)', 'Mục "Hồ sơ tổ chức" trong menu ⋮ của dòng người dùng (máy tính bảng). Biểu tượng đầu hộp "Hồ sơ tổ chức nhân sự" mở từ menu ⋮ của dòng người dùng. Mặc định: network.', 14),
  // Cá nhân hoá
  tile('mobile.personal.reset', 'Cá nhân hoá: Đặt lại mặc định (mobile)', 'Nút "Đặt lại" cuối màn Cá nhân hoá (cỡ chữ, font chữ). Mặc định: rotate-ccw.', 20),
  // Dùng chung nhiều màn
  tile('mobile.common.create-fab', 'Chung: Nút nổi Tạo mới (mobile)', 'Icon mặc định của nút nổi "Tạo mới/Thêm" góc dưới (AppCreateFab) ở ~17 màn: CRM, Đơn từ, Công văn, Tài chính, Quy trình, Người dùng, Vai trò… Mặc định: plus.', 18),
  // Xem tệp
  tile('mobile.file-preview.view-mode', 'Xem tệp: Đổi dạng bảng / chữ CSV (mobile)', 'Nút đổi "Xem dạng bảng / Xem dạng chữ" trên thanh đầu khi xem tệp CSV. Mặc định: align-left / table-2.', 18),
  tile('mobile.file-preview.open-external', 'Xem tệp: Mở bằng trình xem hệ thống (mobile)', 'Nút "Mở bằng trình xem hệ thống" trên thanh đầu màn xem tệp. Nút "Mở lại trình xem" ở thẻ thông báo khi không xem trực tiếp được tệp. Mặc định: external-link.', 21),
  tile('mobile.file-preview.delete', 'Xem tệp: Xoá tệp (mobile)', 'Nút "Xoá tệp" trên thanh đầu màn xem tệp (khi có quyền). Mặc định: trash-2.', 18),
  tile('mobile.file-preview.share', 'Xem tệp: Chia sẻ tệp (mobile)', 'Nút "Chia sẻ" (bảng chia sẻ của điện thoại) ở thanh nút dưới màn xem tệp. Nút "Chia sẻ" ở thẻ thông báo khi không xem trực tiếp được tệp. Mặc định: share.', 17),
  tile('mobile.file-preview.play', 'Xem tệp: Phát / tạm dừng video, âm thanh (mobile)', 'Nút phát / tạm dừng ở thanh điều khiển khi xem video hoặc nghe âm thanh trong app. Mặc định: play / pause.', 30),
  // Nhận chia sẻ từ ứng dụng khác
  tile('mobile.incoming-share.mail', 'Nhận chia sẻ: Soạn email (mobile)', 'Hình tròn lớn ở tab "Soạn Email" của màn nhận chia sẻ. Nút dưới cùng khi ở tab "Soạn Email" (mở màn soạn thư kèm tệp chia sẻ). Mặc định: mail.', 40),
  tile('mobile.incoming-share.send', 'Nhận chia sẻ: Gửi (mobile)', 'Nút "Gửi" dưới cùng khi ở tab Chat nội bộ / Trao đổi công việc của màn nhận chia sẻ. Mặc định: send.', 18),
] as const;

/**
 * Vị trí web có sẵn mà mobile dùng lại, kèm chỗ hiện trên mobile (hiện ở trang "Vị trí sử dụng icon").
 * Chỉ thêm khi đúng cùng một chức năng; chức năng chỉ có trên mobile thì tạo `mobile.*` ở trên.
 */
export const MOBILE_SHARED_SLOTS: readonly { readonly id: string; readonly mobileUsage: string }[] = [
  { id: 'brand.logo', mobileUsage: 'Logo ở màn đăng nhập của ứng dụng mobile.' },
  { id: 'shell.home', mobileUsage: 'Tab "Trang chủ" ở thanh điều hướng dưới.' },
  { id: 'nav.applications', mobileUsage: 'Tab "Phân hệ" ở thanh dưới, mục "Ứng dụng phân hệ" ở ngăn menu, nút nhanh và Menu phân hệ.' },
  { id: 'nav.dashboard', mobileUsage: 'Mục "Bảng điều khiển" ở ngăn menu trái.' },
  { id: 'nav.organization', mobileUsage: 'Mục "Sơ đồ tổ chức" ở ngăn menu và nút nhanh Cơ cấu tổ chức ở Trang chủ.' },
  { id: 'nav.users', mobileUsage: 'Mục "Tài khoản người dùng" ở ngăn menu, Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'nav.authorization', mobileUsage: 'Mục "Vai trò & phân quyền" ở ngăn menu, Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'nav.audit', mobileUsage: 'Mục "Nhật ký hoạt động" (quản trị doanh nghiệp) ở ngăn menu và ô "Lịch sử hoạt động" ở tab Tài khoản.' },
  { id: 'nav.account', mobileUsage: 'Tab "Tài khoản" ở thanh dưới, thẻ Tài khoản của tôi và ô "Tài khoản & Mật khẩu".' },
  { id: 'nav.appearance', mobileUsage: 'Ô "Cá nhân hoá" (cỡ chữ, font) ở Menu phân hệ và tab Tài khoản.' },
  { id: 'shell.logout', mobileUsage: 'Nút Đăng xuất ở chân ngăn menu và tab Tài khoản.' },
  { id: 'header.assistant', mobileUsage: 'Nút Trợ lý AI ở đầu Trang chủ và nút nhanh "Trợ lý AI".' },
  { id: 'header.notifications', mobileUsage: 'Nút chuông thông báo ở đầu Trang chủ.' },
  { id: 'dashboard.approvals', mobileUsage: 'Biểu tượng đầu khối "Đơn từ" ở Trang chủ.' },
  { id: 'dashboard.procedure-tasks', mobileUsage: 'Thẻ chỉ số "Hồ sơ chờ xử lý" ở Trang chủ.' },
  { id: 'dashboard.maintenance-incidents', mobileUsage: 'Thẻ chỉ số "Sự cố đang xử lý" ở Trang chủ.' },
  { id: 'module.workspace', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.hrm', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.inventory', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.maintenance', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.finance', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.procedure', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.crm', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.shared', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.social', mobileUsage: 'Biểu tượng thẻ ứng dụng ở màn Ứng dụng phân hệ.' },
  { id: 'module.assistant', mobileUsage: 'Ô Trợ lý AI ở Menu phân hệ và thẻ ứng dụng.' },
  { id: 'module.chat', mobileUsage: 'Nút tròn nổi mở Trò chuyện, avatar thông báo Trò chuyện và thẻ ứng dụng.' },
  { id: 'module.calendar', mobileUsage: 'Ô "Lịch biểu" ở Menu phân hệ, avatar thông báo Lịch biểu và thẻ ứng dụng.' },
  { id: 'module.report', mobileUsage: 'Ô "Báo cáo" (ứng dụng lõi) ở Menu phân hệ và thẻ ứng dụng.' },
  { id: 'module.mail', mobileUsage: 'Ô "Mail" ở Menu phân hệ, avatar thông báo Mail và thẻ ứng dụng.' },
  { id: 'module.correspondence', mobileUsage: 'Avatar thông báo Văn thư và thẻ ứng dụng.' },
  { id: 'notification.procedure', mobileUsage: 'Ô icon thông báo nhóm Quy trình ở Trung tâm thông báo.' },
  { id: 'notification.system', mobileUsage: 'Ô icon thông báo hệ thống (bảo trì, nghỉ lễ) ở Trung tâm thông báo.' },
  { id: 'notification.workspace', mobileUsage: 'Ô icon thông báo nhóm Dự án & Công việc ở Trung tâm thông báo.' },
  { id: 'notification.hrm', mobileUsage: 'Ô icon thông báo nhóm Nhân sự & Công ở Trung tâm thông báo.' },
  { id: 'notification.finance', mobileUsage: 'Ô icon thông báo nhóm Tài chính ở Trung tâm thông báo.' },
  { id: 'notification.inventory', mobileUsage: 'Ô icon thông báo nhóm Kho & Tài sản ở Trung tâm thông báo.' },
  { id: 'notification.maintenance', mobileUsage: 'Ô icon thông báo nhóm Bảo trì ở Trung tâm thông báo.' },
  { id: 'notification.social', mobileUsage: 'Ô icon thông báo nhóm Mạng nội bộ ở Trung tâm thông báo.' },
  { id: 'sidebar.workspace.my-work', mobileUsage: 'Ô "Công việc của tôi" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.tasks', mobileUsage: 'Ô "Công việc khác" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.projects', mobileUsage: 'Ô "Dự án" ở Menu phân hệ.' },
  { id: 'sidebar.workspace.documents', mobileUsage: 'Ô "Tài liệu" (Workspace) ở Menu phân hệ.' },
  { id: 'sidebar.hrm.attendance-monitor', mobileUsage: 'Ô "Giám sát chấm công" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.approvals', mobileUsage: 'Ô "Đơn từ cần xử lý" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.my-work', mobileUsage: 'Ô "Bảng công của tôi" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.requests', mobileUsage: 'Ô "Đơn từ của tôi" ở Menu phân hệ và nút nhanh Trang chủ.' },
  { id: 'sidebar.hrm.profile', mobileUsage: 'Ô "Hồ sơ & Thu nhập" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.timekeeping', mobileUsage: 'Ô "Bảng công tổng hợp" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.leave', mobileUsage: 'Ô "Quỹ phép năm" ở Menu phân hệ.' },
  { id: 'sidebar.hrm.payroll', mobileUsage: 'Ô "Lương và chi trả" ở Menu phân hệ.' },
  { id: 'sidebar.procedure.workspace', mobileUsage: 'Ô "Hồ sơ xử lý" ở Menu phân hệ.' },
  { id: 'sidebar.procedure.raci', mobileUsage: 'Ô "Ma trận RCSI" ở Menu phân hệ.' },
  { id: 'sidebar.finance.receipts', mobileUsage: 'Ô "Phiếu thu" ở Menu phân hệ.' },
  { id: 'sidebar.finance.payments', mobileUsage: 'Ô "Phiếu chi" ở Menu phân hệ.' },
  { id: 'sidebar.finance.transfers', mobileUsage: 'Ô "Chuyển tiền" ở Menu phân hệ.' },
  { id: 'sidebar.finance.accounts', mobileUsage: 'Ô "Tài khoản" (Tài chính) ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.mine', mobileUsage: 'Ô "Cần tôi xử lý" (Văn thư) ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.tracking', mobileUsage: 'Ô "Theo dõi đôn đốc" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.incoming', mobileUsage: 'Ô "Công văn đến" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.outgoing', mobileUsage: 'Ô "Công văn đi" ở Menu phân hệ.' },
  { id: 'sidebar.correspondence.archive', mobileUsage: 'Ô "Kho lưu trữ" (Văn thư) ở Menu phân hệ.' },
  { id: 'sidebar.inventory.stock', mobileUsage: 'Ô "Kho hàng" ở Menu phân hệ.' },
  { id: 'sidebar.inventory.assets-tree', mobileUsage: 'Ô "Cây tài sản" ở Menu phân hệ.' },
  { id: 'sidebar.inventory.custody', mobileUsage: 'Ô "Tài sản" ở Menu phân hệ.' },
  { id: 'sidebar.crm.leads', mobileUsage: 'Ô "Khách tiềm năng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.activities', mobileUsage: 'Ô "Hoạt động" (CRM) ở Menu phân hệ.' },
  { id: 'sidebar.crm.tasks', mobileUsage: 'Ô "Việc cần xử lý" (CRM) ở Menu phân hệ.' },
  { id: 'sidebar.crm.opportunities', mobileUsage: 'Ô "Cơ hội" ở Menu phân hệ.' },
  { id: 'sidebar.crm.quotes', mobileUsage: 'Ô "Báo giá" ở Menu phân hệ.' },
  { id: 'sidebar.crm.contracts', mobileUsage: 'Ô "Hợp đồng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.orders', mobileUsage: 'Ô "Đơn hàng" ở Menu phân hệ.' },
  { id: 'sidebar.crm.receivables', mobileUsage: 'Ô "Công nợ phải thu" ở Menu phân hệ.' },
  { id: 'sidebar.crm.warranty', mobileUsage: 'Ô "Bảo hành" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.matrix', mobileUsage: 'Ô "Ma trận bảo trì" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.schedules', mobileUsage: 'Ô "Lịch bảo trì" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.occurrences', mobileUsage: 'Ô "Phiếu phát sinh" ở Menu phân hệ.' },
  { id: 'sidebar.maintenance.history', mobileUsage: 'Ô "Lịch sử" (Bảo trì) ở Menu phân hệ.' },
  { id: 'sidebar.shared.library', mobileUsage: 'Ô "Tài liệu công ty" ở Menu phân hệ.' },
  { id: 'sidebar.shared.nas', mobileUsage: 'Ô "Kho NAS" ở Menu phân hệ.' },
  { id: 'sidebar.social.feed', mobileUsage: 'Tab "Mạng nội bộ" ở thanh dưới, mục ở ngăn menu và mục "Bảng tin" của Mạng nội bộ.' },
  { id: 'sidebar.social.groups', mobileUsage: 'Mục "Nhóm, thảo luận" ở ngăn menu Mạng nội bộ.' },
  { id: 'sidebar.social.saved', mobileUsage: 'Mục "Bài viết đã lưu" ở ngăn menu Mạng nội bộ.' },
  { id: 'sidebar.social.birthday', mobileUsage: 'Mục "Sinh nhật" ở ngăn menu Mạng nội bộ.' },

  // ERP Connect (nhóm "ERP Connect" của web; mã dùng chung web, mobile, trợ lý)
  { id: 'connect.inbox.mine', mobileUsage: 'Bộ lọc "Của tôi" ở tab Khách hàng của màn Chat (nhân viên).' },
  { id: 'connect.inbox.waiting', mobileUsage: 'Bộ lọc "Chờ nhận" ở tab Khách hàng của màn Chat (nhân viên).' },
  { id: 'connect.inbox.all', mobileUsage: 'Bộ lọc "Tất cả" ở tab Khách hàng của màn Chat (nhân viên).' },
  { id: 'connect.inbox.done', mobileUsage: 'Bộ lọc "Đã xong" ở tab Khách hàng của màn Chat (nhân viên).' },
  {
    id: 'connect.action.invite',
    mobileUsage: 'Nút "Mời khách" ở tab Khách hàng của màn Chat và nút nổi "Thêm khách" ở màn Danh bạ khách.',
  },
  { id: 'connect.action.done', mobileUsage: 'Nút "Xong" trên băng trạng thái trao đổi ở khung chat khách (nhân viên).' },
  {
    id: 'connect.action.handover',
    mobileUsage: 'Mục "Giao trao đổi" trong thao tác nhân viên ở khung chat khách và nút + "Thêm người cùng xem" ở Thông tin khách.',
  },
  { id: 'connect.action.transfer', mobileUsage: 'Mục "Chuyển phụ trách" trong thao tác nhân viên ở khung chat khách.' },
  {
    id: 'connect.action.create-group',
    mobileUsage: 'Mục "Tạo nhóm" trong thao tác nhân viên ở khung chat khách và nút "Nhóm mới" ở màn Danh bạ khách.',
  },
  { id: 'connect.action.relink', mobileUsage: 'Mục "Cấp lại link" trong thao tác nhân viên ở khung chat khách.' },
  { id: 'connect.action.qr-download', mobileUsage: 'Nút "Tải mã QR" ở bảng Mời khách và màn Danh bạ khách.' },
  { id: 'connect.action.company-qr', mobileUsage: 'Nút "QR công ty" (mã QR cố định của công ty) ở bảng Mời khách.' },
  {
    id: 'connect.action.copy-link',
    mobileUsage:
      'Nút "Sao chép link" ở bảng Mời khách, màn Danh bạ khách, link mời nhóm (Thông tin / Quản lý nhóm khách) và QR kết bạn (vùng Cá nhân).',
  },
  { id: 'connect.profile.erp', mobileUsage: 'Mục "Hồ sơ ERP" (khách hàng CRM) ở màn Thông tin khách của nhân viên.' },
  { id: 'connect.profile.call-history', mobileUsage: 'Mục "Lịch sử gọi" ở phần Gọi / họp với khách của nhân viên.' },
  { id: 'connect.group.company', mobileUsage: 'Ảnh nhóm chung công ty trong danh sách chat và thẻ nhóm trong khung chat.' },
  { id: 'connect.member.menu', mobileUsage: 'Nút ⋯ thao tác từng thành viên ở màn Thông tin nhóm khách.' },
  { id: 'connect.portal.tab.chat', mobileUsage: 'Tab "Chat" ở thanh dưới của cổng khách.' },
  { id: 'connect.portal.tab.orders', mobileUsage: 'Tab "Đơn hàng" ở thanh dưới của cổng khách.' },
  { id: 'connect.portal.tab.contacts', mobileUsage: 'Tab "Danh bạ" ở thanh dưới của cổng khách.' },
  { id: 'connect.portal.tab.settings', mobileUsage: 'Tab "Cài đặt" ở thanh dưới của cổng khách.' },
  { id: 'connect.portal.space.work', mobileUsage: 'Nút chuyển vùng "Công việc" ở đầu tab Chat của cổng khách.' },
  { id: 'connect.portal.space.personal', mobileUsage: 'Nút chuyển vùng "Cá nhân" ở đầu tab Chat của cổng khách.' },
  {
    id: 'connect.portal.call',
    mobileUsage: 'Nút gọi thoại ở đầu khung chat khách, cả phía khách và phía nhân viên (như web connect-thread).',
  },
  {
    id: 'connect.portal.video',
    mobileUsage: 'Nút gọi video ở đầu khung chat khách, cả phía khách và phía nhân viên (như web connect-thread).',
  },
  { id: 'connect.portal.settings.profile', mobileUsage: 'Dòng "Hồ sơ cá nhân" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.security', mobileUsage: 'Dòng "Bảo mật & mật khẩu" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.privacy', mobileUsage: 'Dòng "Tin nhắn & quyền riêng tư" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.calls', mobileUsage: 'Dòng "Cuộc gọi & họp" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.notify', mobileUsage: 'Dòng "Thông báo" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.storage', mobileUsage: 'Dòng "Dung lượng & lưu trữ" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.language', mobileUsage: 'Dòng "Ngôn ngữ" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.terms', mobileUsage: 'Dòng "Điều khoản" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.methods', mobileUsage: 'Dòng "Cách đăng nhập" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.delete', mobileUsage: 'Dòng "Xoá tài khoản" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.claim', mobileUsage: 'Dòng "Tạo tài khoản" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.portal.settings.companies', mobileUsage: 'Dòng "Doanh nghiệp khác" ở tab Cài đặt của cổng khách.' },
  { id: 'connect.moderate.remove', mobileUsage: 'Mục "Gỡ tin" trong menu nhấn giữ tin nhắn khách ở khung chat nhân viên (quyền kiểm duyệt).' },
  { id: 'connect.moderate.lock', mobileUsage: 'Nút "Khoá tài khoản" ở Thông tin khách phía nhân viên.' },
  { id: 'connect.moderate.unlock', mobileUsage: 'Nút "Mở khoá" ở Thông tin khách phía nhân viên khi tài khoản đang bị khoá.' },
  { id: 'connect.access-log', mobileUsage: 'Mục "Nhật ký truy cập" ở Thông tin khách phía nhân viên.' },
  { id: 'connect.card.order', mobileUsage: 'Icon thẻ đơn hàng gửi trong khung chat khách.' },
  { id: 'connect.card.contract', mobileUsage: 'Icon thẻ hợp đồng gửi trong khung chat khách.' },
  { id: 'connect.card.payment-term', mobileUsage: 'Icon thẻ đợt thanh toán gửi trong khung chat khách.' },
  { id: 'connect.card.warranty', mobileUsage: 'Icon thẻ bảo hành gửi trong khung chat khách.' },
  { id: 'connect.card.promotion', mobileUsage: 'Icon thẻ khuyến mãi gửi trong khung chat khách.' },
  { id: 'connect.card.receivable', mobileUsage: 'Icon thẻ công nợ gửi trong khung chat khách.' },
  { id: 'connect.card.project', mobileUsage: 'Icon thẻ dự án gửi trong khung chat khách.' },
  { id: 'connect.card.task', mobileUsage: 'Icon thẻ công việc gửi trong khung chat khách.' },
  { id: 'connect.card.incident', mobileUsage: 'Icon thẻ sự cố gửi trong khung chat khách.' },

  // Vị trí web khác mobile dùng lại (bổ sung khi rà 24/12)
  { id: 'nav.reports', mobileUsage: 'Mục "Báo cáo" ở thanh bên của bố cục máy tính bảng (mở màn Phân tích).' },
  { id: 'notification.crm', mobileUsage: 'Ô icon thông báo nhóm Kinh doanh (CRM) ở Trung tâm thông báo và bảng cấu hình thông báo.' },
  {
    id: 'notification.app',
    mobileUsage: 'Ô icon thông báo nhóm Ứng dụng di động (cập nhật ứng dụng) ở Trung tâm thông báo và bảng cấu hình thông báo.',
  },

  // Chat, Gọi & họp, Lịch, Thông báo, Tài khoản, Quản trị, Thành phần chung, ERP Connect bổ sung (định nghĩa ở app-slots.ts)
  ...APP_SHARED_MOBILE_USAGE,
];

/** Ghi chú chỗ hiện trên mobile của một vị trí web dùng chung (undefined: không dùng trên mobile). */
export function mobileUsageOf(slotId: string): string | undefined {
  return MOBILE_SHARED_BY_ID.get(slotId);
}

const MOBILE_SHARED_BY_ID = new Map(MOBILE_SHARED_SLOTS.map((item) => [item.id, item.mobileUsage]));

/** Tệp chép sang mobile: phiên bản + mã từng vị trí và loại (`mobile` riêng hay `shared` dùng chung với web). */
export interface MobileIconSlotsFile {
  readonly version: 1;
  readonly slots: readonly { readonly id: string; readonly kind: 'mobile' | 'shared' }[];
}

export function buildMobileIconSlotsFile(): MobileIconSlotsFile {
  return {
    version: 1,
    slots: [
      ...MOBILE_ICON_SLOTS.map((slot) => ({ id: slot.id, kind: 'mobile' as const })),
      ...MOBILE_SHARED_SLOTS.map((slot) => ({ id: slot.id, kind: 'shared' as const })),
    ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}

/** Kiểu kiểm tra lúc biên dịch: mọi phần tử đúng khuôn `IconSlotMeta`. */
const _typecheck: readonly IconSlotMeta[] = MOBILE_ICON_SLOTS;
void _typecheck;

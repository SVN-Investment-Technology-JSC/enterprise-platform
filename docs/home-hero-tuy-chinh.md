# Khối chào Trang chủ: tuỳ chỉnh theo người dùng

Khối "Xin chào, ..." ở Trang chủ (web và mobile) cho người dùng chỉnh màu nền (đơn sắc hoặc dải màu), màu chữ chính, chữ phụ,
màu nhấn (tên và con số), cỡ chữ và font. Khối chào chỉ còn phần "Hôm nay có ..." (việc chờ xử lý) và ba nút cho quản trị;
câu "Doanh nghiệp có N người dùng hoạt động trên N ứng dụng" đã bỏ, kéo theo bỏ lời gọi `GET /api/platform/v1/tenant-users`
của Trang chủ.

## API (`/api/platform/v1`, core API; mọi người dùng doanh nghiệp)

| Phương thức | Đường dẫn | Quyền | Việc |
|---|---|---|---|
| GET | `/home-hero` | đăng nhập | `{ user, company, effective, updatedAt }` |
| PUT | `/home-hero` | đăng nhập (của chính mình) | thân `{ "settings": {...} }`; `{}` là về mặc định |
| PUT | `/home-hero/company` | quản trị tenant, `tenant.manage` hoặc `core.appearance.manage` | mặc định chung của công ty |

- `effective` là giá trị cuối cùng để vẽ (mặc định hệ thống, rồi mặc định công ty, rồi tuỳ chỉnh của người dùng), đã ép tương
  phản; web và mobile vẽ đúng bản này. Mobile chỉ cần đọc `effective`.
- Trường: `bgMode` (`solid`|`gradient`), `bgFrom`, `bgTo`, `bgAngle` (0-360), `textPrimary`, `textSecondary`, `accent`
  (`#rrggbb`), `titleSize` (18-40), `bodySize` (12-20), `buttonSize` (11-18), `fontFamily` (mã trong `UI_THEME_FONTS`;
  `default` là font chính của ứng dụng). Khoá lạ bị bỏ; giá trị sai thì 400 `INVALID_HOME_HERO`, không nhận CSS tự do.
- Tương phản: mỗi màu chữ phải đạt tối thiểu 4,5:1 (WCAG AA) trên mọi màu nền (cả hai đầu dải màu); không đạt thì 400
  `HOME_HERO_LOW_CONTRAST`. Khi vẽ, màu không đạt (ví dụ công ty đổi mặc định sau khi người dùng chọn) tự được thay bằng
  trắng hoặc đen đọc rõ hơn (`resolveHomeHero`).
- Lưu ở `core_schema.home_hero_prefs` (migration `tenant/core/0038-home-hero-prefs.sql`): một dòng `user:<id>` cho mỗi người
  và một dòng `company`. Logic thuần ở `packages/contracts/identity/src/lib/home-hero.ts`.

## Giao diện

Menu "Giao diện" (`/appearance`): mọi người dùng thấy mục "Khối chào Trang chủ" (có xem trước, bộ màu dựng sẵn, cảnh báo tương
phản, "Khôi phục mặc định"); quản trị còn thấy mục "Giao diện hệ thống" và nút đặt mặc định cho công ty.

## Nguyên nhân chữ xám trên nền xanh (đã sửa)

Số và tên dùng lớp Tailwind khoá cứng `text-[#8BE1FF]`. Khi công ty đổi họ màu thông tin, `ui-theme-tailwind.css` ép lớp này
thành `--ept-info-300` (màu pha trắng 50%, xám nhạt với nhiều màu gốc). Khối chào nay dùng biến `--hero-*` đặt ngay trên khối,
không đi qua các lớp bị ép đó.

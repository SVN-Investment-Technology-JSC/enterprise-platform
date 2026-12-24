# SVN Connect theo mẫu khách hàng — W5: biến tin nhắn thành nghiệp vụ ERP, chat phiếu, Hub "Liên kết từ chat"

Nhánh `feat/mau-w5-nghiep-vu` (gốc `9c8ba117d`). Chưa push, chưa deploy. Mẫu: màn 15, 16, 17, 18 và nút "Tạo ticket từ chat" ở màn 7.

## 1. Người dùng thấy gì

| Nơi | Mô tả |
|---|---|
| Khung chat nhân viên (`/customers`, tab con Khách hàng trong khung chat, trợ lý `/desktop/chat`) | Menu của tin (nút "…" / chuột phải) có **⚡ Biến thành…**. Tin chữ của KHÁCH có từ khoá ("dừng", "lỗi", "hỏng", "hoá đơn", "hợp đồng", "báo giá", "bảo hành"…) được tô viền vàng và có chip "⚡ Biến thành 🛠 Maint.?". Dưới tin đã biến thành nghiệp vụ có chip bản ghi (mã · trạng thái · người) bấm mở chat phiếu hoặc bản ghi trong ERP. |
| Hộp "⚡ Biến thành…" (màn 15) | ✅ Task – giao việc · 📁 Project – dự án · 📄 Contract – hợp đồng · 🧾 Invoice – hoá đơn · 🛠 Maintenance – sự cố / bảo trì · 🎧 Customer Support – yêu cầu hỗ trợ. CHỈ loại người đó được tạo (quyền + phân hệ đang bật); loại gợi ý tô vàng. |
| Form (màn 16 cho sự cố) | Trích tin gốc ("Nội dung & ảnh/video tự đính kèm từ chat"), tiêu đề/mô tả điền sẵn. Sự cố: **Thiết bị** (chọn trong Kho hoặc gõ tự do = thiết bị của khách), **Mức độ** ● Khẩn cấp / Cao / Thường, **Điều người xử lý (tên công ty)** với gợi ý "đang rảnh" (= không có phiếu mở) hoặc "n phiếu đang mở", **SLA phản hồi** (phút) · **Hạn xử lý** (giờ) theo mức, nút **🚨 Tạo phiếu & điều người ngay**. Khoảng cách/ETA chưa có dữ liệu nên không hiện. |
| Chat phiếu (màn 17) | Nhóm Connect tên "INC-… thiết bị – sự cố", thành viên: khách của hội thoại gốc, người tạo (trưởng nhóm), người xử lý. Thẻ phiếu 🛠 (nền vàng, giai đoạn Tiếp nhận → Điều người → Đang xử lý → Nghiệm thu, "Phụ trách: … · SLA còn 3h12"), bot báo: "SAVINA đã điều KS. Dũng đến hiện trường.", "📍 KS. Dũng đã check-in tại Line B.", khi xong thẻ "📎 Báo cáo xử lý – … [Nghiệm thu] [Chưa đạt]" cho khách. Chat gốc có dòng "🛠 Đã tạo phiếu INC-…". |
| Hub "Liên kết từ chat" (màn 18) | Nút 🔗 ở đầu danh sách `/customers` (hoặc `/customers?view=links`, tìm nhanh "Liên kết từ chat"): chip Tất cả / Task n / Project n / Contract n / Invoice n / Maint. n / Support n, dòng biểu tượng + mã + tên, "trạng thái · người", "!" khi khẩn cấp/quá hạn. Bấm dòng mở đúng tin gốc (`/customers?conversation=<id>&message=<id>`). |
| Cột thông tin (màn 7) | Mục **Hồ sơ ERP**: số bản ghi từ chat này theo loại (Ticket: n …), chip mở bản ghi, nút viền **Tạo ticket từ chat** (hộp chọn chỉ Maintenance / Support, tin khách gần nhất làm tin gốc). |
| Bảo trì | Mức **Khẩn cấp** ở nhãn, lọc, sắp xếp (gấp trước); Cài đặt → **SLA sự cố** (phản hồi/xử lý theo mức); chi tiết phiếu có phần **Khách hàng & SLA** (hạn, check-in, kết quả nghiệm thu, "Mở chat phiếu với khách", nút **Check-in hiện trường**). |
| Cài đặt Khách hàng (quản trị) | **Biến tin nhắn thành nghiệp vụ**: "Dự án nhận việc từ khách", bật mở chat phiếu, bật gợi ý + từ khoá từng loại. |

## 2. Quyết định

| Quyết định | Lý do |
|---|---|
| Máy chủ Connect tạo bản ghi ở phân hệ gốc bằng **chính phiên của nhân viên** (Bearer + CSRF, như `HttpLinkableProvider` của Workspace) | Phân hệ gốc tự kiểm quyền và dữ liệu như ở màn của nó; một lời gọi cho web và mobile; mã/tên ở liên kết do phân hệ trả (không tin máy khách). Không dùng service token cho thao tác của nhân viên. |
| Ngoại lệ: **nghiệm thu của khách** gọi `POST /api/maintenance/v1/internal/occurrences/:id/acceptance` bằng `INTERNAL_SERVICE_TOKEN` | Khách không có phiên ERP. Connect kiểm trước: người bấm là khách, thẻ thuộc đúng chat phiếu ghi ở liên kết, khách là thành viên chat đó, giới hạn tốc độ như gửi tin; ghi audit. |
| Đồng bộ trạng thái Bảo trì → chat bằng **outbox + RabbitMQ + consumer ở worker** (mẫu sẵn có: `connect.call.ended.v1`, các hàng đợi `*.integrations.v1`) | Cùng giao dịch với thay đổi của phiếu; Bảo trì không đọc `connect_schema`, Connect không đọc `maintenance_schema`. Bảo trì phát `maintenance.incident.changed` (hợp đồng ở `contracts-integration`) chỉ cho phiếu có `connect_conversation_id`; payload là ảnh chụp đủ dựng thẻ. Hàng đợi `connect.work.v1`, chống trùng bằng `IdempotentInbox`. |
| Hook ở `writeMaintenanceOutbox` | Mọi nơi đã phát `maintenance.occurrence.assigned/completed/reopened` (giao người, đóng tay, Quy trình hoàn thành/từ chối/huỷ hiệu lực) tự kéo theo đồng bộ chat, không phải sửa từng nhánh. Lúc vừa tạo sự cố thì tắt (`connectSync: false`) vì Connect tự dựng thẻ đầu. Check-in và nghiệm thu ghi trực tiếp. |
| "Invoice" = đợt thanh toán của hợp đồng CRM | Theo quyết định của chủ dự án. W5 chỉ chọn hợp đồng + đợt, ghi liên kết và gọi bộ gửi thẻ đợt thanh toán của W4 qua cổng `CONNECT_PAYMENT_TERM_CARDS` (chưa có thì báo "thẻ hoá đơn chưa bật"). |
| "Customer Support" = yêu cầu bảo hành CRM (`POST /api/crm/v1/warranty/cases`) | Theo quyết định. Bảo hành bắt buộc chọn serial/dòng hàng đã giao (WAR-02): form tra `GET warranty/lookup?customerId=` của khách CRM đã gắn (0071). Thẻ 🎧 (source `crm.warranty`) gửi vào chat gốc. |
| Hợp đồng tạo bằng `POST /api/crm/v1/linkable/create?kind=crm.contract` | Đúng đường "Lập hợp đồng" nhanh của Workspace (cùng kiểm tra, trạng thái Nháp). |
| Dự án gắn khách bằng `POST /api/workspace/v1/crm-customers/:crm/link` rồi `POST projects {customerId}` | Luồng D1 sẵn có (bản sao khách Bán hàng trong Workspace). |
| Công việc vào "Dự án nhận việc từ khách" (cài đặt) nếu người tạo không chọn dự án khác | Workspace bắt buộc công việc thuộc dự án. |
| Thiết bị gõ tự do được nhận (`unlistedAsset`) CHỈ khi sự cố gắn khách | Thiết bị của khách thường không có trong Kho của mình; sự cố nội bộ vẫn kiểm mã Kho như cũ. |
| Mức Khẩn cấp chỉ cho phiếu (occurrences); lịch định kỳ giữ 3 mức | Khẩn cấp là của sự cố; ô chọn mức của lịch/ma trận không có Khẩn cấp. |
| SLA cấu hình ở Bảo trì (`incident.sla`), form chat ghi đè được cho từng phiếu | Bảo trì tính hạn lúc ghi nhận (phiếu tạo ở Bảo trì cũng có SLA). Mặc định: Khẩn cấp 30 phút · 4 giờ, Cao 1 giờ · 8 giờ, Thường 4 giờ · 24 giờ, Thấp 8 giờ · 72 giờ. |
| Giai đoạn thẻ phiếu | Tiếp nhận (luôn xong) → Điều người (hiện tại khi chưa giao) → Đang xử lý (đã giao, chưa xong; "Chưa đạt" quay về đây) → Nghiệm thu (đã hoàn thành chờ khách; xong khi khách nghiệm thu). Hàm `maintenanceTicketStages`. |
| Quyền mới `connect.work.create` (nhóm "Khách hàng · SVN Connect", nâng cao; có trong gói chọn nhanh `connect-agent`, `connect-manager`) | Cổng Connect cho tính năng mới; còn cần quyền tạo ở phân hệ gốc. Không cấp quyền bằng migration. |
| Hub lọc theo phạm vi hội thoại (như khung chat) + quyền ĐỌC phân hệ gốc (`workspace.read`, `crm.read`, `maintenance.read`) | Người không xem được Kinh doanh không thấy tên/trạng thái hợp đồng. |
| Bản đệm trạng thái ở liên kết | Hub hiện nhanh; sự cố cập nhật theo sự kiện; loại khác đọc lại ở phân hệ gốc (phiên người xem, tối đa 8 dòng/lần, bản đệm cũ > 10 phút). |

## 3. API nhân viên (`/api/platform/v1/connect`, hợp đồng `packages/contracts/connect/src/lib/connect-work.ts`)

Ghi cần CSRF (web) hoặc Bearer (app). Lỗi `{ statusCode, code, message }`; lỗi nghiệp vụ của phân hệ gốc (400/403/404/409/422) chuyển nguyên câu; phân hệ không trả lời → 502.

| Route | Vào / ra |
|---|---|
| `GET work/capabilities` | → `ConnectWorkCapabilities` {enabled, kinds[{kind, allowed, reason}], readableKinds, settings: ConnectWorkSettings, canConfigure, tenantName} |
| `GET work/settings` · `PUT work/settings` (quản trị) | `ConnectWorkSettings` {taskProjectId, taskProjectName, suggestEnabled, keywords{kind: string[]}, ticketChat} |
| `GET work/projects?q=` | → `{items: [{id, code, name}]}` (dự án đang thực hiện, theo quyền Workspace) |
| `GET work/people?q=` | → `{items: [{userId, name}]}` |
| `GET chat/conversations/:id/work/draft?kind=&messageId=` | → `ConnectWorkDraft` (thiếu `messageId`: tin khách gần nhất). `maintenance`: assets, assignees[{userId, name, open, free}], sla theo mức, suggestedPriority, tenantName; `support`: items (`ConnectSupportItem`), causes; `invoice`: contracts; `task`: projectId/Name; `warnings` |
| `GET work/contracts/:id/payment-terms` | → `{items: ConnectWorkPaymentTerm[]}` |
| `POST work` | `CreateConnectWorkBody` {kind, conversationId, messageId?, title?, description?, attachFiles?, task?|project?|contract?|invoice?|maintenance?|support?} → `ConnectWorkCreated` {link: ConnectWorkLinkView, ticketConversationId, cardMessageId, warnings} |
| `GET work-links?kind=&q=&before=&limit=` | → `ConnectWorkLinkPage` {items, counts{kind:n}, total, nextBefore} |
| `GET work-links/:id` | → `ConnectWorkLinkView` (ngoài phạm vi 404) |
| `GET chat/conversations/:id/work-links` | → `{items: ConnectWorkLinkView[]}` (tin gốc ở hội thoại này hoặc đây là chat phiếu) |

Bảo trì thêm: `GET /api/maintenance/v1/occurrences/incident-options` (`MaintenanceIncidentOptions`), `POST occurrences/:id/check-in` `{note?}`, `POST internal/occurrences/:id/acceptance` `{decision, note?, byName?}` (dịch vụ); `CreateMaintenanceIncidentRequest` thêm `crmCustomerId`, `connect{conversationId, messageId?}`, `unlistedAsset`, `slaResponseMinutes`, `slaResolveMinutes`; `MaintenanceOccurrence` thêm `crmCustomerId`, `connect`, `slaResponseDueAt`, `slaResolveDueAt`, `checkedInAt`, `checkInNote`, `acceptance`.

Realtime: không có sự kiện mới. Chat phiếu/thẻ/dòng hệ thống phát `connect.conversation.changed` (nhân viên nhận `connect.staff.changed`, khách nhận ở phòng riêng); khách được thêm vào chat phiếu nhận `connect.notice` (`kind: added`). Thẻ là tin `kind: 'erp_card'` (cột `messages.erp_card` của 0071, `ConnectErpCard` có thêm `variant` `ticket|report` và `dueAt`).

## 4. Dữ liệu

- `migrations/tenant/core/0077-connect-lien-ket-nghiep-vu.sql`: bảng `connect_schema.work_links` (kind, record_id, record_code, title, status/status_label/owner_name/urgent/due_at/done bản đệm, conversation_id + message_id gốc, ticket_conversation_id, card_message_id, report_message_id, customer_id, crm_customer_id, staff_path, created_by…; duy nhất (kind, record_id)); cột `settings.work_settings jsonb`.
- `migrations/tenant/maintenance/0013-incident-connect-sla.sql`: `occurrences` thêm crm_customer_id, connect_conversation_id, connect_message_id, sla_response_due_at, sla_resolve_due_at, checked_in_at, check_in_note, acceptance_decision/note/by_name/at; ràng buộc mức ưu tiên có `Emergency`; chỉ mục.
- CRM 0046: KHÔNG dùng (không cần cột mới ở Kinh doanh; liên kết nằm ở Connect).
- App mới gặp DB chưa chạy migration: Connect trả 503 "chưa cập nhật CSDL (0077)", Hub trống; Bảo trì ghi sự cố như cũ (không SLA/chat), từ chối Khẩn cấp với lỗi rõ ràng, check-in/nghiệm thu 503.

## 5. Bảo mật

- Mọi route nhân viên: `authorizedPrincipal` (JWT RS256 + quyền từ DB), Connect bật, `connect.inbox.view|connect.invite.manage`, `connect.work.create`, quyền tạo ở phân hệ gốc; hội thoại theo đúng phạm vi khung chat (`ConnectChat.access`, ngoài phạm vi 404).
- Không DTO nào của W5 trả cho khách; thẻ trong chat chỉ có mã, tên, mức, giai đoạn, người phụ trách, hạn SLA, báo cáo xử lý (có test chặn trường nội bộ).
- Tạo bản ghi giới hạn 60 lần/phút/người; nút thẻ của khách giới hạn như gửi tin. Audit: `work.create.<kind>`, `work.settings`, `work.maintenance.accepted|rejected`.
- Chép tệp của tin sang phiếu bảo trì: đọc thẳng kho (endpoint nội bộ), PUT vào URL ký của Bảo trì, tối đa 10 tệp × 25 MB; Bảo trì kiểm định dạng. Loại khác ghi tên tệp vào mô tả.

## 6. Chưa làm / cần tích hợp

- **W4**: (a) `messageViews` map cột `erp_card` → `ConnectMessageView.erpCard` và bộ vẽ `ConnectErpCard` (W5 chỉ ghi tin `erp_card` + chữ dự phòng ở `body`); (b) đăng ký `maintenanceCardActionHandler` vào registry nút thẻ (`registerConnectWorkCardHandlers(register, { databases, modules: ConnectModuleClient, limiter })`); (c) cung cấp `CONNECT_PAYMENT_TERM_CARDS` (`ConnectPaymentTermCardPort.send`) để "Invoice" gửi thẻ; (d) có thể thay `insertErpCardMessage` bằng bộ gửi thẻ chung; thẻ 🎧 hỗ trợ có thể dùng bộ dựng thẻ `crm.warranty` của W4 nếu có.
- Trạng thái công việc/dự án/hợp đồng/bảo hành đổi KHÔNG báo vào chat (chỉ bản đệm Hub đọc lại); chỉ sự cố có đồng bộ theo sự kiện.
- Người xử lý cần quyền `connect.inbox.view` hoặc `connect.invite.manage` để mở chat phiếu trong ERP (đã là thành viên nhóm).
- Không có ETA/khoảng cách; "đang rảnh" chỉ theo số phiếu chưa đóng.
- Mobile (Flutter): làm sau theo mục 3.

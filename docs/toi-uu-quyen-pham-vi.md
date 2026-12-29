# Tối ưu tra cứu lặp lại mỗi request: quyền, phạm vi, sơ đồ tổ chức, kiểm tra schema

Nhánh `perf/toi-uu-quyen` (từ `dev/release` a34c01b45). Phần C của đợt tối ưu ERP 29/12/2026.

## Bối cảnh (đo trên prod, chỉ đọc)

- tenant-db (Postgres 17, 7 DB chung một máy) CPU ~65%. Ở DB `savina`: `core_schema.employees` bị quét tuần tự hàng trăm
  lần mỗi giây lúc cao điểm, `organization_nodes`, `users`, `organization_node_assignments` cũng bị quét liên tục.
- Mỗi request qua gateway sinh khoảng 10 giao dịch ở DB tenant (đo 29/12: ~39 giao dịch/giây ở `savina` khi gateway
  ~3,6 request/giây) và ~35 kết nối mới mỗi phút.
- Một câu `SELECT ... FROM information_schema.columns ...` tốn ~5–7 ms CPU Postgres (lập kế hoạch trên view lớn; tiến trình
  Postgres mới còn tới 20–27 ms), trong khi `to_regclass(...)` ~0,2 ms. Các câu này chạy ở mỗi request trong nhiều phân hệ.
- Truy vấn phân công của ảnh sơ đồ tổ chức nối `employees` bằng điều kiện `OR` nên Postgres so mọi phân công với mọi nhân
  sự (63 × 101 = 6.300 phép so ở savina; ở 2.500 người sẽ là hàng triệu).
- `authorization_state.revision` của savina không đổi trong gần một giờ đo: bộ nhớ đệm khoá theo số hiệu này gần như luôn trúng.

## Nguồn tìm thấy

| Truy vấn | Nơi phát sinh | Tần suất |
|---|---|---|
| `SELECT s.revision::text, u.id … FROM authorization_state s JOIN users u` | `platform/identity/src/lib/tenant-authorization.ts` `resolveWithUser` (rào quyền), gọi từ `decideTenantCoreSession` (`platform-identity.service.ts`) cho MỌI request tới phân hệ (qua `ModuleAccess.decision` hoặc HRM gọi thẳng `identity.decide`) và từ `verifyAccessToken` | mỗi request, HRM 1–3 lần/request |
| `WITH RECURSIVE g AS (SELECT … FROM core_schema.data_scope_grants …)` | `platform/data-scope/src/lib/data-scope-resolver.ts` `resolveScopeUnitIds`, gọi không qua bộ đệm từ `platform/connect/src/lib/connect-scope.ts` `context` | mỗi request danh sách chat / hộp thư khách |
| Đơn vị của mình, chuỗi đơn vị cha (đệ quy), nhánh dưới (đệ quy), thành viên nhánh (nối `employees` bằng `OR`) | `connect-scope.ts` `context` (4–6 truy vấn), gọi ở `chatList`, `conversations`, `inboxCounts`, mở hội thoại, `conversationViews` | mỗi request Connect của nhân viên, có khi 2 lần/request |
| Ảnh sơ đồ tổ chức (6 truy vấn + mở pool mới) | `platform-identity.service.ts` `tenantOrganizationSnapshot`, route nội bộ `organization-snapshots` / `organization-contexts` (Procedure không giữ đệm, HRM/Workspace/CRM/worker giữ 15–60 giây) | ~10 lần/phút ở savina |
| Mở rồi đóng pool tenant mỗi lần gọi | `platform-identity.service.ts` `withTenantCoreDatabase` (ảnh sơ đồ, chuỗi quản lý `managerChain`, danh bạ tên, quản trị) | mỗi lời gọi nội bộ |
| `information_schema.columns` / `to_regclass` ở mỗi lần gọi | Connect (`connect-store` `hasColumn`, `hasReplyAttachmentColumn`; `connect-work-store`; `connect-crm-store`; cuộc gọi; push), HRM (`hrm-chief-fallback` `loadOrgFacts` — 3 lần hỏi catalog, chạy ở hầu hết luồng duyệt; cột `reports_to_position_id` ở `hrm-personnel-decisions`, `hrm-attendance-monitor`; chính sách duyệt, duyệt trực tiếp, huỷ phê duyệt, nghỉ bù, làm thêm, lương, chấm công…), CRM (`crm-events` mỗi nhịp tác vụ, công nợ, biên nhận) | mỗi request / mỗi nhịp tác vụ |
| `resolveRuleDays` mỗi ngày trong kỳ (lồng nhau `work_schedule_rule_days`, `employee_profiles`) | `modules/hrm/src/lib/infrastructure/hrm-timesheet-inputs.ts` (tính công) | 28–31 truy vấn mỗi lần tính công |
| `employees WHERE user_id = …` không kèm `tenant_id` | data-scope, connect-scope, ảnh sơ đồ, danh bạ tên | không dùng được chỉ mục `(tenant_id, user_id)` |

## Thay đổi

1. **Bộ nhớ kiểm tra schema dùng chung** — `packages/adapters/database/src/lib/schema-probe.ts`: `schemaReady`,
   `schemaFlags`, `rememberSchemaFact`. Khoá theo DB thật (`host:port/database` đọc từ `pg.Pool`/`pg.Client`), nên mỗi
   tenant một khoá, không lẫn tenant. Kết quả "đã có" nhớ mãi trong tiến trình; "chưa có" hỏi lại sau 30 giây; lỗi không nhớ;
   lời gọi đồng thời dùng chung một truy vấn. Đọc kết quả theo bí danh cột như nơi gọi cũ (`AS ok` thì đọc cột `ok`; câu
   `SELECT 1 FROM information_schema…` thì có dòng là có). Đối tượng DB giả trong test (không có định danh DB) không bị nhớ.
   Đã chuyển: Connect (11 hàm), HRM (~40 nơi, gồm `loadOrgFacts`), CRM (14 nơi), Workspace (`chatParityReady`, bảng tuỳ
   chọn kênh khi tắt thông báo, bảng nhắc hẹn, cột `crm_customer_id`, bảng đơn từ/xe/liên kết quy trình; `diagnostics`
   `schemaStatus` vẫn hỏi thẳng). Integration test Workspace đổi tên bảng giữa suite để giả "chưa migrate" gọi
   `resetSchemaProbeCache()` (chỉ cho test) sau khi đổi tên và sau khi trả lại; prod không đổi.
2. **Rào quyền** — `TenantAuthorizationService`: lời gọi ĐỒNG THỜI cùng (tenant, người) dùng chung một truy vấn rào và một
   lượt tính quyền (một lượt nạp màn hình bắn hàng chục request qua `decide` cùng lúc). Không giữ kết quả rào sau khi lượt đó
   xong: request đến sau luôn đọc revision mới. Thêm `currentRevision(tenantId)`.
3. **Phạm vi xem theo nhánh** — `DataScopeResolver.resolve(..., revision)`: truyền `authorizationRevision` của principal
   thì đổi phạm vi cấp/vai trò/người dùng làm hết hạn ngay. HRM (`branchScope`, `branchAreas`, danh sách đơn theo nhánh) đã
   truyền. `membersOfUnits` bỏ phép nối `OR` (tách thành các nhánh `UNION` có chỉ mục, kết quả giữ nguyên).
4. **Phạm vi khách của Connect** — `ConnectScope.context` giữ phần tính từ sơ đồ tổ chức + phạm vi cấp theo (tenant, người,
   chế độ chỉ-khách-của-mình, `authorizationRevision`) trong 15 giây; chỉ giữ khi principal mang số hiệu quyền.
5. **Ảnh sơ đồ tổ chức cho lời gọi nội bộ** — `tenantOrganizationSnapshotForService` giữ 10 giây theo tenant, dùng chung một
   lần dựng; màn hình người dùng (`v1/tenant-organization/snapshot`) vẫn đọc thẳng. Truy vấn phân công bỏ phép nối `OR`.
6. **Pool tenant giữ lâu cho thao tác core** — `withTenantCoreDatabase` dùng pool theo tenant (tối đa 4 kết nối, rảnh 30 giây
   tự đóng, đổi `config_version` thì dựng lại); vẫn kiểm tenant/DB còn hoạt động ở DB platform mỗi lần như cũ.
7. **Tính công gom một truy vấn** — `resolveRuleDaysOnDates`: một truy vấn cho cả kỳ, phòng ban lấy tại chính từng ngày (kết
   quả giống hệt gọi `resolveRuleDays(d, d)` từng ngày; có integration test so sánh, kể cả chuyển phòng ban giữa kỳ).
8. **HRM một lần `identity.decide` mỗi request** — `HrmContextService.getContext`: lần đầu được phép thì nhớ principal Core
   theo đối tượng request + token (WeakMap, mất cùng request); các lần kiểm sau trong cùng request (`getRequestContext`,
   `scoped`, `getProxyRequestContext`, …) kiểm trên principal đó bằng đúng `authorization.allowsModule` mà `decide` dùng.
   Lần bị từ chối không nhớ; Core không trả principal thì vẫn hỏi `decide` (không dùng quyền trong JWT); principal trả ra là
   bản sao. Phiên/gói/quyền vào module không phụ thuộc quyền nên lần đầu đã kiểm đúng cho cả request.
9. **Chỉ mục** — migration tenant core `0089-chi-muc-tra-nhan-su-theo-tai-khoan.sql` (đã đăng ký ở `tenant-migrations.ts`):
   `employees(user_id) WHERE deleted_at IS NULL` và `organization_nodes(parent_id) WHERE deleted_at IS NULL`. Chỉ thêm chỉ mục.

## Độ trễ hiệu lực (giới hạn đã chốt)

| Thay đổi | Có hiệu lực |
|---|---|
| Vai trò, quyền, quyền bổ sung, khoá/mở người dùng (`authorization_state.revision` tăng qua trigger) | Ngay ở mọi bản chạy. Lời gọi đồng thời có thể dùng chung một lượt rào đang chạy: chậm nhất bằng một truy vấn (mili giây). |
| Phạm vi xem theo nhánh (`data_scope_grants`, cũng tăng revision) với HRM và Connect | Ngay (khoá theo revision). Nơi gọi không có revision (lời gọi nội bộ, test) giữ hành vi cũ: HRM 15 giây, Connect không giữ. |
| Sơ đồ tổ chức: đơn vị, chức danh, phân công, liên kết nhân sự (không tăng revision) | Phạm vi Connect/HRM: tối đa 15 giây. Ảnh sơ đồ cho lời gọi nội bộ: tối đa 10 giây (cộng thời gian giữ của phân hệ gọi, vốn đã 15–60 giây). |
| Migration mới được áp khi tiến trình đang chạy | Bảng/cột mới được nhận ra sau tối đa 30 giây, không cần khởi động lại. |
| Phiên đăng nhập bị thu hồi, tenant bị khoá, phân hệ bị tắt | Không đổi: vẫn kiểm DB platform ở mỗi request. |

Nhiều bản chạy (replica): mọi bộ nhớ là riêng từng tiến trình, khoá theo tenant (và người); không bản nào phát kết quả cho
bản khác, nên giới hạn ở trên đúng với từng bản. Không dùng pub/sub.

## Hiệu quả kỳ vọng

- Kiểm tra schema: các câu `information_schema.columns`/`to_regclass` lặp lại gần như biến mất sau lượt đầu của mỗi tiến
  trình (mỗi câu `information_schema` bớt ~5–7 ms CPU Postgres). `loadOrgFacts` bớt 3 truy vấn/lần (2 câu nặng).
- Connect: `chat-list`, hộp thư, số đếm, mở hội thoại bớt 4–6 truy vấn/request (2 đệ quy, 2 lần quét `employees`) khi trúng
  bộ nhớ; savina ~0,2 request `chat-list`/giây cộng các route Connect khác.
- Ảnh sơ đồ nội bộ: ~10 lần/phút → tối đa 6 lần/phút/tenant, mỗi lần bớt mở kết nối mới; phép nối phân công từ
  phân công × nhân sự xuống tuyến tính.
- Rào quyền: một lượt nạp màn hình (hàng chục request đồng thời của cùng người) còn một truy vấn rào thay vì hàng chục; khi
  revision đổi, mỗi người tính lại quyền một lần thay vì mỗi request đồng thời một lần.
- Pool core giữ lâu: bớt kết nối mới tới DB tenant (savina đo ~35 kết nối mới/phút) và bớt lập kế hoạch chậm trên tiến trình
  Postgres mới.
- Tính công: 28–31 truy vấn lịch định kỳ → 1 truy vấn mỗi lần tính.
- Chỉ mục 0089: không thay đổi gì đáng kể ở quy mô hiện tại (bảng ~100 dòng Postgres vẫn quét tuần tự), cần cho mục tiêu
  2.000–2.500 người.

## Kiểm thử

- Unit test mới: `schema-probe.spec.ts` (trúng/trượt, TTL "chưa có", nhớ mãi "đã có", cách ly tenant, khoá theo tham số,
  dùng chung lượt đang chạy, không nhớ lỗi, đọc theo bí danh), `data-scope-resolver.spec.ts` (TTL, đổi revision, cách ly
  tenant/người/khu vực, dùng chung, quên lỗi, giới hạn kích thước), `connect-scope.spec.ts`, `tenant-authorization.spec.ts`
  (3 test mới: dùng chung rào/tính quyền đồng thời, không dùng chung giữa tenant, `currentRevision`),
  `platform-identity.tenant-pools.spec.ts` (pool giữ lâu, tách tenant, đổi phiên bản, ảnh sơ đồ nội bộ).
- `hrm-context.request-decision.spec.ts`: 18 bộ quyền (vai trò mẫu HRM + bộ lẻ) × có/không phạm vi nhánh × 38 kịch bản ×
  GET/POST cho kết quả cho/không cho và mã lỗi đúng như hỏi `decide` mỗi lần (dùng `allowsModule` thật của Identity), không
  bao giờ hỏi nhiều hơn, lần đầu được phép thì cả request 1 lần; thêm các ca token khác, request khác, sửa principal, Core
  không trả principal, lần đầu bị từ chối, phiên hết hạn, gọi đồng thời.
- Integration test mới: `hrm-work-schedule-resolve.integration.spec.ts` (so `resolveRuleDaysOnDates` với tra từng ngày).
- Đã chạy trên Postgres tạm (127.0.0.1:55499, DB riêng mỗi suite): data-scope 11/11, connect 393/393 (37 suite, gồm
  integration), CRM 1802/1802 (134 suite), HRM 2788/2788 (+4 bỏ qua, 225 suite, gồm integration), identity các suite liên
  quan (tenant-authorization, access-decision, appointment integration 11/11), entitlement 14/14, adapter-database 12/12.
- Đợt 2 (HRM một lần decide, Workspace nhớ schema): HRM 256/256 (17 suite liên quan: hrm-context*, ma trận quyền, nhắc việc,
  6 suite integration đi qua `getContext`), Workspace 254/254 (26 suite integration + 5 unit liên quan), adapter-database
  22/22. Bỏ `resetSchemaProbeCache()` khỏi `postgres-chat-parity` thì test "chưa migrate 0045" hỏng (xác nhận bộ nhớ có tác dụng).
- Typecheck (tsc, strict) các file đã sửa; `node tools/check-migrations.mjs` OK.
- Lỗi có sẵn trên `dev/release`, không do nhánh này: integration identity `tenant-authorization.integration`,
  `tenant-authorization.legacy-migration` (mong `moduleKeys` chỉ có `assistant`, code đã thêm `social`),
  `data-scope-grants.integration` (nhóm `connect`), `tenant-limits.integration`.

## Triển khai

- Migration: tenant core `0089-chi-muc-tra-nhan-su-theo-tai-khoan` (chỉ `CREATE INDEX IF NOT EXISTS` trên bảng nhỏ, có
  `lock_timeout`). Số 0087–0088 đang được nhánh ERP Connect khác dùng; nếu khi gộp bị trùng số thì đổi tên file + đăng ký
  trước khi merge (chưa merge thì đổi được).
- Không thêm biến môi trường, không đổi cấu hình compose/DB.
- Cần deploy lại: api (platform), hrm-api, crm-api, workspace-api, worker và các tiến trình dùng Connect/HRM/CRM (cùng image theo quy trình
  thường lệ).
- Sau khi khôi phục một DB tenant về bản cũ hơn (thiếu bảng/cột mà tiến trình đã nhớ là có), khởi động lại các API để xoá bộ
  nhớ kiểm tra schema.
- Quay lại: revert các commit của nhánh; chỉ mục 0089 vô hại, để nguyên được.

## Chưa làm / đề xuất tiếp

- `decide` vẫn hỏi DB platform (phiên + entitlement) ở mỗi request; giữ ngắn theo phiên sẽ làm chậm thu hồi phiên.
- `procedureProgressSchemaReady`, `absentDayTableReady`, `secondmentProjectsReady` (HRM) nhớ "đã có" chung cho mọi tenant
  (không theo tenant); vô hại khi mọi tenant cùng migrate lúc deploy, nên chuyển sang `schemaReady` khi sửa tới.
- Môi trường test cục bộ: `node_modules` gốc trỏ sang worktree khác có `dist` cũ của `contracts-assistant`,
  `adapter-database`, `contracts-workspace`…; chạy jest cần `--moduleNameMapper` trỏ về `src` (CI không bị).

# Tạo dự án từ hợp đồng

Trợ lý Savina đọc hợp đồng rồi đề xuất khung dự án: tên, thời gian, giai đoạn, công việc, mốc (thanh toán, nghiệm thu, bảo hành). Người dùng
luôn xem và sửa **bản nháp** trước; chỉ khi bấm "Tạo dự án" thì Không gian làm việc mới ghi dữ liệu. Đề xuất là gợi ý: mục nào AI
trích câu gốc không có nguyên văn trong hợp đồng (thường do gom số liệu từ bảng) thì giao diện gắn nhãn "AI suy luận" để người dùng xem lại.

## Chỗ dùng

| Nơi | Cách mở | Nguồn hợp đồng |
|---|---|---|
| Không gian làm việc, trang Dự án và Việc của tôi | "Tạo từ hợp đồng (AI)" | Tải tệp từ máy |
| Kinh doanh, chi tiết hợp đồng | Nút "Tạo dự án" (chỉ hợp đồng **Hiệu lực**) | Hợp đồng trên hệ thống, kèm tệp đính kèm hoặc tệp tải mới |
| Trợ lý (chat) | Thao tác `workspace.project.create-from-contract` | Hợp đồng Kinh doanh người dùng nêu, hoặc chọn tệp ngay trong card |

Nút ở Kinh doanh mở `/modules/workspace?fromCrmContract=<id>#projects`. Card Trợ lý có nút "Mở trong Dự án" mang bản nháp sang
trang Dự án của chính tab đó (`sessionStorage`, hết hạn sau 1 giờ, `?fromProposalDraft=1`).

Nút chỉ hiện khi công ty bật phân hệ Trợ lý (`loadAssistantEnabled`) và người dùng có quyền tạo dự án (`workspace.project.create` và quyền
ghi). Trợ lý và máy chủ Workspace đều kiểm lại quyền.

## Luồng

Phân hệ chỉ **khai báo**, Trợ lý đọc; Workspace không gọi máy AI và không nhận tệp.

1. Trình duyệt lấy điều gửi kèm: `GET /api/workspace/v1/project-proposals/input` (tên doanh nghiệp mình, danh mục nhóm dự án, hướng dẫn thêm,
   số mục gợi ý; có hợp đồng Kinh doanh thì kèm dữ liệu của nó, không có đơn giá và giá trị).
2. Trình duyệt nhờ Trợ lý đọc bằng phiên của người dùng (`askAssistantOutline`): `POST /api/assistant/v1/outlines/workspace.project.outline`, hoặc
   `.../upload` với tệp tải lên. Tệp đính kèm ở Kinh doanh thì gửi đường vé tải, Trợ lý tải bằng phiên người dùng nên Kinh doanh tự kiểm quyền.
3. Trình duyệt gửi kết quả cho `POST /api/workspace/v1/project-proposals`; máy chủ kiểm, đặt vào khung trong Cài đặt, trả bản nháp.
4. Người dùng sửa rồi bấm "Tạo dự án": `POST /api/workspace/v1/projects/from-proposal`.

Quy tắc đọc (tên dự án, giai đoạn, mốc, việc nào vào phần nào) nằm trong `describe` của `WORKSPACE_ASSISTANT_OUTLINES`
(`packages/contracts/workspace/src/lib/assistant-outlines.ts`). Muốn đổi cách đọc thì sửa ở đó, không viết prompt trong phân hệ.

## Tệp được nhận

- Word `.docx`, Word đời cũ `.doc`, PDF có chữ, bản scan; tối đa 20 MB, tối đa 90.000 ký tự sau khi đọc, bản scan đọc tối đa 30 trang.
- Bản scan đọc bằng ảnh nên câu trích không đối chiếu được; bản nháp có cảnh báo.
- Tệp có mật khẩu, hợp đồng lao động, bảng lương thì Trợ lý không đọc.

Trợ lý không lưu tệp, không ghi nội dung hợp đồng vào CSDL hay nhật ký; kết quả chỉ nhớ một giờ trong tiến trình để hỏi lại. Giá trị trên
hệ thống Kinh doanh không gửi cho AI, nhưng giá ghi trong tệp hợp đồng thì AI có đọc; bản nháp chỉ hiện giá trị cho người được xem tiền.

Workspace không cần thêm biến môi trường. Địa chỉ máy AI, hạn mức và nhật ký lượt gọi nằm ở Trợ lý (savina-agent).

## Cài đặt của tenant (Không gian làm việc > Cài đặt > Tạo dự án từ hợp đồng)

Lưu ở `workspace_schema.workspace_settings`, khoá `project_proposal_settings` (không cần migration). Ai dùng Workspace cũng xem
được; quản trị Workspace (`workspace.manage`) hoặc quản trị tenant mới sửa được. Chưa lưu thì dùng mặc định
(`PROJECT_PROPOSAL_SETTINGS_DEFAULTS`). Mọi tuỳ chọn đều sửa được:

- **Khung dự án**: danh sách nhóm cấp 1, mỗi nhóm có một vai trò: ký kết và tạm ứng, giai đoạn thực hiện, nghiệm thu/thanh
  toán/bảo hành, hoặc để trống. Mặc định giống các dự án đang có: `KÝ KẾT HỢP ĐỒNG`, `TRIỂN KHAI CÔNG VIỆC`, `CHI PHÍ LIÊN QUAN CỦA
  DỰ ÁN` (trống), `HỒ SƠ THANH TOÁN`. AI trả đề xuất theo 3 phần; máy chủ đặt mỗi phần vào nhóm có vai trò tương ứng (giai đoạn
  thực hiện thành việc cha ở cấp 2). Danh sách trống thì không dùng khung. Trong bản nháp, nhóm khung không xoá được.
- Đánh số tên nhóm, dùng mốc (tắt thì mốc thành công việc), số mục gợi ý tối đa (mặc định 25): AI cố viết gọn trong số này để câu trả lời
  ngắn, không bị cắt vì quá thời gian; máy chủ không cắt theo số này (chỉ cắt ở giới hạn an toàn 150 mục), vượt thì nháp có cảnh báo.
- **Mẫu tên dự án**: biến `{ten}`, `{khach}`, `{gia_tri}`, `{so_hd}`, mặc định `{ten} - {khach} - {gia_tri} VND`. Phần (cách nhau
  " - ") có biến trống thì bỏ; giá trị chỉ ghép khi người dùng được xem tiền.
- Gợi ý nhóm dự án (AI chọn trong danh mục Nhóm dự án), tên doanh nghiệp của mình, hướng dẫn thêm cho AI.

Sửa cài đặt áp dụng cho lần đọc hợp đồng tiếp theo; dự án đã tạo không đổi.

## API

- `GET /api/workspace/v1/project-proposals/input?crmContractId=`: điều gửi kèm khi nhờ Trợ lý đọc (`ProjectProposalInput`).
- `POST /api/workspace/v1/project-proposals` (JSON `ProjectProposalRequest`): kết quả Trợ lý đọc, trả `ProjectProposal` (bản nháp),
  không ghi gì.
- `POST /api/workspace/v1/projects/from-proposal` (JSON `CreateProjectFromProposalRequest`): tạo dự án, cây công việc (tối đa 3
  cấp, 150 mục) và gắn hợp đồng, trả `ProjectFromProposalResponse` (số việc tạo được, kết quả gắn hợp đồng).
- `GET` / `PUT /api/workspace/v1/project-proposal-settings`: cài đặt của tenant (`ProjectProposalSettingsResponse`).

Kiểu và mã lỗi ở `packages/contracts/workspace/src/lib/project-proposal.ts` (`PROJECT_PROPOSAL_ERRORS`). Gắn hợp đồng:

- Nguồn Kinh doanh: hợp đồng phải còn Hiệu lực; dự án được gắn với `crm.contract` qua đối tượng liên quan.
- Nguồn tệp: tuỳ chọn lưu hợp đồng Workspace (mã, tên, giá trị, ngày ký) cho khách hàng của dự án; cần quyền ghi khách hàng.

Lỗi ở bước gắn hợp đồng không làm mất dự án: kết quả trả `contract.status = 'failed'` kèm câu báo để người dùng gắn lại.

## Mã nguồn

- `packages/contracts/workspace`: khai báo cho Trợ lý (`assistant-outlines.ts`), kiểu, giới hạn, mã lỗi (`project-proposal.ts`).
- `packages/modules/workspace`: đọc kết quả, dựng khung và kiểm đề xuất (`domain/project-proposal.rules.ts`), cài đặt
  (`domain/project-proposal-settings.ts`), dịch vụ (`application/project-proposal.service.ts`), đọc Kinh doanh
  (`infrastructure/http-crm-contract-source.ts`), route (`presentation/project-proposals.controller.ts`).
- `packages/features/workspace`: hộp thoại (`components/project-from-contract-dialog.tsx`), màn Cài đặt
  (`components/project-proposal-settings.tsx`), logic bản nháp (`project-proposal-model.ts`), card Trợ lý (`components/assistant-forms.tsx`).
- `packages/features/crm/src/lib/contracts`: nút ở chi tiết hợp đồng.
- Khuôn chung cho mọi phân hệ: `packages/contracts/assistant/src/lib/assistant-outlines.ts` và `askAssistantOutline` của
  `packages/features/module-shell`.

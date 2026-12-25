# Tạo dự án từ hợp đồng

AI đọc hợp đồng rồi đề xuất khung dự án: tên, thời gian, giai đoạn, công việc, mốc (thanh toán, nghiệm thu, bảo hành). Người dùng
luôn xem và sửa **bản nháp** trước; chỉ khi bấm "Tạo dự án" thì Không gian làm việc mới ghi dữ liệu. Đề xuất là gợi ý: mục nào AI
trích câu gốc không có trong hợp đồng thì giao diện gắn nhãn "Không thấy câu này trong hợp đồng" để người dùng kiểm lại.

## Chỗ dùng

| Nơi | Cách mở | Nguồn hợp đồng |
|---|---|---|
| Không gian làm việc, trang Dự án | Nút "Tạo từ hợp đồng" | Tải tệp từ máy |
| Kinh doanh, chi tiết hợp đồng | Nút "Tạo dự án" (chỉ hợp đồng **Hiệu lực**) | Hợp đồng trên hệ thống, kèm tệp đính kèm hoặc tệp tải mới |
| Trợ lý (chat) | Thao tác `workspace.project.create-from-contract` | Hợp đồng Kinh doanh người dùng nêu, hoặc chọn tệp ngay trong card |

Nút ở Kinh doanh mở `/modules/workspace?fromCrmContract=<id>#projects`. Card Trợ lý có nút "Mở trong Dự án" mang bản nháp sang
trang Dự án của chính tab đó (`sessionStorage`, hết hạn sau 1 giờ, `?fromProposalDraft=1`).

Nút và card chỉ hiện khi status Workspace trả `capabilities.canProposeProjectFromContract = true`: người dùng có quyền tạo dự án
(`workspace.project.create` và quyền ghi) **và** máy chủ đã cấu hình LLM. Máy chủ kiểm lại quyền ở cả hai API.

## Tệp được nhận

- Word `.docx`, Word đời cũ `.doc`, PDF **có lớp chữ**; tối đa 20 MB, tối đa 90.000 ký tự sau khi đọc.
- Bản scan (PDF ảnh chụp) **chưa hỗ trợ**: hệ thống báo "chưa hỗ trợ bản scan", không gửi gì cho AI. Ngưỡng nhận biết: dưới 200 chữ
  cái, hoặc chữ có dấu dưới 10% chữ cái, hoặc PDF dưới 100 chữ cái mỗi trang.
- Định dạng kiểm theo nội dung tệp (byte đầu), không chỉ theo đuôi.

Tệp tải lên chỉ đọc trong bộ nhớ của `workspace-api`, không lưu lại, không ghi nội dung hợp đồng vào nhật ký. Với nguồn Kinh doanh,
Workspace đọc hợp đồng và tệp bằng phiên của người dùng (Kinh doanh tự kiểm quyền); đơn giá và giá trị hợp đồng không gửi cho AI.

## Cấu hình (service `workspace-api`)

| Biến | Ý nghĩa |
|---|---|
| `LLM_BASE_URL` | Gốc API chuẩn OpenAI, ví dụ `https://<máy-chủ>/v1` (gọi `POST /chat/completions`). Trống là tắt tính năng. |
| `LLM_MODEL` | Tên mô hình. Trống là tắt tính năng. |
| `LLM_API_KEY` | Khoá Bearer. Trống hoặc `none` thì không gửi header `Authorization`. Đặt ở Coolify, không ghi vào repo. |
| `LLM_TIMEOUT_MS` | Thời gian chờ một lần gọi, mặc định `150000`. |
| `LLM_MAX_CONCURRENCY` | Số lượt đọc chạy cùng lúc mỗi replica, mặc định `2` (bằng số slot của máy chủ LLM). Hết lượt thì báo "AI đang bận" (429). |
| `PROJECT_PROPOSAL_OWN_COMPANIES` | Tên pháp lý của doanh nghiệp dùng hệ thống, ngăn bằng `;`. AI coi đây là "bên mình" và không gợi ý làm khách hàng. |

Đổi biến cần khởi động lại `workspace-api`. Máy chủ LLM cần nhận tham số `enable_thinking: false` (Qwen) và tốt nhất hỗ trợ
`response_format: json_schema`; máy chủ từ chối `json_schema` (400) thì client tự lùi về `json_object`.

Gateway nginx có location riêng `/api/workspace/v1/project-proposals`: nhận tệp tới 25 MB, chờ tới 180 giây, không thay lỗi bằng
trang bảo trì (502/503 ở đây là JSON có câu báo tiếng Việt). Gateway dev (`tools/dev-gateway.mjs`) không giới hạn nên không cần sửa.

## API

- `POST /api/workspace/v1/project-proposals` (multipart): `file` và/hoặc `crmContractId`, `crmDocumentId`. Trả `ProjectProposal`
  (bản nháp), không ghi gì.
- `POST /api/workspace/v1/projects/from-proposal` (JSON `CreateProjectFromProposalRequest`): tạo dự án, cây công việc (tối đa 3
  cấp, 150 mục) và gắn hợp đồng, trả `ProjectFromProposalResponse` (số việc tạo được, kết quả gắn hợp đồng).

Kiểu và mã lỗi ở `packages/contracts/workspace/src/lib/project-proposal.ts` (`PROJECT_PROPOSAL_ERRORS`). Gắn hợp đồng:

- Nguồn Kinh doanh: hợp đồng phải còn Hiệu lực; dự án được gắn với `crm.contract` qua đối tượng liên quan.
- Nguồn tệp: tuỳ chọn lưu hợp đồng Workspace (mã, tên, giá trị, ngày ký) cho khách hàng của dự án; cần quyền ghi khách hàng.

Lỗi ở bước gắn hợp đồng không làm mất dự án: kết quả trả `contract.status = 'failed'` kèm câu báo để người dùng gắn lại.

## Mã nguồn

- `packages/adapters/ai`: đọc chữ trong tệp (`DocumentTextExtractor`, nạp `markitdown-ts`/`word-extractor` khi cần), nhận biết
  bản scan, client LLM (`LlmClient`, giới hạn lượt chạy cùng lúc).
- `packages/modules/workspace`: quy tắc phân tích và kiểm đề xuất (`domain/project-proposal.rules.ts`), prompt và dịch vụ
  (`application/project-proposal.*`), đọc Kinh doanh (`infrastructure/http-crm-contract-source.ts`), route
  (`presentation/project-proposals.controller.ts`).
- `packages/features/workspace`: hộp thoại (`components/project-from-contract-dialog.tsx`), logic bản nháp
  (`project-proposal-model.ts`), card Trợ lý (`components/assistant-forms.tsx`).
- `packages/features/crm/src/lib/contracts`: nút ở chi tiết hợp đồng.
- Kinh doanh có route đọc nội dung tệp cho máy chủ: `GET /api/crm/v1/documents/:id/content` (kiểm quyền như tải tệp).

`markitdown-ts` và `word-extractor` khai báo ở `apps/workspace-api/package.json` để bước prune của Docker đưa vào image; thiếu
chúng thì đọc tệp báo lỗi khi chạy.

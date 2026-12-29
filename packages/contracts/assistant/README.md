# contracts-assistant

Chuẩn khai báo thao tác và bản tóm tắt (brief) cho Trợ lý Savina, và tin nhắn `postMessage` giữa khung ERP với khung chat Trợ lý.

Trợ lý không tự ghi dữ liệu nghiệp vụ. Khi người dùng nhờ "tạo cuộc họp với anh Bình chiều mai", Trợ lý soạn bản nháp
rồi khung ERP mở popup của chính phân hệ với dữ liệu điền sẵn; người dùng xem, sửa và bấm lưu như khi tự nhập. Mọi kiểm
tra dữ liệu và quyền vẫn ở API của phân hệ.

## Khai báo thao tác

Mỗi phân hệ khai trong `packages/contracts/<phân hệ>/src/lib/assistant-actions.ts`:

```ts
import { defineAssistantActions, draftOf } from '@enterprise-platform/contracts-assistant';

export const WORKSPACE_ASSISTANT_ACTIONS = defineAssistantActions('workspace', {
  createMeeting: {
    key: 'workspace.event.create',
    title: 'Tạo cuộc họp',
    hints: ['đặt lịch họp', 'mời họp'],
    permission: 'workspace.task.write',
    page: '/modules/workspace#calendar',
    draft: draftOf<CreateCalendarEventRequest>({
      title: 'Tiêu đề cuộc họp',
      attendeeUserIds: { describe: 'Người tham dự', lookup: '/api/workspace/v1/members' },
    }),
  },
});
```

- `permission` là khoá quyền có sẵn của phân hệ; người không có quyền không thấy thao tác.
- `draftOf<Request>` bắt lỗi typecheck khi ghi sai tên trường của request.
- Spec của phân hệ gọi `expect(assistantActionProblems(WORKSPACE_ASSISTANT_ACTIONS)).toEqual([])`.

## Khai báo bản tóm tắt

Brief cho Trợ lý gom một danh sách dài thành nhóm, ví dụ đơn làm thêm giờ đang chờ duyệt. Khai trong
`packages/contracts/<phân hệ>/src/lib/assistant-briefs.ts` bằng `defineAssistantBriefs`; mẫu là `HRM_ASSISTANT_BRIEFS`.

- `read` là GET danh sách có sẵn, Trợ lý gọi bằng phiên của người xem. `model` là các ô đưa cho mô hình ngôn ngữ; ô không
  khai thì mô hình không thấy.
- `checks`: mô hình chỉ đọc ra con số có trong ô chữ `from`, mã so với `field`.
- Spec của phân hệ gọi `expect(assistantBriefProblems(HRM_ASSISTANT_BRIEFS)).toEqual([])`. Hàm này chặn ô lương, ngân
  hàng, giấy tờ, bảo hiểm, chi phí, loại nghỉ.
- `AssistantBriefRequest` và `AssistantBriefResponse` là thân và phản hồi của `POST /api/assistant/v1/briefs/{key}`.

## Khai báo nguồn số liệu

Để người dùng hỏi bằng lời ("doanh số tháng này", "hợp đồng Sông Giang"). Khai trong
`packages/contracts/<phân hệ>/src/lib/assistant-reads.ts` bằng `defineAssistantReads`; spec gọi `assistantReadProblems`.

- `path` là GET danh sách có sẵn mà màn hình đang dùng, Trợ lý gọi bằng phiên của người hỏi. `columns` là các ô được giữ lại;
  khoá là đường tới ô trong một dòng (`customer.name`).
- `params` là tham số API có sẵn mà Trợ lý được điền. Cộng tổng, đếm và gộp do mã của Trợ lý làm trên cột `number`.

## Khai báo tóm tắt một hồ sơ

Khai trong `assistant-summaries.ts` bằng `defineAssistantSummaries`; spec gọi `assistantSummaryProblems`. Màn hình gửi đúng
phần trao đổi người xem đang thấy qua `<AssistantSummary>` của `feature-module-shell`.

## Khai báo đọc chứng từ

Để Trợ lý đọc hoá đơn, biên lai đính kèm hồ sơ. Khai trong `assistant-extracts.ts` bằng `defineAssistantExtracts`; spec gọi
`assistantExtractProblems`. Mẫu là `FINANCE_ASSISTANT_EXTRACTS`.

- `fields` là các ô cần chép từ chứng từ, mỗi ô có `type` (`text`, `code`, `date`, `money`, `percent`, `taxcode`) để mô tả
  cho mô hình. Ô `required` áp cho các loại trong `requiredFor`.
- `kinds` là các loại chứng từ; mô hình chọn một mã cho mỗi chứng từ, tối đa `maxDocuments` chứng từ một tệp.
- `download` (tuỳ chọn) là GET vé tải tệp đã lưu của chính phân hệ, có `{id}` và `{fileId}`. Trợ lý gọi bằng phiên của người
  xem nên người không xem được hồ sơ thì không đọc được tệp.
- Trợ lý chỉ trả chữ đúng như in (`AssistantExtractValue`: `text`, `page`, `quote`, `source`, `found`). Đổi ra số, ngày, tính
  độ tin cậy và so với hồ sơ do mã của phân hệ làm.
- `POST /api/assistant/v1/extracts/{key}` nhận `{ file }` (đường vé tải) hoặc `{ ref }` (sha256 do `/upload` trả);
  `POST /api/assistant/v1/extracts/{key}/upload` nhận tệp chưa lưu (multipart, trường `file`). Phản hồi là
  `AssistantExtractResponse`; `askAssistantFile` của `feature-module-shell` gửi tệp và tự hỏi lại khi đang `pending`.

## Khai báo đọc tài liệu dài

Để Trợ lý đọc một hợp đồng, hồ sơ dài thành dàn ý mà phân hệ biến thành bản nháp. Khai trong `assistant-outlines.ts` bằng
`defineAssistantOutlines`; spec gọi `assistantOutlineProblems`. Mẫu là `WORKSPACE_ASSISTANT_OUTLINES` (hợp đồng thành khung dự án).

- `fields` là các ô chung, `sections` là các phần, `kinds` là loại mục, `item` là ô của mỗi mục. Quy tắc nghiệp vụ viết vào
  `describe` của từng thứ, không viết prompt trong phân hệ.
- `params` là điều màn hình gửi kèm mỗi lần đọc: tên công ty mình, danh mục để chọn, hướng dẫn thêm trong Cài đặt.
- Trợ lý đọc Word (`.docx`, `.doc`), PDF có chữ, bản scan và ảnh; kiểm câu trích (`found`), không lưu tệp hay kết quả. Không đọc
  hợp đồng lao động, bảng lương.
- Danh sách dài (bảng khối lượng, danh mục): khai `partChars` để đọc từng phần. Mỗi lượt gửi `part`, kết quả có `parts`; phân hệ ghép dần
  và gửi kèm điều phần sau cần biết qua `params`. Khai `verbatim` là ô chép nguyên văn thì không hỏi `quote`, `found` xét theo ô đó.
  Mẫu là `CRM_ASSISTANT_OUTLINES.quoteVolume` (tệp khối lượng của khách thành đề xuất thiết bị).
- `askAssistantOutline` của `feature-module-shell` gửi tệp chưa lưu, tệp đã lưu (`downloads`) hoặc chỉ dữ liệu trên hệ thống, rồi tự
  hỏi lại khi đang `pending`. API phân hệ nhận kết quả, dựng bản nháp; người dùng xem rồi mới lưu.

API của phân hệ trả mọi danh mục ở `GET /api/<phân hệ>/v1/assistant/actions`, qua `assistantActionsController` của
`platform-module-access`:

```ts
assistantActionsController('finance', FINANCE_ASSISTANT_ACTIONS, undefined, {
  reads: FINANCE_ASSISTANT_READS,
  extracts: FINANCE_ASSISTANT_EXTRACTS,
});
```

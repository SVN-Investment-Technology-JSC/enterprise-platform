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

API của phân hệ trả mọi danh mục ở `GET /api/<phân hệ>/v1/assistant/actions`, qua `assistantActionsController` của
`platform-module-access`:

```ts
assistantActionsController('finance', FINANCE_ASSISTANT_ACTIONS, undefined, { reads: FINANCE_ASSISTANT_READS });
```

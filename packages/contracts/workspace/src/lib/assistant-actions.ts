import { defineAssistantActions, draftOf } from '@enterprise-platform/contracts-assistant';
import type {
  CreateEventRequest,
  CreateStandaloneTaskRequest,
  CreateWorkItemRequest,
} from './contracts-workspace.js';
import type { ProjectFromContractDraft } from './project-proposal.js';

/** Danh bạ cả tổ chức (`{ people: [{ userId, displayName, unitNames }] }`): đổi tên người thành `userId`. */
const PEOPLE_LOOKUP = '/api/workspace/v1/directory';
/** Dự án người dùng thấy được (`?search=` theo tên hoặc mã): đổi tên dự án thành `id`. */
const PROJECTS_LOOKUP = '/api/workspace/v1/projects';
/** Hợp đồng Kinh doanh đang hiệu lực (`?q=` theo mã, tên): đổi mã hoặc tên hợp đồng thành `id`. */
const ACTIVE_CRM_CONTRACTS_LOOKUP = '/api/crm/v1/contracts?status=ACTIVE&limit=1000';

/** Bản nháp nhiều việc của một dự án (không phải request API): form tạo từng việc một. */
export interface WorkItemsDraft {
  readonly projectId: string;
  readonly items: readonly {
    readonly title: string;
    readonly description?: string;
    /** Tên người làm, không phải mã: form tự tìm trong danh bạ. */
    readonly assignee?: string;
    readonly plannedEnd?: string;
  }[];
}

/**
 * Thao tác Trợ lý của Không gian làm việc. Trang form nhúng của phân hệ (`/modules/workspace/assistant/form`, trong card
 * của khung chat) mở đúng form tạo sẵn có với bản nháp; mọi ô tạo đều cần quyền `workspace.task.write`, như guard của
 * API (`POST` ngoài tài liệu).
 */
export const WORKSPACE_ASSISTANT_ACTIONS = defineAssistantActions('workspace', {
  createEvent: {
    key: 'workspace.event.create',
    title: 'Tạo cuộc họp hoặc sự kiện',
    hints: ['tạo cuộc họp', 'đặt lịch họp', 'mời họp', 'tạo sự kiện', 'lịch sinh hoạt'],
    permission: 'workspace.task.write',
    page: '/modules/workspace#my-work',
    draft: draftOf<CreateEventRequest>({
      projectId: {
        describe:
          'Mã dự án khi người dùng nêu tên hay mã dự án của sự kiện. Không nêu dự án thì bỏ trống: lịch cá nhân, không thuộc dự án.',
        lookup: PROJECTS_LOOKUP,
      },
      title: { describe: 'Tiêu đề ngắn, ví dụ "Họp giao ban tuần".', required: true },
      description: 'Nội dung, chương trình, tài liệu cần chuẩn bị. Bỏ trống nếu người dùng không nói.',
      location: 'Địa điểm hoặc link họp trực tuyến. Bỏ trống nếu người dùng không nói.',
      eventType: 'Một trong: meeting (họp, mặc định), activity (sinh hoạt), other (khác).',
      startAt:
        'Giờ bắt đầu, ISO 8601 kèm múi giờ, ví dụ 2026-10-20T14:00:00+07:00. Không nói ngày thì là hôm nay.',
      endAt:
        'Giờ kết thúc, ISO 8601 kèm múi giờ, cùng ngày với giờ bắt đầu. Không nói thì bằng giờ bắt đầu cộng 60 phút.',
      allDay: 'true khi sự kiện kéo dài cả ngày; mặc định false.',
      participantUserIds: {
        describe:
          'Danh sách userId người được mời. Người tạo là người tổ chức và luôn có mặt, không cần liệt kê. Sự kiện của dự án chỉ mời được thành viên dự án.',
        lookup: PEOPLE_LOOKUP,
      },
    }),
  },
  createWorkItem: {
    key: 'workspace.work-item.create',
    title: 'Tạo công việc trong dự án',
    hints: ['tạo công việc trong dự án', 'thêm việc vào dự án', 'giao việc trong dự án', 'thêm mốc dự án'],
    permission: 'workspace.task.write',
    page: '/modules/workspace#my-work',
    draft: draftOf<CreateWorkItemRequest>({
      projectId: {
        describe: 'Mã dự án chứa công việc. Tra theo tên hoặc mã dự án người dùng nói.',
        lookup: PROJECTS_LOOKUP,
        required: true,
      },
      title: { describe: 'Tên công việc ngắn gọn.', required: true },
      description: 'Yêu cầu, kết quả cần nộp theo lời người dùng, không chép lại tên công việc. Bỏ trống nếu người dùng không nói.',
      itemType: 'Một trong: task (công việc, mặc định), milestone (mốc), phase (nhóm công việc).',
      priority: 'Một trong: low, normal (mặc định), high, urgent.',
      assigneeUserId: {
        describe:
          'userId người phụ trách, phải là thành viên dự án. Không nói thì bỏ trống: form chọn sẵn chính người dùng.',
        lookup: PEOPLE_LOOKUP,
      },
      participantUserIds: {
        describe: 'Danh sách userId người thực hiện cùng, là thành viên dự án, không gồm người phụ trách.',
        lookup: PEOPLE_LOOKUP,
      },
      plannedStart: 'Ngày bắt đầu dự kiến, dạng YYYY-MM-DD.',
      plannedEnd: 'Ngày kết thúc dự kiến (hạn), dạng YYYY-MM-DD, không trước ngày bắt đầu.',
      estimateHours: 'Số giờ ước lượng, số không âm.',
    }),
  },
  createStandaloneTask: {
    key: 'workspace.standalone-task.create',
    title: 'Giao việc ngoài dự án',
    hints: ['giao việc', 'tạo việc cá nhân', 'nhắc việc', 'việc ngoài dự án', 'tạo đầu việc'],
    permission: 'workspace.task.write',
    page: '/modules/workspace#tasks',
    draft: draftOf<CreateStandaloneTaskRequest>({
      title: { describe: 'Tên công việc ngắn gọn.', required: true },
      description: 'Yêu cầu, kết quả cần nộp theo lời người dùng, không chép lại tên công việc. Bỏ trống nếu người dùng không nói.',
      priority: 'Một trong: low, normal (mặc định), high, urgent.',
      assigneeUserId: {
        describe:
          'userId người phụ trách, bất kỳ ai trong tổ chức. Không nói, hoặc người dùng tự xưng (tôi, em, mình…) là người làm, thì bỏ trống: form chọn sẵn chính người dùng.',
        lookup: PEOPLE_LOOKUP,
      },
      participantUserIds: {
        describe:
          'Danh sách userId người cùng làm việc này, không gồm người phụ trách và người theo dõi.',
        lookup: PEOPLE_LOOKUP,
      },
      followerUserIds: {
        describe:
          'Danh sách userId người theo dõi: người người dùng nói là "theo dõi", "nắm thông tin", "để biết"; chỉ xem và nhận thông báo, không cùng làm.',
        lookup: PEOPLE_LOOKUP,
      },
      plannedStart: 'Ngày bắt đầu, dạng YYYY-MM-DD.',
      dueDate: 'Hạn hoàn thành, dạng YYYY-MM-DD, không trước ngày bắt đầu.',
    }),
  },
  createWorkItems: {
    key: 'workspace.work-item.create-many',
    title: 'Tạo nhiều công việc trong dự án',
    hints: ['tách biên bản họp thành việc', 'ghi chú họp ra danh sách việc', 'tạo nhiều công việc'],
    permission: 'workspace.task.write',
    page: '/modules/workspace#my-work',
    draft: draftOf<WorkItemsDraft>({
      projectId: {
        describe: 'Mã dự án chứa các công việc. Không nêu dự án thì bỏ trống.',
        lookup: PROJECTS_LOOKUP,
        required: true,
      },
      items: {
        describe:
          'Mỗi việc một phần tử: [{ "title": tên việc ngắn, "description": yêu cầu theo ghi chú, "assignee": tên người làm như ghi chú, bỏ chữ anh, chị, "plannedEnd": hạn YYYY-MM-DD }]. Chỉ lấy việc có trong ghi chú, tối đa 20 việc. Không rõ người làm hay hạn thì bỏ ô đó. Form đang mở thì không gửi lại ô này.',
        required: true,
      },
    }),
  },
  createProjectFromContract: {
    key: 'workspace.project.create-from-contract',
    title: 'Tạo dự án từ hợp đồng',
    hints: ['tạo dự án từ hợp đồng', 'lập dự án theo hợp đồng', 'đọc hợp đồng tạo dự án', 'tạo dự án cho hợp đồng'],
    // Card mở hộp thoại của Dự án: chọn tệp ngay trong card hoặc dùng hợp đồng Kinh doanh, xem bản nháp rồi mới xác nhận.
    permission: 'workspace.project.create',
    page: '/modules/workspace#projects',
    draft: draftOf<ProjectFromContractDraft>({
      crmContractId: {
        describe:
          'Mã hợp đồng bán hàng đang hiệu lực khi người dùng nêu số hoặc tên hợp đồng. Không nêu thì bỏ trống: người dùng chọn tệp hợp đồng trong form.',
        lookup: ACTIVE_CRM_CONTRACTS_LOOKUP,
      },
    }),
  },
});

import { defineAssistantOutlines } from '@enterprise-platform/contracts-assistant';

/**
 * Tài liệu dài của Kinh doanh cho Trợ lý đọc. Tệp khối lượng của khách (Excel, Word, PDF, bản scan) đính kèm báo giá thành danh
 * sách nhà máy, thiết bị, hạng mục; Kinh doanh gộp với cột Thiết bị của báo giá rồi gửi sang Testinghub làm đề xuất
 * (`domain/testinghub-proposal.ts`), phòng thí nghiệm xem và sửa rồi mới tạo thiết bị.
 */
export const CRM_ASSISTANT_OUTLINES = defineAssistantOutlines('crm', {
  quoteVolume: {
    key: 'crm.quote-volume.outline',
    title: 'Đọc khối lượng thí nghiệm từ tệp của khách',
    permission: 'crm.quote.write',
    document:
      'Bảng khối lượng, danh mục thiết bị hoặc yêu cầu báo giá thí nghiệm điện khách hàng gửi. Dàn ý là danh sách thiết bị cần thí nghiệm theo từng nhà máy, trạm biến áp.',
    downloads: ['/api/crm/v1/documents/{fileId}/download'],
    params: {
      deviceTypes: 'Danh mục loại thiết bị của phòng thí nghiệm',
      previousPlants: 'Nhà máy, trạm đã gặp ở các phần trước của tài liệu (gọi lại đúng tên này nếu là cùng một nơi)',
      currentPlant: 'Nhà máy, trạm đang nói tới ở cuối phần trước; thiết bị đứng trước tên nhà máy đầu tiên của phần này thuộc về nơi đó',
    },
    fields: {
      projectName: { type: 'text', describe: 'Tên dự án hoặc công trình chung của tài liệu; phần này không ghi thì để rỗng' },
    },
    kinds: {
      plant:
        'Nhà máy, trạm biến áp, trạm cắt có thiết bị riêng, gồm nhiều thiết bị. Tiêu đề nhóm công việc, nhóm thiết bị hay ngăn lộ ("Thí nghiệm thiết bị nhất thứ", "Phần nhị thứ", "Phía 220kV", "Ngăn 271") không phải nhà máy',
      device: 'Một dòng thiết bị cần thí nghiệm',
    },
    item: {
      name: {
        type: 'text',
        required: true,
        describe:
          'Tên nhà máy, trạm hoặc tên thiết bị như tài liệu ghi. Dòng ghi song ngữ thì chỉ lấy phần tiếng Việt. Không kèm số thứ tự, mã hiệu định mức, số lượng',
      },
      sign: {
        type: 'text',
        describe:
          'Ký hiệu vận hành hay vị trí của thiết bị (271, 471-7, T1, TU483), nhiều ký hiệu cách nhau bằng dấu phẩy. Mã định mức (EA.21140) và mã chức năng rơ le (50/51, 87T, FR) không phải ký hiệu. Tài liệu không ghi thì để rỗng',
      },
      voltage: { type: 'text', describe: 'Cấp điện áp phía thiết bị làm việc, kèm đơn vị: 22kV, 0.4kV. Máy biến áp thì lấy phía cao nhất. Không rõ thì để rỗng' },
      quantity: { type: 'text', describe: 'Số lượng ghi ở dòng thiết bị, chỉ chữ số; không ghi thì để rỗng. Nhà máy thì để rỗng' },
      deviceType: {
        type: 'choice',
        choices: 'deviceTypes',
        describe:
          'Loại thiết bị trong danh mục cùng nghĩa với tên thiết bị. Viết tắt: MBA là máy biến áp; TU, VT là máy biến điện áp; TI, CT là máy biến dòng điện; MC là máy cắt; DCL là dao cách ly; CSV là chống sét van. Rơ le xếp theo chức năng chính: 21 là khoảng cách; 50, 51, 67 là quá dòng; 87T là so lệch máy biến áp; 87L là so lệch đường dây; 87B là so lệch thanh cái; 87G là so lệch máy phát. Không có loại nào đúng thì để rỗng, không chọn đại',
      },
      tests: {
        type: 'text',
        describe:
          'Các phép thử, chức năng bảo vệ tài liệu ghi cho thiết bị này (ở các dòng ngay dưới hoặc trong ngoặc), cách nhau bằng dấu chấm phẩy. Tên ngăn lộ, nhóm thiết bị, xuất xứ không phải phép thử. Không ghi thì để rỗng, không tự thêm',
      },
    },
    sections: {
      devices: {
        kinds: ['plant', 'device'],
        group: 'plant',
        describe:
          'Mỗi nhà máy, trạm là một mục plant chứa các thiết bị của nó. Cả tài liệu chỉ nói về một nhà máy (ghi ở tên dự án, công trình) thì mọi thiết bị thuộc nhà máy đó. Tài liệu không ghi tên nhà máy nào thì các thiết bị đứng ngoài. Bỏ qua dòng tổng cộng, tiêu đề nhóm, chi phí đi lại, thuê xe, nhân công, làm báo cáo; dòng phép thử nằm dưới một thiết bị thì vào ô tests của thiết bị đó, không thành thiết bị',
      },
    },
    maxItems: 200,
    verbatim: 'name',
    partChars: 3500,
  },
});

import {
  applyJevRisk,
  classifyElementRisk,
  extractElementLabel,
  isIgnoredElement,
  isRouteBlockedForScreenAgent,
  resolveEffectiveTarget,
} from './screen-agent-policy';

describe('screen-agent-policy', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    delete (document as unknown as { elementFromPoint?: unknown }).elementFromPoint;
  });

  describe('isRouteBlockedForScreenAgent', () => {
    it('chặn /platform và mọi đường dẫn con, kể cả kèm query/hash/hoa thường', () => {
      expect(isRouteBlockedForScreenAgent('/platform')).toBe(true);
      expect(isRouteBlockedForScreenAgent('/platform/')).toBe(true);
      expect(isRouteBlockedForScreenAgent('/platform/tenants')).toBe(true);
      expect(isRouteBlockedForScreenAgent('/platform/users?tab=roles#top')).toBe(true);
      expect(isRouteBlockedForScreenAgent('/PLATFORM/settings')).toBe(true);
    });

    it('cho phép các phân hệ nghiệp vụ thông thường', () => {
      expect(isRouteBlockedForScreenAgent('/modules/hrm')).toBe(false);
      expect(isRouteBlockedForScreenAgent('/modules/finance/invoices')).toBe(false);
      expect(isRouteBlockedForScreenAgent('/platforms')).toBe(false);
      expect(isRouteBlockedForScreenAgent('/app/platform')).toBe(false);
    });
  });

  describe('isIgnoredElement', () => {
    it('nhận diện phần tử và con cháu bên trong vùng Trợ lý, HUD và cờ ignore', () => {
      document.body.innerHTML = `
        <aside id="savina-assistant-panel"><button id="btn-in-panel">Đóng</button></aside>
        <div id="savina-screen-agent-hud"><button id="btn-in-hud">Dừng</button></div>
        <div data-screen-agent-hud="true"><span id="span-in-confirm">Cho phép</span></div>
        <div data-page-agent-ignore="true"><button id="btn-ignored">Bỏ qua</button></div>
        <div id="root" data-page-agent-not-interactive="true"><button id="child-in-react-root">Mở phiếu</button></div>
        <div data-browser-use-ignore="true"><a id="bu-ignored">Link</a></div>
        <button id="normal-btn">Xem danh sách</button>
      `;

      expect(isIgnoredElement(null)).toBe(false);
      expect(isIgnoredElement(document.getElementById('btn-in-panel'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('savina-assistant-panel'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('btn-in-hud'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('span-in-confirm'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('btn-ignored'))).toBe(true);
      // patchReact() của page-controller gắn data-page-agent-not-interactive lên #root: chỉ chặn chính #root, KHÔNG chặn con cháu bên trong.
      expect(isIgnoredElement(document.getElementById('root'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('child-in-react-root'))).toBe(false);
      expect(isIgnoredElement(document.getElementById('bu-ignored'))).toBe(true);
      expect(isIgnoredElement(document.getElementById('normal-btn'))).toBe(false);
    });
  });

  describe('resolveEffectiveTarget và phòng chống lỗi hit-test', () => {
    it('chặn cú bấm khi tọa độ (x, y) rơi vào lớp phủ bị cấm đè lên nút bình thường', () => {
      document.body.innerHTML = `
        <button id="safe-btn">Xem chi tiết</button>
        <div id="savina-screen-agent-hud"><button id="hud-stop">Dừng (Esc)</button></div>
      `;
      const safeBtn = document.getElementById('safe-btn') as HTMLElement;
      const hudStop = document.getElementById('hud-stop') as HTMLElement;

      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: jest.fn().mockReturnValue(hudStop),
      });

      expect(resolveEffectiveTarget(safeBtn, 100, 200)).toBe(hudStop);
      const classification = classifyElementRisk(safeBtn, 'all-mutations', { x: 100, y: 200 });
      expect(classification.decision).toBe('block');
      expect(classification.reason).toBe('Phần tử được bảo vệ, Trợ lý không được thao tác.');
    });

    it('phân loại theo nút thật bị hit-test khi lớp phủ chứa nút nguy hiểm đè lên thẻ div thường', () => {
      document.body.innerHTML = `
        <div id="underneath">Vùng trống</div>
        <button id="overlay-delete" class="ant-btn ant-btn-dangerous"><span>Xóa vĩnh viễn</span></button>
      `;
      const underneath = document.getElementById('underneath') as HTMLElement;
      const deleteSpan = document.querySelector('#overlay-delete span') as HTMLElement;
      const deleteButton = document.getElementById('overlay-delete') as HTMLElement;

      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: jest.fn().mockReturnValue(deleteSpan),
      });

      expect(resolveEffectiveTarget(underneath, 50, 50)).toBe(deleteButton);
      const classification = classifyElementRisk(underneath, 'destructive-only', { x: 50, y: 50 });
      expect(classification).toEqual({
        decision: 'confirm',
        risk: 'destructive',
        label: 'Xóa vĩnh viễn',
      });
    });
  });

  describe('extractElementLabel', () => {
    it('ưu tiên aria-label, title, text, value và cắt gọn tối đa 80 ký tự', () => {
      const btnAria = document.createElement('button');
      btnAria.setAttribute('aria-label', '  Lưu   hồ sơ nhân sự  ');
      btnAria.textContent = 'Text khác';
      expect(extractElementLabel(btnAria)).toBe('Lưu hồ sơ nhân sự');

      const btnTitle = document.createElement('button');
      btnTitle.setAttribute('title', 'Xóa dòng');
      expect(extractElementLabel(btnTitle)).toBe('Xóa dòng');

      const submitInput = document.createElement('input');
      submitInput.type = 'submit';
      submitInput.value = 'Gửi biểu mẫu';
      expect(extractElementLabel(submitInput)).toBe('Gửi biểu mẫu');

      const longBtn = document.createElement('button');
      longBtn.textContent = 'A'.repeat(120);
      expect(extractElementLabel(longBtn)).toHaveLength(80);
    });
  });

  describe('classifyElementRisk', () => {
    it('luôn yêu cầu xác nhận (destructive) cho nút hủy diệt tiếng Việt và tiếng Anh ở cả hai chế độ', () => {
      const labels = [
        'Xóa nhân viên',
        'Xoá công ty',
        'Hủy phiếu',
        'Huỷ đơn',
        'Khóa sổ kế toán',
        'Thu hồi chứng từ',
        'Gỡ bỏ quyền',
        'Vô hiệu hóa tài khoản',
        'Tắt phân hệ',
        'Duyệt chi',
        'Phê duyệt đề nghị',
        'Phê chuẩn hợp đồng',
        'Chuyển tiền',
        'Chi tiền mặt',
        'Thanh toán hóa đơn',
        'Delete record',
        'Remove member',
        'Destroy token',
        'Revoke access',
        'Archive project',
        'Approve payment',
        'Reject request',
        'Pay now',
        'Disburse',
      ];

      for (const label of labels) {
        const button = document.createElement('button');
        button.textContent = label;
        expect(classifyElementRisk(button, 'all-mutations')).toMatchObject({
          decision: 'confirm',
          risk: 'destructive',
        });
        expect(classifyElementRisk(button, 'destructive-only')).toMatchObject({
          decision: 'confirm',
          risk: 'destructive',
        });
      }

      const dangerClassBtn = document.createElement('button');
      dangerClassBtn.className = 'ant-btn ant-btn-dangerous';
      dangerClassBtn.textContent = 'Tiếp tục';
      expect(classifyElementRisk(dangerClassBtn, 'destructive-only')).toMatchObject({
        decision: 'confirm',
        risk: 'destructive',
      });

      const dangerAttrBtn = document.createElement('button');
      dangerAttrBtn.setAttribute('data-danger', 'true');
      dangerAttrBtn.textContent = 'Thực hiện';
      expect(classifyElementRisk(dangerAttrBtn, 'destructive-only')).toMatchObject({
        decision: 'confirm',
        risk: 'destructive',
      });

      const confirmDestructiveBtn = document.createElement('button');
      confirmDestructiveBtn.setAttribute('data-confirm', 'destructive');
      confirmDestructiveBtn.textContent = 'Xử lý';
      expect(classifyElementRisk(confirmDestructiveBtn, 'destructive-only')).toMatchObject({
        decision: 'confirm',
        risk: 'destructive',
      });
    });

    it('phân biệt chế độ all-mutations và destructive-only cho nút ghi/gửi dữ liệu (commit)', () => {
      const labels = [
        'Lưu lại',
        'Tạo mới',
        'Gửi đề xuất',
        'Duyệt đơn',
        'Xác nhận',
        'Hoàn tất',
        'Ban hành quy trình',
        'Cập nhật thông tin',
        'Nộp báo cáo',
        'Xuất kho',
        'Nhập kho',
        'Xuất phiếu',
        'Chốt bảng công',
        'Ký văn bản',
        'Phát hành',
        'Save changes',
        'Submit form',
        'Create task',
        'Send email',
        'Confirm order',
        'Publish',
        'Apply filter',
        'Post journal',
      ];

      for (const label of labels) {
        const button = document.createElement('button');
        button.textContent = label;
        expect(classifyElementRisk(button, 'all-mutations')).toMatchObject({
          decision: 'confirm',
          risk: 'commit',
        });
        expect(classifyElementRisk(button, 'destructive-only')).toMatchObject({
          decision: 'allow',
          risk: 'commit',
        });
      }

      const submitBtn = document.createElement('button');
      submitBtn.type = 'submit';
      submitBtn.textContent = 'Đi tiếp';
      expect(classifyElementRisk(submitBtn, 'all-mutations')).toMatchObject({
        decision: 'confirm',
        risk: 'commit',
      });
      expect(classifyElementRisk(submitBtn, 'destructive-only')).toMatchObject({
        decision: 'allow',
        risk: 'commit',
      });
    });

    it('cho phép thao tác đọc và điều hướng an toàn (không khớp nhầm Payroll với Pay)', () => {
      const safeLabels = ['Xem chi tiết', 'Lọc theo phòng ban', 'Payroll', 'Trang sau', 'Mở bộ lọc'];
      for (const label of safeLabels) {
        const button = document.createElement('button');
        button.textContent = label;
        expect(classifyElementRisk(button, 'all-mutations')).toEqual({
          decision: 'allow',
          risk: 'safe',
          label,
        });
      }
    });

    const html = (markup: string) => {
      document.body.innerHTML = markup;
      return document.querySelector<HTMLElement>('[data-t]') as HTMLElement;
    };

    it.each([
      ['thẻ gập ở Trang chủ', '<button data-t type="button" aria-expanded="false">Đơn từ cần bạn duyệt 0</button>'],
      ['thẻ lọc dự án', '<button data-t type="button" role="tab" aria-selected="false">Lưu trữ 0</button>'],
      ['thẻ có chữ huỷ', '<button data-t type="button" role="tab">Đã hủy 3</button>'],
      ['liên kết trong phân hệ', '<a data-t href="/modules/hrm/requests?create=leave">Đăng ký nghỉ phép</a>'],
      ['liên kết trong trang', '<a data-t href="#contracts">Duyệt hợp đồng</a>'],
      ['nút mở hộp thoại', '<button data-t type="button" aria-haspopup="dialog" aria-expanded="false">Tạo đơn / yêu cầu</button>'],
      ['nút mở menu', '<button data-t type="button" aria-haspopup="menu" aria-label="Chọn loại đơn để tạo">Tạo đơn mới</button>'],
    ])('%s chỉ mở chỗ khác nên không hỏi, kể cả khi Jev bảo hỏi', (_, markup) => {
      const target = html(markup);
      const local = classifyElementRisk(target, 'all-mutations');
      expect(local).toMatchObject({ decision: 'allow', risk: 'safe', settled: true });
      expect(applyJevRisk(local, target, 'confirm').decision).toBe('allow');
    });

    it.each([
      ['liên kết tải tệp', '<a data-t href="/api/finance/v1/export">Gửi báo cáo</a>'],
      ['liên kết giả làm nút', '<a data-t href="#">Duyệt</a>'],
      ['liên kết ra ngoài', '<a data-t href="//la.test/x">Gửi</a>'],
      ['nút gửi form có hộp thoại', '<form><button data-t type="submit" aria-haspopup="dialog">Lưu</button></form>'],
      ['nút nguy hiểm mở hộp thoại', '<button data-t class="ant-btn-dangerous" aria-haspopup="dialog">Xóa</button>'],
      ['nút đánh dấu phải xác nhận', '<button data-t type="button" aria-expanded="false" data-confirm="commit">Chốt</button>'],
      ['nút lưu thường', '<button data-t type="button">Lưu các thay đổi</button>'],
    ])('%s vẫn phải hỏi', (_, markup) => {
      expect(classifyElementRisk(html(markup), 'all-mutations').decision).toBe('confirm');
    });

    it('"Nhật ký" không bị hiểu là "ký"', () => {
      expect(classifyElementRisk(html('<button data-t>Nhật ký báo cáo tiến độ</button>'), 'all-mutations').decision).toBe('allow');
      expect(classifyElementRisk(html('<button data-t>Ký nhật ký</button>'), 'all-mutations').decision).toBe('confirm');
    });

    it('nút tạo, giao ở trang thì theo Jev; trong form hay hộp thoại thì luôn hỏi', () => {
      const decide = (markup: string) => {
        const target = html(markup);
        return applyJevRisk(classifyElementRisk(target, 'all-mutations'), target, 'safe').decision;
      };
      for (const label of ['Tạo đơn', 'Giao việc', 'Lập phiếu chi', 'Đăng ký tăng ca']) {
        const button = `<button data-t type="button">${label}</button>`;
        expect(decide(button)).toBe('allow');
        expect(decide(`<form>${button}</form>`)).toBe('confirm');
        expect(decide(`<div role="dialog">${button}</div>`)).toBe('confirm');
      }
      expect(decide('<form><button data-t type="button">Thêm dòng</button></form>')).toBe('allow');
    });

    it('"Lưu trữ", "Đăng ký" theo Jev; Lưu, Gửi, Duyệt, Đăng luôn hỏi dù Jev bảo an toàn', () => {
      const decide = (label: string, review: 'safe' | 'confirm' | 'fallback') => {
        const target = html(`<button data-t type="button">${label}</button>`);
        return applyJevRisk(classifyElementRisk(target, 'all-mutations'), target, review).decision;
      };
      for (const label of ['Lưu trữ', 'Đăng ký làm thêm', 'Tạo dự án']) {
        expect([decide(label, 'safe'), decide(label, 'confirm'), decide(label, 'fallback')]).toEqual(['allow', 'confirm', 'confirm']);
      }
      for (const label of ['Lưu', 'Lưu thay đổi', 'Gửi duyệt đơn', 'Duyệt', 'Đăng bài', 'Xác nhận']) {
        const expected = label === 'Đăng bài' ? 'allow' : 'confirm';
        expect(decide(label, 'safe')).toBe(expected);
        expect(decide(label, 'confirm')).toBe('confirm');
      }
    });
  });
});

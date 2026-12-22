import {
  inputAntdDatePicker,
  isAntdDatePickerInput,
  isAntdSelectElement,
  patchAntdElements,
  selectAntdOption,
} from './antd-patch';

describe('antd-patch', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  describe('patchAntdElements', () => {
    it('bổ sung aria-label tạm thời cho Antd Select và DatePicker trước updateTree và khôi phục sau afterUpdate', () => {
      document.body.innerHTML = `
        <div class="ant-form-item">
          <div class="ant-form-item-label"><label>Phòng ban</label></div>
          <div class="ant-select">
            <div class="ant-select-selector" id="dept-selector">
              <span class="ant-select-selection-placeholder">Chọn phòng ban</span>
            </div>
          </div>
        </div>
        <div class="ant-form-item">
          <div class="ant-form-item-label"><label>Trạng thái</label></div>
          <div class="ant-select">
            <div class="ant-select-selector" id="status-selector" aria-label="Gốc">
              <span class="ant-select-selection-item">Đang hoạt động</span>
            </div>
          </div>
        </div>
        <div class="ant-form-item">
          <div class="ant-form-item-label"><label>Ngày bắt đầu</label></div>
          <div class="ant-picker">
            <input id="start-date" placeholder="DD/MM/YYYY" />
          </div>
        </div>
      `;

      const controller = new EventTarget();
      const unpatch = patchAntdElements(controller);
      const deptSelector = document.getElementById('dept-selector') as HTMLElement;
      const statusSelector = document.getElementById('status-selector') as HTMLElement;
      const startDate = document.getElementById('start-date') as HTMLInputElement;

      controller.dispatchEvent(new Event('beforeUpdate'));
      expect(deptSelector.getAttribute('aria-label')).toBe('Phòng ban: Chọn phòng ban');
      expect(statusSelector.getAttribute('aria-label')).toBe('Trạng thái: Đang hoạt động');
      expect(startDate.getAttribute('aria-label')).toBe('Ngày bắt đầu (DD/MM/YYYY)');

      controller.dispatchEvent(new Event('afterUpdate'));
      expect(deptSelector.getAttribute('aria-label')).toBeNull();
      expect(statusSelector.getAttribute('aria-label')).toBe('Gốc');
      expect(startDate.getAttribute('aria-label')).toBeNull();

      unpatch();
      controller.dispatchEvent(new Event('beforeUpdate'));
      expect(deptSelector.getAttribute('aria-label')).toBeNull();
    });
  });

  describe('selectAntdOption', () => {
    it('mở dropdown portal, lọc tìm kiếm, chọn đúng tùy chọn và báo thành công', async () => {
      document.body.innerHTML = `
        <div class="ant-select" id="select-root">
          <div class="ant-select-selector">
            <input role="combobox" class="ant-select-selection-search-input" />
          </div>
        </div>
      `;

      const selector = document.querySelector('.ant-select-selector') as HTMLElement;
      const combobox = document.querySelector('input[role="combobox"]') as HTMLInputElement;
      expect(isAntdSelectElement(selector)).toBe(true);
      expect(isAntdSelectElement(combobox)).toBe(true);

      const selectedClicks: string[] = [];
      const inputEvents: string[] = [];
      combobox.addEventListener('input', () => inputEvents.push(combobox.value));

      selector.addEventListener('click', () => {
        const dropdown = document.createElement('div');
        dropdown.className = 'ant-select-dropdown';
        dropdown.innerHTML = `
          <div class="ant-select-item-option" title="Phòng Kỹ thuật">Phòng Kỹ thuật</div>
          <div class="ant-select-item-option" title="Phòng Kế toán">Phòng Kế toán</div>
          <div class="ant-select-item-option ant-select-item-option-disabled" title="Phòng Đã đóng">Phòng Đã đóng</div>
        `;
        dropdown.querySelectorAll('.ant-select-item-option').forEach((opt) => {
          opt.addEventListener('click', () => selectedClicks.push(opt.getAttribute('title') ?? ''));
        });
        document.body.appendChild(dropdown);
      });

      const result = await selectAntdOption(combobox, 'kế toán');
      expect(result.success).toBe(true);
      expect(result.message).toContain('Phòng Kế toán');
      expect(inputEvents).toEqual(['kế toán']);
      expect(selectedClicks).toEqual(['Phòng Kế toán']);
    });

    it('trả về danh sách các lựa chọn hiện có (tối đa 10) khi không tìm thấy mục khớp', async () => {
      document.body.innerHTML = `
        <div class="ant-select">
          <div class="ant-select-selector">
            <input role="combobox" readonly />
          </div>
        </div>
        <div class="ant-select-dropdown">
          ${Array.from({ length: 12 }, (_, i) => `<div class="ant-select-item-option">Lựa chọn ${i + 1}</div>`).join('')}
        </div>
      `;

      const selector = document.querySelector('.ant-select-selector') as HTMLElement;
      const result = await selectAntdOption(selector, 'Không tồn tại');

      expect(result.success).toBe(false);
      expect(result.message).toContain('Không tìm thấy lựa chọn "Không tồn tại"');
      expect(result.message).toContain('Lựa chọn 1');
      expect(result.message).toContain('Lựa chọn 10');
      expect(result.message).not.toContain('Lựa chọn 11');
    });
  });

  describe('inputAntdDatePicker', () => {
    it('nhận diện DatePicker input, đặt giá trị qua native setter và phát sự kiện input/change/Enter/blur', async () => {
      document.body.innerHTML = `
        <div class="ant-picker">
          <input id="picker-input" />
        </div>
      `;
      const input = document.getElementById('picker-input') as HTMLInputElement;
      expect(isAntdDatePickerInput(input)).toBe(true);

      const events: string[] = [];
      input.addEventListener('input', () => events.push(`input:${input.value}`));
      input.addEventListener('change', () => events.push(`change:${input.value}`));
      input.addEventListener('keydown', (e) => events.push(`keydown:${e.key}`));
      input.addEventListener('keyup', (e) => events.push(`keyup:${e.key}`));
      input.addEventListener('blur', () => events.push('blur'));

      const result = await inputAntdDatePicker(input, '15/06/2026');
      expect(result.success).toBe(true);
      expect(input.value).toBe('15/06/2026');
      expect(events).toEqual([
        'input:15/06/2026',
        'change:15/06/2026',
        'keydown:Enter',
        'keyup:Enter',
        'blur',
      ]);
    });
  });
});

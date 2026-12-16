const DROPDOWN_WAIT_TIMEOUT_MS = 600;
const DROPDOWN_POLL_INTERVAL_MS = 50;
const MAX_REPORTED_OPTIONS = 10;

export interface AntdActionResult {
  readonly success: boolean;
  readonly message: string;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
}

function findFormItemLabel(element: Element): string {
  const formItem = element.closest('.ant-form-item');
  if (!formItem) return '';
  const labelEl = formItem.querySelector('.ant-form-item-label label, label');
  return normalizeText(labelEl?.textContent);
}

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  const proto = Object.getPrototypeOf(input) as HTMLInputElement;
  const descriptor =
    Object.getOwnPropertyDescriptor(proto, 'value') ??
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set) {
    descriptor.set.call(input, value);
  } else {
    input.value = value;
  }
}

/**
 * Vá DOM cho Ant Design Select và DatePicker trước/sau mỗi lần `PageController` trích xuất cây DOM:
 * - Bổ sung `aria-label` tạm thời kết hợp nhãn form + giá trị/placeholder cho `.ant-select-selector`
 *   và `.ant-picker input` để LLM nhận diện đúng trường dữ liệu.
 * - Khôi phục nguyên trạng thuộc tính ngay ở sự kiện `afterUpdate` hoặc khi dọn dẹp.
 */
export function patchAntdElements(pageController: EventTarget): () => void {
  const snapshots = new Map<Element, string | null>();

  const rememberAndSetAriaLabel = (element: Element, nextLabel: string) => {
    if (!nextLabel) return;
    if (!snapshots.has(element)) {
      snapshots.set(element, element.getAttribute('aria-label'));
    }
    element.setAttribute('aria-label', nextLabel);
  };

  const restoreAll = () => {
    for (const [element, previous] of snapshots.entries()) {
      if (previous === null) {
        element.removeAttribute('aria-label');
      } else {
        element.setAttribute('aria-label', previous);
      }
    }
    snapshots.clear();
  };

  const onBeforeUpdate = () => {
    restoreAll();
    if (typeof document === 'undefined') return;

    const selectors = document.querySelectorAll('.ant-select-selector');
    for (const selector of Array.from(selectors)) {
      const formLabel = findFormItemLabel(selector);
      const selectedItems = Array.from(selector.querySelectorAll('.ant-select-selection-item'))
        .map((item) => normalizeText(item.textContent))
        .filter(Boolean)
        .join(', ');
      const placeholder = normalizeText(selector.querySelector('.ant-select-selection-placeholder')?.textContent);
      const currentValue = selectedItems || placeholder;
      const existing = normalizeText(selector.getAttribute('aria-label'));

      const parts = [formLabel || existing, currentValue].filter(Boolean);
      const combined = parts.length === 2 ? `${parts[0]}: ${parts[1]}` : parts[0] ?? '';
      if (combined && combined !== existing) {
        rememberAndSetAriaLabel(selector, combined);
      }
    }

    const pickerInputs = document.querySelectorAll('.ant-picker input');
    for (const input of Array.from(pickerInputs)) {
      if (normalizeText(input.getAttribute('aria-label'))) continue;
      const formLabel = findFormItemLabel(input);
      const placeholder = normalizeText(input.getAttribute('placeholder'));
      const parts = [formLabel, placeholder ? `(${placeholder})` : ''].filter(Boolean);
      const combined = parts.join(' ').trim();
      if (combined) {
        rememberAndSetAriaLabel(input, combined);
      }
    }
  };

  const onAfterUpdate = () => {
    restoreAll();
  };

  pageController.addEventListener('beforeUpdate', onBeforeUpdate);
  pageController.addEventListener('afterUpdate', onAfterUpdate);

  return () => {
    pageController.removeEventListener('beforeUpdate', onBeforeUpdate);
    pageController.removeEventListener('afterUpdate', onAfterUpdate);
    restoreAll();
  };
}

/** Kiểm tra phần tử có nằm trong thành phần Ant Design Select không. */
export function isAntdSelectElement(element: HTMLElement): boolean {
  return element.closest('.ant-select') !== null;
}

/** Kiểm tra phần tử có phải ô nhập liệu của Ant Design DatePicker không. */
export function isAntdDatePickerInput(element: HTMLElement): boolean {
  return element.tagName === 'INPUT' && element.closest('.ant-picker') !== null;
}

function isDropdownVisible(dropdown: Element): boolean {
  if (dropdown.classList.contains('ant-select-dropdown-hidden')) return false;
  if (dropdown instanceof HTMLElement && dropdown.style.display === 'none') return false;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const computed = window.getComputedStyle(dropdown);
    if (computed.display === 'none' || computed.visibility === 'hidden') return false;
  }
  return true;
}

function escapeAttributeValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function findActiveDropdown(listboxId: string | null): Element | null {
  if (typeof document === 'undefined') return null;
  const candidates = Array.from(
    document.body.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden)'),
  ).filter(isDropdownVisible);

  if (candidates.length === 0) return null;
  if (listboxId) {
    const exact = candidates.find(
      (dropdown) => dropdown.querySelector(`[id="${escapeAttributeValue(listboxId)}"]`) !== null,
    );
    if (exact) return exact;
  }
  return candidates[candidates.length - 1] ?? null;
}

function getOptionLabel(option: Element): string {
  const title = normalizeText(option.getAttribute('title'));
  if (title) return title;
  return normalizeText(option.textContent);
}

function findMatchingOption(
  dropdown: Element,
  normalizedTarget: string,
): { readonly match: HTMLElement | null; readonly available: string[] } {
  const options = Array.from(
    dropdown.querySelectorAll<HTMLElement>('.ant-select-item-option:not(.ant-select-item-option-disabled)'),
  );
  const available: string[] = [];
  let exactMatch: HTMLElement | null = null;
  let substringMatch: HTMLElement | null = null;

  for (const option of options) {
    const label = getOptionLabel(option);
    if (!label) continue;
    available.push(label);
    const normalizedLabel = label.toLowerCase();
    if (!exactMatch && normalizedLabel === normalizedTarget) {
      exactMatch = option;
    } else if (!substringMatch && normalizedLabel.includes(normalizedTarget)) {
      substringMatch = option;
    }
  }

  return { match: exactMatch ?? substringMatch, available };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Mở dropdown portal của Ant Design Select, lọc nhanh nếu ô cho phép tìm kiếm, chờ portal hiển thị
 * và chọn đúng tùy chọn khớp `optionText` (ưu tiên khớp chính xác rồi tới khớp chứa chuỗi).
 */
export async function selectAntdOption(element: HTMLElement, optionText: string): Promise<AntdActionResult> {
  const selectRoot = element.closest<HTMLElement>('.ant-select');
  if (!selectRoot) {
    return {
      success: false,
      message: 'Phần tử không thuộc thành phần Ant Design Select.',
    };
  }

  const selector = selectRoot.querySelector<HTMLElement>('.ant-select-selector') ?? selectRoot;
  selector.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  selector.click();

  const combobox = selectRoot.querySelector<HTMLInputElement>(
    'input[role="combobox"], input.ant-select-selection-search-input',
  );
  const listboxId = combobox?.getAttribute('aria-controls') ?? combobox?.getAttribute('aria-owns') ?? null;

  if (combobox && !combobox.readOnly && !combobox.disabled && combobox.getAttribute('readonly') === null) {
    combobox.focus();
    setNativeInputValue(combobox, optionText);
    combobox.dispatchEvent(new Event('input', { bubbles: true }));
  }

  const normalizedTarget = normalizeText(optionText).toLowerCase();
  const deadline = Date.now() + DROPDOWN_WAIT_TIMEOUT_MS;
  let lastVisibleDropdown: Element | null = null;
  let lastAvailable: string[] = [];

  while (true) {
    const dropdown = findActiveDropdown(listboxId);
    if (dropdown) {
      lastVisibleDropdown = dropdown;
      const { match, available } = findMatchingOption(dropdown, normalizedTarget);
      lastAvailable = available;
      if (match) {
        const matchedLabel = getOptionLabel(match);
        match.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        match.click();
        return {
          success: true,
          message: `Đã chọn tùy chọn "${matchedLabel}".`,
        };
      }
    }

    if (Date.now() >= deadline) break;
    await delay(DROPDOWN_POLL_INTERVAL_MS);
  }

  if (!lastVisibleDropdown) {
    return {
      success: false,
      message: `Không mở được danh sách lựa chọn cho "${optionText}".`,
    };
  }

  const preview = lastAvailable.slice(0, MAX_REPORTED_OPTIONS);
  const availableText =
    preview.length > 0 ? ` Các lựa chọn hiện có: ${preview.join(', ')}.` : ' Danh sách hiện không có lựa chọn nào.';

  return {
    success: false,
    message: `Không tìm thấy lựa chọn "${optionText}".${availableText}`,
  };
}

/**
 * Nhập giá trị ngày/giờ vào Ant Design DatePicker bằng native setter kèm phím Enter và blur để rc-picker xác nhận.
 */
export async function inputAntdDatePicker(input: HTMLInputElement, value: string): Promise<AntdActionResult> {
  input.focus();
  setNativeInputValue(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }),
  );
  input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
  input.blur();

  return {
    success: true,
    message: `Đã nhập giá trị ngày "${value}".`,
  };
}

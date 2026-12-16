'use client';

import { TimePicker } from 'antd';
import dayjs from 'dayjs';

export interface TimePickerInputProps {
  /** "HH:mm" (24 giờ). */
  value?: string;
  onChange?: (val: string) => void;
  disabled?: boolean;
  'aria-label'?: string;
  /** Chiều cao ô nhập (px). Mặc định 32; dùng 38 để thẳng hàng với SearchableSelect. */
  height?: number;
  /** Cho gõ giờ trực tiếp (ví dụ 20:25) ngoài việc chọn trong hai cột giờ, phút. Mặc định chỉ chọn, không gõ. */
  allowTyping?: boolean;
  /** Bước phút của cột phút (mặc định 1). Giờ gõ tay vẫn nhận mọi phút. */
  minuteStep?: 1 | 5 | 10 | 15 | 20 | 30;
}

const FORMAT = 'HH:mm';

/**
 * Ô chọn giờ 24 giờ (HH:mm) của Ant Design: một ô hiện "09:00", bấm vào xổ ra hai cột (giờ, phút) để chọn, không gõ.
 * Không dùng `<input type="time">` gốc vì nó hiện AM/PM tuỳ ngôn ngữ trình duyệt.
 */
export function TimePickerInput({
  value,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  height = 32,
  allowTyping = false,
  minuteStep = 1,
}: TimePickerInputProps) {
  const parsed = value ? dayjs(value, FORMAT, true) : null;
  const current = parsed && parsed.isValid() ? parsed : null;
  const emit = (time: dayjs.Dayjs | null) => {
    if (!time) return;
    const next = time.format(FORMAT);
    if (next !== value) onChange?.(next);
  };
  return (
    <TimePicker
      aria-label={ariaLabel}
      className="w-full"
      style={{ height, borderRadius: 6, fontSize: height >= 36 ? 13.5 : 12 }}
      // Nằm trong hộp thoại có lớp mờ z-index 9000-9999 (Lịch biểu, MinimalPopupForm): hai cột giờ/phút phải nổi lên trên lớp đó,
      // nếu không popup mặc định của antd (z-index 1050) bị che và không chọn được giờ.
      styles={{ popup: { root: { zIndex: 10050 } } }}
      value={current}
      format={FORMAT}
      minuteStep={minuteStep}
      placeholder="--:--"
      disabled={disabled}
      allowClear={false}
      showNow={false}
      needConfirm={false}
      inputReadOnly={!allowTyping}
      changeOnBlur={allowTyping}
      use12Hours={false}
      // needConfirm=false: antd chỉ gọi onChange khi gõ rồi Enter/blur; còn bấm giờ/phút trong hai cột thì giữ bản nháp và bỏ khi popup
      // đóng (giá trị trong ô nhìn như đã đổi nhưng form không nhận). onSelect chạy ngay mỗi lần bấm cột nên cập nhật giá trị tại đó.
      onSelect={emit}
      onChange={emit}
    />
  );
}

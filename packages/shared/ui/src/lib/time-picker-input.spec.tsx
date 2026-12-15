import { render } from '@testing-library/react';
import dayjs from 'dayjs';
import { TimePickerInput } from './time-picker-input';

// antd không mở được popup trong jsdom, nên ghi lại props mà component truyền cho TimePicker.
interface CapturedProps {
  styles?: { popup?: { root?: { zIndex?: number } } };
  minuteStep?: number;
  inputReadOnly?: boolean;
  onSelect?: (time: dayjs.Dayjs) => void;
  onChange?: (time: dayjs.Dayjs | null) => void;
}
const pickerProps: CapturedProps[] = [];
jest.mock('antd', () => ({
  ...jest.requireActual('antd'),
  TimePicker: (props: CapturedProps) => {
    pickerProps.push(props);
    return null;
  },
}));

const last = (): CapturedProps => pickerProps[pickerProps.length - 1] as CapturedProps;

describe('TimePickerInput', () => {
  beforeEach(() => {
    pickerProps.length = 0;
  });

  // Hộp thoại có lớp mờ z-index 9000-9999; popup mặc định của antd (1050) nằm dưới nên hai cột giờ/phút bị che.
  it('hai cột giờ/phút nổi trên lớp mờ của hộp thoại', () => {
    render(<TimePickerInput aria-label="Giờ" value="07:00" />);
    expect(last().styles?.popup?.root?.zIndex).toBeGreaterThan(9999);
  });

  it('chuyển bước phút cho cột phút, mặc định 1', () => {
    render(<TimePickerInput value="07:00" />);
    expect(last().minuteStep).toBe(1);
    render(<TimePickerInput value="07:00" minuteStep={5} />);
    expect(last().minuteStep).toBe(5);
  });

  it('chỉ cho gõ khi allowTyping', () => {
    render(<TimePickerInput value="07:00" />);
    expect(last().inputReadOnly).toBe(true);
    render(<TimePickerInput value="07:00" allowTyping />);
    expect(last().inputReadOnly).toBe(false);
  });

  // needConfirm=false: bấm cột giờ/phút chỉ là bản nháp trong antd, không gọi onChange; phải nhận qua onSelect.
  it('bấm giờ/phút trong cột (onSelect) trả về "HH:mm" ngay', () => {
    const onChange = jest.fn();
    render(<TimePickerInput value="07:00" onChange={onChange} />);
    last().onSelect?.(dayjs('2026-12-15 08:30'));
    expect(onChange).toHaveBeenCalledWith('08:30');
  });

  it('gõ tay xong (onChange) trả về "HH:mm"; giá trị trống hay không đổi thì bỏ qua', () => {
    const onChange = jest.fn();
    render(<TimePickerInput value="07:00" allowTyping onChange={onChange} />);
    last().onChange?.(dayjs('2026-12-15 17:45'));
    expect(onChange).toHaveBeenCalledWith('17:45');
    onChange.mockClear();
    last().onChange?.(null);
    last().onChange?.(dayjs('2026-12-15 07:00'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

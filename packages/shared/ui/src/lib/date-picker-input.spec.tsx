import { render } from '@testing-library/react';
import { DatePickerInput, DateTimePickerInput, MonthPickerInput } from './date-picker-input';

// antd không mở được lịch trong jsdom, nên ghi lại props mà component truyền cho DatePicker.
const pickerProps: { styles?: { popup?: { root?: { zIndex?: number } } } }[] = [];
jest.mock('antd', () => ({
  ...jest.requireActual('antd'),
  DatePicker: (props: (typeof pickerProps)[number]) => {
    pickerProps.push(props);
    return null;
  },
}));

// Hộp thoại MinimalPopupForm có lớp mờ z-index 9999; lịch mặc định của antd (1050) nằm dưới lớp đó nên bị mờ và che.
describe('Lịch chọn ngày trong hộp thoại', () => {
  beforeEach(() => {
    pickerProps.length = 0;
  });

  it.each([
    ['chọn ngày', () => <DatePickerInput aria-label="Ngày" />],
    ['chọn tháng', () => <MonthPickerInput aria-label="Tháng" />],
    ['chọn ngày giờ', () => <DateTimePickerInput aria-label="Ngày giờ" />],
  ])('lịch %s nổi trên lớp mờ của hộp thoại', (_name, element) => {
    render(element());
    expect(pickerProps[0]?.styles?.popup?.root?.zIndex).toBeGreaterThan(9999);
  });
});

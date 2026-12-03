import { fireEvent, render, screen } from '@testing-library/react';
import { EMPTY_TRANSPORT, TransportField, toTransportPayload, transportError, type TransportFieldValue } from './transport-field';

describe('transportError và toTransportPayload', () => {
  it('chưa chọn phương tiện thì hợp lệ và không gửi gì', () => {
    expect(transportError(EMPTY_TRANSPORT)).toBeNull();
    expect(toTransportPayload(EMPTY_TRANSPORT)).toBeNull();
  });
  it('phương tiện ngoài chỉ ghi loại phương tiện', () => {
    const external: TransportFieldValue = { mode: 'EXTERNAL', detail: ' Máy bay ' };
    expect(transportError({ ...external, detail: '' })).toMatch(/loại phương tiện/);
    expect(toTransportPayload(external)).toEqual({ mode: 'EXTERNAL', detail: 'Máy bay' });
  });
});

describe('TransportField', () => {
  it('chỉ còn phương tiện ngoài: không có "Xe công ty", không có ô chọn xe hay tài xế', () => {
    const onChange = jest.fn();
    render(<TransportField value={EMPTY_TRANSPORT} onChange={onChange} />);
    fireEvent.click(screen.getAllByRole('textbox')[0]);
    expect(screen.queryByText('Xe công ty')).toBeNull();
    expect(screen.queryByText(/Tài xế/)).toBeNull();
    fireEvent.click(screen.getByText(/Phương tiện ngoài/));
    expect(onChange).toHaveBeenCalledWith({ mode: 'EXTERNAL', detail: '' });
  });

  it('chọn phương tiện ngoài thì hiện ô loại phương tiện và nhắc khi chưa chọn', () => {
    render(<TransportField value={{ mode: 'EXTERNAL', detail: '' }} onChange={jest.fn()} />);
    expect(screen.getByText('Loại phương tiện')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/loại phương tiện ngoài/);
  });
});

/** @jest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AttachmentsField } from './attachments-field';

/** Bộ dữ liệu kéo thả tối giản (jsdom không có DataTransfer). */
function transfer(init: { files?: File[]; types?: string[] } = {}) {
  return {
    types: init.types ?? (init.files?.length ? ['Files'] : []),
    files: init.files ?? [],
    dropEffect: 'none',
  };
}

afterEach(cleanup);

function setup(disabled = false) {
  const onAdd = jest.fn();
  const onProblem = jest.fn();
  render(
    <AttachmentsField
      saved={[]}
      pending={[]}
      onAdd={onAdd}
      onRemovePending={jest.fn()}
      onRemoveSaved={jest.fn()}
      onProblem={onProblem}
      disabled={disabled}
    />,
  );
  const zone = screen.getByText('Kéo thả tệp vào đây hoặc').closest('[class*="border-dashed"]') as HTMLElement;
  return { zone, onAdd, onProblem };
}

describe('Ô "Đính kèm" của form phiếu: kéo thả', () => {
  it('kéo tệp qua thì hiện "Thả tệp vào đây"; thả thì kiểm như chọn tệp (bỏ tệp sai định dạng, báo lỗi)', () => {
    const { zone, onAdd, onProblem } = setup();
    const good = new File(['a'], 'hoa-don.pdf', { type: 'application/pdf' });
    const bad = new File(['x'], 'cai-dat.exe', { type: 'application/x-msdownload' });
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [good, bad] }) });
    expect(screen.getByText('Thả tệp vào đây')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer: transfer({ files: [good, bad] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    expect(onAdd).toHaveBeenCalledWith([good]);
    expect(onProblem).toHaveBeenCalledWith(expect.stringContaining('cai-dat.exe'));
  });

  it('kéo chữ thì bỏ qua; ô bị khoá thì không nhận', () => {
    const text = setup();
    expect(fireEvent.drop(text.zone, { dataTransfer: transfer({ types: ['text/plain'] }) })).toBe(true);
    expect(text.onAdd).not.toHaveBeenCalled();
    cleanup();

    const locked = setup(true);
    fireEvent.dragEnter(locked.zone, { dataTransfer: transfer({ files: [new File(['a'], 'a.pdf')] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    fireEvent.drop(locked.zone, { dataTransfer: transfer({ files: [new File(['a'], 'a.pdf')] }) });
    expect(locked.onAdd).not.toHaveBeenCalled();
  });
});

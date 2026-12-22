import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FileDropZone, fileDropGuardProps, matchesAccept, pickDroppedFiles } from './file-drop';

/** Bộ dữ liệu kéo thả tối giản (jsdom không có DataTransfer). */
function transfer(init: { files?: File[]; types?: string[] } = {}) {
  return {
    types: init.types ?? (init.files?.length ? ['Files'] : []),
    files: init.files ?? [],
    dropEffect: 'none',
  };
}

const pdf = (name = 'hoa-don.pdf') => new File(['a'], name, { type: 'application/pdf' });
const exe = () => new File(['x'], 'cai-dat.exe', { type: 'application/x-msdownload' });

afterEach(cleanup);

describe('matchesAccept / pickDroppedFiles', () => {
  it('khớp đuôi tệp, nhóm MIME và MIME đúng; accept trống nhận mọi tệp', () => {
    expect(matchesAccept(pdf('A.PDF'), '.jpg,.pdf')).toBe(true);
    expect(matchesAccept(new File(['a'], 'anh', { type: 'image/png' }), 'image/*')).toBe(true);
    expect(matchesAccept(pdf(), 'application/pdf')).toBe(true);
    expect(matchesAccept(exe(), '.jpg,.pdf')).toBe(false);
    expect(matchesAccept(exe(), '')).toBe(true);
    expect(matchesAccept(exe())).toBe(true);
  });

  it('bỏ tệp sai định dạng và báo; ô một tệp lấy tệp đầu và báo', () => {
    const first = pdf('a.pdf');
    const second = pdf('b.pdf');
    const picked = pickDroppedFiles([exe(), first, second], { accept: '.pdf', multiple: false });
    expect(picked.files).toEqual([first]);
    expect(picked.notices).toEqual([
      'Bỏ qua 1 tệp không đúng định dạng: cai-dat.exe.',
      'Ô này chỉ nhận một tệp mỗi lần; đã lấy tệp đầu tiên "a.pdf".',
    ]);
    expect(pickDroppedFiles([first, second]).files).toEqual([first, second]);
    expect(pickDroppedFiles([first]).notices).toEqual([]);
  });
});

describe('FileDropZone', () => {
  function setup(props: Partial<Parameters<typeof FileDropZone>[0]> = {}) {
    const onFiles = jest.fn();
    const onNotice = jest.fn();
    render(
      <FileDropZone aria-label="Vùng đính kèm" onFiles={onFiles} onNotice={onNotice} {...props}>
        <span>Nội dung</span>
        <button type="button">Chọn tệp</button>
      </FileDropZone>,
    );
    const zone = screen.getByLabelText('Vùng đính kèm');
    return { zone, onFiles, onNotice };
  }

  it('kéo tệp qua: hiện "Thả tệp vào đây", đi qua phần tử con không tắt; kéo ra thì tắt', () => {
    const { zone } = setup();
    const child = screen.getByText('Nội dung');
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [pdf()] }) });
    expect(screen.getByText('Thả tệp vào đây')).toBeTruthy();
    expect(zone.getAttribute('data-file-dropping')).toBe('true');
    fireEvent.dragEnter(child, { dataTransfer: transfer({ files: [pdf()] }) });
    fireEvent.dragLeave(zone, { dataTransfer: transfer({ files: [pdf()] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeTruthy();
    fireEvent.dragLeave(child, { dataTransfer: transfer({ files: [pdf()] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    expect(zone.getAttribute('data-file-dropping')).toBeNull();
  });

  it('thả nhiều tệp: nhận hết, chặn mặc định (trình duyệt không mở tệp), tắt lớp phủ', () => {
    const { zone, onFiles } = setup();
    const files = [pdf('a.pdf'), pdf('b.pdf')];
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files }) });
    const over = fireEvent.dragOver(zone, { dataTransfer: transfer({ files }) });
    expect(over).toBe(false);
    const dropped = fireEvent.drop(zone, { dataTransfer: transfer({ files }) });
    expect(dropped).toBe(false);
    expect(onFiles).toHaveBeenCalledWith(files);
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
  });

  it('ô một tệp + accept: lấy tệp đầu hợp lệ và báo; chỉ có tệp sai định dạng thì không gọi onFiles', () => {
    const { zone, onFiles, onNotice } = setup({ multiple: false, accept: '.pdf' });
    const first = pdf('a.pdf');
    fireEvent.drop(zone, { dataTransfer: transfer({ files: [first, pdf('b.pdf')] }) });
    expect(onFiles).toHaveBeenCalledWith([first]);
    expect(onNotice).toHaveBeenCalledWith('Ô này chỉ nhận một tệp mỗi lần; đã lấy tệp đầu tiên "a.pdf".');
    onFiles.mockClear();
    fireEvent.drop(zone, { dataTransfer: transfer({ files: [exe()] }) });
    expect(onFiles).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenLastCalledWith('Bỏ qua 1 tệp không đúng định dạng: cai-dat.exe.');
  });

  it('kéo chữ / liên kết (không phải tệp): bỏ qua, không chặn mặc định, không hiện lớp phủ', () => {
    const { zone, onFiles } = setup();
    const text = transfer({ types: ['text/plain', 'text/uri-list'] });
    fireEvent.dragEnter(zone, { dataTransfer: text });
    expect(fireEvent.dragOver(zone, { dataTransfer: text })).toBe(true);
    expect(fireEvent.drop(zone, { dataTransfer: text })).toBe(true);
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('vùng bị khoá: không nhận, không hiện lớp phủ, để sự kiện nổi lên khung ngoài', () => {
    const { zone, onFiles } = setup({ disabled: true });
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [pdf()] }) });
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
    expect(fireEvent.drop(zone, { dataTransfer: transfer({ files: [pdf()] }) })).toBe(true);
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('lượt kéo kết thúc ở nơi khác (thả ngoài vùng): lớp phủ không treo', () => {
    const { zone } = setup();
    fireEvent.dragEnter(zone, { dataTransfer: transfer({ files: [pdf()] }) });
    expect(screen.getByText('Thả tệp vào đây')).toBeTruthy();
    fireEvent.drop(window);
    expect(screen.queryByText('Thả tệp vào đây')).toBeNull();
  });

  it('nút chọn tệp bên trong vẫn bấm được như cũ', () => {
    const onClick = jest.fn();
    render(
      <FileDropZone onFiles={jest.fn()}>
        <button type="button" onClick={onClick}>
          Chọn từ máy
        </button>
      </FileDropZone>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Chọn từ máy' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('fileDropGuardProps', () => {
  function Guard({ onInner }: { onInner: (files: File[]) => void }) {
    return (
      <form aria-label="Biểu mẫu" {...fileDropGuardProps}>
        <FileDropZone aria-label="Vùng trong" onFiles={onInner}>
          Ô đính kèm
        </FileDropZone>
        <p>Phần khác của biểu mẫu</p>
      </form>
    );
  }

  it('tệp thả trượt ra ngoài vùng nhận trong biểu mẫu: chặn mặc định, con trỏ "cấm"; thả đúng vùng vẫn nhận', () => {
    const onInner = jest.fn();
    render(<Guard onInner={onInner} />);
    const outside = screen.getByText('Phần khác của biểu mẫu');
    const data = transfer({ files: [pdf()] });
    expect(fireEvent.dragOver(outside, { dataTransfer: data })).toBe(false);
    expect(data.dropEffect).toBe('none');
    expect(fireEvent.drop(outside, { dataTransfer: transfer({ files: [pdf()] }) })).toBe(false);
    expect(onInner).not.toHaveBeenCalled();

    const inner = transfer({ files: [pdf()] });
    fireEvent.dragOver(screen.getByLabelText('Vùng trong'), { dataTransfer: inner });
    expect(inner.dropEffect).toBe('copy');
    fireEvent.drop(screen.getByLabelText('Vùng trong'), { dataTransfer: transfer({ files: [pdf()] }) });
    expect(onInner).toHaveBeenCalledTimes(1);
  });

  it('kéo chữ trong biểu mẫu: không đụng tới', () => {
    render(<Guard onInner={jest.fn()} />);
    const text = transfer({ types: ['text/plain'] });
    expect(fireEvent.dragOver(screen.getByText('Phần khác của biểu mẫu'), { dataTransfer: text })).toBe(true);
  });
});

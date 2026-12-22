import type { SharedDocumentSummary, SharedFolder } from '@enterprise-platform/contracts-shared';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { FolderDrop } from '../file-drop';
import { ContentsTable, type ContentRow } from './contents-table';

const folder = (id: string, name: string): SharedFolder => ({
  id,
  parentId: 'current',
  name,
  depth: 1,
  isActive: true,
  assistantReadable: false,
  documentCount: 0,
  totalDocumentCount: 0,
  totalBytes: 0,
  createdBy: 'u-1',
  createdAt: '2026-11-05T00:00:00Z',
  updatedAt: '2026-11-05T00:00:00Z',
});

const OPEN = folder('open', 'Hồ sơ');
const LOCKED = folder('locked', 'Chỉ xem');
const DOCUMENT = {
  id: 'doc-1',
  folderId: 'current',
  name: 'Biên bản',
  updatedAt: '2026-11-05T00:00:00Z',
} as SharedDocumentSummary;

const ROWS: ContentRow[] = [
  { type: 'folder', folder: OPEN },
  { type: 'folder', folder: LOCKED },
  { type: 'document', document: DOCUMENT },
];

/** Tệp kéo từ máy: jsdom không có DataTransfer, testing-library gắn thẳng đối tượng này vào sự kiện. */
const files = () => ({ types: ['Files'], dropEffect: 'none', items: [], files: [] });

function setup() {
  const drop: FolderDrop = {
    accepts: (target) => target?.id !== LOCKED.id,
    onDrop: jest.fn(),
  };
  render(
    <ContentsTable
      rows={ROWS}
      loading={false}
      showPath={false}
      label="Hồ sơ dự án"
      onSelect={jest.fn()}
      onOpenFolder={jest.fn()}
      onOpenDocument={jest.fn()}
      onRowMenu={jest.fn()}
      onBlankMenu={() => false}
      drop={drop}
    />,
  );
  const row = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement;
  return { drop, panel: screen.getByRole('region', { name: 'Hồ sơ dự án' }), row };
}

describe('ContentsTable – kéo thả tệp từ máy', () => {
  it('thả lên dòng thư mục: vào đúng thư mục đó, chỉ dòng đó sáng viền', () => {
    const { drop, panel, row } = setup();
    fireEvent.dragOver(row('Hồ sơ'), { dataTransfer: files() });
    expect(row('Hồ sơ').getAttribute('data-drop')).toBe('true');
    expect(panel.getAttribute('data-drop')).toBeNull();

    const dataTransfer = files();
    fireEvent.drop(row('Hồ sơ'), { dataTransfer });
    expect(drop.onDrop).toHaveBeenCalledTimes(1);
    expect(drop.onDrop).toHaveBeenCalledWith(OPEN, dataTransfer);
    expect(row('Hồ sơ').getAttribute('data-drop')).toBeNull();
  });

  it('thả lên dòng tài liệu, chỗ trống, hay thư mục không có quyền ghi: vào thư mục đang mở', () => {
    const { drop, panel, row } = setup();
    fireEvent.dragOver(row('Chỉ xem'), { dataTransfer: files() });
    expect(row('Chỉ xem').getAttribute('data-drop')).toBeNull();
    expect(panel.getAttribute('data-drop')).toBe('true');

    fireEvent.drop(row('Chỉ xem'), { dataTransfer: files() });
    fireEvent.drop(row('Biên bản'), { dataTransfer: files() });
    fireEvent.drop(panel, { dataTransfer: files() });
    expect((drop.onDrop as jest.Mock).mock.calls.map(([target]) => target)).toEqual([undefined, undefined, undefined]);
  });

  it('kéo chữ thì không nhận', () => {
    const { drop, panel } = setup();
    fireEvent.drop(panel, { dataTransfer: { types: ['text/plain'] } });
    expect(drop.onDrop).not.toHaveBeenCalled();
  });
});

describe('ContentsTable – dấu Trợ lý được đọc', () => {
  it('thư mục có cờ hiện dấu nhỏ kèm tooltip, thư mục khác không có', () => {
    render(
      <ContentsTable
        rows={[
          { type: 'folder', folder: { ...OPEN, assistantReadable: true } },
          { type: 'folder', folder: LOCKED },
        ]}
        loading={false}
        showPath={false}
        label="Hồ sơ dự án"
        onSelect={jest.fn()}
        onOpenFolder={jest.fn()}
        onOpenDocument={jest.fn()}
        onRowMenu={jest.fn()}
        onBlankMenu={() => false}
      />,
    );
    const row = (name: string) => screen.getByText(name).closest('[role="row"]') as HTMLElement;
    const flag = within(row('Hồ sơ')).getByRole('img', { name: 'Trợ lý được đọc' });
    expect(flag.getAttribute('title')).toBe('Trợ lý được đọc');
    expect(within(row('Chỉ xem')).queryByRole('img', { name: 'Trợ lý được đọc' })).toBeNull();
  });
});

describe('ContentsTable: lối tắt Google Drive trong danh sách Tài liệu', () => {
  const SHORTCUT = {
    id: 'sc-1',
    driveFileId: 'f1',
    name: 'Hợp đồng gốc.pdf',
    mimeType: 'application/pdf',
    isFolder: false,
    webViewLink: 'https://drive.google.com/file/d/f1/view',
    iconLink: null,
    thumbnailLink: null,
    driveOwner: 'Chủ tệp',
    driveModifiedAt: null,
    status: 'ok',
    checkedAt: null,
    folderId: 'current',
    ownerUserId: 'u-2',
    ownerName: 'Nguyễn Văn A',
    mine: false,
    createdAt: '2026-11-05T00:00:00Z',
  } as const;

  it('có biểu tượng và nhãn "Google Drive" phân biệt với tệp ERP; bấm là mở xem trong ERP; không tính vào số tài liệu', () => {
    const onOpenShortcut = jest.fn();
    const onOpenDocument = jest.fn();
    render(
      <ContentsTable
        rows={[...ROWS, { type: 'shortcut', shortcut: SHORTCUT }]}
        loading={false}
        showPath={false}
        label="Hồ sơ dự án"
        onSelect={jest.fn()}
        onOpenFolder={jest.fn()}
        onOpenDocument={onOpenDocument}
        onOpenShortcut={onOpenShortcut}
        onRowMenu={jest.fn()}
        onBlankMenu={() => false}
      />,
    );
    const row = screen.getByText('Hợp đồng gốc.pdf').closest('[role="row"]') as HTMLElement;
    expect(within(row).getByText('Google Drive')).toBeTruthy();
    expect(within(row).getByText('Nguyễn Văn A')).toBeTruthy();
    // Tệp ERP thường không có nhãn.
    expect(within(screen.getByText('Biên bản').closest('[role="row"]') as HTMLElement).queryByText('Google Drive')).toBeNull();
    fireEvent.click(row);
    expect(onOpenShortcut).toHaveBeenCalledWith(SHORTCUT);
    expect(onOpenDocument).not.toHaveBeenCalled();
    expect(screen.getByText(/1 tài liệu/)).toBeTruthy();
    expect(screen.getByText(/1 lối tắt Google Drive/)).toBeTruthy();
  });
});

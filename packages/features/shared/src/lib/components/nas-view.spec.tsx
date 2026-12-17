import type { SharedNasConnectionSettings, SharedNasLinkPreview, SharedNasListing, SharedNasOverview } from '@enterprise-platform/contracts-shared';
import { toast } from '@enterprise-platform/shared-ui';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as api from '../shared-api';
import { NasAccountsPanel, NasConnectionPanel } from './nas-connection-panel';
import { NasView } from './nas-view';

jest.mock('../shared-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message ?? fallback,
  loadNasOverview: jest.fn(),
  previewNasLink: jest.fn(),
  listNasEntries: jest.fn(),
  searchNasEntries: jest.fn(),
  nasDownloadTicket: jest.fn(),
  openNasFile: jest.fn(),
  uploadToNas: jest.fn(),
  createNasFolder: jest.fn(),
  renameNasEntry: jest.fn(),
  moveNasEntries: jest.fn(),
  deleteNasEntry: jest.fn(),
  loadNasSettings: jest.fn(),
  saveNasSettings: jest.fn(),
  testNasConnection: jest.fn(),
  syncNas: jest.fn(),
  loadNasAccounts: jest.fn(),
  linkNasAccount: jest.fn(),
  loadDirectory: jest.fn(),
}));

const mocked = api as jest.Mocked<typeof api>;

const overview: SharedNasOverview = {
  enabled: true,
  label: 'NAS văn phòng',
  account: 'thuyptd',
  shares: [
    { name: 'SAVINA', label: 'DỮ LIỆU CHUNG', access: 'write', via: ['nhóm Văn Thư'], writeCappedByErp: false },
    { name: 'KINH DOANH', label: 'KINH DOANH', access: 'read', via: ['nhóm users'], writeCappedByErp: false },
  ],
};

function listing(patch: Partial<SharedNasListing> = {}): SharedNasListing {
  return {
    share: 'SAVINA',
    path: '',
    access: 'write',
    canWrite: true,
    total: 2,
    offset: 0,
    entries: [
      { name: 'Báo giá.xlsx', path: 'Báo giá.xlsx', isDir: false, sizeBytes: 2048 },
      { name: 'HỢP ĐỒNG', path: 'HỢP ĐỒNG', isDir: true },
    ],
    ...patch,
  };
}

/** Dữ liệu kéo thả giả: jsdom không có DataTransfer. */
function transfer(options: { files?: File[]; entry?: string }) {
  const data = new Map<string, string>();
  if (options.entry) data.set('application/x-erp-nas-entry', options.entry);
  return {
    types: options.entry ? ['application/x-erp-nas-entry'] : ['Files'],
    files: options.files ?? [],
    items: [],
    dropEffect: 'none',
    effectAllowed: 'all',
    getData: (type: string) => data.get(type) ?? '',
    setData: (type: string, value: string) => data.set(type, value),
  };
}

describe('NasView', () => {
  beforeEach(() => jest.resetAllMocks());

  it('hiện thư mục chia sẻ theo tên hiển thị, không hiện quyền; thư mục đứng trước tệp; có quyền ghi thì có nút tải lên', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView />);
    const names = (await screen.findAllByRole('button', { name: /HỢP ĐỒNG|Báo giá/ })).map((button) => button.textContent);
    expect(names[0]).toContain('HỢP ĐỒNG');
    expect(screen.getByRole('button', { name: /Tải tệp/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Tải thư mục/ })).toBeTruthy();
    expect(screen.queryByText(/Đọc\/Ghi|Chỉ đọc|Quyền của bạn|Bảng quyền/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /HỢP ĐỒNG/ }));
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('SAVINA', 'HỢP ĐỒNG', 0));
  });

  it('thư mục chỉ đọc thì không có nút ghi', async () => {
    mocked.loadNasOverview.mockResolvedValue({ ...overview, shares: overview.shares.slice(1) });
    mocked.listNasEntries.mockResolvedValue(listing({ share: 'KINH DOANH', access: 'read', canWrite: false }));
    render(<NasView />);
    await screen.findByRole('button', { name: /HỢP ĐỒNG/ });
    expect(screen.queryByRole('button', { name: /Tải tệp/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đổi tên' })).toBeNull();
  });

  it('thả tệp từ máy vào một dòng thư mục thì tải vào thư mục đó', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    mocked.uploadToNas.mockResolvedValue(undefined);
    render(<NasView />);
    const row = (await screen.findByRole('button', { name: /HỢP ĐỒNG/ })).closest('tr')!;
    const file = new File(['abc'], 'HĐ 02.pdf');
    fireEvent.dragOver(row, { dataTransfer: transfer({ files: [file] }) });
    expect(row.getAttribute('data-drop')).toBe('true');
    fireEvent.drop(row, { dataTransfer: transfer({ files: [file] }) });
    await waitFor(() => expect(mocked.uploadToNas).toHaveBeenCalledWith('SAVINA', 'HỢP ĐỒNG', file, 'HĐ 02.pdf'));
  });

  it('kéo một dòng thả vào thư mục khác thì chuyển; thả vào chính chỗ đang nằm thì thôi', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    mocked.moveNasEntries.mockResolvedValue({ moved: 1 });
    render(<NasView />);
    const folderRow = (await screen.findByRole('button', { name: /HỢP ĐỒNG/ })).closest('tr')!;
    const fileRow = screen.getByRole('button', { name: /Báo giá/ }).closest('tr')!;
    expect(fileRow.getAttribute('draggable')).toBe('true');
    fireEvent.drop(folderRow, { dataTransfer: transfer({ entry: JSON.stringify(['Báo giá.xlsx']) }) });
    await waitFor(() => expect(mocked.moveNasEntries).toHaveBeenCalledWith('SAVINA', ['Báo giá.xlsx'], 'HỢP ĐỒNG'));
    mocked.moveNasEntries.mockClear();
    // Thả vào vùng bảng = thư mục đang mở, chính chỗ tệp đang nằm.
    fireEvent.drop(screen.getByRole('region', { name: 'Nội dung thư mục' }), {
      dataTransfer: transfer({ entry: JSON.stringify(['Báo giá.xlsx']) }),
    });
    expect(mocked.moveNasEntries).not.toHaveBeenCalled();
  });

  it('ô tìm kiếm: gõ đủ 2 ký tự thì tìm trong thư mục đang mở, hiện vị trí; bấm thư mục kết quả thì mở và xoá từ khoá', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    mocked.searchNasEntries.mockResolvedValue({
      share: 'SAVINA',
      path: '',
      query: 'hợp',
      truncated: false,
      entries: [
        { name: 'Hợp đồng 01.pdf', path: '2025/HỢP ĐỒNG/Hợp đồng 01.pdf', isDir: false, sizeBytes: 10 },
        { name: 'HỢP ĐỒNG', path: '2025/HỢP ĐỒNG', isDir: true },
      ],
    });
    render(<NasView />);
    const box = await screen.findByRole('searchbox', { name: /Tìm tệp, thư mục theo tên/ });
    fireEvent.change(box, { target: { value: 'h' } });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(mocked.searchNasEntries).not.toHaveBeenCalled();

    fireEvent.change(box, { target: { value: '  hợp ' } });
    await waitFor(() => expect(mocked.searchNasEntries).toHaveBeenCalledTimes(1));
    expect(mocked.searchNasEntries.mock.calls[0].slice(0, 3)).toEqual(['SAVINA', '', 'hợp']);
    expect(await screen.findByText(/2 kết quả cho/)).toBeTruthy();
    expect(screen.getAllByText('2025/HỢP ĐỒNG').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Đổi tên' })).toBeNull();

    mocked.listNasEntries.mockResolvedValue(listing({ path: '2025/HỢP ĐỒNG', entries: [] }));
    fireEvent.click(screen.getAllByRole('button', { name: /^HỢP ĐỒNG$/ })[0]);
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('SAVINA', '2025/HỢP ĐỒNG', 0));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('tìm kiếm: không có kết quả, báo chưa đủ khi NAS tìm chưa hết, báo lỗi; trong thư mục con có nút tìm cả thư mục chia sẻ', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing({ path: 'HỢP ĐỒNG' }));
    mocked.searchNasEntries.mockResolvedValueOnce({ share: 'SAVINA', path: 'HỢP ĐỒNG', query: 'zzz', truncated: false, entries: [] });
    render(<NasView />);
    const box = await screen.findByRole('searchbox');
    // Mở thư mục con thật sự bằng cách đổi đường dẫn qua một dòng thư mục.
    mocked.listNasEntries.mockResolvedValue(listing());
    fireEvent.click(await screen.findByRole('button', { name: /^HỢP ĐỒNG$/ }));
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('SAVINA', 'HỢP ĐỒNG', 0));

    fireEvent.change(box, { target: { value: 'zzz' } });
    expect(await screen.findByText(/Không thấy tệp hay thư mục nào/)).toBeTruthy();
    expect(mocked.searchNasEntries.mock.calls[0].slice(0, 3)).toEqual(['SAVINA', 'HỢP ĐỒNG', 'zzz']);

    mocked.searchNasEntries.mockResolvedValueOnce({ share: 'SAVINA', path: '', query: 'zzz', truncated: true, entries: [{ name: 'zzz.txt', path: 'zzz.txt', isDir: false }] });
    fireEvent.click(screen.getByRole('button', { name: /Tìm trong cả DỮ LIỆU CHUNG/ }));
    await waitFor(() => expect(mocked.searchNasEntries.mock.calls[1].slice(0, 3)).toEqual(['SAVINA', '', 'zzz']));
    expect(await screen.findByText(/Chưa hiện hết kết quả/)).toBeTruthy();

    mocked.searchNasEntries.mockRejectedValueOnce({ message: 'NAS đang bận.' });
    fireEvent.change(box, { target: { value: 'zzzz' } });
    expect(await screen.findByText('NAS đang bận.')).toBeTruthy();
  });

  it('chưa ghép tài khoản NAS thì báo ngắn gọn, không đọc thư mục', async () => {
    mocked.loadNasOverview.mockResolvedValue({ ...overview, account: undefined, shares: [] });
    render(<NasView />);
    expect(await screen.findByText('Chưa liên kết tài khoản NAS')).toBeTruthy();
    expect(screen.getByText(/Kết nối NAS/)).toBeTruthy();
    expect(mocked.listNasEntries).not.toHaveBeenCalled();
  });

  it('Thư mục của tôi đứng đầu nhưng mở sẵn thư mục chia sẻ của công ty; bấm vào thì đọc "home"; chưa có thư mục thì báo', async () => {
    const personal = { name: 'home', label: 'Thư mục của tôi', access: 'write' as const, via: [], writeCappedByErp: false, personal: true };
    mocked.loadNasOverview.mockResolvedValue({ ...overview, shares: [personal, ...overview.shares] });
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView />);
    const shares = within(await screen.findByRole('complementary', { name: 'Thư mục chia sẻ' })).getAllByRole('button');
    expect(shares[0].textContent).toBe('Thư mục của tôi');
    expect(shares[0].getAttribute('data-personal')).toBe('true');
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('SAVINA', '', 0));
    mocked.listNasEntries.mockRejectedValue({ message: 'Chưa có thư mục cá nhân trên NAS.' });
    fireEvent.click(shares[0]);
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('home', '', 0));
    expect(await screen.findByText('Chưa có thư mục cá nhân trên NAS.')).toBeTruthy();
  });
});

describe('NasView – liên kết', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    Element.prototype.scrollIntoView = jest.fn();
  });
  afterEach(() => {
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  const ok = (patch: Partial<SharedNasLinkPreview>): SharedNasLinkPreview => ({
    status: 'ok',
    share: 'SAVINA',
    shareLabel: 'DỮ LIỆU CHUNG',
    path: 'HỢP ĐỒNG/HĐ 01.pdf',
    name: 'HĐ 01.pdf',
    isDir: false,
    sizeBytes: 2048,
    folderPath: 'HỢP ĐỒNG',
    ...patch,
  });
  const folderListing = listing({
    path: 'HỢP ĐỒNG',
    entries: [
      { name: 'Báo giá.xlsx', path: 'HỢP ĐỒNG/Báo giá.xlsx', isDir: false, sizeBytes: 5 },
      { name: 'HĐ 01.pdf', path: 'HỢP ĐỒNG/HĐ 01.pdf', isDir: false, sizeBytes: 2048 },
      { name: 'Mẫu.docx', path: 'HỢP ĐỒNG/Mẫu.docx', isDir: false, sizeBytes: 9 },
    ],
  });

  it('sao chép liên kết của tệp, của thư mục đang mở: URL đọc được, mã hoá UTF-8, báo "Đã sao chép liên kết"', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const success = jest.spyOn(toast, 'success').mockImplementation(() => 1);
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView />);
    const row = (await screen.findByRole('button', { name: /HỢP ĐỒNG/ })).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Sao chép liên kết' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/modules/shared/nas?share=SAVINA&path=H%E1%BB%A2P%20%C4%90%E1%BB%92NG`);
    expect(success).toHaveBeenCalledWith('Đã sao chép liên kết');

    // Thanh đường dẫn: liên kết của thư mục đang mở (gốc thư mục chia sẻ thì không có path).
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép liên kết thư mục này' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/modules/shared/nas?share=SAVINA`);
    success.mockRestore();
  });

  it('chuột phải một dòng mở menu có "Sao chép liên kết"; màn hẹp gom nút của dòng vào nút "Thêm thao tác"', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView canDownload />);
    const row = (await screen.findByRole('button', { name: /Báo giá/ })).closest('tr')!;
    fireEvent.contextMenu(row);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Sao chép liên kết' }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(`${window.location.origin}/modules/shared/nas?share=SAVINA&path=B%C3%A1o%20gi%C3%A1.xlsx`));
  });

  it('màn hẹp: dòng chỉ còn nút "Thêm thao tác"; menu có Mở, Sao chép liên kết, Tải về, Đổi tên', async () => {
    (window as { matchMedia?: unknown }).matchMedia = (query: string) => ({
      matches: true,
      media: query,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView canDownload />);
    const row = (await screen.findByRole('button', { name: /Báo giá/ })).closest('tr')!;
    expect(within(row).queryByRole('button', { name: 'Đổi tên' })).toBeNull();
    fireEvent.click(within(row).getByRole('button', { name: 'Thêm thao tác' }));
    const names = (await screen.findAllByRole('menuitem')).map((item) => item.textContent);
    expect(names).toEqual(['Mở', 'Sao chép liên kết', 'Tải về', 'Đổi tên']);
  });

  it('mở liên kết tới tệp xem được (PDF): vào đúng thư mục chia sẻ, thư mục, mở xem trước, bôi sáng dòng; gỡ tham số một lần', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockResolvedValue(ok({}));
    mocked.listNasEntries.mockResolvedValue(folderListing);
    mocked.nasDownloadTicket.mockResolvedValue({ downloadUrl: '/files/x', expiresInSeconds: 300, fileName: 'HĐ 01.pdf', contentType: 'application/pdf' });
    const handled = jest.fn();
    render(<NasView link={{ share: 'SAVINA', path: 'HỢP ĐỒNG/HĐ 01.pdf' }} onLinkHandled={handled} />);
    expect(await screen.findByRole('dialog', { name: 'HĐ 01.pdf' })).toBeTruthy();
    expect(mocked.previewNasLink).toHaveBeenCalledWith('SAVINA', 'HỢP ĐỒNG/HĐ 01.pdf');
    expect(mocked.nasDownloadTicket).toHaveBeenCalledWith('SAVINA', 'HỢP ĐỒNG/HĐ 01.pdf', 'preview');
    // Không nạp thư mục gốc của thư mục chia sẻ đầu tiên rồi mới nhảy.
    expect(mocked.listNasEntries.mock.calls.map((call) => call.slice(0, 2))).toEqual([['SAVINA', 'HỢP ĐỒNG']]);
    const row = (await screen.findByRole('button', { name: 'HĐ 01.pdf' })).closest('tr')!;
    expect(row.getAttribute('data-linked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Báo giá.xlsx' }).closest('tr')!.getAttribute('data-linked')).toBeNull();
    await waitFor(() => expect(Element.prototype.scrollIntoView).toHaveBeenCalled());
    expect(handled).toHaveBeenCalledTimes(1);
  });

  it('liên kết tới tệp không xem được: bôi sáng, hiện thanh thông tin có nút "Tải về" (khi được tải)', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockResolvedValue(ok({ path: 'HỢP ĐỒNG/Mẫu.docx', name: 'Mẫu.docx', sizeBytes: 9 }));
    mocked.listNasEntries.mockResolvedValue(folderListing);
    mocked.openNasFile.mockResolvedValue(undefined);
    render(<NasView canDownload link={{ share: 'SAVINA', path: 'HỢP ĐỒNG/Mẫu.docx' }} />);
    const bar = (await screen.findByText(/Tệp được liên kết: Mẫu.docx/)).closest('div')!;
    expect(bar.textContent).toContain('DỮ LIỆU CHUNG › HỢP ĐỒNG');
    expect(mocked.nasDownloadTicket).not.toHaveBeenCalled();
    fireEvent.click(within(bar).getByRole('button', { name: 'Tải về' }));
    expect(mocked.openNasFile).toHaveBeenCalledWith('SAVINA', 'HỢP ĐỒNG/Mẫu.docx');
    expect((await screen.findByRole('button', { name: 'Mẫu.docx' })).closest('tr')!.getAttribute('data-linked')).toBe('true');
  });

  it('liên kết tới thư mục: mở thẳng thư mục đó, không bôi sáng dòng nào', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockResolvedValue(ok({ path: 'HỢP ĐỒNG', name: 'HỢP ĐỒNG', isDir: true, sizeBytes: undefined }));
    mocked.listNasEntries.mockResolvedValue(folderListing);
    render(<NasView link={{ share: 'SAVINA', path: 'HỢP ĐỒNG' }} />);
    await screen.findByRole('button', { name: 'Mẫu.docx' });
    expect(mocked.listNasEntries).toHaveBeenCalledWith('SAVINA', 'HỢP ĐỒNG', 0);
    expect(document.querySelector('[data-linked="true"]')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('không có quyền: báo gọn, không lộ tên, vào thư mục chia sẻ đầu tiên của người xem', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockResolvedValue({ status: 'no_access', message: 'Bạn không có quyền xem mục này.' });
    mocked.listNasEntries.mockResolvedValue(listing());
    const handled = jest.fn();
    render(<NasView link={{ share: 'LƯƠNG', path: 'Bảng lương 2026.xlsx' }} onLinkHandled={handled} />);
    expect(await screen.findByText('Bạn không có quyền xem mục này.')).toBeTruthy();
    expect(document.body.textContent).not.toContain('Bảng lương 2026');
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenCalledWith('SAVINA', '', 0));
    await waitFor(() => expect(handled).toHaveBeenCalledTimes(1));
  });

  it('không còn ở vị trí cũ: báo, có nút "Mở thư mục cha gần nhất" mở đúng thư mục', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockResolvedValue({
      status: 'missing',
      message: 'Tệp hoặc thư mục này không còn ở vị trí cũ.',
      share: 'SAVINA',
      shareLabel: 'DỮ LIỆU CHUNG',
      nearestFolder: 'HỢP ĐỒNG',
    });
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView link={{ share: 'SAVINA', path: 'HỢP ĐỒNG/Cũ/a.pdf' }} />);
    expect(await screen.findByText('Tệp hoặc thư mục này không còn ở vị trí cũ.')).toBeTruthy();
    mocked.listNasEntries.mockResolvedValue(folderListing);
    fireEvent.click(screen.getByRole('button', { name: 'Mở thư mục cha gần nhất' }));
    await waitFor(() => expect(mocked.listNasEntries).toHaveBeenLastCalledWith('SAVINA', 'HỢP ĐỒNG', 0));
    expect(screen.queryByText('Tệp hoặc thư mục này không còn ở vị trí cũ.')).toBeNull();
  });

  it('máy chủ lỗi: báo lỗi, vẫn dùng được Kho NAS', async () => {
    mocked.loadNasOverview.mockResolvedValue(overview);
    mocked.previewNasLink.mockRejectedValue({ message: 'Máy chủ bận.' });
    mocked.listNasEntries.mockResolvedValue(listing());
    render(<NasView link={{ share: 'SAVINA', path: 'a' }} />);
    expect(await screen.findByText('Máy chủ bận.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: /HỢP ĐỒNG/ })).toBeTruthy();
  });

  it('người xem không có thư mục chia sẻ nào: báo không có quyền xem mục này', async () => {
    mocked.loadNasOverview.mockResolvedValue({ ...overview, shares: [] });
    render(<NasView link={{ share: 'SAVINA', path: 'a' }} />);
    expect(await screen.findByText('Bạn không có quyền xem mục này.')).toBeTruthy();
    expect(mocked.previewNasLink).not.toHaveBeenCalled();
  });
});

const settings: SharedNasConnectionSettings = {
  available: true,
  editable: true,
  configured: true,
  enabled: true,
  label: 'NAS văn phòng',
  provider: 'synology',
  baseUrl: 'http://100.79.184.77:5000',
  username: 'erp-connector',
  hasSecret: true,
  shares: [{ name: 'SAVINA' }],
  syncMinutes: 15,
  lastSync: { at: '2026-11-22T05:00:00.000Z', ok: true, message: 'Đã đồng bộ 48 tài khoản.' },
  version: 3,
  accounts: 2,
  linkedAccounts: 1,
};

describe('NasConnectionPanel', () => {
  beforeEach(() => jest.resetAllMocks());

  it('thử kết nối lấy thư mục để chọn; lưu gửi thư mục đã chọn, giữ mật khẩu cũ khi để trống', async () => {
    mocked.loadNasSettings.mockResolvedValue(settings);
    mocked.testNasConnection.mockResolvedValue({ ok: true, message: 'Kết nối tốt.', shares: [{ name: 'SAVINA' }, { name: 'KINH DOANH' }] });
    mocked.saveNasSettings.mockResolvedValue(settings);
    render(<NasConnectionPanel />);
    expect(await screen.findByText(/1\/2 tài khoản đã ghép/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Thử kết nối' }));
    expect(await screen.findByText('Kết nối tốt.')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'KINH DOANH' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mocked.saveNasSettings).toHaveBeenCalled());
    expect(mocked.saveNasSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'http://100.79.184.77:5000',
        password: undefined,
        shares: [{ name: 'SAVINA' }, { name: 'KINH DOANH' }],
        version: 3,
      }),
    );
  });
});

describe('NasAccountsPanel', () => {
  beforeEach(() => jest.resetAllMocks());

  it('bảng ghép tài khoản: đếm đã ghép, lọc chưa ghép, hiện cách ghép', async () => {
    mocked.loadNasSettings.mockResolvedValue(settings);
    mocked.loadNasAccounts.mockResolvedValue([
      { name: 'thuyptd', description: '', disabled: false, groups: ['users', 'Văn Thư'], erpUserId: 'u1', erpUserName: 'Thúy', linkSource: 'auto' },
      { name: 'khach', description: '', disabled: false, groups: ['users'], linkSource: 'none' },
    ]);
    mocked.loadDirectory.mockResolvedValue({ people: [{ userId: 'u1', displayName: 'Thúy', unitNames: [] }], nodes: [], degraded: false });
    render(<NasAccountsPanel />);
    expect(await screen.findByText('1/2 đã ghép')).toBeTruthy();
    expect(screen.getByText('Tự ghép')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chỉ hiện chưa ghép' }));
    expect(screen.queryByText('thuyptd')).toBeNull();
    expect(screen.getByText('khach')).toBeTruthy();
  });
});

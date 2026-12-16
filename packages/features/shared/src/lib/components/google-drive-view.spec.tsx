import type { GoogleDriveShortcut, GoogleDriveStatus, GoogleDriveViewAccess, SharedCapabilities } from '@enterprise-platform/contracts-shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import * as drive from '../google-drive-api';
import * as picker from '../google-picker';
import * as api from '../shared-api';
import { GoogleDriveView } from './google-drive-view';
import { navigation, useShortcutViewer } from './google-drive-viewer';

jest.mock('../shared-api', () => ({
  errorMessage: (cause: { message?: string } | undefined, fallback: string) => cause?.message ?? fallback,
  listFolders: jest.fn(),
  listDocuments: jest.fn(),
}));
jest.mock('../google-picker', () => ({ pickFromGoogle: jest.fn() }));
jest.mock('../google-drive-api', () => ({
  loadShortcuts: jest.fn(),
  loadTransfers: jest.fn(),
  browseDrive: jest.fn(),
  browseDriveFolders: jest.fn(),
  startDriveConnect: jest.fn(),
  disconnectDrive: jest.fn(),
  loadPickerSession: jest.fn(),
  addShortcuts: jest.fn(),
  removeShortcut: jest.fn(),
  refreshShortcuts: jest.fn(),
  shortcutAccess: jest.fn(),
  shortcutContentUrl: (id: string, mode: string) => `/api/shared/v1/google-drive/shortcuts/${id}/content?mode=${mode}`,
  downloadShortcut: jest.fn(),
  importFromDrive: jest.fn(),
  exportToDrive: jest.fn(),
  retryTransfer: jest.fn(),
  removeTransfer: jest.fn(),
}));

const openPreview = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  useFilePreview: () => ({ preview: null, openPreview }),
}));

const mockedDrive = drive as jest.Mocked<typeof drive>;
const mockedApi = api as jest.Mocked<typeof api>;
const mockedPicker = picker as jest.Mocked<typeof picker>;

const writer: SharedCapabilities = { isTenantAdmin: false, canManage: false, canShareFolders: false, canWriteDocuments: true, canDeleteDocuments: false, canDownloadDocuments: true };

const status = (patch: Partial<GoogleDriveStatus> = {}): GoogleDriveStatus => ({
  enabled: true,
  mode: 'picker',
  connected: true,
  email: 'an@gmail.test',
  state: 'active',
  scopeLevel: 'file',
  canBrowse: false,
  needsMorePermission: false,
  pickerAvailable: true,
  ...patch,
});

const shortcut = (patch: Partial<GoogleDriveShortcut> = {}): GoogleDriveShortcut => ({
  id: 'sc-1',
  driveFileId: 'f1',
  name: 'Báo giá.pdf',
  mimeType: 'application/pdf',
  isFolder: false,
  webViewLink: 'https://drive.google.com/file/d/f1/view',
  iconLink: null,
  thumbnailLink: null,
  driveOwner: 'Chủ tệp',
  driveModifiedAt: '2026-12-01T10:00:00Z',
  status: 'ok',
  checkedAt: null,
  folderId: null,
  ownerUserId: 'u1',
  ownerName: 'An',
  mine: true,
  createdAt: '2026-12-01T10:00:00Z',
  ...patch,
});

const renderView = (value: GoogleDriveStatus, onStatusChange = jest.fn()) =>
  render(<GoogleDriveView status={value} capabilities={writer} onStatusChange={onStatusChange} onStorageChanged={jest.fn()} />);

beforeEach(() => {
  jest.clearAllMocks();
  mockedApi.listFolders.mockResolvedValue([]);
  mockedDrive.loadShortcuts.mockResolvedValue({ items: [shortcut()] });
  mockedDrive.loadTransfers.mockResolvedValue({ items: [] });
  mockedDrive.browseDrive.mockResolvedValue({ items: [] });
});

describe('Google Drive của tôi', () => {
  it('tính năng tắt: không hiện gì', () => {
    const { container } = renderView(status({ enabled: false }));
    expect(container.textContent).toBe('');
  });

  it('chưa kết nối: chỉ có nút kết nối (giải thích bằng dấu ?), bấm thì chuyển sang trang đồng ý của Google', async () => {
    const assign = jest.spyOn(navigation, 'go').mockImplementation(() => undefined);
    mockedDrive.startDriveConnect.mockResolvedValue({ authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1' });
    renderView(status({ connected: false, email: undefined }));
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByRole('img', { name: /Mỗi người tự kết nối/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Kết nối Google Drive/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth?x=1'));
    expect(mockedDrive.startDriveConnect).toHaveBeenCalledWith({ returnTo: 'web', level: undefined });
  });

  it('đã kết nối quyền hẹp: hiện email, chỉ tab Lối tắt, KHÔNG có các mục duyệt; lối tắt có nhãn Google Drive', async () => {
    renderView(status());
    expect(screen.getByText('an@gmail.test')).toBeTruthy();
    expect(await screen.findByText('Báo giá.pdf')).toBeTruthy();
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Lối tắt']);
    expect(screen.queryByRole('tab', { name: /Của tôi/ })).toBeNull();
    expect(screen.queryByRole('tab', { name: /Được chia sẻ/ })).toBeNull();
    expect(screen.getByText('Google Drive', { selector: 'span span, span' })).toBeTruthy();
    expect(mockedDrive.browseDrive).not.toHaveBeenCalled();
  });

  it('chế độ duyệt đầy đủ mà kết nối chỉ có quyền hẹp: hiện "Cấp thêm quyền" và vẫn không duyệt', async () => {
    mockedDrive.startDriveConnect.mockResolvedValue({ authUrl: 'https://accounts.google.com/x' });
    renderView(status({ mode: 'browse', needsMorePermission: true }));
    await screen.findByText('Báo giá.pdf');
    expect(screen.queryByRole('tab', { name: /Của tôi/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cấp thêm quyền' }));
    await waitFor(() => expect(mockedDrive.startDriveConnect).toHaveBeenCalledWith({ returnTo: 'web', level: 'readonly' }));
  });

  it('duyệt đầy đủ: có Của tôi, Được chia sẻ với tôi, Gần đây; chọn nhiều tệp để thêm lối tắt hàng loạt', async () => {
    mockedDrive.browseDrive.mockResolvedValue({
      items: [
        { id: 'a', name: 'Tệp A.pdf', mimeType: 'application/pdf', isFolder: false, isGoogleApp: false, owner: 'Chủ', sizeBytes: 2048 },
        { id: 'b', name: 'Tệp B.docx', mimeType: 'x', isFolder: false, isGoogleApp: false },
        { id: 'dir', name: 'Thư mục', mimeType: 'application/vnd.google-apps.folder', isFolder: true, isGoogleApp: false },
      ],
    });
    mockedDrive.addShortcuts.mockResolvedValue({ added: [], failed: [] });
    renderView(status({ mode: 'browse', canBrowse: true, scopeLevel: 'readonly' }));
    const tabs = await screen.findAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Lối tắt', 'Của tôi', 'Được chia sẻ với tôi', 'Gần đây']);
    fireEvent.click(screen.getByRole('tab', { name: 'Được chia sẻ với tôi' }));
    await screen.findByText('Tệp A.pdf');
    expect(mockedDrive.browseDrive).toHaveBeenCalledWith(expect.objectContaining({ view: 'shared' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn Tệp A.pdf' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Chọn Tệp B.docx' }));
    fireEvent.click(screen.getByRole('button', { name: /Thêm lối tắt \(2\)/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm' }));
    await waitFor(() => expect(mockedDrive.addShortcuts).toHaveBeenCalledWith({ fileIds: ['a', 'b'], folderId: null }));
  });

  it('thêm lối tắt bằng Picker (quyền hẹp): chọn xong hỏi đặt vào thư mục Tài liệu nào rồi thêm', async () => {
    mockedDrive.loadPickerSession.mockResolvedValue({ accessToken: 'at', expiresInSeconds: 3000, clientId: 'c', apiKey: 'k', appId: '1' });
    mockedPicker.pickFromGoogle.mockResolvedValue([{ id: 'p1', name: 'Chọn.pdf', mimeType: 'application/pdf' }]);
    mockedDrive.addShortcuts.mockResolvedValue({ added: [shortcut()], failed: [] });
    renderView(status());
    await screen.findByText('Báo giá.pdf');
    fireEvent.click(screen.getByRole('button', { name: /Thêm lối tắt/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm' }));
    await waitFor(() => expect(mockedDrive.addShortcuts).toHaveBeenCalledWith({ fileIds: ['p1'], folderId: null }));
    expect(mockedPicker.pickFromGoogle).toHaveBeenCalledWith(expect.anything(), 'files');
  });

  it('ngắt kết nối cần xác nhận rồi mới thu hồi', async () => {
    mockedDrive.disconnectDrive.mockResolvedValue(undefined);
    const onStatusChange = jest.fn();
    renderView(status(), onStatusChange);
    await screen.findByText('Báo giá.pdf');
    fireEvent.click(screen.getByRole('button', { name: /Ngắt kết nối/ }));
    expect(mockedDrive.disconnectDrive).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Ngắt kết nối' }));
    await waitFor(() => expect(mockedDrive.disconnectDrive).toHaveBeenCalled());
    await waitFor(() => expect(onStatusChange).toHaveBeenCalled());
  });
});

function Harness({ target }: { target: GoogleDriveShortcut }) {
  const viewer = useShortcutViewer();
  return (
    <>
      <button type="button" onClick={() => viewer.open(target)}>
        Mở
      </button>
      {viewer.element}
    </>
  );
}

const access = (patch: Partial<GoogleDriveViewAccess>): GoogleDriveViewAccess => ({
  state: 'ok',
  mode: 'picker',
  pickerAvailable: true,
  shortcutId: 'sc-1',
  driveFileId: 'f1',
  message: null,
  ...patch,
});

describe('Mở lối tắt Google Drive trong ERP bằng tài khoản Google của người xem', () => {
  it('có quyền: mở thẳng khung xem sẵn có với đường dẫn luồng, không chuyển sang Google', async () => {
    mockedDrive.shortcutAccess.mockResolvedValue(access({ email: 'b@gmail.test', preview: { fileName: 'Báo giá.pdf', contentType: 'application/pdf', sizeBytes: 10, isFolder: false, isGoogleApp: false } }));
    render(<Harness target={shortcut()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
    await waitFor(() => expect(openPreview).toHaveBeenCalled());
    expect(openPreview.mock.calls[0][0][0]).toMatchObject({ id: 'sc-1', fileName: 'Báo giá.pdf', contentType: 'application/pdf' });
  });

  it('chưa kết nối Google: mời "Kết nối Google Drive để xem"', async () => {
    mockedDrive.shortcutAccess.mockResolvedValue(access({ state: 'not_connected', message: 'Kết nối Google Drive của bạn để xem tệp này.' }));
    render(<Harness target={shortcut({ mine: false })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Kết nối Google Drive để xem', { selector: 'h2, h3, [class*="title"], span, div' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Kết nối Google Drive' })).toBeTruthy();
    expect(openPreview).not.toHaveBeenCalled();
  });

  it('tài khoản Google không có quyền: báo email của CHÍNH người xem và gợi ý nhờ chủ tệp chia sẻ; cho đổi tài khoản', async () => {
    mockedDrive.shortcutAccess.mockResolvedValue(
      access({ state: 'no_access', email: 'b@gmail.test', message: 'Tài khoản Google của bạn (b@gmail.test) chưa có quyền xem tệp này. Hãy nhờ chủ tệp chia sẻ.' }),
    );
    render(<Harness target={shortcut({ mine: false })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/b@gmail\.test\) chưa có quyền xem tệp này/)).toBeTruthy();
    expect(within(dialog).getByText(/nhờ chủ tệp chia sẻ/)).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Đổi tài khoản Google' })).toBeTruthy();
    // Không lộ email của người tạo lối tắt (An) hay thông tin khác.
    expect(dialog.textContent).not.toContain('Chủ tệp');
  });

  it('quyền hẹp: một chạm cho ERP mở tệp bằng Google Picker rồi xem luôn', async () => {
    mockedDrive.shortcutAccess
      .mockResolvedValueOnce(access({ state: 'needs_grant', email: 'd@gmail.test', scopeLevel: 'file', message: 'Cho phép ERP mở tệp này bằng tài khoản Google d@gmail.test.' }))
      .mockResolvedValueOnce(access({ email: 'd@gmail.test', preview: { fileName: 'Báo giá.pdf', contentType: 'application/pdf', isFolder: false, isGoogleApp: false } }));
    mockedDrive.loadPickerSession.mockResolvedValue({ accessToken: 'at', expiresInSeconds: 3000, clientId: 'c', apiKey: 'k', appId: '1' });
    mockedPicker.pickFromGoogle.mockResolvedValue([{ id: 'f1', name: 'Báo giá.pdf', mimeType: 'application/pdf' }]);
    render(<Harness target={shortcut({ mine: false })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cho phép' }));
    await waitFor(() => expect(mockedPicker.pickFromGoogle).toHaveBeenCalledWith(expect.anything(), 'grant', ['f1']));
    await waitFor(() => expect(openPreview).toHaveBeenCalled());
  });

  it('quyền hẹp: người xem không chọn được tệp trong Picker (Drive của họ không thấy) thì báo chưa có quyền, không xem được', async () => {
    mockedDrive.shortcutAccess.mockResolvedValue(access({ state: 'needs_grant', email: 'd@gmail.test', message: 'Cho phép ERP mở tệp này.' }));
    mockedDrive.loadPickerSession.mockResolvedValue({ accessToken: 'at', expiresInSeconds: 3000, clientId: 'c', apiKey: 'k', appId: '1' });
    mockedPicker.pickFromGoogle.mockResolvedValue([]);
    render(<Harness target={shortcut({ mine: false })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cho phép' }));
    expect(await screen.findByText(/không thấy tệp này/)).toBeTruthy();
    expect(openPreview).not.toHaveBeenCalled();
  });
});

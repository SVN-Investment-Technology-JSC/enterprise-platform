import type { GoogleDriveStatus, SharedCapabilities, SharedFolder } from '@enterprise-platform/contracts-shared';
import { needsExportFormat, parseDriveHash, shortcutPlace, shortcutStatusLabel, TAB_LABELS, transferStatusLabel, visibleTabs, writableFolders } from './google-drive-model';

const base: GoogleDriveStatus = { enabled: true, mode: 'picker', connected: true, canBrowse: false, needsMorePermission: false, pickerAvailable: true };

describe('mục Google Drive của tôi: các tab theo trạng thái kết nối', () => {
  it('tắt hoặc chưa kết nối: không có tab nào (chỉ trang kết nối)', () => {
    expect(visibleTabs(undefined, 0)).toEqual([]);
    expect(visibleTabs({ ...base, enabled: false }, 3)).toEqual([]);
    expect(visibleTabs({ ...base, connected: false }, 3)).toEqual([]);
  });

  it('quyền hẹp (chọn tệp): chỉ Lối tắt; các mục duyệt Của tôi, Được chia sẻ, Gần đây ẨN', () => {
    expect(visibleTabs(base, 0)).toEqual(['shortcuts']);
    expect(visibleTabs({ ...base, mode: 'browse', needsMorePermission: true }, 0)).toEqual(['shortcuts']);
  });

  it('duyệt đầy đủ: hiện Của tôi, Được chia sẻ với tôi, Gần đây; tab Việc nhập, xuất chỉ khi có việc', () => {
    const full = { ...base, mode: 'browse' as const, canBrowse: true };
    expect(visibleTabs(full, 0)).toEqual(['shortcuts', 'mine', 'shared', 'recent']);
    expect(visibleTabs(full, 2)).toEqual(['shortcuts', 'mine', 'shared', 'recent', 'transfers']);
    expect(TAB_LABELS.shared).toBe('Được chia sẻ với tôi');
  });
});

describe('liên kết vào mục Google Drive (tìm nhanh, redirect sau OAuth)', () => {
  it('đọc hành động và tab từ đoạn hash', () => {
    expect(parseDriveHash('add')).toEqual({ action: 'add' });
    expect(parseDriveHash('connect')).toEqual({ action: 'connect' });
    expect(parseDriveHash('shared')).toEqual({ tab: 'shared' });
    expect(parseDriveHash(undefined)).toEqual({});
    expect(parseDriveHash('xyz')).toEqual({});
  });
});

describe('nhãn trạng thái', () => {
  it('lối tắt không còn truy cập được báo rõ, không bị coi là lỗi chung', () => {
    expect(shortcutStatusLabel('ok')).toBe('Mở được');
    expect(shortcutStatusLabel('no_access')).toBe('Không còn truy cập được');
    expect(shortcutStatusLabel('missing')).toBe('Không còn truy cập được');
    expect(shortcutStatusLabel('unknown')).toBe('Chưa kiểm tra');
  });

  it('việc nhập, xuất', () => {
    expect(transferStatusLabel({ status: 'queued', direction: 'import' })).toBe('Đang chờ');
    expect(transferStatusLabel({ status: 'running', direction: 'import' })).toBe('Đang nhập');
    expect(transferStatusLabel({ status: 'running', direction: 'export' })).toBe('Đang xuất');
    expect(transferStatusLabel({ status: 'done', direction: 'export' })).toBe('Xong');
    expect(transferStatusLabel({ status: 'failed', direction: 'import' })).toBe('Lỗi');
  });
});

describe('thư mục Tài liệu để đặt lối tắt hay nhập bản sao', () => {
  const folder = (id: string, access: SharedFolder['access'], isActive = true) => ({ id, name: id, isActive, access }) as SharedFolder;
  const writer: SharedCapabilities = { isTenantAdmin: false, canManage: false, canShareFolders: false, canWriteDocuments: true, canDeleteDocuments: false };

  it('chỉ thư mục người dùng có quyền Sửa và quyền ghi tài liệu', () => {
    const folders = [folder('a', 'editor'), folder('b', 'viewer'), folder('c', 'manager'), folder('d', 'editor', false)];
    expect(writableFolders(folders, writer).map((item) => item.id)).toEqual(['a', 'c']);
    expect(writableFolders(folders, { ...writer, canWriteDocuments: false })).toEqual([]);
  });

  it('vị trí lối tắt: tên thư mục hoặc "Chỉ của tôi"', () => {
    const folders = [folder('a', 'editor')];
    expect(shortcutPlace({ folderId: null }, folders)).toBe('Chỉ của tôi');
    expect(shortcutPlace({ folderId: 'a' }, folders)).toBe('a');
    expect(shortcutPlace({ folderId: 'z' }, folders)).toBe('Thư mục Tài liệu');
  });

  it('chỉ hỏi định dạng khi có tệp Google Docs, Sheets, Slides', () => {
    expect(needsExportFormat([{ mimeType: 'application/pdf' }])).toBe(false);
    expect(needsExportFormat([{ mimeType: 'application/pdf' }, { mimeType: 'application/vnd.google-apps.spreadsheet' }])).toBe(true);
  });
});

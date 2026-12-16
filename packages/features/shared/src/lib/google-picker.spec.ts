import type { GoogleDrivePickerSession } from '@enterprise-platform/contracts-shared';
import { buildPicker, type PickerNamespace } from './google-picker';

const session: GoogleDrivePickerSession = { accessToken: 'at', expiresInSeconds: 3000, clientId: 'cid', apiKey: 'key', appId: '123' };

/** Google Picker giả: ghi lại các lần gọi để kiểm cấu hình. */
function fakeGoogle() {
  const views: { id: string; calls: Record<string, unknown> }[] = [];
  const builder: Record<string, unknown> = { added: [] as unknown[], features: [] as string[], calls: {} as Record<string, unknown> };
  let callback: (data: Record<string, unknown>) => void = () => undefined;
  const chain = new Proxy(builder, {
    get(target, prop: string) {
      if (prop === 'build') return () => ({ setVisible: jest.fn() });
      return (value: unknown) => {
        if (prop === 'addView') (target.added as unknown[]).push(value);
        else if (prop === 'enableFeature') (target.features as string[]).push(value as string);
        else if (prop === 'setCallback') callback = value as typeof callback;
        else (target.calls as Record<string, unknown>)[prop] = value;
        return chain;
      };
    },
  });
  class DocsView {
    readonly record: { id: string; calls: Record<string, unknown> };
    constructor(id?: string) {
      this.record = { id: id ?? 'DOCS', calls: {} };
      views.push(this.record);
    }
    setIncludeFolders(value: boolean) { this.record.calls.includeFolders = value; return this; }
    setSelectFolderEnabled(value: boolean) { this.record.calls.selectFolder = value; return this; }
    setOwnedByMe(value: boolean) { this.record.calls.ownedByMe = value; return this; }
    setMimeTypes(value: string) { this.record.calls.mimeTypes = value; return this; }
    setFileIds(value: string) { this.record.calls.fileIds = value; return this; }
  }
  const google = {
    ViewId: { DOCS: 'DOCS', FOLDERS: 'FOLDERS', RECENTLY_PICKED: 'RECENTLY_PICKED' },
    Feature: { MULTISELECT_ENABLED: 'multi' },
    Action: { PICKED: 'picked', CANCEL: 'cancel' },
    Response: { ACTION: 'action', DOCUMENTS: 'docs' },
    Document: { ID: 'id', NAME: 'name', MIME_TYPE: 'mimeType' },
    DocsView,
    PickerBuilder: function PickerBuilder() { return chain; },
  } as unknown as PickerNamespace;
  return { google, views, builder, fire: (data: Record<string, unknown>) => callback(data) };
}

describe('Google Picker', () => {
  it('chọn tệp: nhiều tệp, có thư mục; các góc nhìn Của tôi, Được chia sẻ, Gần đây; mã truy cập, khoá, mã dự án của chính người dùng', () => {
    const fake = fakeGoogle();
    const done = jest.fn();
    buildPicker(fake.google, session, 'files', [], done);
    expect(fake.builder.calls).toMatchObject({ setOAuthToken: 'at', setDeveloperKey: 'key', setAppId: '123', setLocale: 'vi' });
    expect(fake.builder.features).toEqual(['multi']);
    expect(fake.views.map((view) => view.calls.ownedByMe)).toEqual([true, false]);
    expect((fake.builder.added as unknown[]).at(-1)).toBe('RECENTLY_PICKED');
    fake.fire({ action: 'picked', docs: [{ id: 'f1', name: 'A.pdf', mimeType: 'application/pdf' }] });
    expect(done).toHaveBeenCalledWith([{ id: 'f1', name: 'A.pdf', mimeType: 'application/pdf' }]);
    fake.fire({ action: 'cancel' });
    expect(done).toHaveBeenLastCalledWith([]);
  });

  it('chọn thư mục đích xuất: chỉ thư mục, một lựa chọn', () => {
    const fake = fakeGoogle();
    buildPicker(fake.google, session, 'folder', [], jest.fn());
    expect(fake.builder.features).toEqual([]);
    expect(fake.views[0]).toMatchObject({ id: 'FOLDERS', calls: { selectFolder: true, mimeTypes: 'application/vnd.google-apps.folder' } });
  });

  it('cho ERP mở đúng một tệp (quyền hẹp): chỉ hiện đúng tệp đó', () => {
    const fake = fakeGoogle();
    buildPicker(fake.google, session, 'grant', ['file-1'], jest.fn());
    expect(fake.views).toHaveLength(1);
    expect(fake.views[0].calls.fileIds).toBe('file-1');
    expect(fake.builder.features).toEqual([]);
  });
});

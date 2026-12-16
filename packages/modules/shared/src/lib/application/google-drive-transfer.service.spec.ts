import { SharedError } from '../domain/shared.error.js';
import { GoogleDriveSecrets } from '../infrastructure/google-drive-secrets.js';
import { APP_CONFIG, FakeGoogle, FeatureFlag, GoogleDriveAppReader, MemoryGoogleDriveStore } from '../../test-support/google-drive-fakes.js';
import { GoogleDriveService } from './google-drive.service.js';
import { GoogleDriveTransferService } from './google-drive-transfer.service.js';
import type { SharedActor } from './shared-actor.js';
import { Readable } from 'node:stream';

const TENANT = 'tenant-1';
const FOLDER = 'erp-folder';
const SECRET = 'một-khoá-gốc-giả-đủ-dài-cho-bài-kiểm-tra-0123456789';

const actorOf = (userId: string, patch: Partial<SharedActor> = {}): SharedActor => ({
  tenantId: TENANT,
  userId,
  displayName: userId,
  isTenantAdmin: false,
  canManage: false,
  canWriteDocuments: true,
  canDeleteDocuments: false,
  canDownloadDocuments: true,
  ...patch,
});

async function setup(options: { quota?: (size: number) => void } = {}) {
  const store = new MemoryGoogleDriveStore();
  const google = new FakeGoogle();
  const shared = { adminLog: { record: async () => undefined } } as never;
  const access = { forActor: async () => ({ roleOf: (id: string | undefined) => (id === FOLDER ? 'editor' : undefined) }) } as never;
  const drive = new GoogleDriveService({
    store,
    shared,
    gateway: google,
    appConfig: new GoogleDriveAppReader(APP_CONFIG),
    feature: new FeatureFlag(true),
    secrets: GoogleDriveSecrets.fromSecret(SECRET),
    access,
  });
  const imported: { name: string; fileName: string; contentType: string; folderId: string; body: string; sizeHint?: number }[] = [];
  const documents = {
    importStream: async (_actor: SharedActor, input: { name: string; fileName: string; contentType: string; folderId: string; body: AsyncIterable<Uint8Array>; expectedSizeBytes?: number }) => {
      const parts: Buffer[] = [];
      for await (const chunk of input.body) parts.push(Buffer.from(chunk));
      const body = Buffer.concat(parts).toString();
      imported.push({ name: input.name, fileName: input.fileName, contentType: input.contentType, folderId: input.folderId, body, sizeHint: input.expectedSizeBytes });
      return { documentId: `doc-${imported.length}`, versionId: `ver-${imported.length}`, sizeBytes: Buffer.byteLength(body) };
    },
    exportSource: async (actor: SharedActor, documentId: string) => {
      if (documentId === 'doc-denied') throw new SharedError('FORBIDDEN', 'Bạn không có quyền tải xuống tài liệu.', 403);
      void actor;
      return { name: 'Báo cáo', fileName: 'bao-cao.pdf', contentType: 'application/pdf', sizeBytes: 11, stored: { key: `k-${documentId}`, location: 'platform' as const } };
    },
    openStored: async () => ({ body: Readable.from([Buffer.from('xin chào erp')]), contentType: 'application/pdf' }),
  };
  const transfers = new GoogleDriveTransferService({
    store,
    shared,
    drive,
    gateway: google,
    documents: documents as never,
    access,
    ensureCapacity: async (_t, size) => options.quota?.(size),
  });
  const a = actorOf('user-a');
  google.account('a@gmail.test');
  google.addFile({ id: 'f1', name: 'Báo giá.pdf', readers: ['a@gmail.test'], content: 'nội dung báo giá' });
  google.addFile({ id: 'g1', name: 'Biên bản', mimeType: 'application/vnd.google-apps.document', readers: ['a@gmail.test'] });
  google.addFile({ id: 'form1', name: 'Biểu mẫu', mimeType: 'application/vnd.google-apps.form', readers: ['a@gmail.test'] });
  google.addFile({ id: 'dir1', name: 'Thư mục', mimeType: 'application/vnd.google-apps.folder', readers: ['a@gmail.test'] });
  const { authUrl } = await drive.connect(a, { level: 'readonly' });
  const state = new URL(authUrl).searchParams.get('state') as string;
  await drive.completeConnection(TENANT, { code: google.consent('a@gmail.test', authUrl), state });
  return { store, google, drive, transfers, imported, a };
}

describe('GoogleDriveTransferService: nhập bản sao và xuất lên Drive', () => {
  it('nhập tệp thường nguyên bản vào thư mục Tài liệu, qua luồng, kiểm quyền ghi thư mục', async () => {
    const { transfers, imported, a } = await setup();
    const batch = await transfers.enqueueImport(a, { fileIds: ['f1'], folderId: FOLDER });
    expect(batch.items).toHaveLength(1);
    await transfers.idle();
    expect(imported).toEqual([{ name: 'Báo giá', fileName: 'Báo giá.pdf', contentType: 'application/pdf', folderId: FOLDER, body: 'nội dung báo giá', sizeHint: Buffer.byteLength('nội dung báo giá') }]);
    const [done] = await transfers.list(a, batch.batchId);
    expect(done).toMatchObject({ status: 'done', documentId: 'doc-1' });
    await expect(transfers.enqueueImport(a, { fileIds: ['f1'], folderId: 'folder-khac' })).rejects.toMatchObject({ statusCode: 404 });
    const readOnly = actorOf('user-a', { canWriteDocuments: false });
    await expect(transfers.enqueueImport(readOnly, { fileIds: ['f1'], folderId: FOLDER })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('Google Docs: xuất sang docx hoặc pdf theo lựa chọn, đặt đuôi tệp', async () => {
    const { transfers, imported, a, google } = await setup();
    await transfers.enqueueImport(a, { fileIds: ['g1'], folderId: FOLDER, exportFormat: 'office' });
    await transfers.idle();
    await transfers.enqueueImport(a, { fileIds: ['g1'], folderId: FOLDER, exportFormat: 'pdf' });
    await transfers.idle();
    expect(imported.map((item) => [item.fileName, item.contentType])).toEqual([
      ['Biên bản.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
      ['Biên bản.pdf', 'application/pdf'],
    ]);
    expect(google.calls).toEqual(expect.arrayContaining(['open:g1:application/pdf']));
  });

  it('từ chối từng mục không nhập được (thư mục, biểu mẫu Google, hết hạn mức) và ghi lỗi trong hàng đợi; mục còn lại vẫn chạy', async () => {
    let over = false;
    const { transfers, imported, a } = await setup({
      quota: () => {
        if (over) throw new SharedError('STORAGE_QUOTA_EXCEEDED', 'Đã hết dung lượng lưu trữ.', 413);
      },
    });
    const batch = await transfers.enqueueImport(a, { fileIds: ['dir1', 'form1', 'f1', 'khong-co'], folderId: FOLDER });
    const failed = batch.items.filter((item) => item.status === 'failed');
    expect(failed.map((item) => item.name).sort()).toEqual(['Biểu mẫu', 'Thư mục', 'khong-co'].sort());
    expect(failed.find((item) => item.name === 'Thư mục')?.error).toContain('Thư mục');
    await transfers.idle();
    expect(imported).toHaveLength(1);
    over = true;
    const quota = await transfers.enqueueImport(a, { fileIds: ['f1'], folderId: FOLDER });
    expect(quota.items[0]).toMatchObject({ status: 'failed', error: 'Đã hết dung lượng lưu trữ.' });
  });

  it('lỗi mạng giữa chừng: việc báo lỗi tiếng Việt, chạy lại được bằng "Thử lại" và thành công', async () => {
    const { transfers, google, imported, a } = await setup();
    google.failNextOpen = 1;
    const batch = await transfers.enqueueImport(a, { fileIds: ['f1'], folderId: FOLDER });
    await transfers.idle();
    const [failed] = await transfers.list(a, batch.batchId);
    expect(failed.status).toBe('failed');
    expect(failed.error).toContain('Mất kết nối');
    expect(imported).toHaveLength(0);
    await transfers.retry(a, failed.id);
    await transfers.idle();
    expect((await transfers.list(a, batch.batchId))[0].status).toBe('done');
    expect(imported).toHaveLength(1);
  });

  it('chỉ chủ việc xem, chạy lại, xoá việc của mình', async () => {
    const { transfers, a } = await setup();
    const batch = await transfers.enqueueImport(a, { fileIds: ['dir1'], folderId: FOLDER });
    const other = actorOf('user-b');
    expect(await transfers.list(other)).toEqual([]);
    await expect(transfers.retry(other, batch.items[0].id)).rejects.toMatchObject({ code: 'TRANSFER_NOT_FOUND' });
    await expect(transfers.remove(other, batch.items[0].id)).rejects.toMatchObject({ code: 'TRANSFER_NOT_FOUND' });
    await transfers.remove(a, batch.items[0].id);
    expect(await transfers.list(a)).toEqual([]);
  });

  it('xuất tài liệu ERP lên thư mục "SVN ERP" mặc định, tệp đi theo luồng; thiếu quyền tải thì lỗi từng tài liệu', async () => {
    const { transfers, google, a } = await setup();
    const batch = await transfers.enqueueExport(a, { documentIds: ['doc-1', 'doc-denied'] });
    expect(batch.items.find((item) => item.status === 'failed')?.error).toContain('quyền tải xuống');
    await transfers.idle();
    expect(google.uploads).toHaveLength(1);
    expect(google.uploads[0]).toMatchObject({ name: 'bao-cao.pdf', mimeType: 'application/pdf', parentId: google.folders.get('SVN ERP') });
    expect(google.uploads[0].content.toString()).toBe('xin chào erp');
    const done = (await transfers.list(a)).find((item) => item.status === 'done');
    expect(done?.driveFileId).toMatch(/^uploaded-/);
    expect(done?.webViewLink).toContain('drive.google.com');
  });

  it('xuất lên thư mục Drive người dùng chọn: phải là thư mục người đó mở được', async () => {
    const { transfers, google, a } = await setup();
    await expect(transfers.enqueueExport(a, { documentIds: ['doc-1'], destinationFolderId: 'f1' })).rejects.toMatchObject({ message: expect.stringContaining('thư mục') });
    await expect(transfers.enqueueExport(a, { documentIds: ['doc-1'], destinationFolderId: 'khong-co' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await transfers.enqueueExport(a, { documentIds: ['doc-1'], destinationFolderId: 'dir1' });
    await transfers.idle();
    expect(google.uploads[0].parentId).toBe('dir1');
  });

  it('chưa kết nối Google thì không xếp việc', async () => {
    const { transfers } = await setup();
    await expect(transfers.enqueueExport(actorOf('user-chua-ket-noi'), { documentIds: ['doc-1'] })).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_NOT_CONNECTED' });
    await expect(transfers.enqueueImport(actorOf('user-chua-ket-noi'), { fileIds: ['f1'], folderId: FOLDER })).rejects.toMatchObject({ code: 'GOOGLE_DRIVE_NOT_CONNECTED' });
  });
});

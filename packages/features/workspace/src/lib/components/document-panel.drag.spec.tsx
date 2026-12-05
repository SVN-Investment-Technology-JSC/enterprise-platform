import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { DocumentSummary } from '@enterprise-platform/contracts-workspace';
import * as api from '../workspace-api';
import { DocumentPanel } from './document-panel';

jest.mock('../workspace-api', () => ({
  listDocuments: jest.fn(),
  listFolders: jest.fn(),
  getDocument: jest.fn(),
  getDownloadTicket: jest.fn(),
  listAllProjects: jest.fn().mockResolvedValue([]),
  loadDirectory: jest.fn().mockResolvedValue({ people: [], degraded: false }),
}));

const mocked = api as jest.Mocked<typeof api>;

const PROJECT = '11111111-1111-4111-8111-111111111111';
const D1 = '22222222-2222-4222-8222-222222222222';
const D2 = '44444444-4444-4444-8444-444444444444';

function doc(id: string, name: string, sizeBytes: number | null = 2048): DocumentSummary {
  return {
    id,
    folderId: null,
    projectId: PROJECT,
    name,
    status: 'active',
    audience: 'internal',
    createdBy: 'u1',
    createdAt: '2026-12-03T02:00:00.000Z',
    updatedAt: '2026-12-03T02:00:00.000Z',
    versionCount: 1,
    links: [],
    currentVersion: { id: `v-${id}`, documentId: id, versionNo: 1, fileName: name, contentType: 'application/pdf', sizeBytes, uploadedBy: 'u1', createdAt: '2026-12-03T02:00:00.000Z' },
  } as unknown as DocumentSummary;
}

const rowOf = (name: string) => screen.getByText(name).closest('tr') as HTMLElement;

describe('DocumentPanel: kéo thả', () => {
  beforeEach(() => {
    jest.resetAllMocks();
    (api.listAllProjects as jest.Mock).mockResolvedValue([]);
    (api.loadDirectory as jest.Mock).mockResolvedValue({ people: [], degraded: false });
    mocked.listFolders.mockResolvedValue({ items: [] } as never);
    mocked.listDocuments.mockResolvedValue({ items: [doc(D1, 'HĐ nháp.pdf'), doc(D2, 'Chưa xong.pdf', null)] } as never);
  });
  afterEach(cleanup);

  it('dòng tài liệu kéo được: mang chuỗi ep-doc:<dự án>:<tài liệu> kèm tên và loại tệp; tài liệu chưa tải lên xong thì không kéo', async () => {
    render(<DocumentPanel projectId={PROJECT} canWrite currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    const row = rowOf('HĐ nháp.pdf');
    expect(row.getAttribute('draggable')).toBe('true');
    const data: Record<string, string> = {};
    fireEvent.dragStart(row, { dataTransfer: { effectAllowed: 'all', setData: (type: string, value: string) => (data[type] = value) } });
    expect(data['text/plain']).toBe(`ep-doc:${PROJECT}:${D1}`);
    expect(JSON.parse(data['application/x-ep-document'] ?? '{}')).toMatchObject({ name: 'HĐ nháp.pdf', contentType: 'application/pdf', sizeBytes: 2048 });
    expect(rowOf('Chưa xong.pdf').getAttribute('draggable')).toBeNull();
  });

  it('thả tệp từ Windows vào tab Tài liệu: hiện chỉ báo, mở hộp "Tải tài liệu lên" với tệp đã chọn sẵn', async () => {
    render(<DocumentPanel projectId={PROJECT} canWrite currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    const zone = rowOf('HĐ nháp.pdf');
    const file = new File(['x'], 'bao-gia.pdf', { type: 'application/pdf' });
    const dataTransfer = { types: ['Files'], files: [file], dropEffect: 'none', getData: () => '' };
    fireEvent.dragOver(zone, { dataTransfer });
    expect(screen.getByText('Thả để đính kèm')).toBeTruthy();
    fireEvent.drop(zone, { dataTransfer });
    expect(await screen.findByText('Tải tài liệu lên')).toBeTruthy();
    expect(await screen.findByText('bao-gia.pdf')).toBeTruthy();
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
  });

  it('chỉ được xem (canWrite=false): không nhận tệp thả, không hiện chỉ báo', async () => {
    render(<DocumentPanel projectId={PROJECT} canWrite={false} currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    const zone = rowOf('HĐ nháp.pdf');
    const dataTransfer = { types: ['Files'], files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })], dropEffect: 'none', getData: () => '' };
    fireEvent.dragOver(zone, { dataTransfer });
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
    fireEvent.drop(zone, { dataTransfer });
    expect(screen.queryByText('Tải tài liệu lên')).toBeNull();
  });

  it('tài liệu kéo từ nơi khác thả vào bảng tài liệu thì bỏ qua (bảng chỉ nhận tệp từ Windows)', async () => {
    render(<DocumentPanel projectId={PROJECT} canWrite currentUserId="u1" compact />);
    await screen.findByText('HĐ nháp.pdf');
    const zone = rowOf('HĐ nháp.pdf');
    const dataTransfer = { types: ['text/plain', 'application/x-ep-document'], files: [], dropEffect: 'none', getData: () => `ep-doc:${PROJECT}:${D1}` };
    fireEvent.dragOver(zone, { dataTransfer });
    expect(screen.queryByText('Thả để đính kèm')).toBeNull();
    fireEvent.drop(zone, { dataTransfer });
    expect(screen.queryByText('Tải tài liệu lên')).toBeNull();
  });
});

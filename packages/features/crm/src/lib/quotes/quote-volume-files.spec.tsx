/**
 * @jest-environment jsdom
 */
import type { QuoteVolumeFile, QuoteVolumeFiles } from '@enterprise-platform/contracts-crm';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuoteVolumeFilesBlock, useQuoteVolumeFiles, volumeFileStatus } from './quote-volume-files';

const mockAsks: { source: { file?: unknown; input: unknown }; reply: (value: unknown) => void; stopped: boolean }[] = [];
let mockAssistant = true;
jest.mock('@enterprise-platform/feature-module-shell', () => ({
  useAssistantEnabled: () => mockAssistant,
  askAssistantOutline: (_key: string, source: never, reply: never) => {
    const ask = { source, reply, stopped: false };
    mockAsks.push(ask);
    return () => {
      ask.stopped = true;
    };
  },
}));
const mockApi = { load: jest.fn(), save: jest.fn(), ignore: jest.fn() };
jest.mock('../crm-api', () => ({
  errorMessage: (_cause: unknown, fallback: string) => fallback,
  loadQuoteVolumeFiles: (...args: unknown[]) => mockApi.load(...args),
  saveQuoteVolumePart: (...args: unknown[]) => mockApi.save(...args),
  setQuoteVolumeIgnored: (...args: unknown[]) => mockApi.ignore(...args),
}));

const file = (extra: Partial<QuoteVolumeFile> = {}): QuoteVolumeFile => ({
  documentId: 'd1',
  fileName: 'KL.xlsx',
  versionNo: 1,
  status: 'PENDING',
  readParts: 0,
  parts: null,
  plantCount: 0,
  deviceCount: 0,
  next: { part: 1, params: { deviceTypes: ['Máy cắt'] } },
  ...extra,
});
const list = (...files: QuoteVolumeFile[]): QuoteVolumeFiles => ({ enabled: true, files });
const READY = file({ status: 'READY', readParts: 2, parts: 2, deviceCount: 41, plantCount: 2, next: undefined });

let refresh: () => void;
function Host({ editable = true }: { editable?: boolean }) {
  const volume = useQuoteVolumeFiles('q1', editable);
  refresh = volume.refresh;
  return <QuoteVolumeFilesBlock volume={volume} />;
}
const flush = () => act(async () => undefined);

beforeEach(() => {
  mockAsks.length = 0;
  mockAssistant = true;
  for (const mock of Object.values(mockApi)) mock.mockReset();
});

it('có tệp là tự đọc từng phần rồi lưu, hiện tiến độ, xong thì hiện số thiết bị', async () => {
  mockApi.load.mockResolvedValue(list(file()));
  const second = file({ readParts: 1, parts: 2, next: { part: 2, params: { deviceTypes: ['Máy cắt'], currentPlant: 'A' } } });
  mockApi.save.mockResolvedValueOnce(list(second)).mockResolvedValueOnce(list(READY));
  render(<Host />);
  expect(await screen.findByText('Đang đọc')).toBeTruthy();
  expect(mockAsks).toHaveLength(1);
  expect(mockAsks[0].source).toEqual({ file: '/api/crm/v1/documents/d1/download', input: file().next });
  const reading = { status: 'ready', part: 1, parts: 2 };
  mockAsks[0].reply(reading);
  expect(await screen.findByText('Đang đọc 2/2')).toBeTruthy();
  expect(mockApi.save).toHaveBeenCalledWith('q1', 'd1', { versionNo: 1, part: 1, reading });
  expect(mockAsks[1].source.input).toEqual(second.next);
  mockAsks[1].reply({ status: 'ready', part: 2, parts: 2 });
  expect(await screen.findByText('41 thiết bị · 2 nhà máy')).toBeTruthy();
  expect(mockAsks).toHaveLength(2);
});

it('tải lại danh sách giữa chừng không hỏi lại phần đang đọc; rời màn thì dừng', async () => {
  mockApi.load.mockResolvedValue(list(file()));
  const view = render(<Host />);
  await screen.findByText('Đang đọc');
  act(() => refresh());
  await waitFor(() => expect(mockApi.load).toHaveBeenCalledTimes(2));
  await flush();
  expect(mockAsks).toHaveLength(1);
  view.unmount();
  expect(mockAsks[0].stopped).toBe(true);
});

it('Trợ lý lỗi: sang tệp khác, bấm đọc lại thì hỏi lại', async () => {
  mockApi.load.mockResolvedValue(list(file(), file({ documentId: 'd2', fileName: 'b.pdf' })));
  render(<Host />);
  await waitFor(() => expect(mockAsks).toHaveLength(1));
  act(() => mockAsks[0].reply({ status: 'unavailable' }));
  expect(screen.getByText('Chưa đọc được')).toBeTruthy();
  expect(mockAsks[1].source.file).toBe('/api/crm/v1/documents/d2/download');
  fireEvent.click(screen.getByRole('button', { name: 'Đọc lại KL.xlsx' }));
  await waitFor(() => expect(mockAsks).toHaveLength(3));
  expect(mockAsks[2].source.file).toBe('/api/crm/v1/documents/d1/download');
});

it('lưu bị từ chối (tệp vừa thay): tải lại danh sách, không lặp vô hạn', async () => {
  mockApi.load.mockResolvedValue(list(file()));
  mockApi.save.mockRejectedValue(new Error('409'));
  render(<Host />);
  await waitFor(() => expect(mockAsks).toHaveLength(1));
  mockAsks[0].reply({ status: 'ready' });
  expect(await screen.findByText('Chưa đọc được')).toBeTruthy();
  expect(mockApi.load).toHaveBeenCalledTimes(2);
  expect(mockAsks).toHaveLength(1);
});

it('bỏ qua và dùng lại tệp', async () => {
  mockApi.load.mockResolvedValue(list(READY));
  mockApi.ignore.mockResolvedValueOnce(list({ ...READY, status: 'IGNORED' })).mockResolvedValueOnce(list(READY));
  render(<Host />);
  fireEvent.click(await screen.findByRole('button', { name: 'Bỏ qua KL.xlsx' }));
  expect(await screen.findByText('Bỏ qua')).toBeTruthy();
  expect(mockApi.ignore).toHaveBeenLastCalledWith('q1', 'd1', { versionNo: 1, ignored: true });
  fireEvent.click(screen.getByRole('button', { name: 'Dùng lại KL.xlsx' }));
  expect(await screen.findByText('41 thiết bị · 2 nhà máy')).toBeTruthy();
});

it('không có Trợ lý hoặc chỉ xem thì không đọc; báo giá không gửi sang thì không hiện gì', async () => {
  mockAssistant = false;
  mockApi.load.mockResolvedValue(list(file()));
  const view = render(<Host />);
  expect(await screen.findByText('Chưa đọc')).toBeTruthy();
  view.unmount();
  mockAssistant = true;
  const viewer = render(<Host editable={false} />);
  expect(await screen.findByText('Chưa đọc')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  viewer.unmount();
  mockApi.load.mockResolvedValue({ enabled: false, files: [] });
  const none = render(<Host />);
  await flush();
  expect(none.container.innerHTML).toBe('');
  expect(mockAsks).toHaveLength(0);
});

it('nhãn các trạng thái còn lại', () => {
  expect(volumeFileStatus(file({ status: 'EMPTY' }), false, false).text).toBe('Không có thiết bị');
  expect(volumeFileStatus(file({ status: 'UNREADABLE' }), false, false)).toEqual({ tone: 'warning', text: 'Không đọc được' });
});

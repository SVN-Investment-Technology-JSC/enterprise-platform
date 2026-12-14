import {
  RECORDING_IDLE,
  baseMimeType,
  extensionForMime,
  formatBytes,
  nextRecordingState,
  nextSaveStep,
  pickRecordingFormat,
  recordingFileName,
  recordingStamp,
  slugForFile,
  type RecordingState,
} from './call-recording';

describe('ghi âm: máy trạng thái', () => {
  it('đi đúng vòng idle → starting → recording → stopping → idle', () => {
    let state: RecordingState = RECORDING_IDLE;
    state = nextRecordingState(state, { type: 'start' });
    expect(state).toEqual({ status: 'starting', startedAt: null });
    state = nextRecordingState(state, { type: 'started', at: 1_000 });
    expect(state).toEqual({ status: 'recording', startedAt: 1_000 });
    state = nextRecordingState(state, { type: 'stop' });
    expect(state).toEqual({ status: 'stopping', startedAt: 1_000 });
    state = nextRecordingState(state, { type: 'stopped' });
    expect(state).toBe(RECORDING_IDLE);
  });

  it('bỏ qua sự kiện không hợp lệ (bấm hai lần, dừng khi chưa ghi); lỗi thì về idle', () => {
    const recording: RecordingState = { status: 'recording', startedAt: 5 };
    expect(nextRecordingState(recording, { type: 'start' })).toBe(recording);
    expect(nextRecordingState(recording, { type: 'started', at: 9 })).toBe(recording);
    expect(nextRecordingState(recording, { type: 'stopped' })).toBe(recording);
    expect(nextRecordingState(RECORDING_IDLE, { type: 'stop' })).toBe(RECORDING_IDLE);
    expect(nextRecordingState({ status: 'starting', startedAt: null }, { type: 'failed' })).toBe(RECORDING_IDLE);
    expect(nextRecordingState(recording, { type: 'failed' })).toBe(RECORDING_IDLE);
  });

  it('bước lưu: lưu/tải xong thì hết; huỷ hộp chọn thì hỏi "Bỏ bản ghi âm này?"; cần thao tác/lỗi thì quay về hộp chọn', () => {
    expect(nextSaveStep('saved')).toBeNull();
    expect(nextSaveStep('downloaded')).toBeNull();
    expect(nextSaveStep('cancelled')).toBe('confirm-discard');
    expect(nextSaveStep('needs-gesture')).toBe('choose');
    expect(nextSaveStep('failed')).toBe('choose');
  });
});

describe('ghi âm: định dạng', () => {
  it('ưu tiên Opus/WebM, rồi AAC/MP4 (Safari), rồi Ogg; không có gì thì để trình duyệt tự chọn', () => {
    // Ưu tiên .m4a (AAC) vì mọi máy đều mở được; WebM chỉ khi trình duyệt không ghi được MP4.
    expect(pickRecordingFormat(() => true)).toEqual({ mimeType: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' });
    expect(pickRecordingFormat((type) => type.startsWith('audio/webm'))).toEqual({ mimeType: 'audio/webm;codecs=opus', extension: 'webm' });
    expect(pickRecordingFormat((type) => type === 'audio/webm')).toEqual({ mimeType: 'audio/webm', extension: 'webm' });
    expect(pickRecordingFormat((type) => type.startsWith('audio/mp4'))).toEqual({ mimeType: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' });
    expect(pickRecordingFormat((type) => type === 'audio/mp4')).toEqual({ mimeType: 'audio/mp4', extension: 'm4a' });
    expect(pickRecordingFormat((type) => type === 'audio/ogg;codecs=opus')).toEqual({ mimeType: 'audio/ogg;codecs=opus', extension: 'ogg' });
    expect(pickRecordingFormat(() => false)).toEqual({ mimeType: '', extension: 'webm' });
    expect(
      pickRecordingFormat((type) => {
        if (type.includes('webm')) throw new Error('lạ');
        return true;
      }),
    ).toEqual({ mimeType: 'audio/mp4;codecs=mp4a.40.2', extension: 'm4a' });
  });

  it('đuôi và loại cơ bản theo loại thật của bản ghi', () => {
    expect(extensionForMime('audio/webm;codecs=opus')).toBe('webm');
    expect(extensionForMime('audio/mp4')).toBe('m4a');
    expect(extensionForMime('audio/ogg; codecs=opus')).toBe('ogg');
    expect(extensionForMime('', 'm4a')).toBe('m4a');
    expect(baseMimeType('audio/webm;codecs=opus', 'webm')).toBe('audio/webm');
    expect(baseMimeType('', 'm4a')).toBe('audio/mp4');
    expect(baseMimeType('', 'webm')).toBe('audio/webm');
  });
});

describe('ghi âm: tên tệp', () => {
  it('bỏ dấu tiếng Việt, chỉ giữ chữ/số, nối bằng gạch, cắt độ dài', () => {
    expect(slugForFile('Nguyễn Văn Đức')).toBe('nguyen-van-duc');
    expect(slugForFile('  Giao ban: tuần 49 / Phòng KT  ')).toBe('giao-ban-tuan-49-phong-kt');
    expect(slugForFile('../../etc')).toBe('etc');
    expect(slugForFile('a'.repeat(100))).toHaveLength(60);
    expect(slugForFile('***')).toBe('');
  });

  it('ghi-am-<tên>-<yyyyMMdd-HHmm>.<đuôi> theo giờ máy', () => {
    const at = new Date(2026, 11, 7, 9, 5);
    expect(recordingStamp(at)).toBe('20261207-0905');
    expect(recordingFileName('Trần Thị Bình', at, 'webm')).toBe('ghi-am-tran-thi-binh-20261207-0905.webm');
    expect(recordingFileName('Họp giao ban', at, '.m4a')).toBe('ghi-am-hop-giao-ban-20261207-0905.m4a');
    expect(recordingFileName('', at, '')).toBe('ghi-am-cuoc-goi-20261207-0905.webm');
  });

  it('dung lượng dễ đọc', () => {
    expect(formatBytes(10)).toBe('1 KB');
    expect(formatBytes(300 * 1024)).toBe('300 KB');
    expect(formatBytes(15.5 * 1024 * 1024)).toBe('15,5 MB');
  });
});

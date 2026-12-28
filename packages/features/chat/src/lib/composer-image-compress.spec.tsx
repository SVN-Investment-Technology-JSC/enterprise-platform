/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chatApi } from './chat-api';
import { compressChatImage } from './chat-image-compress';
import { Composer } from './composer';

jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
jest.mock('./chat-api', () => ({ chatApi: { upload: jest.fn(), people: jest.fn(async () => ({ people: [] })) } }));
jest.mock('./chat-image-compress', () => ({
  ...jest.requireActual('./chat-image-compress'),
  compressChatImage: jest.fn(),
}));
const upload = chatApi.upload as jest.MockedFunction<typeof chatApi.upload>;
const compress = compressChatImage as jest.MockedFunction<typeof compressChatImage>;

beforeAll(() => {
  Object.assign(URL, { createObjectURL: jest.fn(() => 'blob:preview'), revokeObjectURL: jest.fn() });
});

function setup() {
  render(
    <Composer
      conversationId="c1"
      me="aaaaaaaa-0000-4000-8000-000000000001"
      people={[]}
      nameOf={() => '?'}
      replyTo={null}
      editing={null}
      onCancelContext={jest.fn()}
      onSubmit={jest.fn(async () => undefined)}
      onSaveEdit={jest.fn()}
      onTyping={jest.fn()}
    />,
  );
}

const choose = (label: string, file: File) => fireEvent.change(screen.getByLabelText(label) as HTMLInputElement, { target: { files: [file] } });
const photo = () => new File([new Uint8Array(2 * 1024 * 1024)], 'IMG_0001.jpg', { type: 'image/jpeg' });

describe('Composer: nén ảnh trước khi tải lên', () => {
  beforeEach(() => {
    upload.mockReset();
    compress.mockReset();
    upload.mockResolvedValue({ id: 'f1', fileName: 'IMG_0001.jpg', contentType: 'image/jpeg', sizeBytes: 1, isImage: true });
  });

  it('nút ảnh: tải lên bản đã nén', async () => {
    const small = new File([new Uint8Array(400 * 1024)], 'IMG_0001.jpg', { type: 'image/jpeg' });
    compress.mockResolvedValue(small);
    setup();
    choose('Chọn ảnh', photo());
    await waitFor(() => expect(upload).toHaveBeenCalledWith('c1', small));
    expect(compress).toHaveBeenCalledTimes(1);
  });

  it('nút "Đính kèm tệp": gửi đúng bản gốc, không nén', async () => {
    setup();
    const original = photo();
    choose('Chọn tệp đính kèm', original);
    expect(upload).toHaveBeenCalledWith('c1', original);
    expect(compress).not.toHaveBeenCalled();
  });

  it('ảnh nhỏ và tệp không phải ảnh: tải lên ngay, không qua bước nén', () => {
    setup();
    const tiny = new File([new Uint8Array(10 * 1024)], 'nho.png', { type: 'image/png' });
    choose('Chọn ảnh', tiny);
    expect(upload).toHaveBeenCalledWith('c1', tiny);
    expect(compress).not.toHaveBeenCalled();
  });
});

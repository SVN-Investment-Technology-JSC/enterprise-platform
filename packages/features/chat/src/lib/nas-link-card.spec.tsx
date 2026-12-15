/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import type { ChatMessageView } from '@enterprise-platform/contracts-chat';
import { MessageBubble } from './message-bubble';
import { resetNasLinkCache } from './nas-link';

const mockAuthFetch = jest.fn();
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  authFetch: (...args: unknown[]) => mockAuthFetch(...args),
}));
jest.mock('./stickers/lottie-loader', () => ({ loadStickerJson: jest.fn(async () => null), loadLottiePlayer: jest.fn(async () => ({})) }));
jest.mock('./chat-api', () => ({ chatApi: { people: jest.fn(async () => ({ people: [] })) } }));

const ME = 'aaaaaaaa-0000-4000-8000-000000000001';
const AN = 'aaaaaaaa-0000-4000-8000-000000000002';
const LINK = `${window.location.origin}/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG%202025/H%C4%90%2001.pdf`;
const OTHER = 'https://khac.example.vn/modules/shared/nas?share=SAVINA&path=a';

function view(body: string): ChatMessageView {
  return {
    id: 'm1',
    conversationId: 'c1',
    senderId: AN,
    kind: 'text',
    body,
    mentions: [],
    replyTo: null,
    attachments: [],
    reactions: [],
    systemEvent: null,
    clientId: null,
    isEdited: false,
    isDeleted: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function show(body: string) {
  return render(
    <MessageBubble message={view(body)} me={ME} mine={false} first last showSender nameOf={() => 'Nguyễn Văn An'} onReply={jest.fn()} onEdit={jest.fn()} onRecall={jest.fn()} onReact={jest.fn()} />,
  );
}

const reply = (body: unknown) => mockAuthFetch.mockResolvedValue({ ok: true, json: async () => body });

describe('thẻ liên kết Kho NAS trong tin chat', () => {
  beforeEach(() => {
    resetNasLinkCache();
    mockAuthFetch.mockReset();
  });

  it('tệp: hiện biểu tượng tệp, tên, đường dẫn rút gọn; bấm mở đúng liên kết (thẻ mới); chữ quanh liên kết giữ nguyên', async () => {
    reply({ status: 'ok', shareLabel: 'SAVINA', name: 'HĐ 01.pdf', isDir: false, path: '01. HỢP ĐỒNG 2025/HĐ 01.pdf', folderPath: '01. HỢP ĐỒNG 2025' });
    show(`Anh xem file này nhé:\n${LINK}\ncảm ơn`);
    const card = await screen.findByRole('link', { name: /HĐ 01.pdf/ });
    expect(card.textContent).toContain('SAVINA › 01. HỢP ĐỒNG 2025');
    expect(card.getAttribute('href')).toBe(LINK);
    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toContain('noopener');
    expect(screen.getByText(/Anh xem file này nhé:/)).toBeTruthy();
    expect(screen.getByText(/cảm ơn/)).toBeTruthy();
    // Không hiện URL thô trong tin.
    expect(screen.queryByText(LINK)).toBeNull();
    const url = new URL(String(mockAuthFetch.mock.calls[0][0]), window.location.origin);
    expect(url.pathname).toBe('/api/shared/v1/nas/link-preview');
    expect(url.searchParams.get('path')).toBe('01. HỢP ĐỒNG 2025/HĐ 01.pdf');
  });

  it('thư mục: đường dẫn là các thư mục cha, không lặp tên chính nó', async () => {
    reply({ status: 'ok', shareLabel: 'SAVINA', name: '01. HỢP ĐỒNG 2025', isDir: true, path: '01. HỢP ĐỒNG 2025', folderPath: '01. HỢP ĐỒNG 2025' });
    show(`${window.location.origin}/modules/shared/nas?share=SAVINA&path=01.%20H%E1%BB%A2P%20%C4%90%E1%BB%92NG%202025`);
    const card = await screen.findByRole('link', { name: /01. HỢP ĐỒNG 2025/ });
    expect(card.querySelector('small')?.textContent).toBe('SAVINA');
  });

  it('người xem không có quyền: chỉ báo không có quyền, không lộ tên, vị trí', async () => {
    reply({ status: 'no_access', message: 'Bạn không có quyền xem mục này.' });
    show(LINK);
    const card = await screen.findByRole('link', { name: /không có quyền xem/ });
    expect(card.textContent).toBe('Liên kết Kho NAS (không có quyền xem)');
    expect(card.textContent).not.toMatch(/HĐ 01|HỢP ĐỒNG|SAVINA/);
    expect(card.getAttribute('title')).toBe('Liên kết Kho NAS');
  });

  it('không còn ở vị trí cũ: báo, vẫn bấm được', async () => {
    reply({ status: 'missing', message: 'Tệp hoặc thư mục này không còn ở vị trí cũ.', nearestFolder: '' });
    show(LINK);
    const card = await screen.findByRole('link', { name: /Không còn ở vị trí cũ/ });
    expect(card.getAttribute('href')).toBe(LINK);
  });

  it('máy chủ không trả lời: rơi về liên kết thường (không nói "không có quyền")', async () => {
    mockAuthFetch.mockRejectedValue(new Error('mạng'));
    show(LINK);
    const anchor = await screen.findByRole('link', { name: LINK });
    expect(anchor.getAttribute('href')).toBe(LINK);
    expect(screen.queryByText(/không có quyền/)).toBeNull();
  });

  it('liên kết khác gốc ERP hoặc không phải Kho NAS thì là liên kết thường, không gọi máy chủ', async () => {
    show(`${OTHER} và https://example.com/a`);
    expect(await screen.findByRole('link', { name: OTHER })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com/a' })).toBeTruthy();
    await waitFor(() => expect(mockAuthFetch).not.toHaveBeenCalled());
  });
});

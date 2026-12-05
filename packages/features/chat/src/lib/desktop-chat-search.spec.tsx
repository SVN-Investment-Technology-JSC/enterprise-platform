/** @jest-environment jsdom */
import { focusChatSearch } from './desktop-chat';

jest.mock('./assistant-pane', () => ({ useAssistantAvailable: () => false }));

describe('ô tìm thống nhất của trang chat trợ lý (Ctrl+K / Ctrl+F)', () => {
  it('đưa con trỏ vào ô tìm của danh sách đang hiện, bỏ qua danh sách bị ẩn', () => {
    document.body.innerHTML = `
      <section hidden><label data-chat-search><input id="an" value="x"></label></section>
      <label data-chat-search><input id="hien" value="nguyen"></label>`;
    const input = focusChatSearch(document);
    expect(input?.id).toBe('hien');
    expect(document.activeElement?.id).toBe('hien');
    expect(input?.selectionStart).toBe(0);
    expect(input?.selectionEnd).toBe(6);
  });

  it('không có ô tìm (tab Trợ lý AI): trả null, không chặn phím', () => {
    document.body.innerHTML = '<div></div>';
    expect(focusChatSearch(document)).toBeNull();
  });
});

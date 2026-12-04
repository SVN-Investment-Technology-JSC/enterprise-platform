import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import { WorkItemDialog } from './work-item-dialog';

jest.mock('../workspace-api', () => ({}));

const ITEM = { id: 'w1', code: 'CV002', title: 'Việc thử' } as WorkItem;

describe('WorkItemDialog: tuỳ chọn inline (khung chi tiết công việc của trợ lý)', () => {
  afterEach(cleanup);

  const dialog = (props: { inline?: boolean; onClose?: () => void; onDismiss?: () => void }) => (
    <div data-testid="host">
      <WorkItemDialog item={ITEM} heading="Chi tiết công việc · CV002" escapeBlocked={false} onClose={props.onClose ?? jest.fn()} aside={<p>Lịch sử hoạt động</p>} inline={props.inline} onDismiss={props.onDismiss}>
        <p>Nội dung chính</p>
      </WorkItemDialog>
    </div>
  );

  it('mặc định vẫn là hộp nổi như cũ: cổng ra body, role dialog modal, có nút Đóng, Esc và bấm nền đều đóng', async () => {
    const onClose = jest.fn();
    render(dialog({ onClose }));
    const box = await screen.findByRole('dialog', { name: 'CV002 · Việc thử' });
    expect(box.getAttribute('aria-modal')).toBe('true');
    expect(screen.getByTestId('host').contains(box)).toBe(false);
    expect(screen.getByRole('button', { name: 'Đóng' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(box.parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
    fireEvent.mouseDown(box);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('inline: nằm ngay tại chỗ (không cổng, không lớp phủ), có tiêu đề, nội dung và lịch sử; không nút Đóng; Esc và bấm nền không đóng', async () => {
    const onClose = jest.fn();
    render(dialog({ inline: true, onClose }));
    const box = await screen.findByRole('region', { name: 'CV002 · Việc thử' });
    expect(screen.getByTestId('host').contains(box)).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box.hasAttribute('aria-modal')).toBe(false);
    expect(screen.getByText('Chi tiết công việc · CV002')).toBeTruthy();
    expect(screen.getByText('Nội dung chính')).toBeTruthy();
    expect(screen.getByText('Lịch sử hoạt động')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Đóng' })).toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.mouseDown(box);
    fireEvent.mouseDown(box.parentElement as HTMLElement);
    await waitFor(() => undefined);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('inline có onDismiss (trợ lý): nút X "Đóng khung chi tiết" ở dải đầu gọi onDismiss, không gọi onClose; vắng onDismiss thì không có X', async () => {
    const onClose = jest.fn();
    const onDismiss = jest.fn();
    const first = render(dialog({ inline: true, onClose, onDismiss }));
    await screen.findByRole('region', { name: 'CV002 · Việc thử' });
    const x = screen.getByRole('button', { name: 'Đóng khung chi tiết' });
    expect(x.closest('header')).toBeTruthy();
    fireEvent.click(x);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    first.unmount();
    render(dialog({ inline: true }));
    await screen.findByRole('region', { name: 'CV002 · Việc thử' });
    expect(screen.queryByRole('button', { name: 'Đóng khung chi tiết' })).toBeNull();
  });

  it('inline: nút "Lịch sử" ở dải đầu mở/đóng ngăn lịch sử hoạt động (dùng khi khung hẹp); hộp nổi không có nút này', async () => {
    render(dialog({ inline: true }));
    const box = await screen.findByRole('region', { name: 'CV002 · Việc thử' });
    const toggle = screen.getByRole('button', { name: /Lịch sử/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-controls')).toBe('work-item-dialog-aside');
    expect(box.querySelector('#work-item-dialog-aside')?.textContent).toBe('Lịch sử hoạt động');
    const before = box.className;
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.textContent).toContain('Ẩn lịch sử');
    expect(box.className).not.toBe(before);
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(box.className).toBe(before);
    cleanup();
    render(dialog({}));
    await screen.findByRole('dialog', { name: 'CV002 · Việc thử' });
    expect(screen.queryByRole('button', { name: /Lịch sử/ })).toBeNull();
  });

  it('dạng trang không cuộn cả thân: hai cột tự cuộn, hẹp thì lịch sử thành ngăn trượt (theo bề rộng khung, @container)', () => {
    const scss = readFileSync(join(__dirname, '..', 'workspace.module.scss'), 'utf8');
    const tail = scss.slice(scss.lastIndexOf('.itemOverlayInline {'));
    expect(tail).toMatch(/\.itemDialogInline \{[^}]*container:\s*work-item-page \/ inline-size/);
    expect(tail).toMatch(/\.itemDialogInline \.itemDialogBody \{[^}]*overflow:\s*hidden/);
    expect(tail).toMatch(/@container work-item-page \(width < 900px\)[\s\S]*\.itemDialogAsideOpen \.itemDialogAside/);
  });

  it('kiểu dạng trang nằm sau các luật .itemOverlay/.itemDialog để thắng cả trong khối @media, và chiếm trọn khung (không phủ nền tối)', () => {
    const scss = readFileSync(join(__dirname, '..', 'workspace.module.scss'), 'utf8');
    const inlineAt = scss.lastIndexOf('.itemOverlayInline {');
    expect(inlineAt).toBeGreaterThan(scss.lastIndexOf('.itemOverlay {'));
    expect(inlineAt).toBeGreaterThan(scss.lastIndexOf('.itemDialog {'));
    const tail = scss.slice(inlineAt);
    expect(tail).toMatch(/\.itemOverlayInline \{[^}]*height:\s*100dvh/);
    expect(tail).toMatch(/\.itemOverlayInline \{[^}]*padding:\s*0/);
    expect(tail).not.toMatch(/\.itemOverlayInline \{[^}]*position:\s*fixed/);
    expect(tail).toMatch(/\.itemDialogInline \{[^}]*border-radius:\s*0/);
    expect(tail).toMatch(/\.itemDialogInline \{[^}]*box-shadow:\s*none/);
  });
});

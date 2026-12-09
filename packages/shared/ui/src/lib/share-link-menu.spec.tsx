import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShareLinkMenu } from './share-link-menu';

const links = [
  { label: 'Link đơn', path: '/modules/hrm/approvals?request=1' },
  { label: 'Link hồ sơ quy trình', path: '/modules/procedure#workspace/PR-1' },
];

describe('ShareLinkMenu', () => {
  const writeText = jest.fn().mockResolvedValue(undefined);
  beforeEach(() => {
    writeText.mockClear();
    Object.assign(navigator, { clipboard: { writeText } });
  });

  it('một link: nút sao chép trực tiếp', async () => {
    render(<ShareLinkMenu links={[links[0] as (typeof links)[number]]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Sao chép link chia sẻ' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/modules/hrm/approvals?request=1`));
  });

  it('nhiều link: mở menu, chọn link thì sao chép đúng link và đóng menu', async () => {
    render(<ShareLinkMenu links={links} />);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ link' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Link hồ sơ quy trình' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/modules/procedure#workspace/PR-1`));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('bấm ra ngoài hoặc nhấn Esc thì đóng menu', () => {
    render(<ShareLinkMenu links={links} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ link' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Chia sẻ link' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('không có link thì không hiện gì', () => {
    const { container } = render(<ShareLinkMenu links={[]} />);
    expect(container.firstChild).toBeNull();
  });
});

/** @jest-environment jsdom */
import { BrandSlotProvider } from '@enterprise-platform/shared-ui';
import { ICON_SLOTS, getIconSlotMeta } from '@enterprise-platform/shared-brand-icon';
import { render } from '@testing-library/react';
import { Copy } from 'lucide-react';
import { CARD_ICON_SLOTS, ConnectIcon } from './connect-icon';

const manifest = (slot: string) => ({
  hash: 'h1',
  slots: { [slot]: { slot, iconId: 'icon-1', version: 1, colorMode: 'mono', model: { viewBox: '0 0 24 24', rootAttrs: { fill: 'none' }, defs: [], children: [{ tag: 'circle', attrs: { cx: '12', cy: '12', r: '9' } }] } } },
});

describe('Icon phần Khách hàng theo vị trí (nhóm ERP Connect)', () => {
  it('chưa gán icon riêng: vẽ icon Lucide mặc định; đã gán: vẽ icon của vị trí', () => {
    const plain = render(<ConnectIcon slot="connect.action.copy-link" icon={Copy} />);
    expect(plain.container.querySelector('svg.lucide-copy')).not.toBeNull();
    plain.unmount();
    const custom = render(
      <BrandSlotProvider initialManifest={manifest('connect.action.copy-link') as never}>
        <ConnectIcon slot="connect.action.copy-link" icon={Copy} />
      </BrandSlotProvider>,
    );
    expect(custom.container.querySelector('svg[data-brand-slot="connect.action.copy-link"] circle')).not.toBeNull();
    expect(custom.container.querySelector('svg.lucide-copy')).toBeNull();
  });

  it('mọi vị trí dùng trong code và trong danh sách chung đều được khai (nhóm connect), thẻ ERP đều có vị trí', () => {
    const used = ['connect.action.invite', 'connect.action.done', 'connect.action.handover', 'connect.action.transfer', 'connect.action.create-group', 'connect.action.relink', 'connect.action.qr-download', 'connect.action.copy-link', 'connect.member.menu', 'connect.portal.tab.chat', 'connect.portal.tab.orders', 'connect.portal.tab.contacts', 'connect.portal.tab.settings', 'connect.portal.space.work', 'connect.portal.space.personal', 'connect.portal.call', 'connect.portal.video', ...Object.values(CARD_ICON_SLOTS)];
    for (const slot of used) expect(getIconSlotMeta(slot)).toMatchObject({ group: 'connect', colorMode: 'mono' });
    expect(ICON_SLOTS.filter((slot) => slot.group === 'connect').length).toBeGreaterThanOrEqual(33);
  });
});

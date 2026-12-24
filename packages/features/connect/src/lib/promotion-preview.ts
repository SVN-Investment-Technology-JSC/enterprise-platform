import { formatDate, type ConnectErpCard } from '@enterprise-platform/contracts-connect';
import type { CrmPortalPromotion } from '@enterprise-platform/contracts-integration';

/** Thẻ 🎁 xem trước khi soạn (cùng cách dựng với máy chủ `buildPromotionCard`, để nhân viên thấy đúng thẻ khách sẽ nhận). */
export function buildPromotionPreview(input: { title: string; content: string; imageUrl: string | null; validFrom: string | null; validTo: string | null; crmPromotion: CrmPortalPromotion | null }): ConnectErpCard {
  const validity = input.validFrom || input.validTo ? `Áp dụng: ${input.validFrom ? formatDate(input.validFrom) : '…'} → ${input.validTo ? formatDate(input.validTo) : '…'}` : null;
  return {
    source: 'crm.promotion',
    recordId: 'preview',
    code: input.crmPromotion?.code ?? 'Khuyến mãi',
    title: input.title,
    icon: 'gift',
    lines: [input.content.replace(/\s+/g, ' ').slice(0, 280), ...(validity ? [validity] : []), ...(input.crmPromotion ? [`Chương trình: ${input.crmPromotion.name}`] : [])],
    status: null,
    actions: [],
    links: { customerPath: null, staffPath: null },
    imageUrl: input.imageUrl && /^https:\/\//i.test(input.imageUrl) ? input.imageUrl : null,
    resolved: null,
    accent: 'pink',
    updatedAt: new Date().toISOString(),
  };
}

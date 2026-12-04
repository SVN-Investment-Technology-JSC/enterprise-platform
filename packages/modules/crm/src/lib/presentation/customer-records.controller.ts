import {
  CONTRACT_STATUS_LABELS,
  CRM_PAGE_LIMIT_MAX,
  QUOTE_STATUS_LABELS,
  type CrmPage,
  type CustomerRecord,
} from '@enterprise-platform/contracts-crm';
import { Controller, Get, Inject, Req } from '@nestjs/common';
import { ContractService } from '../application/contract.service.js';
import { DocumentService } from '../application/document.service.js';
import { QuoteService } from '../application/quote.service.js';
import { crmActor, runCrm, type CrmRequest } from './crm-http.js';

/**
 * Hồ sơ của mọi khách trong phạm vi: báo giá, hợp đồng và tệp tài liệu trong một danh sách, vì hợp đồng và báo giá cũ chỉ
 * có dạng tệp. Phạm vi và quyền xem do từng service giữ.
 */
@Controller('v1/customer-records')
export class CustomerRecordsController {
  constructor(
    @Inject(QuoteService) private readonly quotes: QuoteService,
    @Inject(ContractService) private readonly contracts: ContractService,
    @Inject(DocumentService) private readonly documents: DocumentService,
  ) {}

  @Get()
  list(@Req() request: CrmRequest): Promise<CrmPage<CustomerRecord>> {
    return runCrm(async () => {
      const actor = crmActor(request);
      const page = { page: 1, limit: CRM_PAGE_LIMIT_MAX };
      const [quotes, contracts, documents] = await Promise.all([
        this.quotes.list(actor, page),
        this.contracts.list(actor, page),
        this.documents.listAll(actor, page),
      ]);
      return {
        items: [
          ...contracts.items.map(
            (row): CustomerRecord => ({
              kind: 'contract',
              customerName: row.customerName,
              name: `${row.code} · ${row.title}`,
              status: CONTRACT_STATUS_LABELS[row.status],
              contractValue: row.value,
              validFrom: row.validFrom,
              validTo: row.validTo,
            }),
          ),
          ...quotes.items.map(
            (row): CustomerRecord => ({
              kind: 'quote',
              customerName: row.customerName,
              name: `${row.code} · ${row.quoteName ?? ''}`,
              status: QUOTE_STATUS_LABELS[row.status],
              quoteAmount: row.totalAmount,
              date: row.updatedAt,
            }),
          ),
          ...documents.items,
        ],
        nextCursor: null,
        total: (quotes.total ?? 0) + (contracts.total ?? 0) + (documents.total ?? 0),
      };
    });
  }
}

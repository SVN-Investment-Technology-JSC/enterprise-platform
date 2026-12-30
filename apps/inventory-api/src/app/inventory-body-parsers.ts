import type { NestExpressApplication } from '@nestjs/platform-express';

/**
 * Giữ hàng, yêu cầu xuất và chứng từ kho tới 1000 dòng vượt mức JSON mặc định 100 KB. Gọi trước khi app khởi tạo
 * (`listen`/`init`) thì Nest dùng parser này thay cho parser mặc định.
 */
export function useInventoryBodyParsers(app: NestExpressApplication): void {
  app.useBodyParser('json', { limit: '1mb' });
}

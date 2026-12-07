import { ExpressAdapter } from '@nestjs/platform-express';
import express from 'express';

/**
 * Adapter HTTP cho mọi API Nest: định tuyến phân biệt chữ hoa chữ thường.
 *
 * Express mặc định khớp đường không phân biệt hoa thường, nên `POST /v1/DOCUMENTS/...` vẫn tới handler của
 * `/v1/documents/...`. Trong khi đó guard của các phân hệ chọn quyền cần có bằng phép so đường phân biệt hoa thường
 * (`request.path.includes('/documents')`, `/stocktakes`, `/occurrences`, `/v1/internal/`...), nên đường viết hoa lọt
 * qua với quyền yếu hơn. Bật cờ này để đường khác chữ hoa thường với khai báo trả 404; tham số đường dẫn (phiếu tải
 * tệp, id) vẫn khớp và giữ nguyên chữ.
 *
 * Express chỉ đọc cờ khi tạo router, và `ExpressAdapter` tạo router ngay trong constructor (nó gọi `instance.use`).
 * Vì vậy cờ phải đặt trên instance trước khi dựng adapter; `app.set(...)` sau `NestFactory.create` là quá muộn.
 *
 * Dùng: `NestFactory.create(AppModule, createCaseSensitiveExpressAdapter(), { ...tuỳ chọn như cũ })`.
 */
export function createCaseSensitiveExpressAdapter(): ExpressAdapter {
  const server = express();
  server.set('case sensitive routing', true);
  return new ExpressAdapter(server);
}

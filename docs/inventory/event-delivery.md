# Giao sự kiện Kho - Bán hàng: thứ tự deploy và phát lại

## Nguyên tắc ack

- Consumer `crm.integrations.v1` (worker) nhận `inventory.stock.issued/returned`, `inventory.reservation.expired/released`,
  `inventory.stock-document.cancelled`, `procedure.*`, `finance.*`.
- Sự kiện KHÔNG liên quan phân hệ (sai `sourceType`, phiếu thu nguồn khác) thì ack và bỏ qua như cũ.
- Sự kiện thuộc loại Bán hàng đã biết nhưng chưa xử lý được (bảng/migration chưa có, `ready()` sai) thì KHÔNG ack:
  handler ném `ModuleNotReadyError` (hoặc worker thấy `ready()` sai và `relevant()` đúng), worker đổi thành
  `TransientConsumerError`. `IdempotentInbox` rollback nên inbox không ghi "đã xử lý". Thử lại tối đa 5 lần (2s, 4s, ... cộng dồn
  khoảng 30 giây), hết thì vào hàng chết `enterprise.events.dead` kèm lý do; cần phát lại (xem dưới).
- Module chưa bật cho tenant thì ack (không có ai nhận) - đây là chủ đích.
- Chiều CRM sang Kho không đi qua hàng đợi: Bán hàng gọi HTTP nội bộ của Kho qua `crm_schema.integration_requests`
  (tự thử lại), và Kho chỉ phát sự kiện ra. Không có consumer `inventory.integrations` cho `crm.*`.

## Thứ tự deploy

1. Chạy migration tenant (Kho, Bán hàng) TRƯỚC khi bật tính năng mới.
2. Deploy worker TRƯỚC hoặc CÙNG LÚC API. API mới phát sự kiện mới; worker cũ không biết loại đó sẽ ack mất.
3. Binding hàng đợi nằm ở worker (`CRM_INTEGRATION_BINDINGS`): thêm binding trước, handler sau (cùng release thì worker
   dựng binding lúc khởi động trước khi nhận tin).
4. Không rollback worker về bản cũ khi API mới đã chạy; nếu buộc phải, phát lại sự kiện sau đó (mục dưới).

## Phát lại sự kiện từ outbox cho một consumer

Outbox: `integration_schema.outbox_events` (mỗi tenant). Inbox: `integration_schema.inbox_messages (consumer, event_id)`.
Phát lại không gây trùng vì mỗi consumer khử trùng theo `(consumer, event_id)`.

1. Xác định sự kiện (ví dụ khoảng thời gian, loại, mã chứng từ):

```sql
SELECT id, event_type, occurred_at, published_at, attempts, last_error
  FROM integration_schema.outbox_events
 WHERE event_type = 'inventory.stock.issued' AND occurred_at >= now() - interval '3 days'
 ORDER BY occurred_at;
```

2. Kiểm tra consumer đã ghi nhận chưa (không có dòng = chưa xử lý):

```sql
SELECT event_id FROM integration_schema.inbox_messages
 WHERE consumer = 'crm.integrations.v1' AND event_id = ANY ($1::uuid[]);
```

3. Nếu inbox đã ghi nhầm "xong" (do bản cũ ack mất) mà dữ liệu không đổi: xoá dòng inbox của đúng consumer và sự kiện đó.

```sql
DELETE FROM integration_schema.inbox_messages WHERE consumer = 'crm.integrations.v1' AND event_id = $1;
```

4. Đặt lại outbox để relay phát lại (consumer khác đã xử lý sẽ bỏ qua nhờ inbox):

```sql
UPDATE integration_schema.outbox_events SET published_at = NULL, attempts = 0, last_error = NULL WHERE id = ANY ($1::uuid[]);
```

5. Sự kiện đã nằm trong hàng chết `enterprise.events.dead`: dùng shovel/`rabbitmqadmin` đưa lại về hàng đợi `crm.integrations.v1`
   (routing key = loại sự kiện) sau khi đã sửa nguyên nhân (chạy migration).

Chỉ chạy các lệnh này trong phiên có người phụ trách, trên tenant cần phát lại; luôn kiểm tra bằng `SELECT` trước.
Đối với đợt giao đã ISSUED, job đối soát của Bán hàng (`reconcileIssueRequests`) cũng tự áp lại chứng từ lỡ.

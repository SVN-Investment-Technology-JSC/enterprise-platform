const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Chuỗi có đúng dạng uuid. Cột kiểu `uuid` của Postgres nhận chuỗi lạ sẽ báo lỗi 22P02 và API trả 500 thay vì 400/404. */
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

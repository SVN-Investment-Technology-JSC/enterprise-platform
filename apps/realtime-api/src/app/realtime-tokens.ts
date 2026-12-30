export const REALTIME_PLATFORM_POOL = Symbol('REALTIME_PLATFORM_POOL');
/**
 * Pool RIÊNG cho khoá vòng đời công ty (`withActiveTenant`) của realtime-delivery. Khoá giữ một kết nối suốt lúc giao sự kiện, mà việc giao lại
 * tra DB qua REALTIME_PLATFORM_POOL (ai thấy hội thoại khách, ẩn trạng thái hoạt động...): dùng chung một pool thì ≥ max sự kiện cùng lúc
 * (consumer prefetch 64) giữ hết kết nối và chờ nhau mãi → realtime-api treo (sự cố bản local 30/12).
 */
export const REALTIME_LIFECYCLE_POOL = Symbol('REALTIME_LIFECYCLE_POOL');
export const REALTIME_TENANT_POOLS = Symbol('REALTIME_TENANT_POOLS');
export const REALTIME_REDIS_CLIENT = Symbol('REALTIME_REDIS_CLIENT');
export const REALTIME_AUTH_CLIENT = Symbol('REALTIME_AUTH_CLIENT');
export const REALTIME_STORE_REGISTRY = Symbol('REALTIME_STORE_REGISTRY');
export const REALTIME_REQUEST_CONTEXTS = Symbol('REALTIME_REQUEST_CONTEXTS');

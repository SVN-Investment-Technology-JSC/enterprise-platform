// Việc nền của SVN Connect cho worker (không nạp NestJS/web-push): đồng bộ thẻ phiếu sự cố trong chat theo sự kiện của Bảo trì (W5).
export { applyMaintenanceIncidentChange, CONNECT_WORK_MAINTENANCE_EVENT, incidentHubStatus, parseIncidentChange, type ParsedIncidentChange, type WorkSyncPool, type WorkSyncResult } from './lib/connect-work-sync.js';

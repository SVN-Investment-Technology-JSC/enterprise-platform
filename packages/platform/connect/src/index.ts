export * from './lib/platform-connect.module.js';
export * from './lib/customer-tokens.js';
export * from './lib/connect-work-cards.js';
// Phần W3 (theo mẫu): dịch vụ mời/nhóm (vd. `archiveGroupsForOrder` khi đơn CRM đóng) và sự kiện nhóm, để module khác tiêm qua DI.
export { ConnectInviteGroups } from './lib/connect-invite-groups.service.js';
export { ConnectGroupEvents } from './lib/connect-group-events.js';

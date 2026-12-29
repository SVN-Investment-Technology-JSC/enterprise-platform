/** Phần dùng chung với realtime-api (không kéo NestJS): nhân viên thấy được một hội thoại khách, để gửi tín hiệu kèm mã hội thoại tới đúng người. */
export { audienceActor, audienceFacts, audienceOf, CONNECT_AUDIENCE_MAX, connectAudienceHolders, ConnectStaffAudience, type AudienceFacts, type ConnectAudienceDb } from './lib/connect-staff-audience.js';

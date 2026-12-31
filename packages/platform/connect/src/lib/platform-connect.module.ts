import { randomBytes } from 'node:crypto';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import { hashPassword, PlatformIdentityModule, PlatformIdentityService, TenantCoreAccess, TenantLimitGate, TurnstileService, verifyPassword } from '@enterprise-platform/platform-identity';
import { isPersonalSpaceCode } from '@enterprise-platform/contracts-connect';
import { Inject, Logger, Module, type MiddlewareConsumer, type NestModule, type OnModuleDestroy } from '@nestjs/common';
import { ConnectAccountController } from './connect-account.controller.js';
import { ConnectAccountService, type AccountAvatarStorage } from './connect-account.service.js';
import { ConnectAccountStore } from './connect-account-store.js';
import { ConnectAdminController } from './connect-admin.controller.js';
import { ConnectAuthService } from './connect-auth.service.js';
import { ActionLimiter } from './connect-action-limiter.js';
import { ConnectChat } from './connect-chat.service.js';
import { ConnectMaintenance } from './connect-maintenance.js';
import { ConnectModerationController } from './connect-moderation.controller.js';
import { ConnectModeration } from './connect-moderation.service.js';
import { ConnectCustomerController } from './connect-customer.controller.js';
import { ConnectCustomerSettingsController } from './connect-customer-settings.controller.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';
import { ConnectCustomerService, fileRulesFrom } from './connect-customer.service.js';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import type { Pool } from 'pg';
import { NoopFileScanner, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ConnectInternalController } from './connect-internal.controller.js';
import { ConnectGroupEvents } from './connect-group-events.js';
import { ConnectInviteGroupsCustomerController, ConnectInviteGroupsStaffController } from './connect-invite-groups.controller.js';
import { ConnectInviteGroups } from './connect-invite-groups.service.js';
import { ConnectCallController } from './connect-call.controller.js';
import { ConnectCallService } from './connect-call.service.js';
import { ConnectCallHistory } from './connect-call-history.js';
import { ConnectGoiHopCustomerController, ConnectGoiHopInternalController, ConnectGoiHopStaffController } from './connect-goi-hop.controller.js';
import { ConnectGoiHopService } from './connect-goi-hop.service.js';
import { ConnectMeetings } from './connect-meetings.js';
import { ConnectMessaging } from './connect-messaging.js';
import { ConnectCustomerMessageController, ConnectStaffMessageController } from './connect-message-actions.controller.js';
import { ConnectMessageActions } from './connect-message-actions.service.js';
import { ConnectOtpService, type CaptchaGate, type ChannelAvailability } from './connect-otp.service.js';
import { ConnectPersonalAdminController, ConnectPersonalController } from './connect-personal.controller.js';
import { ConnectPersonal } from './connect-personal.service.js';
import { PersonalAwareLimits, PersonalDeniedLimits, PersonalSpaceRegistry, setPersonalSpaceRegistry } from './connect-personal-space.js';
import { PlatformInviteShortCodes, setInviteShortCodeIssuer } from './connect-invite-codes.js';
import { ConnectPlatformStore } from './connect-platform-store.js';
import { rateStoreFromEnv, type RateStore } from './connect-rate-limiter.js';
import { ConnectSecrets, hashingSecrets } from './connect-secrets.js';
import { ConnectStaffController } from './connect-staff.controller.js';
import { ConnectStaffService } from './connect-staff.service.js';
import { CustomerTokens, IdentityTokens } from './customer-tokens.js';
import { fakeOtpEnabled, FakeOtpProvider, ZaloZnsOtpProvider } from './otp-providers.js';
import { ZaloOaClient } from './zalo-oa-client.js';
import { ZaloOaService } from './zalo-oa.service.js';
import { HttpConnectCrm, type ConnectCrmPort } from './connect-crm-client.js';
import { ConnectCrmCustomerController, ConnectCrmStaffController } from './connect-crm.controller.js';
import { ConnectCrmService } from './connect-crm.service.js';
import { CONNECT_ERP_CARD_ACTIONS, ErpCardActionRegistry, registerPaymentTermActions } from './connect-erp-cards.js';
import { CONNECT_ORDER_GROUP_ARCHIVER, type ConnectOrderGroupArchiver } from './connect-order-groups.js';
import { ConnectPromotions } from './connect-promotions.js';
import { ConnectWorkController } from './connect-work.controller.js';
import { CONNECT_PAYMENT_TERM_CARDS, type ConnectPaymentTermCardPort } from './connect-work-cards.js';
import { ConnectModuleClient } from './connect-work-modules.js';
import { ConnectWork, type WorkFileStorage } from './connect-work.service.js';
import { paymentTermCardPort, registerWorkCardActions } from './connect-work-crm-bridge.js';
import { ConnectErpLinks } from './connect-erp-links.js';
import { configurePartnerRouter, ConnectPartnerController, ConnectPartnerInternalController } from './connect-partner.controller.js';
import { ConnectPartnerGroupInvites } from './connect-partner-invite.service.js';
import { ConnectPartnerBridge } from './connect-partner.service.js';
import { ConnectErpLinksAdmin, ConnectErpLinksAdminController } from './connect-erp-links-admin.js';
import { ConnectPresence, ConnectPresenceCustomerController, ConnectPresenceInternalController, ConnectPresenceStaffController, presenceSourceFromEnv } from './connect-presence.js';
import { ConnectIdentityMergeController } from './connect-identity-merge.controller.js';
import { ConnectIdentityMerge, PgIdentityMergeRepo } from './connect-identity-merge.js';

const logger = new Logger('SvnConnect');

function platformPool(max: number) {
  return createPostgresPool(process.env['PLATFORM_DATABASE_URL'] ?? 'postgresql://platform:platform@localhost:55432/platform', { max, application_name: 'enterprise-platform:connect-api' });
}

/** Địa chỉ cổng khách (vd. https://connect.svndts.com), cấu hình bằng biến môi trường; không có thì giao diện nhân viên không dựng được link mời. */
export function portalOriginFromEnv(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env['CONNECT_PORTAL_ORIGIN']?.trim().replace(/\/+$/, '');
  return value && /^https?:\/\/[^\s/]+$/.test(value) ? value : null;
}

/**
 * ERP Connect: kênh chat với khách hàng, đối tác (docs/svn-connect.md). Dữ liệu ở `connect_schema` trong DB tenant (migration core 0061-0064), cấu hình Zalo OA
 * chung ở DB nền tảng (`connect_platform_schema`, migration platform 0031). Khách là loại principal riêng, tách hẳn khỏi người dùng ERP.
 */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [
    ConnectCustomerController, ConnectCustomerSettingsController, ConnectAccountController, ConnectStaffController, ConnectAdminController, ConnectInternalController, ConnectCallController,
    ConnectCustomerMessageController, ConnectStaffMessageController, ConnectCrmCustomerController, ConnectCrmStaffController, ConnectWorkController,
    // Gọi nhóm, lịch sử gọi, họp online với khách (theo mẫu, W6).
    ConnectGoiHopStaffController, ConnectGoiHopCustomerController, ConnectGoiHopInternalController,
    // Mời đồng nghiệp, nhóm do khách tạo, sự kiện (W3) và vùng Cá nhân (W7).
    ConnectInviteGroupsCustomerController, ConnectInviteGroupsStaffController, ConnectPersonalController, ConnectPersonalAdminController,
    // Kiểm duyệt + nhật ký truy cập của khách (NĐ 147/2024).
    ConnectModerationController,
    // Nhân viên ERP là khách của doanh nghiệp khác bằng chính tài khoản ERP (docs/connect-tai-khoan-erp.md).
    ConnectPartnerController, ConnectPartnerInternalController,
    // Trạng thái trực tuyến trong chat với khách (theo cài đặt riêng tư của khách).
    ConnectPresenceStaffController, ConnectPresenceCustomerController, ConnectPresenceInternalController,
    // Quản trị công ty xem/thu hồi liên kết tài khoản ERP làm khách của doanh nghiệp khác.
    ConnectErpLinksAdminController,
    // Gộp tài khoản khách bằng SĐT vào tài khoản ERP.
    ConnectIdentityMergeController,
  ],
  providers: [
    // Một pool DB nền tảng dùng chung cho cấu hình/OTP/danh tính, tài khoản khách và mã mời gõ tay.
    { provide: 'CONNECT_PLATFORM_POOL', useFactory: (): Pool => platformPool(4) },
    { provide: ConnectPlatformStore, inject: ['CONNECT_PLATFORM_POOL'], useFactory: (pool: Pool) => new ConnectPlatformStore(pool) },
    { provide: ConnectAccountStore, inject: ['CONNECT_PLATFORM_POOL'], useFactory: (pool: Pool) => new ConnectAccountStore(pool) },
    {
      provide: 'CONNECT_DATABASES',
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess): ConnectDatabases => access,
    },
    {
      // Vùng Cá nhân (phần W7): tenant hệ thống ẩn chứa dữ liệu cá nhân của khách; đăng ký sớm để mọi dịch vụ biết tenant nào là vùng cá nhân.
      provide: PersonalSpaceRegistry,
      inject: ['CONNECT_PLATFORM_POOL'],
      useFactory: (pool: Pool) => {
        const registry = new PersonalSpaceRegistry(pool);
        setPersonalSpaceRegistry(registry);
        return registry;
      },
    },
    {
      // Phía KHÁCH: vùng cá nhân không có gói/hạn mức doanh nghiệp, "bật Connect" = công tắc của vùng cá nhân.
      provide: 'CONNECT_LIMITS',
      inject: [TenantLimitGate, PersonalSpaceRegistry],
      useFactory: (gate: TenantLimitGate, registry: PersonalSpaceRegistry): ConnectLimits => new PersonalAwareLimits(gate, () => registry),
    },
    {
      // Phía NHÂN VIÊN: vùng cá nhân luôn "chưa bật Khách hàng" (không nhân viên nào đọc được dữ liệu cá nhân).
      provide: 'CONNECT_STAFF_LIMITS',
      inject: [TenantLimitGate, PersonalSpaceRegistry],
      useFactory: (gate: TenantLimitGate, registry: PersonalSpaceRegistry): ConnectLimits => new PersonalDeniedLimits(gate, () => registry),
    },
    { provide: 'CONNECT_RATES', useFactory: (): RateStore => rateStoreFromEnv(process.env, (message) => logger.warn(message)) },
    {
      provide: 'CONNECT_HASH_SECRETS',
      useFactory: (): ConnectSecrets => {
        const secrets = hashingSecrets();
        if (secrets) return secrets;
        logger.error('Chưa đặt CONNECT_SECRET_KEY hay INTERNAL_SERVICE_TOKEN: dùng khoá băm ngẫu nhiên theo tiến trình (chỉ chấp nhận khi thử).');
        return ConnectSecrets.fromSecret(randomBytes(32).toString('hex'));
      },
    },
    {
      provide: CustomerTokens,
      useFactory: (): CustomerTokens => {
        const tokens = CustomerTokens.fromEnv();
        if (tokens) return tokens;
        logger.error('Chưa đặt CONNECT_SESSION_SECRET hay INTERNAL_SERVICE_TOKEN: thẻ khách ký bằng khoá ngẫu nhiên theo tiến trình (mất khi khởi động lại, không dùng được nhiều replica).');
        return new CustomerTokens(randomBytes(32).toString('base64url'));
      },
    },
    {
      provide: IdentityTokens,
      useFactory: (): IdentityTokens => IdentityTokens.fromEnv() ?? new IdentityTokens(randomBytes(32).toString('base64url')),
    },
    { provide: 'CONNECT_STORAGE', useFactory: (): ConnectStorage => new S3ObjectStorage(tenantStorageOptions()) },
    { provide: 'CONNECT_SCANNER', useFactory: (): FileScanner => new NoopFileScanner() },
    {
      provide: ZaloOaService,
      inject: [ConnectPlatformStore],
      useFactory: (store: ConnectPlatformStore) => {
        const service = new ZaloOaService(store, ConnectSecrets.fromEnv(), new ZaloOaClient());
        if (process.env['NODE_ENV'] !== 'test') service.start();
        return service;
      },
    },
    {
      provide: 'CONNECT_CHANNELS',
      inject: [ZaloOaService],
      useFactory: (zalo: ZaloOaService): ChannelAvailability => ({ zaloReady: () => zalo.configured() }),
    },
    {
      provide: 'CONNECT_CAPTCHA',
      useFactory: (): CaptchaGate => {
        const turnstile = new TurnstileService();
        return { get siteKey() { return turnstile.siteKey; }, check: (input) => turnstile.check(input) };
      },
    },
    {
      provide: ConnectOtpService,
      inject: ['CONNECT_DATABASES', ConnectPlatformStore, 'CONNECT_LIMITS', 'CONNECT_RATES', 'CONNECT_HASH_SECRETS', ZaloOaService, 'CONNECT_CHANNELS', 'CONNECT_CAPTCHA'],
      useFactory: (databases: ConnectDatabases, platform: ConnectPlatformStore, limits: ConnectLimits, rates: RateStore, secrets: ConnectSecrets, zalo: ZaloOaService, channels: ChannelAvailability, captcha: CaptchaGate) =>
        new ConnectOtpService(databases, platform, limits, rates, secrets, {
          zalo: new ZaloZnsOtpProvider(zalo),
          ...(fakeOtpEnabled() ? { fake: new FakeOtpProvider() } : {}),
        }, channels, captcha),
    },
    {
      provide: ConnectAuthService,
      inject: ['CONNECT_DATABASES', ConnectPlatformStore, 'CONNECT_LIMITS', ConnectOtpService, CustomerTokens, IdentityTokens, 'CONNECT_CAPTCHA'],
      useFactory: (databases: ConnectDatabases, platform: ConnectPlatformStore, limits: ConnectLimits, otp: ConnectOtpService, tokens: CustomerTokens, identityTokens: IdentityTokens, captcha: CaptchaGate) =>
        new ConnectAuthService(databases, platform, limits, otp, tokens, identityTokens, captcha.siteKey),
    },
    {
      // Mã mời gõ tay (ABC-7K2Q) cho MỌI lời mời tạo qua `store.insertInvitation`: chỉ mục ở DB nền tảng, mã dẫn xuất bằng khoá băm của Connect.
      provide: PlatformInviteShortCodes,
      inject: ['CONNECT_PLATFORM_POOL', 'CONNECT_HASH_SECRETS'],
      useFactory: (pool: Pool, secrets: ConnectSecrets) => {
        const codes = new PlatformInviteShortCodes(pool, secrets);
        setInviteShortCodeIssuer(codes);
        return codes;
      },
    },
    {
      // Tài khoản khách dùng chung (số điện thoại + mật khẩu, không OTP): băm scrypt như mật khẩu nhân viên; ảnh đại diện ở kho tệp của Connect.
      provide: ConnectAccountService,
      inject: ['CONNECT_DATABASES', ConnectPlatformStore, ConnectAccountStore, ConnectOtpService, ConnectAuthService, IdentityTokens, 'CONNECT_CAPTCHA', PlatformInviteShortCodes, 'CONNECT_STORAGE'],
      useFactory: (databases: ConnectDatabases, platform: ConnectPlatformStore, accounts: ConnectAccountStore, otp: ConnectOtpService, auth: ConnectAuthService, identityTokens: IdentityTokens, captcha: CaptchaGate, codes: PlatformInviteShortCodes, storage: ConnectStorage) =>
        new ConnectAccountService(databases, platform, accounts, otp, auth, identityTokens, captcha, { hash: hashPassword, verify: verifyPassword }, codes, storage as unknown as AccountAvatarStorage, portalOriginFromEnv()),
    },
    {
      provide: ConnectMaintenance,
      inject: [ConnectPlatformStore, 'CONNECT_DATABASES', 'CONNECT_STORAGE'],
      useFactory: (platform: ConnectPlatformStore, databases: ConnectDatabases, storage: ConnectStorage) => new ConnectMaintenance(platform, databases, storage, platform.accessLog),
    },
    { provide: ConnectMessaging, inject: ['CONNECT_DATABASES'], useFactory: (databases: ConnectDatabases) => new ConnectMessaging(databases) },
    {
      provide: ConnectChat,
      inject: ['CONNECT_DATABASES', ConnectMessaging, 'CONNECT_STORAGE', ConnectPlatformStore, 'CONNECT_RATES'],
      useFactory: (databases: ConnectDatabases, messaging: ConnectMessaging, storage: ConnectStorage, platform: ConnectPlatformStore, rates: RateStore) => {
        const names = new Map<string, string>();
        return new ConnectChat(databases, messaging, storage, async (tenantId) => {
          const cached = names.get(tenantId);
          if (cached) return cached;
          const name = (await platform.tenantById(tenantId))?.name ?? 'Doanh nghiệp';
          names.set(tenantId, name);
          return name;
        }, new ActionLimiter(rates));
      },
    },
    {
      provide: ConnectCustomerService,
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectChat, 'CONNECT_STORAGE', 'CONNECT_SCANNER', ConnectPlatformStore],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, storage: ConnectStorage, scanner: FileScanner, platform: ConnectPlatformStore) => new ConnectCustomerService(databases, limits, chat, storage, scanner, fileRulesFrom(platform), chat.limiter),
    },
    {
      // Cài đặt của khách ở phía doanh nghiệp: quyền riêng tư (khách vãng lai), xoá toàn bộ, xuất PDF, dung lượng (phần W1).
      provide: ConnectCustomerSettingsService,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectCustomerService, 'CONNECT_RATES'],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, customers: ConnectCustomerService, rates: RateStore) => new ConnectCustomerSettingsService(databases, chat, customers, rates),
    },
    {
      provide: ConnectStaffService,
      inject: ['CONNECT_DATABASES', 'CONNECT_STAFF_LIMITS', ConnectChat, 'CONNECT_STORAGE', 'CONNECT_SCANNER', ZaloOaService],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, storage: ConnectStorage, scanner: FileScanner, zalo: ZaloOaService) =>
        new ConnectStaffService(databases, limits, chat, storage, scanner, portalOriginFromEnv(), zalo),
    },
    {
      provide: ConnectModeration,
      inject: ['CONNECT_DATABASES', ConnectStaffService, ConnectPlatformStore],
      useFactory: (databases: ConnectDatabases, staff: ConnectStaffService, platform: ConnectPlatformStore) => new ConnectModeration(databases, staff, platform),
    },
    // "⚡ Biến thành…" + Hub "Liên kết từ chat" (W5): gọi phân hệ gốc bằng phiên của nhân viên; bộ gửi thẻ hoá đơn của W4 cắm qua CONNECT_PAYMENT_TERM_CARDS.
    { provide: ConnectModuleClient, useFactory: () => new ConnectModuleClient() },
    {
      provide: ConnectWork,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectStaffService, ConnectModuleClient, 'CONNECT_STORAGE', PlatformIdentityService, { token: CONNECT_PAYMENT_TERM_CARDS, optional: true }],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, staff: ConnectStaffService, modules: ConnectModuleClient, storage: ConnectStorage, identity: PlatformIdentityService, paymentTermCards?: ConnectPaymentTermCardPort) =>
        new ConnectWork(databases, chat, staff, modules, storage as WorkFileStorage, async (tenantId) =>
          ((await identity.tenantModules(tenantId)) as Array<{ key?: string; status?: string }>).filter((m) => m.status === 'active' && typeof m.key === 'string').map((m) => m.key as string),
        paymentTermCards ?? null),
    },
    {
      // Thao tác tin nhắn (mẫu màn 12): lưu tin, xoá với tôi, đánh dấu chưa đọc từ một tin, tìm trên mọi hội thoại, mẫu trả lời nhanh, thời hạn thu hồi.
      provide: ConnectMessageActions,
      inject: ['CONNECT_DATABASES', ConnectChat, 'CONNECT_RATES'],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, rates: RateStore) => new ConnectMessageActions(databases, chat, rates),
    },
    {
      // Phần W3 (theo mẫu): khách mời đồng nghiệp, khách tạo nhóm, link nhóm có truy vết, cây người mời, báo cáo spam (docs/svn-connect-mau/w3-moi-nhom.md).
      provide: ConnectInviteGroups,
      inject: ['CONNECT_DATABASES', ConnectChat, 'CONNECT_RATES'],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, rates: RateStore) => new ConnectInviteGroups(databases, chat, rates),
    },
    {
      // Sự kiện trong nhóm (màn 22–23); nhắc giờ do worker quét (`@enterprise-platform/platform-connect/events-sweep`).
      provide: ConnectGroupEvents,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectInviteGroups],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, groups: ConnectInviteGroups) =>
        new ConnectGroupEvents(databases, chat, (tenantId) => groups.settings(tenantId), (action, tenantId, viewer) => groups.limit(action, tenantId, viewer)),
    },
    {
      // Vùng "Cá nhân" (phần W7, docs/svn-connect-mau/w7-ca-nhan.md): bạn bè, nhóm cá nhân, nhật ký, tệp "chỉ lưu điện thoại"; gắn vào đăng ký/đăng nhập (W0) và tải tệp.
      provide: ConnectPersonal,
      inject: ['CONNECT_DATABASES', 'CONNECT_PLATFORM_POOL', ConnectPlatformStore, ConnectAccountStore, PersonalSpaceRegistry, ConnectAuthService, ConnectChat, 'CONNECT_STORAGE', CustomerTokens, 'CONNECT_RATES', ConnectAccountService, ConnectCustomerService],
      useFactory: (
        databases: ConnectDatabases, pool: Pool, platform: ConnectPlatformStore, accountStore: ConnectAccountStore, registry: PersonalSpaceRegistry, auth: ConnectAuthService, chat: ConnectChat,
        storage: ConnectStorage, tokens: CustomerTokens, rates: RateStore, accounts: ConnectAccountService, customers: ConnectCustomerService,
      ) => {
        const personal = new ConnectPersonal(databases, pool, platform, accountStore, registry, auth, chat, storage, tokens, rates);
        accounts.setPersonalHooks({
          isPersonalCode: (code) => isPersonalSpaceCode(typeof code === 'string' ? code : null),
          assertInvitation: (code) => personal.assertInvitation(code),
          acceptForAccount: (row, sessionId, body, context) => personal.acceptForAccount(row, sessionId, body, context),
          revokeForAccountSessions: (identityId, sessionIds) => personal.revokeForAccountSessions(identityId, sessionIds),
          purgeAccount: (identityId) => personal.purgeAccount(identityId),
        });
        customers.setRelayObserver(personal);
        return personal;
      },
    },
    {
      // Gọi thoại/video giữa khách và nhân viên: realtime-api hỏi ai gọi được ai (ERP-local/connect-goi-hop-dong.md).
      provide: ConnectCallService,
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectChat, ConnectStaffService, ConnectPlatformStore, PersonalSpaceRegistry],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, staff: ConnectStaffService, platform: ConnectPlatformStore, personalSpace: PersonalSpaceRegistry) =>
        new ConnectCallService(databases, limits, chat, staff, platform, personalSpace),
    },
    /* ---- Connect ↔ CRM (W4): đơn hàng của khách, thẻ ERP, Hồ sơ ERP, bảng điều khiển, khuyến mãi ---- */
    { provide: 'CONNECT_CRM', useFactory: (): ConnectCrmPort => new HttpConnectCrm() },
    {
      // Sổ đăng ký nút thẻ ERP: CRM đăng ký nút của đợt thanh toán; phần bảo trì (W5) đăng ký thêm cho `maintenance.incident` bằng cùng token.
      provide: CONNECT_ERP_CARD_ACTIONS,
      inject: ['CONNECT_DATABASES', ConnectModuleClient, ConnectChat],
      useFactory: (databases: ConnectDatabases, modules: ConnectModuleClient, chat: ConnectChat): ErpCardActionRegistry => {
        const registry = new ErpCardActionRegistry();
        registerPaymentTermActions(registry);
        // "📎 Báo cáo xử lý" của sự cố (W5): khách bấm Nghiệm thu / Chưa đạt.
        registerWorkCardActions(registry, { databases, modules, limiter: chat.limiter });
        return registry;
      },
    },
    // "🧾 Invoice" của "Biến thành…" (W5) gửi thẻ đợt thanh toán bằng bộ gửi thẻ của W4.
    { provide: CONNECT_PAYMENT_TERM_CARDS, inject: [ConnectCrmService], useFactory: (crm: ConnectCrmService): ConnectPaymentTermCardPort => paymentTermCardPort(crm) },
    // Lưu trữ nhóm của đơn khi đơn đóng (W4 gọi khi đơn Hoàn tất/Huỷ): bản thật của W3 (ConnectInviteGroups).
    {
      provide: CONNECT_ORDER_GROUP_ARCHIVER,
      inject: [ConnectInviteGroups],
      useFactory: (groups: ConnectInviteGroups): ConnectOrderGroupArchiver => ({
        archiveGroupsForOrder: async (tenantId, orderId) => { await groups.archiveGroupsForOrder(tenantId, orderId); },
        restoreGroupsForOrder: async (tenantId, orderId) => { await groups.restoreGroupsForOrder(tenantId, orderId); },
      }),
    },
    {
      provide: ConnectCrmService,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectStaffService, 'CONNECT_CRM', 'CONNECT_RATES', CONNECT_ERP_CARD_ACTIONS, CONNECT_ORDER_GROUP_ARCHIVER, ConnectPlatformStore, ConnectAuthService],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, staff: ConnectStaffService, crm: ConnectCrmPort, rates: RateStore, actions: ErpCardActionRegistry, archiver: ConnectOrderGroupArchiver, platform: ConnectPlatformStore, auth: ConnectAuthService) => {
        const service = new ConnectCrmService(databases, chat, staff, crm, rates, actions, archiver, (tenantId) => platform.tenantById(tenantId), () => platform.activeTenantIds());
        // Khách vào doanh nghiệp (đăng ký, đăng nhập bằng lời mời, liên kết, nhận tài khoản): tự gắn khách hàng CRM theo SĐT nếu khớp đúng một.
        auth.setCrmAutoLink((tenantId, accountId, reason) => service.autoLinkByPhone(tenantId, accountId, reason));
        // Thẻ cũ được làm mới ở nền khi có người mở hội thoại; nhịp quét làm mới thẻ đang mở (bot báo vào chat khi trạng thái ERP đổi).
        chat.cardObserver = (tenantId, rows) => service.observe(tenantId, rows);
        if (process.env['NODE_ENV'] !== 'test') service.startSweep();
        return service;
      },
    },
    {
      provide: ConnectPromotions,
      inject: ['CONNECT_DATABASES', ConnectStaffService, 'CONNECT_CRM'],
      useFactory: (databases: ConnectDatabases, staff: ConnectStaffService, crm: ConnectCrmPort) => new ConnectPromotions(databases, staff, crm),
    },
    {
      // Lịch sử gọi trong hồ sơ khách (W6).
      provide: ConnectCallHistory,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectStaffService],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, staff: ConnectStaffService) => new ConnectCallHistory(databases, chat, staff),
    },
    {
      // Họp online với khách (mẫu màn 14, W6): phòng họp là cuộc họp bằng link của chat nội bộ.
      provide: ConnectMeetings,
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectChat, ConnectStaffService, ConnectPlatformStore, 'CONNECT_RATES'],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, staff: ConnectStaffService, platform: ConnectPlatformStore, rates: RateStore) =>
        new ConnectMeetings(databases, limits, chat, staff, platform, rates, portalOriginFromEnv()),
    },
    {
      // Cài đặt "Cuộc gọi & họp online" của công ty và thiết bị mặc định của khách (W6).
      provide: ConnectGoiHopService,
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectStaffService],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, staff: ConnectStaffService) => new ConnectGoiHopService(databases, limits, staff),
    },
    /* ---- Tài khoản ERP làm tài khoản khách (platform 0043): liên kết, cầu nối `/api/platform/v1/connect/partner/*` ---- */
    { provide: ConnectErpLinks, inject: ['CONNECT_PLATFORM_POOL'], useFactory: (pool: Pool) => new ConnectErpLinks(pool) },
    {
      provide: ConnectPartnerBridge,
      inject: [TenantCoreAccess, 'CONNECT_STAFF_LIMITS', ConnectErpLinks, ConnectPlatformStore, ConnectAuthService, ConnectAccountService, ConnectAccountStore, 'CONNECT_DATABASES', ConnectOtpService, ConnectCustomerService],
      useFactory: (
        access: TenantCoreAccess, staffLimits: ConnectLimits, links: ConnectErpLinks, platform: ConnectPlatformStore, auth: ConnectAuthService, accounts: ConnectAccountService,
        accountStore: ConnectAccountStore, databases: ConnectDatabases, otp: ConnectOtpService, customers: ConnectCustomerService,
      ) => new ConnectPartnerBridge(access, staffLimits, links, platform, auth, accounts, accountStore, databases, otp, customers),
    },
    {
      // Mời đồng nghiệp ERP vào nhóm của doanh nghiệp mình đang là khách (31/12).
      provide: ConnectPartnerGroupInvites,
      inject: [ConnectPartnerBridge, ConnectInviteGroups, 'CONNECT_DATABASES', ConnectPlatformStore, 'CONNECT_PLATFORM_POOL'],
      useFactory: (bridge: ConnectPartnerBridge, groups: ConnectInviteGroups, databases: ConnectDatabases, platform: ConnectPlatformStore, pool: Pool) =>
        new ConnectPartnerGroupInvites(bridge, groups, databases, platform, pool),
    },
    {
      provide: ConnectErpLinksAdmin,
      inject: ['CONNECT_PLATFORM_POOL', 'CONNECT_DATABASES', ConnectPartnerBridge, ConnectPlatformStore],
      useFactory: (pool: Pool, databases: ConnectDatabases, bridge: ConnectPartnerBridge, platform: ConnectPlatformStore) =>
        new ConnectErpLinksAdmin(pool, databases, bridge, (identityId, action, detail) => platform.audit(identityId, action, detail)),
    },
    /* ---- Trạng thái trực tuyến (realtime-api ghi vào Valkey, ở đây chỉ đọc) ---- */
    {
      provide: ConnectPresence,
      inject: ['CONNECT_DATABASES', ConnectChat],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat) => new ConnectPresence(databases, chat, presenceSourceFromEnv()),
    },
    {
      provide: ConnectIdentityMerge,
      inject: [ConnectAccountService, 'CONNECT_PLATFORM_POOL', 'CONNECT_DATABASES', ConnectOtpService],
      useFactory: (accounts: ConnectAccountService, pool: Pool, databases: ConnectDatabases, otp: ConnectOtpService) =>
        new ConnectIdentityMerge(accounts, new PgIdentityMergeRepo(pool, databases), otp, (message) => logger.warn(message)),
    },
  ],
})
export class PlatformConnectModule implements NestModule, OnModuleDestroy {
  /** Cầu nối khách của tài khoản ERP: `/api/platform/v1/connect/partner/<mã-dn>/<đường>` → route khách `/api/connect/v1/<đường>` (xem `ConnectPartnerRouter`). */
  configure(consumer: MiddlewareConsumer): void {
    configurePartnerRouter(consumer);
  }

  constructor(
    @Inject('CONNECT_RATES') private readonly rates: RateStore,
    @Inject(ZaloOaService) private readonly zalo: ZaloOaService,
    @Inject(PlatformIdentityService) _identity: PlatformIdentityService,
    @Inject(ConnectMaintenance) private readonly maintenance: ConnectMaintenance,
    @Inject(ConnectPersonal) private readonly personal: ConnectPersonal,
  ) {
    void _identity;
    this.maintenance.start();
    this.personal.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.zalo.stop();
    this.maintenance.stop();
    this.personal.stop();
    setPersonalSpaceRegistry(null);
    await this.rates.close?.();
  }
}

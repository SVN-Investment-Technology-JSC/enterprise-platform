import { randomBytes } from 'node:crypto';
import { createPostgresPool } from '@enterprise-platform/adapter-database';
import { S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import { hashPassword, PlatformIdentityModule, PlatformIdentityService, TenantCoreAccess, TenantLimitGate, TurnstileService, verifyPassword } from '@enterprise-platform/platform-identity';
import { Inject, Logger, Module, type OnModuleDestroy } from '@nestjs/common';
import { ConnectAdminController } from './connect-admin.controller.js';
import { ConnectAuthService } from './connect-auth.service.js';
import { ActionLimiter } from './connect-action-limiter.js';
import { ConnectChat } from './connect-chat.service.js';
import { ConnectMaintenance } from './connect-maintenance.js';
import { ConnectCustomerController } from './connect-customer.controller.js';
import { ConnectCustomerSettingsController } from './connect-customer-settings.controller.js';
import { ConnectCustomerSettingsService } from './connect-customer-settings.service.js';
import { ConnectCustomerService, fileRulesFrom } from './connect-customer.service.js';
import type { ConnectDatabases, ConnectLimits } from './connect-deps.js';
import { NoopFileScanner, type ConnectStorage, type FileScanner } from './connect-files.js';
import { ConnectInternalController } from './connect-internal.controller.js';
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
import { ConnectPasswordService } from './connect-password.service.js';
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
import { CONNECT_ORDER_GROUP_ARCHIVER, noopOrderGroupArchiver, type ConnectOrderGroupArchiver } from './connect-order-groups.js';
import { ConnectPromotions } from './connect-promotions.js';
import { ConnectWorkController } from './connect-work.controller.js';
import { CONNECT_PAYMENT_TERM_CARDS, type ConnectPaymentTermCardPort } from './connect-work-cards.js';
import { ConnectModuleClient } from './connect-work-modules.js';
import { ConnectWork, type WorkFileStorage } from './connect-work.service.js';
import { paymentTermCardPort, registerWorkCardActions } from './connect-work-crm-bridge.js';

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
 * SVN Connect: kênh chat với khách hàng, đối tác (docs/svn-connect.md). Dữ liệu ở `connect_schema` trong DB tenant (migration core 0061-0064), cấu hình Zalo OA
 * chung ở DB nền tảng (`connect_platform_schema`, migration platform 0031). Khách là loại principal riêng, tách hẳn khỏi người dùng ERP.
 */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [
    ConnectCustomerController, ConnectCustomerSettingsController, ConnectStaffController, ConnectAdminController, ConnectInternalController, ConnectCallController,
    ConnectCustomerMessageController, ConnectStaffMessageController, ConnectCrmCustomerController, ConnectCrmStaffController, ConnectWorkController,
    // Gọi nhóm, lịch sử gọi, họp online với khách (theo mẫu, W6).
    ConnectGoiHopStaffController, ConnectGoiHopCustomerController, ConnectGoiHopInternalController,
  ],
  providers: [
    { provide: ConnectPlatformStore, useFactory: () => new ConnectPlatformStore(platformPool(3)) },
    {
      provide: 'CONNECT_DATABASES',
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess): ConnectDatabases => access,
    },
    {
      provide: 'CONNECT_LIMITS',
      inject: [TenantLimitGate],
      useFactory: (gate: TenantLimitGate): ConnectLimits => gate,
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
      // Khách đăng nhập bằng số điện thoại + mật khẩu (mật khẩu theo từng doanh nghiệp; băm scrypt như mật khẩu nhân viên).
      provide: ConnectPasswordService,
      inject: ['CONNECT_DATABASES', ConnectPlatformStore, ConnectOtpService, ConnectAuthService, 'CONNECT_CAPTCHA'],
      useFactory: (databases: ConnectDatabases, platform: ConnectPlatformStore, otp: ConnectOtpService, auth: ConnectAuthService, captcha: CaptchaGate) =>
        new ConnectPasswordService(databases, platform, otp, auth, captcha, { hash: hashPassword, verify: verifyPassword }, portalOriginFromEnv()),
    },
    {
      provide: ConnectMaintenance,
      inject: [ConnectPlatformStore, 'CONNECT_DATABASES', 'CONNECT_STORAGE'],
      useFactory: (platform: ConnectPlatformStore, databases: ConnectDatabases, storage: ConnectStorage) => new ConnectMaintenance(platform, databases, storage),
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
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectChat, 'CONNECT_STORAGE', 'CONNECT_SCANNER', ZaloOaService],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, storage: ConnectStorage, scanner: FileScanner, zalo: ZaloOaService) =>
        new ConnectStaffService(databases, limits, chat, storage, scanner, portalOriginFromEnv(), zalo),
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
      // Gọi thoại/video giữa khách và nhân viên: realtime-api hỏi ai gọi được ai (ERP-local/connect-goi-hop-dong.md).
      provide: ConnectCallService,
      inject: ['CONNECT_DATABASES', 'CONNECT_LIMITS', ConnectChat, ConnectStaffService, ConnectPlatformStore],
      useFactory: (databases: ConnectDatabases, limits: ConnectLimits, chat: ConnectChat, staff: ConnectStaffService, platform: ConnectPlatformStore) =>
        new ConnectCallService(databases, limits, chat, staff, platform),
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
    // Lưu trữ nhóm của đơn khi đơn đóng: W3 thay bằng bản thật (`archiveGroupsForOrder`).
    { provide: CONNECT_ORDER_GROUP_ARCHIVER, useValue: noopOrderGroupArchiver },
    {
      provide: ConnectCrmService,
      inject: ['CONNECT_DATABASES', ConnectChat, ConnectStaffService, 'CONNECT_CRM', 'CONNECT_RATES', CONNECT_ERP_CARD_ACTIONS, CONNECT_ORDER_GROUP_ARCHIVER, ConnectPlatformStore],
      useFactory: (databases: ConnectDatabases, chat: ConnectChat, staff: ConnectStaffService, crm: ConnectCrmPort, rates: RateStore, actions: ErpCardActionRegistry, archiver: ConnectOrderGroupArchiver, platform: ConnectPlatformStore) => {
        const service = new ConnectCrmService(databases, chat, staff, crm, rates, actions, archiver, (tenantId) => platform.tenantById(tenantId), () => platform.activeTenantIds());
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
  ],
})
export class PlatformConnectModule implements OnModuleDestroy {
  constructor(
    @Inject('CONNECT_RATES') private readonly rates: RateStore,
    @Inject(ZaloOaService) private readonly zalo: ZaloOaService,
    @Inject(PlatformIdentityService) _identity: PlatformIdentityService,
    @Inject(ConnectMaintenance) private readonly maintenance: ConnectMaintenance,
  ) {
    void _identity;
    this.maintenance.start();
  }

  async onModuleDestroy(): Promise<void> {
    this.zalo.stop();
    this.maintenance.stop();
    await this.rates.close?.();
  }
}

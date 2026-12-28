import { S3ObjectStorage, tenantStorageOptions } from '@enterprise-platform/adapter-storage';
import { PlatformIdentityModule, TenantCoreAccess } from '@enterprise-platform/platform-identity';
import { Module } from '@nestjs/common';
import { AssistantIdentityController } from './assistant-identity.controller.js';
import { AssistantIdentityService } from './assistant-identity.service.js';
import { HomeHeroService } from './home-hero.service.js';
import { ProfileController } from './profile.controller.js';
import { ProfileService } from './profile.service.js';
import { ThemeService } from './theme.service.js';

/** Ảnh đại diện và danh bạ công ty của core (xem `ProfileService`). */
@Module({
  imports: [PlatformIdentityModule],
  controllers: [ProfileController, AssistantIdentityController],
  providers: [
    {
      provide: ProfileService,
      inject: [TenantCoreAccess],
      // Cùng kho và cùng biến môi trường S3_* với các phân hệ; ảnh nằm dưới `tenants/<id>/core/avatars/`
      // nên xoá tenant là xoá theo.
      useFactory: (access: TenantCoreAccess) =>
        new ProfileService(access, new S3ObjectStorage(tenantStorageOptions())),
    },
    {
      provide: ThemeService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new ThemeService(access),
    },
    {
      provide: AssistantIdentityService,
      inject: [TenantCoreAccess],
      // Ảnh của Trợ lý AI nằm dưới `tenants/<id>/core/assistant/`, cùng kho với ảnh đại diện người dùng.
      useFactory: (access: TenantCoreAccess) =>
        new AssistantIdentityService(access, new S3ObjectStorage(tenantStorageOptions())),
    },
    {
      provide: HomeHeroService,
      inject: [TenantCoreAccess],
      useFactory: (access: TenantCoreAccess) => new HomeHeroService(access),
    },
  ],
  exports: [ProfileService, ThemeService, HomeHeroService, AssistantIdentityService],
})
export class PlatformProfileModule {}

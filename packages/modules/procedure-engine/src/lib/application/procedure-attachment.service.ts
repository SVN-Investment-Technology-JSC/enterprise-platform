import { PostgresPoolRegistry, TenantDatabaseRegistry, inTransaction } from '@enterprise-platform/adapter-database';
import { createIntegrationEvent } from '@enterprise-platform/contracts-integration';
import type { WorkspaceLinkSettingsReader } from './workspace-link-settings.port.js';
import {
  DEFAULT_PROCEDURE_ENGINE_SETTINGS,
  normalizeProcedureEngineSettings,
  type ProcedureEngineSettings,
} from './workspace-link-settings.js';
import { S3ObjectStorage, TENANT_UPLOAD_URL_TTL_SECONDS, type ObjectStoragePort } from '@enterprise-platform/adapter-storage';
import {
  PROCEDURE_ATTACHMENT_MAX_BYTES,
  PROCEDURE_ATTACHMENT_TYPES,
  PROCEDURE_SYSTEM_ACTOR_ID,
  isProcedureHistoryInstance,
  type CreateProcedureAttachmentRequest,
  type CreateProcedureAttachmentResponse,
  type ProcedureAttachment,
  type ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { ProcedureEngineError } from '../domain/procedure-engine.error.js';
import {
  canSupplementProcedureInstance,
  deriveProcedureAuthorization,
  evaluateProcedureAttachmentDelete,
  canViewProcedureInstance,
  type ProcedureActor,
} from '../domain/procedure-authorization.js';
import type { RemovedProcedureAttachment, SoftDeleteProcedureAttachmentInput } from './subtask-evidence.port.js';
import {
  ATTACHMENT_ADDED_EVENT,
  type AttachmentAddedPayload,
} from '../domain/procedure-workspace-link.js';

interface AttachmentRow {
  id:string;instance_id:string;step_instance_id:string|null;subtask_id:string|null;object_key:string;
  file_name:string;content_type:string;size_bytes:string|null;uploaded_by:string;created_at:Date;
  /** Chỉ có ở câu truy vấn dùng `ATTACHMENT_SOFT_DELETE_COLUMNS`: bảng đã có cột `deleted_at` (migration 0016). */
  soft_delete_ready?:boolean;
  deleted_at_text?:string|null;
}

/**
 * Tệp còn hiệu lực (chưa bị xoá mềm). Cột `deleted_at` đọc qua `to_jsonb` để câu truy vấn vẫn chạy trên tenant chưa
 * có migration 0016 (khi đó không có tệp nào bị xoá). Bảng phải được đặt bí danh `a`.
 */
const ATTACHMENT_LIVE = `(to_jsonb(a)->>'deleted_at') IS NULL`;

/** Cho biết bảng đã hỗ trợ xoá mềm chưa, và tệp đã xoá lúc nào; cũng đọc qua `to_jsonb`. */
const ATTACHMENT_SOFT_DELETE_COLUMNS = `jsonb_exists(to_jsonb(a),'deleted_at') AS soft_delete_ready, to_jsonb(a)->>'deleted_at' AS deleted_at_text`;

/** Thời hạn URL xem trước; đủ cho một lần mở (tải trọn tệp Word/Excel về dựng), ngắn để lộ URL cũng ít hại. */
const PREVIEW_URL_TTL_SECONDS = 300;

/** Loại nội dung cấp được URL `inline`. Khớp với `previewKindOf` ở feature (file-preview/preview-kind.ts). */
const PREVIEW_INLINE_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel', // Windows gắn nhãn này cho tệp .csv
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
]);
const PREVIEW_INLINE_IMAGE_SUBTYPES: readonly string[] = ['png', 'jpeg', 'gif', 'webp', 'bmp', 'avif'];

/**
 * Loại an toàn để trình duyệt hiển thị inline. Không có `text/html`, `image/svg+xml` hay loại lạ: tệp đó mà mở thẳng
 * trên tên miền kho thì chạy được mã.
 */
export function isInlinePreviewContentType(contentType: string): boolean {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (PREVIEW_INLINE_TYPES.has(type)) return true;
  if (type.startsWith('image/')) return PREVIEW_INLINE_IMAGE_SUBTYPES.includes(type.slice(6));
  return type.startsWith('video/') || type.startsWith('audio/');
}

/** Phiếu xem trước một tệp đính kèm. */
export interface ProcedureAttachmentPreviewTicket {
  readonly downloadUrl: string;
  readonly expiresInSeconds: number;
  readonly fileName: string;
  readonly contentType: string;
}

export class ProcedureAttachmentService {
  constructor(
    private readonly references: TenantDatabaseRegistry,
    private readonly pools: PostgresPoolRegistry,
    private readonly storage: ObjectStoragePort = new S3ObjectStorage({
      internalEndpoint: process.env.S3_INTERNAL_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://localhost:9010',
      publicEndpoint: process.env.S3_PUBLIC_ENDPOINT ?? process.env.S3_ENDPOINT ?? 'http://localhost:9010',
      region: process.env.S3_REGION ?? 'us-east-1',
      bucket: process.env.S3_BUCKET ?? 'enterprise-platform',
      accessKeyId: process.env.S3_ACCESS_KEY_ID ?? 'platform',
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? 'platform-development-secret',
    }),
    /** Cài đặt gắn tệp sang công việc (engineAttachmentMirror); vắng mặt thì mặc định. */
    protected readonly workspaceLinkSettings?: WorkspaceLinkSettingsReader,
  ) {}

  /**
   * Đọc hồ sơ từ snapshot để soát quyền.
   *
   * Đọc thẳng bảng thay vì gọi ProcedureEngineApplication: application đã phụ
   * thuộc service này (làm SubtaskEvidenceCounter), gọi ngược lại sẽ thành vòng.
   */
  private async loadInstance(pool: Pool, instanceId: string, purpose: 'read' | 'write' = 'write'): Promise<ProcedureInstance> {
    const result = await pool.query<{ snapshot: ProcedureInstance }>(
      `SELECT snapshot FROM procedure_schema.instances WHERE id = $1`, [instanceId]);
    const instance = result.rows[0]?.snapshot;
    // Đơn đã xoá (xoá mềm) coi như không tồn tại: không đọc, không đính kèm thêm.
    if (!instance || instance.deletion) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    // Hồ sơ lịch sử 1Office chỉ để xem: liệt kê được, không đính kèm thêm.
    if (purpose === 'write' && isProcedureHistoryInstance(instance)) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ.');
    }
    return instance;
  }

  async create(actor: ProcedureActor, instanceId: string, input: CreateProcedureAttachmentRequest): Promise<CreateProcedureAttachmentResponse> {
    if (!input.fileName?.trim() || !input.contentType?.trim()) throw new ProcedureEngineError('validation','Tên file và content type là bắt buộc.');
    if ((input.sizeBytes ?? 0) > PROCEDURE_ATTACHMENT_MAX_BYTES) {
      throw new ProcedureEngineError('validation','File đính kèm không vượt quá 50 MB.');
    }

    // Đuôi tệp và content-type phải cùng nói một thứ. `sizeBytes` thì client khai
    // và ta KHÔNG kiểm chứng được: URL ký trước chỉ ghim Bucket/Key/ContentType,
    // không ghim độ dài. Muốn chặn dung lượng thật phải chuyển sang presigned POST
    // với content-length-range — đó là việc của adapter-storage, không làm ở đây.
    const extension = input.fileName.trim().split('.').pop()?.toLowerCase() ?? '';
    const expected = PROCEDURE_ATTACHMENT_TYPES[extension];
    if (!expected) {
      throw new ProcedureEngineError('validation',
        `Định dạng .${extension || '?'} không được phép. Chấp nhận: ${[...new Set(Object.keys(PROCEDURE_ATTACHMENT_TYPES))].join(', ')}.`);
    }
    if (input.contentType.trim() !== expected) {
      throw new ProcedureEngineError('validation',
        `Loại tệp khai báo (${input.contentType.trim()}) không khớp đuôi .${extension}.`);
    }

    const pool=await this.pools.forTenant(this.references.require(actor.tenantId));

    const instance = await this.loadInstance(pool, instanceId);
    let stepInstanceId: string | null;
    if (input.supplement) {
      // Bổ sung: mọi người có liên quan đến đơn (kể cả theo dõi và người xem toàn bộ hồ sơ); không gắn vào bước nào nên hiện thẻ
      // "Bổ sung" thay vì "Bước N".
      if (input.subtaskId) {
        throw new ProcedureEngineError('validation', 'Tài liệu bổ sung không gắn vào đầu việc.');
      }
      if (!canSupplementProcedureInstance(instance, actor)) {
        throw new ProcedureEngineError('forbidden',
          'Chỉ người có liên quan đến đơn mới bổ sung được tài liệu.');
      }
      stepInstanceId = null;
    } else {
      const authorization = deriveProcedureAuthorization(instance, actor);
      if (!authorization.canManageSubtasks && authorization.availableActions.length === 0) {
        throw new ProcedureEngineError('forbidden',
          'Chỉ người đang có phần việc ở bước hiện tại mới đính kèm được tài liệu.');
      }

      // Bước được đóng dấu ở server. Tin stepInstanceId của client thì ai cũng gắn
      // được tệp vào bước bất kỳ, kể cả bước của hồ sơ khác.
      const subtask = input.subtaskId
        ? (instance.subtasks ?? []).find((item) => item.id === input.subtaskId)
        : undefined;
      if (input.subtaskId && !subtask) {
        throw new ProcedureEngineError('not_found', 'Không tìm thấy đầu việc để đính kèm.');
      }
      stepInstanceId = subtask?.stepInstanceId ?? instance.currentStepId ?? null;
    }

    const id=randomUUID();
    const safeName=input.fileName.trim().replace(/[^a-zA-Z0-9._-]+/g,'-');
    const objectKey=`tenants/${actor.tenantId}/procedure/${instanceId}/${id}-${safeName}`;
    const result=await pool.query<AttachmentRow>(`INSERT INTO procedure_schema.attachments
      (id,instance_id,step_instance_id,subtask_id,object_key,file_name,content_type,size_bytes,uploaded_by)
      SELECT $1,i.id,$3,$9,$4,$5,$6,$7,$8 FROM procedure_schema.instances i WHERE i.id=$2 RETURNING *`,
      [id,instanceId,stepInstanceId,objectKey,input.fileName.trim(),input.contentType.trim(),input.sizeBytes??null,actor.userId,input.subtaskId??null]);
    const row=result.rows[0];
    if(!row) throw new ProcedureEngineError('not_found','Không tìm thấy phiên quy trình.');
    const expiresInSeconds = TENANT_UPLOAD_URL_TTL_SECONDS;
    return {attachment:this.map(row),uploadUrl:await this.storage.createUploadUrl({key:objectKey,contentType:input.contentType,expiresInSeconds}),expiresInSeconds};
  }

  /**
   * Xoá mọi đính kèm của một hồ sơ.
   *
   * Cần khi xoá hẳn hồ sơ: `attachments` là bảng duy nhất `synchronizeNormalized`
   * không dựng lại, và FK của nó trỏ vào `instances` — để lại sẽ vỡ ràng buộc
   * lúc commit. Object trong kho lưu trữ vẫn để lại, dọn riêng.
   */
  /**
   * Đính kèm một tệp do HỆ THỐNG sinh ra, không qua người dùng.
   *
   * Khác `create` ở hai chỗ, và cả hai đều có lý do:
   *  - Không kiểm quyền theo actor: đây là hệ thống tự gắn bảng kê vào đơn nó
   *    vừa mở, không có người nào đang bấm để mà xét vai.
   *  - Tự PUT nội dung lên storage thay vì trả URL cho client.
   *
   * Đường ghi này phải dùng endpoint nội bộ. URL ký trước dành cho browser có
   * host public; server không nên vòng ra Internet để tải tệp do chính nó sinh.
   */
  async attachGenerated(
    tenantId: string,
    instanceId: string,
    input: { fileName: string; contentType: string; body: string },
  ): Promise<ProcedureAttachment> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const id = randomUUID();
    const safeName = input.fileName.trim().replace(/[^a-zA-Z0-9._-]+/g, '-');
    const objectKey = `tenants/${tenantId}/procedure/${instanceId}/${id}-${safeName}`;

    // `step_instance_id` để NULL có chủ đích. Bảng kê thuộc về CẢ ĐƠN, không
    // thuộc riêng bước nào; và `instances.current_step_id` trỏ vào bảng `steps`
    // của định nghĩa, không phải `step_instances` mà cột đính kèm tham chiếu —
    // nhét nó vào đây là vi phạm khoá ngoại.

    const bytes = Buffer.byteLength(input.body, 'utf8');

    const result = await pool.query<AttachmentRow>(`INSERT INTO procedure_schema.attachments
      (id,instance_id,step_instance_id,subtask_id,object_key,file_name,content_type,size_bytes,uploaded_by)
      SELECT $1,i.id,NULL,NULL,$3,$4,$5,$6,$7 FROM procedure_schema.instances i WHERE i.id=$2 RETURNING *`,
      [id, instanceId, objectKey, safeName, input.contentType, bytes, PROCEDURE_SYSTEM_ACTOR_ID]);
    const row = result.rows[0];
    if (!row) throw new ProcedureEngineError('not_found', 'Không tìm thấy hồ sơ để đính kèm.');

    try {
      await this.storage.putObject({
        key: objectKey,
        contentType: input.contentType,
        body: input.body,
      });
    } catch {
      // Dòng đính kèm trỏ vào object không tồn tại thì tệ hơn là không có dòng
      // nào: người dùng bấm tải về và nhận lỗi khó hiểu.
      await pool.query(`DELETE FROM procedure_schema.attachments WHERE id=$1`, [id]);
      throw new ProcedureEngineError('conflict', 'Không tải được bảng kê lên kho tệp.');
    }
    const instance = await this.loadInstance(pool, instanceId);
    const mirror = await this.mirrorMode(tenantId, instance);
    await inTransaction(pool, (client) => this.emitAdded(client, tenantId, instance, row, mirror));
    return this.map(row);
  }

  /**
   * Trình duyệt báo đã PUT xong tệp lên kho. Chỉ từ lúc này tệp mới có thật, nên sự kiện sang Workspace
   * phát ở đây chứ không phát lúc tạo dòng (lúc đó tệp có thể không bao giờ tới).
   *
   * Gọi lặp an toàn: Workspace chống trùng theo khoá tệp.
   */
  async complete(actor: ProcedureActor, instanceId: string, attachmentId: string): Promise<ProcedureAttachment> {
    const pool = await this.pools.forTenant(this.references.require(actor.tenantId));
    const instance = await this.loadInstance(pool, instanceId);
    const result = await pool.query<AttachmentRow>(
      `SELECT a.* FROM procedure_schema.attachments a WHERE a.id=$1 AND a.instance_id=$2 AND ${ATTACHMENT_LIVE}`, [attachmentId, instanceId]);
    const row = result.rows[0];
    // Chỉ người đã tải tệp lên mới báo xong được tệp đó.
    if (!row || row.uploaded_by !== actor.userId) {
      throw new ProcedureEngineError('not_found', 'Không tìm thấy tệp đính kèm.');
    }
    const mirror = await this.mirrorMode(actor.tenantId, instance);
    await inTransaction(pool, (client) => this.emitAdded(client, actor.tenantId, instance, row, mirror));
    return this.map(row);
  }

  /**
   * Cài đặt đưa tệp sang công việc. Đọc NGOÀI transaction và chỉ khi hồ sơ gắn Workspace; reader lỗi hay vắng
   * thì `all` (hành vi cũ).
   */
  private async mirrorMode(tenantId: string, instance: ProcedureInstance): Promise<ProcedureEngineSettings['engineAttachmentMirror']> {
    if (!this.workspaceLinkSettings || (!instance.workspaceLink && instance.sourceType !== 'workspace_work_item')) {
      return DEFAULT_PROCEDURE_ENGINE_SETTINGS.engineAttachmentMirror;
    }
    try {
      return normalizeProcedureEngineSettings(await this.workspaceLinkSettings.get(tenantId)).engineAttachmentMirror;
    } catch {
      return DEFAULT_PROCEDURE_ENGINE_SETTINGS.engineAttachmentMirror;
    }
  }

  /**
   * Đơn gắn dự án Workspace (đã gắn, đang chờ gắn, hay mở từ công việc) thì báo Workspace có tệp mới để
   * đưa vào thư mục công việc của dự án. Đơn không gắn dự án thì không phát gì.
   */
  private async emitAdded(
    client: PoolClient,
    tenantId: string,
    instance: ProcedureInstance,
    row: AttachmentRow,
    mirror: ProcedureEngineSettings['engineAttachmentMirror'] = 'all',
  ): Promise<void> {
    if (!instance.workspaceLink && instance.sourceType !== 'workspace_work_item') return;
    // Workspace đã từ chối gắn dự án: không có công việc nào để nhận tệp.
    if (instance.workspaceLink?.status === 'rejected') return;
    if (!shouldMirrorAttachment(instance, row, mirror)) return;
    const payload: AttachmentAddedPayload = {
      instanceId: instance.id,
      instanceCode: instance.code,
      attachmentId: row.id,
      objectKey: row.object_key,
      fileName: row.file_name,
      contentType: row.content_type,
      sizeBytes: row.size_bytes ? Number(row.size_bytes) : 0,
      uploadedBy: row.uploaded_by,
      originLabel: attachmentOriginLabel(instance, row),
    };
    const event = createIntegrationEvent({
      id: randomUUID(),
      type: ATTACHMENT_ADDED_EVENT,
      version: 1,
      tenantId,
      source: 'procedure-engine',
      correlationId: instance.id,
      payload: { ...payload },
    });
    await client.query(
      `INSERT INTO integration_schema.outbox_events
        (id,aggregate_type,aggregate_id,event_type,event_version,payload,occurred_at)
        VALUES ($1,'procedure-instance',$2,$3,$4,$5::jsonb,$6)`,
      [event.id, instance.id, event.type, event.version, JSON.stringify(event), event.occurredAt],
    );
  }

  async deleteForInstance(tenantId: string, instanceId: string): Promise<number> {
    const pool = await this.pools.forTenant(this.references.require(tenantId));
    const result = await pool.query(
      `DELETE FROM procedure_schema.attachments WHERE instance_id = $1`,
      [instanceId],
    );
    return result.rowCount ?? 0;
  }

  async list(actor: ProcedureActor, instanceId: string): Promise<ProcedureAttachment[]> {
    const pool=await this.pools.forTenant(this.references.require(actor.tenantId));

    // Tệp thuộc về từng hồ sơ: chỉ người có mặt trong hồ sơ mới xem được. Quản trị
    // thấy mọi hồ sơ nên vị từ này đã bao gồm họ. Cố ý KHÔNG đòi hồ sơ còn chạy —
    // hồ sơ đóng rồi vẫn phải tra cứu lại được tài liệu.
    const instance = await this.loadInstance(pool, instanceId, 'read');
    if (!canViewProcedureInstance(instance, actor)) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có mặt trong hồ sơ này.');
    }

    const result=await pool.query<AttachmentRow>(`SELECT a.*, ${ATTACHMENT_SOFT_DELETE_COLUMNS}
      FROM procedure_schema.attachments a WHERE a.instance_id=$1 AND ${ATTACHMENT_LIVE} ORDER BY a.created_at DESC`,[instanceId]);
    return Promise.all(result.rows.map(async(row)=>({
      ...this.map(row),
      downloadUrl:await this.storage.createDownloadUrl(row.object_key, undefined, { attachment: true, fileName: row.file_name }),
      // Tenant chưa nâng cấp (chưa có cột xoá mềm) thì không ai xoá được: ẩn nút thay vì để bấm rồi báo lỗi.
      canDelete:row.soft_delete_ready===true && evaluateProcedureAttachmentDelete(instance,actor,{uploadedBy:row.uploaded_by,subtaskId:row.subtask_id}).allowed,
    })));
  }

  /**
   * URL ký sẵn để XEM TRƯỚC một tệp ngay trong trang (iframe, ảnh, video, tải về trình duyệt để dựng Word/Excel).
   *
   * Cùng cổng quyền với `list` (phải có mặt trong hồ sơ; quản trị đã nằm trong vị từ đó; hồ sơ đóng vẫn xem được), cộng
   * kiểm tệp thuộc đúng hồ sơ này. Khác `downloadUrl` ở `list`: URL được cấp tươi mỗi lần mở (không hết hạn khi trang mở
   * lâu), kèm `Content-Disposition: inline` và đúng `Content-Type` đã kiểm lúc tải lên để trình duyệt hiển thị tại chỗ
   * thay vì tải xuống. Chỉ các loại an toàn để hiển thị inline mới được cấp; loại khác phải tải về.
   */
  async previewTicket(actor: ProcedureActor, instanceId: string, attachmentId: string): Promise<ProcedureAttachmentPreviewTicket> {
    const pool = await this.pools.forTenant(this.references.require(actor.tenantId));
    const instance = await this.loadInstance(pool, instanceId, 'read');
    if (!canViewProcedureInstance(instance, actor)) {
      throw new ProcedureEngineError('forbidden', 'Bạn không có mặt trong hồ sơ này.');
    }

    const result = await pool.query<AttachmentRow>(
      `SELECT a.* FROM procedure_schema.attachments a WHERE a.id=$1 AND a.instance_id=$2 AND ${ATTACHMENT_LIVE}`, [attachmentId, instanceId]);
    const row = result.rows[0];
    if (!row) throw new ProcedureEngineError('not_found', 'Không tìm thấy tệp đính kèm.');
    if (!isInlinePreviewContentType(row.content_type)) {
      throw new ProcedureEngineError('validation', 'Định dạng này chưa xem trước được, hãy tải về để mở.');
    }

    return {
      downloadUrl: await this.storage.createDownloadUrl(row.object_key, PREVIEW_URL_TTL_SECONDS, {
        inline: true,
        contentType: row.content_type,
        fileName: row.file_name,
      }),
      expiresInSeconds: PREVIEW_URL_TTL_SECONDS,
      fileName: row.file_name,
      contentType: row.content_type,
    };
  }

  /**
   * Xoá MỀM một tệp trong transaction của `ProcedureStore` (cùng kết nối với dòng nhật ký của hồ sơ). Chỉ đánh dấu
   * `deleted_at / deleted_by / delete_reason`; dòng và đối tượng trong kho lưu trữ đều giữ nguyên, vì tệp có thể dùng
   * chung `object_key` với tài liệu dự án bên Workspace.
   *
   * Khoá dòng (`FOR UPDATE`) rồi mới xét quyền, nên hai người cùng xoá một tệp chỉ có một người ghi nhật ký.
   */
  async softDeleteAttachment(input: SoftDeleteProcedureAttachmentInput): Promise<RemovedProcedureAttachment> {
    const found = await input.db.query<AttachmentRow>(
      `SELECT a.*, ${ATTACHMENT_SOFT_DELETE_COLUMNS} FROM procedure_schema.attachments a
        WHERE a.id=$1 AND a.instance_id=$2 FOR UPDATE OF a`,
      [input.attachmentId, input.instanceId]);
    const row = found.rows[0];
    if (!row) throw new ProcedureEngineError('not_found', 'Không tìm thấy tệp đính kèm.');
    if (row.soft_delete_ready !== true) {
      throw new ProcedureEngineError('conflict',
        'Hệ thống chưa được nâng cấp để xoá tài liệu. Vui lòng liên hệ quản trị viên.');
    }
    input.authorize({ uploadedBy: row.uploaded_by, subtaskId: row.subtask_id });
    const removed = { fileName: row.file_name, stepInstanceId: row.step_instance_id ?? undefined };
    if (row.deleted_at_text) return { ...removed, alreadyDeleted: true };
    await input.db.query(
      `UPDATE procedure_schema.attachments SET deleted_at=now(), deleted_by=$3, delete_reason=$4
        WHERE id=$1 AND instance_id=$2 AND deleted_at IS NULL`,
      [input.attachmentId, input.instanceId, input.deletedBy, input.reason ?? null]);
    return { ...removed, alreadyDeleted: false };
  }

  /** Bằng chứng đã nộp cho một đầu việc — cửa chặn của completeSubtask. */
  async countForSubtask(tenantId: string, instanceId: string, subtaskId: string): Promise<number> {
    const pool=await this.pools.forTenant(this.references.require(tenantId));
    const result=await pool.query<{count:string}>(
      `SELECT count(*)::text AS count FROM procedure_schema.attachments a
        WHERE a.instance_id=$1 AND a.subtask_id=$2 AND ${ATTACHMENT_LIVE}`,[instanceId,subtaskId]);
    return Number(result.rows[0]?.count ?? 0);
  }

  async countForInstance(tenantId: string, instanceId: string): Promise<number> {
    const pool=await this.pools.forTenant(this.references.require(tenantId));
    const result=await pool.query<{count:string}>(
      `SELECT count(*)::text AS count FROM procedure_schema.attachments a WHERE a.instance_id=$1 AND ${ATTACHMENT_LIVE}`,[instanceId]);
    return Number(result.rows[0]?.count ?? 0);
  }

  private map(row:AttachmentRow):ProcedureAttachment{return {id:row.id,instanceId:row.instance_id,stepInstanceId:row.step_instance_id??undefined,subtaskId:row.subtask_id??undefined,fileName:row.file_name,contentType:row.content_type,sizeBytes:row.size_bytes?Number(row.size_bytes):undefined,uploadedBy:row.uploaded_by,createdAt:row.created_at.toISOString(),origin:attachmentOrigin(row)}}
}

/**
 * Tệp có được đưa sang thư mục công việc không (cài đặt `engineAttachmentMirror`): `all` mọi tệp, `none` không tệp
 * nào, `final_step_only` chỉ tệp gắn bước có thứ tự lớn nhất (tệp hệ thống/bổ sung không gắn bước thì không).
 */
export function shouldMirrorAttachment(
  instance: { readonly steps: readonly { readonly id: string; readonly order: number }[] },
  row: Pick<AttachmentRow, 'step_instance_id'>,
  mode: ProcedureEngineSettings['engineAttachmentMirror'],
): boolean {
  if (mode === 'all') return true;
  if (mode === 'none') return false;
  if (!row.step_instance_id || instance.steps.length === 0) return false;
  const last = instance.steps.reduce((best, step) => (step.order > best.order ? step : best));
  return last.id === row.step_instance_id;
}

/** Tệp không gắn bước: do hệ thống sinh (bảng kê) hay người tham gia bổ sung. */
function attachmentOrigin(row: Pick<AttachmentRow, 'step_instance_id' | 'uploaded_by'>): 'step' | 'supplement' | 'system' {
  if (row.step_instance_id) return 'step';
  return row.uploaded_by === PROCEDURE_SYSTEM_ACTOR_ID ? 'system' : 'supplement';
}

/** Thẻ nguồn của tệp: "Bước N" (số thứ tự bước như màn hình hiện), "Bổ sung" hoặc "Hệ thống". */
export function attachmentOriginLabel(
  instance: Pick<ProcedureInstance, 'steps'>,
  row: Pick<AttachmentRow, 'step_instance_id' | 'uploaded_by'>,
): string {
  const origin = attachmentOrigin(row);
  if (origin === 'system') return 'Hệ thống';
  if (origin === 'supplement') return 'Bổ sung';
  const step = instance.steps.find((candidate) => candidate.id === row.step_instance_id);
  return step ? `Bước ${step.order}` : 'Bước';
}

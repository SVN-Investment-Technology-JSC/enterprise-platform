'use client';

import type { ProcedureAttachment } from '@enterprise-platform/contracts-procedure-engine';
import {
  FilePreviewDialog as SharedFilePreviewDialog,
  useFilePreview as useSharedFilePreview,
  type FilePreviewDialogProps as SharedFilePreviewDialogProps,
  type PreviewTicket,
  type ResolvePreviewTicket as SharedResolvePreviewTicket,
} from '@enterprise-platform/shared-ui';
import type { ReactNode } from 'react';
import { getProcedureAttachmentPreviewTicket } from '../procedure-api';

/** Phần của tệp đính kèm mà khung xem trước cần. */
export type PreviewFile = Pick<
  ProcedureAttachment,
  'id' | 'instanceId' | 'fileName' | 'contentType' | 'sizeBytes' | 'downloadUrl'
>;

export type { PreviewTicket };
export type ResolvePreviewTicket = (file: PreviewFile) => Promise<PreviewTicket>;

/** Xin URL xem trước tươi từ server (inline, đúng Content-Type, quyền như danh sách tệp). */
const resolveFromServer: ResolvePreviewTicket = (file) => getProcedureAttachmentPreviewTicket(file.instanceId, file.id);

export interface FilePreviewDialogProps extends Omit<SharedFilePreviewDialogProps, 'files' | 'resolveTicket'> {
  readonly files: readonly PreviewFile[];
  /** Mặc định xin server; chỉ test mới cần thay. */
  readonly resolveTicket?: ResolvePreviewTicket;
}

/** Khung xem trước tệp của hồ sơ: bộ xem dùng chung (shared-ui) với đường cấp URL xem trước của Quy trình. */
export function FilePreviewDialog({ files, resolveTicket, ...rest }: FilePreviewDialogProps) {
  return (
    <SharedFilePreviewDialog
      {...rest}
      files={files}
      resolveTicket={(resolveTicket ?? resolveFromServer) as SharedResolvePreviewTicket}
    />
  );
}

/** Trạng thái mở khung xem trước cho một danh sách tệp của hồ sơ. */
export function useFilePreview(): {
  readonly preview: ReactNode;
  readonly openPreview: (files: readonly PreviewFile[], fileId: string) => void;
} {
  return useSharedFilePreview(resolveFromServer as SharedResolvePreviewTicket) as {
    preview: ReactNode;
    openPreview: (files: readonly PreviewFile[], fileId: string) => void;
  };
}

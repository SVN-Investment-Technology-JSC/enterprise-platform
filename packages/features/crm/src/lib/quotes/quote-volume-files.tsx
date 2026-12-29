'use client';

/**
 * Khối lượng thí nghiệm đọc từ tệp đính kèm báo giá: có tệp mới là Trợ lý tự đọc, từng phần một, máy chủ giữ tiến độ. Chạy ở màn báo
 * giá nên sang tab khác vẫn đọc tiếp; đóng trang thì lần mở sau đọc nốt. Đọc xong, job đồng bộ gửi sang Testinghub.
 */
import { CRM_ASSISTANT_OUTLINES, type QuoteVolumeFile, type QuoteVolumeFiles } from '@enterprise-platform/contracts-crm';
import { askAssistantOutline, useAssistantEnabled } from '@enterprise-platform/feature-module-shell';
import { toast } from '@enterprise-platform/shared-ui';
import { EyeOff, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusPill } from '../components/crm-ui';
import { errorMessage, loadQuoteVolumeFiles, saveQuoteVolumePart, setQuoteVolumeIgnored } from '../crm-api';
import { IconAction } from '../ui';
import local from './quote-workspace.module.scss';

const OUTLINE_KEY = CRM_ASSISTANT_OUTLINES.quoteVolume.key;
const NONE: QuoteVolumeFiles = { enabled: false, files: [] };

const fileKey = (file: Pick<QuoteVolumeFile, 'documentId' | 'versionNo'>) => `${file.documentId}:${file.versionNo}`;

export interface QuoteVolumeReader {
  readonly files: readonly QuoteVolumeFile[];
  readonly reading: string | null;
  readonly failed: ReadonlySet<string>;
  readonly editable: boolean;
  readonly refresh: () => void;
  readonly retry: (file: QuoteVolumeFile) => void;
  readonly setIgnored: (file: QuoteVolumeFile, ignored: boolean) => void;
}

/** `editable`: người dùng sửa được báo giá này; không thì chỉ xem tiến độ. */
export function useQuoteVolumeFiles(quoteId: string, editable: boolean): QuoteVolumeReader {
  const assistant = useAssistantEnabled();
  const [data, setData] = useState<QuoteVolumeFiles>(NONE);
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const alive = useRef(true);

  const refresh = useCallback(() => {
    loadQuoteVolumeFiles(quoteId)
      .then((next) => alive.current && setData(next))
      .catch(() => undefined);
  }, [quoteId]);
  useEffect(() => {
    alive.current = true;
    setData(NONE);
    setFailed(new Set());
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const current = assistant && editable ? data.files.find((file) => file.status === 'PENDING' && file.next && !failed.has(fileKey(file))) : undefined;
  // Mỗi phần hỏi đúng một lần, dù danh sách tệp được tải lại giữa chừng.
  const job = current?.next ? `${fileKey(current)}:${current.next.part}` : null;
  const latest = useRef(current);
  latest.current = current;

  useEffect(() => {
    const file = latest.current;
    if (!job || !file?.next) return undefined;
    const { documentId, versionNo, next } = file;
    let active = true;
    const giveUp = () => active && setFailed((known) => new Set(known).add(fileKey(file)));
    const stop = askAssistantOutline(OUTLINE_KEY, { file: `/api/crm/v1/documents/${encodeURIComponent(documentId)}/download`, input: next }, (reply) => {
      if (reply.status === 'unavailable') {
        giveUp();
        return;
      }
      saveQuoteVolumePart(quoteId, documentId, { versionNo, part: next.part, reading: reply })
        .then((files) => active && setData(files))
        .catch(() => {
          // Tệp vừa được thay, xoá, hoặc phiếu đã chốt.
          giveUp();
          refresh();
        });
    });
    return () => {
      active = false;
      stop();
    };
  }, [job, quoteId, refresh]);

  const retry = useCallback((file: QuoteVolumeFile) => {
    setFailed((known) => {
      const next = new Set(known);
      next.delete(fileKey(file));
      return next;
    });
  }, []);
  const setIgnored = useCallback(
    (file: QuoteVolumeFile, ignored: boolean) => {
      setQuoteVolumeIgnored(quoteId, file.documentId, { versionNo: file.versionNo, ignored })
        .then((files) => alive.current && setData(files))
        .catch((cause) => {
          toast.error(errorMessage(cause, 'Chưa lưu được.'));
          refresh();
        });
    },
    [quoteId, refresh],
  );

  const reading = current ? fileKey(current) : null;
  return useMemo(
    () => ({ files: data.enabled ? data.files : [], reading, failed, editable, refresh, retry, setIgnored }),
    [data, reading, failed, editable, refresh, retry, setIgnored],
  );
}

type Tone = 'neutral' | 'info' | 'success' | 'warning';

export function volumeFileStatus(file: QuoteVolumeFile, reading: boolean, failed: boolean): { readonly tone: Tone; readonly text: string } {
  switch (file.status) {
    case 'READY':
      return { tone: 'success', text: `${file.deviceCount} thiết bị · ${file.plantCount} nhà máy` };
    case 'EMPTY':
      return { tone: 'neutral', text: 'Không có thiết bị' };
    case 'UNREADABLE':
      return { tone: 'warning', text: 'Không đọc được' };
    case 'IGNORED':
      return { tone: 'neutral', text: 'Bỏ qua' };
    default:
      if (reading) return { tone: 'info', text: file.parts && file.parts > 1 ? `Đang đọc ${file.readParts + 1}/${file.parts}` : 'Đang đọc' };
      return failed ? { tone: 'warning', text: 'Chưa đọc được' } : { tone: 'neutral', text: 'Chưa đọc' };
  }
}

export function QuoteVolumeFilesBlock({ volume }: { volume: QuoteVolumeReader }) {
  if (!volume.files.length) return null;
  return (
    <section aria-label="Khối lượng từ tệp">
      <h3 className={local.blockTitle}>Khối lượng từ tệp</h3>
      <ul className={local.volumeList}>
        {volume.files.map((file) => {
          const failed = volume.failed.has(fileKey(file));
          const status = volumeFileStatus(file, volume.reading === fileKey(file), failed);
          return (
            <li key={file.documentId} className={local.volumeRow}>
              <span className={local.volumeName} title={file.fileName}>
                {file.fileName}
              </span>
              <span role="status">
                <StatusPill tone={status.tone}>{status.text}</StatusPill>
              </span>
              {volume.editable ? (
                <span className={local.volumeActions}>
                  {file.status === 'PENDING' && failed ? (
                    <IconAction label={`Đọc lại ${file.fileName}`} icon={<RotateCcw size={16} />} onClick={() => volume.retry(file)} />
                  ) : null}
                  {file.status === 'IGNORED' ? (
                    <IconAction label={`Dùng lại ${file.fileName}`} icon={<RotateCcw size={16} />} onClick={() => volume.setIgnored(file, false)} />
                  ) : file.status === 'READY' || file.status === 'PENDING' ? (
                    <IconAction label={`Bỏ qua ${file.fileName}`} icon={<EyeOff size={16} />} onClick={() => volume.setIgnored(file, true)} />
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

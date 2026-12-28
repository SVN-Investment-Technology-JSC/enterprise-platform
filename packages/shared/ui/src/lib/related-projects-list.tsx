'use client';

import { useEffect, useState } from 'react';
import { authFetch } from './auth-fetch';
import styles from './related-projects-list.module.css';

/**
 * Khung "Dự án liên quan" chỉ đọc dùng chung cho mọi phân hệ: các dự án, công việc đã gắn một hồ sơ (`kind` theo hợp đồng
 * `linkable`, ví dụ `finance.receipt`, `inventory.issue`). Đọc tra ngược `GET /api/workspace/v1/related-objects/by-object`
 * bằng phiên người dùng, nên Không gian làm việc tự lọc theo quyền (chỉ dự án người xem tham gia). Không thêm bảng, không ghi
 * gì: liên kết vẫn gắn ở dự án như trước.
 *
 * Người xem không dùng được Dự án (401/403/404) hoặc chưa có liên kết nào thì không vẽ gì, để màn của phân hệ không đổi.
 */
interface PlacementLite {
  readonly id: string;
  readonly entityType: 'project' | 'work_item';
  readonly entityId: string;
  readonly entityLabel?: string;
  readonly projectId: string;
  readonly projectCode: string;
  readonly projectName: string;
}

type State =
  | { readonly state: 'loading' }
  | { readonly state: 'hidden' }
  | { readonly state: 'error' }
  | { readonly state: 'ready'; readonly items: readonly PlacementLite[] };

const id = encodeURIComponent;

export function relatedProjectHref(item: Pick<PlacementLite, 'entityType' | 'entityId' | 'projectId'>): string {
  return `/modules/workspace?project=${id(item.projectId)}#projects/${item.entityType === 'work_item' ? `work-item/${id(item.entityId)}` : `project/${id(item.projectId)}`}`;
}

export async function loadRelatedProjects(kind: string, objectId: string): Promise<readonly PlacementLite[] | 'hidden'> {
  const response = await authFetch(`/api/workspace/v1/related-objects/by-object?kind=${id(kind)}&objectId=${id(objectId)}`, { cache: 'no-store' });
  if (response.status === 401 || response.status === 403 || response.status === 404) return 'hidden';
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = (await response.json()) as { items?: readonly PlacementLite[] };
  return body.items ?? [];
}

export function RelatedProjectsList({
  kind,
  objectId,
  title = 'Dự án liên quan',
  className,
}: {
  kind: string;
  objectId: string;
  title?: string;
  className?: string;
}) {
  const [result, setResult] = useState<{ readonly key: string; readonly value: State }>();
  const key = `${kind}:${objectId}`;

  useEffect(() => {
    let alive = true;
    loadRelatedProjects(kind, objectId)
      .then((items) => alive && setResult({ key, value: items === 'hidden' ? { state: 'hidden' } : { state: 'ready', items } }))
      .catch(() => alive && setResult({ key, value: { state: 'error' } }));
    return () => {
      alive = false;
    };
  }, [kind, objectId, key]);

  const state: State = result?.key === key ? result.value : { state: 'loading' };
  if (state.state === 'loading' || state.state === 'hidden') return null;
  if (state.state === 'ready' && state.items.length === 0) return null;

  return (
    <section className={[styles.box, className].filter(Boolean).join(' ')} aria-label={title}>
      <h3 className={styles.title}>{title}</h3>
      {state.state === 'error' ? (
        <p className={styles.error}>Không tải được dự án liên quan.</p>
      ) : (
        <ul className={styles.list}>
          {state.items.map((item) => (
            <li key={item.id} className={styles.item}>
              <a className={styles.link} href={relatedProjectHref(item)} target="_blank" rel="noopener noreferrer">
                {item.projectCode} · {item.projectName}
              </a>
              {item.entityType === 'work_item' ? <span className={styles.meta}>{item.entityLabel ?? 'Công việc'}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

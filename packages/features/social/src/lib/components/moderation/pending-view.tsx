'use client';

import {
  SOCIAL_REJECT_REASON_MAX,
  type SocialInboxCounts,
  type SocialMe,
  type SocialPendingTab,
  type SocialPost,
  type SocialSettings,
  type UpdateSocialSettingsRequest,
} from '@enterprise-platform/contracts-social';
import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import extras from '../../post-extras.module.scss';
import { errorMessage, loadMe } from '../../social-api';
import {
  approvePost,
  loadInbox,
  loadMyPosts,
  loadModerationPosts,
  loadSettings,
  rejectPost,
  updateSettings,
} from '../../social-posts-api';
import styles from '../../social.module.scss';
import { ModerationReports } from '../groups/group-reports';
import { PostList, type PostListActions } from '../post-list';
import { Dialog } from '../ui';

type Tab = 'review' | 'reports' | 'pending' | 'rejected';

/** Thẻ của đường dẫn (`?tab=`) sang thẻ của trang. */
const TAB_OF_ROUTE: Readonly<Record<SocialPendingTab, Tab>> = {
  moderation: 'review',
  reports: 'reports',
  mine: 'pending',
  rejected: 'rejected',
};

/**
 * Thẻ mở sẵn: thẻ của đường dẫn nếu người xem được mở (Cần duyệt, Báo cáo vi phạm chỉ cho kiểm duyệt viên), nếu không
 * thì Cần duyệt với kiểm duyệt viên, Bài của tôi đang chờ với người khác.
 */
export function pendingInitialTab(requested: SocialPendingTab | undefined, canModerate: boolean): Tab {
  const tab = requested ? TAB_OF_ROUTE[requested] : undefined;
  if (tab && (canModerate || (tab !== 'review' && tab !== 'reports'))) return tab;
  return canModerate ? 'review' : 'pending';
}

const isPending = (post: SocialPost) => post.status === 'pending';
const isRejected = (post: SocialPost) => post.status === 'rejected';
const isAwaiting = (post: SocialPost) => post.status === 'pending';

/**
 * Chờ duyệt. Moderator thấy hàng chờ duyệt (duyệt/từ chối), hàng đợi báo cáo vi phạm và công tắc cài đặt cho
 * `social.manage`; mọi người thấy bài của mình đang chờ hoặc bị từ chối. `tab` (`?tab=`) mở sẵn một thẻ; `reportId`
 * (`?report=`, liên kết thông báo báo cáo vi phạm) chỉ tới báo cáo đó ở thẻ Báo cáo vi phạm.
 */
export function PendingView({
  tab: requestedTab,
  reportId,
}: {
  readonly tab?: SocialPendingTab;
  readonly reportId?: string;
} = {}) {
  const [me, setMe] = useState<SocialMe>();
  const [counts, setCounts] = useState<SocialInboxCounts>();
  const [tab, setTab] = useState<Tab>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    Promise.all([loadMe(), loadInbox().catch(() => undefined)])
      .then(([value, inbox]) => {
        if (!alive) return;
        setMe(value);
        setCounts(inbox);
      })
      .catch(
        (cause) =>
          alive && setError(errorMessage(cause, 'Không tải được dữ liệu.')),
      );
    return () => {
      alive = false;
    };
  }, []);

  // Thẻ theo đường dẫn: lần đầu khi biết quyền, và mỗi khi liên kết đổi `?tab=` / `?report=` lúc đang ở trang.
  const canModerateNow = me?.permissions.includes('social.post.moderate');
  useEffect(() => {
    if (canModerateNow === undefined) return;
    setTab(pendingInitialTab(requestedTab, canModerateNow));
  }, [canModerateNow, requestedTab, reportId]);

  const refreshCounts = useCallback(() => {
    loadInbox()
      .then(setCounts)
      .catch(() => undefined);
  }, []);

  if (!me || !tab) {
    return error ? (
      <p role="alert" className={styles.alert}>
        {error}
      </p>
    ) : (
      <p className={styles.muted}>Đang tải…</p>
    );
  }

  const canModerate = me.permissions.includes('social.post.moderate');
  const canManageSettings = me.permissions.includes('social.manage') || me.permissions.includes('social.settings.manage');
  const tabs: readonly {
    readonly value: Tab;
    readonly label: string;
    readonly count?: number;
  }[] = [
    ...(canModerate
      ? [
          {
            value: 'review' as const,
            label: 'Cần duyệt',
            count: counts?.toModerate,
          },
          { value: 'reports' as const, label: 'Báo cáo vi phạm' },
        ]
      : []),
    {
      value: 'pending',
      label: 'Bài của tôi đang chờ',
      count: counts?.myPending,
    },
    { value: 'rejected', label: 'Bài bị từ chối', count: counts?.myRejected },
  ];

  return (
    <section className={extras.view} aria-label="Chờ duyệt">
      <div className={extras.viewHead}>
        <h2>Chờ duyệt</h2>
        <div className={extras.segmented} role="tablist" aria-label="Loại bài">
          {tabs.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={tab === item.value}
              data-active={tab === item.value}
              onClick={() => setTab(item.value)}
            >
              {item.label}
              {item.count ? (
                <span className={extras.countPill}>{item.count}</span>
              ) : null}
            </button>
          ))}
        </div>
      </div>

      {tab === 'review' && canManageSettings ? <ApprovalSetting /> : null}
      {tab === 'review' && me.canConfigureAccess ? <MemberAccessSetting /> : null}

      {tab === 'review' ? (
        <ReviewList onDecided={refreshCounts} />
      ) : tab === 'reports' ? (
        <ModerationReports focusReportId={reportId} />
      ) : tab === 'pending' ? (
        <MineList status="pending" onChanged={refreshCounts} />
      ) : (
        <MineList status="rejected" onChanged={refreshCounts} />
      )}
    </section>
  );
}

const readApproval = (settings: SocialSettings) => settings.wallRequireApproval;
const patchApproval = (value: boolean): UpdateSocialSettingsRequest => ({ wallRequireApproval: value });
const readMemberAccess = (settings: SocialSettings) => settings.enforceMemberPermissions === true;
const patchMemberAccess = (value: boolean): UpdateSocialSettingsRequest => ({ enforceMemberPermissions: value });

/** Công tắc "Bài trên Tường công ty cần duyệt" (`social.settings.manage` hoặc `social.manage`). */
function ApprovalSetting() {
  return (
    <SettingSwitch
      title="Bài trên Tường công ty cần duyệt"
      description="Không áp dụng cho bài trong nhóm và bài của kiểm duyệt viên."
      read={readApproval}
      toPatch={patchApproval}
    />
  );
}

/**
 * Công tắc "Chỉ người được cấp quyền mới xem và đăng bài" (chỉ quản trị tenant). Tắt là mặc định: mọi thành viên xem, đăng
 * bài được. Bật thì quyền "Xem bảng tin" và "Đăng bài, bình luận và phản ứng" ở màn Phân quyền mới có tác dụng.
 */
function MemberAccessSetting() {
  return (
    <SettingSwitch
      title="Chỉ người được cấp quyền mới xem và đăng bài"
      description="Tắt: mọi thành viên xem và đăng bài được. Bật: cần quyền Xem bảng tin và Đăng bài trong Phân quyền; cấp quyền cho vai trò trước khi bật."
      read={readMemberAccess}
      toPatch={patchMemberAccess}
    />
  );
}

function SettingSwitch({
  title,
  description,
  read,
  toPatch,
}: {
  readonly title: string;
  readonly description: string;
  readonly read: (settings: SocialSettings) => boolean;
  readonly toPatch: (value: boolean) => UpdateSocialSettingsRequest;
}) {
  const [value, setValue] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    loadSettings()
      .then((settings) => alive && setValue(read(settings)))
      .catch(
        (cause) =>
          alive && setError(errorMessage(cause, 'Không tải được cài đặt.')),
      );
    return () => {
      alive = false;
    };
  }, [read]);

  const toggle = async () => {
    if (value === undefined) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await updateSettings(toPatch(!value));
      setValue(read(next));
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cài đặt.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={extras.settingBox}>
      <div className={extras.settingText}>
        <strong>{title}</strong>
        <span>{description}</span>
        {error ? (
          <span role="alert" style={{ color: 'var(--ep-danger)' }}>
            {error}
          </span>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        className={extras.switch}
        aria-checked={value === true}
        aria-label={title}
        disabled={busy || value === undefined}
        onClick={() => void toggle()}
      />
    </div>
  );
}

function ReviewList({ onDecided }: { readonly onDecided: () => void }) {
  const fetchPage = useCallback(
    (cursor?: string) => loadModerationPosts(cursor),
    [],
  );
  return (
    <PostList
      fetchPage={fetchPage}
      keep={isAwaiting}
      emptyTitle="Không có bài nào chờ duyệt"
      renderActions={(post, actions) => (
        <ReviewActions post={post} actions={actions} onDecided={onDecided} />
      )}
    />
  );
}

function MineList({
  status,
  onChanged,
}: {
  readonly status: 'pending' | 'rejected';
  readonly onChanged: () => void;
}) {
  const fetchPage = useCallback(
    (cursor?: string) => loadMyPosts(status, cursor),
    [status],
  );
  return (
    <PostList
      key={status}
      fetchPage={fetchPage}
      keep={status === 'pending' ? isPending : isRejected}
      onCountChange={onChanged}
      emptyTitle={
        status === 'pending'
          ? 'Bạn không có bài nào đang chờ duyệt'
          : 'Bạn không có bài nào bị từ chối'
      }
      renderActions={
        status === 'rejected'
          ? (post, actions) =>
              post.capabilities.canEdit ? (
                <div className={extras.itemActions}>
                  <span style={{ flex: 1 }} />
                  <button
                    type="button"
                    className={`${styles.buttonSmall} ${styles.buttonSmallPrimary}`}
                    onClick={() => actions.edit(post)}
                  >
                    Sửa và gửi lại
                  </button>
                </div>
              ) : null
          : undefined
      }
    />
  );
}

function ReviewActions({
  post,
  actions,
  onDecided,
}: {
  readonly post: SocialPost;
  readonly actions: PostListActions;
  readonly onDecided: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  if (!post.capabilities.canModerate) return null;

  const approve = async () => {
    setBusy(true);
    try {
      actions.update(await approvePost(post.id));
      onDecided();
    } catch (cause) {
      actions.fail(errorMessage(cause, 'Không duyệt được bài.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={extras.itemActions}>
      <span className={styles.muted}>
        Bài của {post.author.name} đang chờ quyết định.
      </span>
      <span style={{ flex: 1 }} />
      <button
        type="button"
        className={styles.buttonSmall}
        disabled={busy}
        onClick={() => setRejecting(true)}
      >
        <X size={13} /> Từ chối
      </button>
      <button
        type="button"
        className={`${styles.buttonSmall} ${styles.buttonSmallPrimary}`}
        disabled={busy}
        onClick={() => void approve()}
      >
        <Check size={13} /> {busy ? 'Đang duyệt…' : 'Duyệt bài'}
      </button>
      {rejecting ? (
        <RejectDialog
          post={post}
          onClose={() => setRejecting(false)}
          onRejected={(saved) => {
            setRejecting(false);
            actions.update(saved);
            onDecided();
          }}
        />
      ) : null}
    </div>
  );
}

function RejectDialog({
  post,
  onClose,
  onRejected,
}: {
  readonly post: SocialPost;
  readonly onClose: () => void;
  readonly onRejected: (post: SocialPost) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async () => {
    const text = reason.trim();
    if (!text) {
      setError('Hãy nhập lý do từ chối để tác giả biết cách chỉnh sửa.');
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      onRejected(await rejectPost(post.id, text));
    } catch (cause) {
      setError(errorMessage(cause, 'Không từ chối được bài.'));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      danger
      title="Từ chối bài viết"
      submitLabel="Từ chối bài"
      submittingLabel="Đang gửi…"
      submitting={busy}
      submitDisabled={!reason.trim()}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <label className={styles.field}>
        <span className={styles.fieldLabel}>
          Lý do từ chối<span className={styles.fieldRequired}> *</span>
        </span>
        <textarea
          className={extras.textArea}
          value={reason}
          maxLength={SOCIAL_REJECT_REASON_MAX}
          placeholder={`Giải thích cho ${post.author.name} vì sao bài chưa được đăng`}
          onChange={(event) => setReason(event.target.value)}
        />
        <span className={styles.fieldHint}>
          {reason.length}/{SOCIAL_REJECT_REASON_MAX} ký tự. Tác giả sẽ thấy lý do này.
        </span>
      </label>
    </Dialog>
  );
}

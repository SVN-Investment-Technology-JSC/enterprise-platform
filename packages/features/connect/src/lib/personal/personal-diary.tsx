'use client';

import { CONNECT_DIARY_VISIBILITY_LABELS, type ConnectDiaryComment, type ConnectDiaryPost, type ConnectDiaryVisibility } from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { Heart, Image as ImageIcon, Lock, MessageCircle, Notebook, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { personalApi } from './personal-api';
import { PersonalAvatar, PersonalTop, personalErrorText } from './personal-parts';
import p from './personal.module.css';

const when = (iso: string) => new Date(iso).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function Comments({ post, onCount }: { readonly post: ConnectDiaryPost; readonly onCount: (n: number) => void }) {
  const [items, setItems] = useState<ConnectDiaryComment[]>();
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  useEffect(() => {
    personalApi.comments(post.id).then(setItems).catch((cause: unknown) => setError(personalErrorText(cause, 'Không tải được bình luận.')));
  }, [post.id]);
  const add = () => {
    if (!text.trim()) return;
    personalApi.addComment(post.id, text.trim()).then((list) => { setItems(list); setText(''); onCount(list.length); }).catch((cause: unknown) => setError(personalErrorText(cause, 'Không gửi được bình luận.')));
  };
  return (
    <div style={{ marginTop: 6 }}>
      {items?.map((c) => (
        <div key={c.id} className={p.mut} style={{ margin: '2px 0' }}>
          <b style={{ color: 'inherit' }}>{c.author.displayName}</b>: {c.body}{' '}
          {c.mine || post.mine ? <button type="button" className={p.link} onClick={() => void personalApi.deleteComment(post.id, c.id).then(() => { const next = (items ?? []).filter((x) => x.id !== c.id); setItems(next); onCount(next.length); })}>Xoá</button> : null}
        </div>
      ))}
      <div style={{ display: 'flex', gap: 6 }}>
        <input className={p.input} aria-label="Viết bình luận" placeholder="Viết bình luận…" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <button type="button" className={`${p.btn} ${p.btnSm}`} onClick={add} disabled={!text.trim()}>Gửi</button>
      </div>
      {error ? <p className={p.err}>{error}</p> : null}
    </div>
  );
}

function PostView({ post, onChanged, onDeleted }: { readonly post: ConnectDiaryPost; readonly onChanged: (post: ConnectDiaryPost) => void; readonly onDeleted: () => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const run = (work: Promise<ConnectDiaryPost | void>) => void work.then((value) => (value ? onChanged(value) : onDeleted())).catch((cause: unknown) => setError(personalErrorText(cause, 'Không thực hiện được.')));
  return (
    <article className={p.post} aria-label={`Bài của ${post.author.displayName}`}>
      <div className={p.postHead}>
        <PersonalAvatar name={post.author.displayName} url={post.author.avatarUrl} seed={post.author.id} />
        <span className={p.rowText}>
          <span><b>{post.author.displayName}</b><span className={`${p.tag} ${post.visibility === 'private' ? '' : p.tagE}`}>{post.visibility === 'private' ? <Lock size={11} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> : <Users size={11} aria-hidden="true" style={{ verticalAlign: 'middle' }} />}{' '}{CONNECT_DIARY_VISIBILITY_LABELS[post.visibility]}</span></span>
          <span className={p.mut}>{when(post.createdAt)}</span>
        </span>
        {post.mine ? (
          <>
            <button type="button" className={p.link} onClick={() => run(personalApi.updatePost(post.id, { visibility: post.visibility === 'private' ? 'community' : 'private' }))}>
              {post.visibility === 'private' ? 'Chia sẻ cộng đồng' : 'Chuyển riêng tư'}
            </button>
            <button type="button" className={p.link} style={{ color: '#dc2626' }} onClick={() => run(personalApi.deletePost(post.id))}>Xoá</button>
          </>
        ) : null}
      </div>
      {post.body ? <p className={p.postBody}>{post.body}</p> : null}
      {post.images.length > 0 ? (
        <div className={p.images}>
          {post.images.map((image) => (image.url ? <img key={image.id} src={image.url} alt="" loading="lazy" /> : null))}
        </div>
      ) : null}
      <div className={p.actions}>
        <button type="button" className={p.link} aria-pressed={post.likedByMe} onClick={() => run(personalApi.like(post.id, !post.likedByMe))}>{post.likedByMe ? <Heart size={14} fill="currentColor" aria-hidden="true" style={{ verticalAlign: 'middle', color: '#dc2626' }} /> : <Heart size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} />} Thích {post.likeCount > 0 ? post.likeCount : ''}</button>
        <button type="button" className={p.link} aria-expanded={open} onClick={() => setOpen(!open)}><MessageCircle size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Bình luận {post.commentCount > 0 ? post.commentCount : ''}</button>
      </div>
      {open ? <Comments post={post} onCount={(n) => onChanged({ ...post, commentCount: n })} /> : null}
      {error ? <p className={p.err}>{error}</p> : null}
    </article>
  );
}

/** Ô viết nhật ký: chữ + ảnh, "Riêng tư" (chỉ mình) / "Cộng đồng" (bạn bè thấy); chưa chọn thì theo Cài đặt › Quyền riêng tư (`diaryDefaultVisibility`). */
function Composer({ maxImages, onPosted }: { readonly maxImages: number; readonly onPosted: (post: ConnectDiaryPost) => void }) {
  const [text, setText] = useState('');
  const [visibility, setVisibility] = useState<ConnectDiaryVisibility | ''>('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);
  const post = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const mediaIds: string[] = [];
      for (const file of files) mediaIds.push(await personalApi.uploadImage(file));
      const created = await personalApi.createPost({ body: text, ...(visibility ? { visibility } : {}), mediaIds });
      setText('');
      setFiles([]);
      onPosted(created);
    } catch (cause) {
      setError(personalErrorText(cause, 'Không đăng được bài.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={p.card}>
      <textarea className={p.textarea} aria-label="Viết nhật ký" placeholder="Hôm nay của bạn thế nào?" maxLength={5000} value={text} onChange={(e) => setText(e.target.value)} />
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchableSelect
          style={{ display: 'inline-flex', width: 200, verticalAlign: 'middle' }}
          height={30}
          dropdownMinWidth={200}
          searchInDropdown
          hideDropdownSearch
          clearable={false}
          options={[
            { value: '', label: 'Theo cài đặt riêng tư' },
            { value: 'private', label: 'Riêng tư (chỉ mình)' },
            { value: 'community', label: 'Cộng đồng (bạn bè)' },
          ]}
          value={visibility}
          onChange={(v) => setVisibility(v as ConnectDiaryVisibility | '')}
        />
        {maxImages > 0 ? <button type="button" className={p.link} onClick={() => picker.current?.click()}><ImageIcon size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Ảnh{files.length ? ` (${files.length})` : ''}</button> : null}
        <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, maxImages))} />
        <button type="button" className={`${p.btn} ${p.btnSm}`} style={{ marginLeft: 'auto' }} disabled={busy || (!text.trim() && files.length === 0)} onClick={() => void post()}>{busy ? 'Đang đăng…' : 'Đăng'}</button>
      </div>
      {error ? <p className={p.err} role="alert">{error}</p> : null}
    </div>
  );
}

/** "Nhật ký cá nhân" (sơ đồ Cá nhân → Riêng tư hoặc cộng đồng): bảng tin của bạn bè + nhật ký của tôi. Thích và bình luận (gọn). */
export function PersonalDiary({ maxImages, onBack }: { readonly maxImages: number; readonly onBack: () => void }) {
  const [scope, setScope] = useState<'feed' | 'mine'>('feed');
  const [items, setItems] = useState<ConnectDiaryPost[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const load = useCallback((before?: string) => {
    personalApi
      .diary({ scope, ...(before ? { before } : {}) })
      .then((page) => {
        setItems((old) => (before ? [...old, ...page.items] : [...page.items]));
        setNext(page.nextBefore);
      })
      .catch((cause: unknown) => setError(personalErrorText(cause, 'Không tải được nhật ký.')));
  }, [scope]);
  useEffect(() => load(), [load]);
  return (
    <div className={p.root}>
      <PersonalTop title="Nhật ký cá nhân" onBack={onBack} />
      <div className={p.body}>
        <div className={p.seg} role="tablist">
          <button type="button" role="tab" aria-selected={scope === 'feed'} className={scope === 'feed' ? p.segOn : ''} onClick={() => setScope('feed')}><Users size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Cộng đồng</button>
          <button type="button" role="tab" aria-selected={scope === 'mine'} className={scope === 'mine' ? p.segOn : ''} onClick={() => setScope('mine')}><Notebook size={14} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> Của tôi</button>
        </div>
        <Composer maxImages={maxImages} onPosted={(post) => setItems((old) => [post, ...old])} />
        {error ? <p className={p.err} role="alert">{error}</p> : null}
        {items.map((post) => (
          <PostView key={post.id} post={post} onChanged={(value) => setItems((old) => old.map((x) => (x.id === value.id ? value : x)))} onDeleted={() => setItems((old) => old.filter((x) => x.id !== post.id))} />
        ))}
        {items.length === 0 && !error ? <p className={p.mut}>{scope === 'feed' ? 'Chưa có bài nào của bạn bè ở chế độ Cộng đồng.' : 'Bạn chưa viết nhật ký.'}</p> : null}
        {next ? <button type="button" className={`${p.btn} ${p.btnO}`} onClick={() => load(next)}>Xem thêm</button> : null}
        <p className={p.mut}>Bài “Riêng tư” chỉ mình bạn thấy. Bài “Cộng đồng” chỉ bạn bè thấy. Doanh nghiệp và nhân viên ERP không xem được nhật ký.</p>
      </div>
    </div>
  );
}

'use client';

import { AppIcon, AssistantAvatar, useAssistantIdentity, useBrandSlot, useRealtimeStatus } from '@enterprise-platform/shared-ui';
import { BellRing, Bot, Briefcase, CheckCircle2, Headset, Maximize2, MessageCircle, Minimize2, Settings, ShieldAlert, Wifi, WifiOff, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { AssistantPane, useAssistantAvailable } from './assistant-pane';
import { useChat } from './chat-context';
import { refreshServerSettings, setHidePresence, setHideReadReceipts, useServerChatSettings } from './chat-server-settings';
import styles from './chat.module.scss';
import { ConversationList } from './conversation-list';
import { requestDesktopPermission, updateChatSettings, useChatSettings } from './desktop-notify';
import { CreateGroupDialog } from './group-dialog';
import { ListResizer, useListWidth } from './list-resizer';
import { PanelResizer, usePanelSize } from './panel-resizer';
import { useChatExtraTab } from './chat-extra-tab.client';
import { useListSegment } from './chat-list-segment';
import { usePeople } from './people-directory';
import { ThreadView } from './thread-view';
import { WorkInboxList } from './work-inbox-list';
import { WorkThreadView } from './work-thread-view';

function NotificationBar() {
  const { settings, permission } = useChatSettings();
  const { push } = useChat();
  if (permission === 'unsupported') return null;
  if (permission === 'denied')
    return (
      <div className={`${styles.notifyBar} ${styles.notifyBarWarn}`} role="status">
        <ShieldAlert aria-hidden="true" />
        Trình duyệt đang chặn thông báo. Mở biểu tượng ổ khoá trên thanh địa chỉ để cho phép.
      </div>
    );
  if (permission === 'granted' && settings.desktop)
    return (
      <div className={`${styles.notifyBar} ${styles.notifyBarOk}`} role="status">
        <CheckCircle2 aria-hidden="true" />
        {push === 'active' ? 'Đã bật thông báo Windows, kể cả khi đóng tab ERP' : 'Đã bật thông báo Windows'}
      </div>
    );
  return (
    <div className={styles.notifyBar}>
      <BellRing aria-hidden="true" />
      Nhận thông báo Windows khi có tin nhắn mới.
      <button
        type="button"
        className={styles.linkButton}
        onClick={() => (permission === 'granted' ? updateChatSettings({ desktop: true }) : void requestDesktopPermission())}
      >
        Bật thông báo
      </button>
    </div>
  );
}

/** `accountOnly`: chỉ cài đặt theo tài khoản (trang chat riêng/trợ lý: thông báo do ứng dụng tự lo nên không có mục thông báo trình duyệt). */
function SettingsPopover({ onClose, accountOnly = false }: { onClose: () => void; accountOnly?: boolean }) {
  const { settings, permission } = useChatSettings();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element;
      // Bấm đúng nút bánh răng khi hộp đang mở: để nút tự đóng hộp (không đóng trước rồi nút mở lại).
      if (ref.current && !ref.current.contains(target) && !target.closest?.('button[aria-label="Cài đặt chat"]')) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [onClose]);
  const desktopOn = settings.desktop && permission === 'granted';
  const server = useServerChatSettings();
  // Cài đặt theo tài khoản (ẩn trạng thái đã xem / hoạt động) lấy từ máy chủ mỗi lần mở hộp.
  useEffect(() => {
    void refreshServerSettings();
  }, []);
  return (
    <div ref={ref} className={`${styles.popover} ${styles.settings}`} role="dialog" aria-label="Cài đặt chat">
      <p className={styles.settingsTitle}>Cài đặt chat</p>
      {accountOnly ? null : (
      <>
      <div className={styles.toggleRow}>
        <span>
          Thông báo Windows
          {permission === 'denied' ? <small>Trình duyệt đang chặn thông báo của trang này.</small> : null}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={desktopOn}
          aria-label="Thông báo Windows"
          className={styles.switch}
          disabled={permission === 'denied' || permission === 'unsupported'}
          onClick={() => {
            if (desktopOn) updateChatSettings({ desktop: false });
            else if (permission === 'granted') updateChatSettings({ desktop: true });
            else void requestDesktopPermission();
          }}
        />
      </div>
      <div className={styles.toggleRow}>
        <span>
          Âm báo
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.sound}
          aria-label="Âm báo"
          className={styles.switch}
          onClick={() => updateChatSettings({ sound: !settings.sound })}
        />
      </div>
      </>
      )}
      <div className={styles.toggleRow}>
        <span>Ẩn trạng thái đã xem</span>
        <button
          type="button"
          role="switch"
          aria-checked={server.settings.hideReadReceipts}
          aria-label="Ẩn trạng thái đã xem"
          className={styles.switch}
          disabled={!server.loaded || server.saving}
          onClick={() => void setHideReadReceipts(!server.settings.hideReadReceipts)}
        />
      </div>
      <div className={styles.toggleRow}>
        <span>Ẩn trạng thái hoạt động</span>
        <button
          type="button"
          role="switch"
          aria-checked={server.settings.hidePresence}
          aria-label="Ẩn trạng thái hoạt động"
          className={styles.switch}
          disabled={!server.loaded || server.saving}
          onClick={() => void setHidePresence(!server.settings.hidePresence)}
        />
      </div>
      {server.error ? (
        <p className={styles.settingsError} role="alert">
          {server.error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Khung chat: tiêu đề, thanh thông báo Windows, cột danh sách và cuộc đang mở.
 *
 * `variant="page"` là trang chat riêng (`/desktop/chat`, cửa sổ chat của trợ lý máy tính): chiếm trọn cửa sổ, không có tiêu đề nổi,
 * nút đóng/phóng to, phím Esc hay thanh xin quyền thông báo; hai tab mang tên "Chat" / "Chat công việc" (tab Chat có tab con Nội bộ | Khách hàng). `tabs={false}` ẩn
 * luôn thanh tab (app vẽ tab của nó và đổi tab qua cầu nối), chỉ còn nội dung của tab đang chọn.
 */
export function ChatPanel({ hidden = false, variant = 'floating', tabs: showTabs = true }: { hidden?: boolean; variant?: 'floating' | 'page'; tabs?: boolean }) {
  const { me, conversations, activeId, setActiveId, setOpen, open, upsert, tab, setTab, work, activeWorkId, setActiveWorkId, unreadMessages, unreadWork, external } = useChat();
  const page = variant === 'page';
  // Trang riêng: "đang hiện" theo cửa sổ (do ChatProvider quyết), không theo thuộc tính `hidden` của khung nổi.
  const shown = page ? open : !hidden;
  const { people, byId } = usePeople();
  const connected = useRealtimeStatus();
  const chatBrand = useBrandSlot('module.chat');
  // Mở khung chat lên ở cỡ thu nhỏ (~70% màn hình); bấm Phóng to mới mở rộng.
  const [expanded, setExpanded] = useState(false);
  // Cỡ khung nổi do người dùng kéo (null = mặc định); chỉ áp ở chế độ thu nhỏ, phóng to vẫn gần kín màn hình.
  const [panelSize, setPanelSize] = usePanelSize();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  // Tab bổ sung (Khách hàng) do nơi khác đăng ký; không có thì mọi thứ như cũ.
  const extraTab = useChatExtraTab();
  const [extraOpen, setExtraOpen] = useState(false);
  const extraActive = Boolean(extraTab) && extraOpen;
  // Hội thoại ngoài (khách của mình) chen vào danh sách Tin nhắn; mở một mục thì khung bên phải là `Thread` của nguồn đó. Dữ liệu (tải, realtime, số chưa đọc,
  // mục đang mở) nằm ở ChatProvider để biểu tượng chat đếm được cả khi khung đóng.
  const { source: listSource, items: externalItems, activeId: activeExternal, open: openExternal, close: closeExternal, reload: reloadExternal, viewer } = external;
  const active = activeExternal ? null : (conversations.find((conversation) => conversation.id === activeId) ?? null);
  // Tab con "Nội bộ | Khách hàng" của cột danh sách: chỉ khi có nguồn khách (chưa có/mất nguồn thì coi như Nội bộ, không hiện thanh tab con).
  const [savedSegment, setSegment] = useListSegment();
  const segment = listSource ? savedSegment : 'internal';
  // Danh sách theo cuộc đang mở: mở hội thoại khách (bấm thông báo, liên kết, app gửi "open") thì sang tab Khách hàng, mở cuộc nội bộ thì sang Nội bộ.
  // Chỉ chạy khi cuộc đang mở ĐỔI (kể cả lúc dựng), không chạy lại khi nguồn khách vừa nạp xong, nên tự bấm đổi tab con trong lúc một cuộc đang mở
  // không bị kéo ngược lại và tab đã nhớ không bị ghi đè lúc mở trang.
  const activeInternalId = active?.id ?? null;
  useEffect(() => {
    if (activeExternal) setSegment('customers');
  }, [activeExternal, setSegment]);
  useEffect(() => {
    if (activeInternalId) setSegment('internal');
  }, [activeInternalId, setSegment]);
  // Mặc định như trước khi có thanh kéo: khung nổi 312px, trang riêng 300px (người dùng tự nới bằng thanh kéo).
  const defaultListWidth = page ? 300 : 312;
  const [listWidth, setListWidth] = useListWidth(defaultListWidth);
  const assistantAvailable = useAssistantAvailable();
  const assistant = useAssistantIdentity();
  const assistantTab = assistantAvailable && tab === 'assistant';
  // Khung Trợ lý dựng khi mở tab lần đầu rồi giữ (đổi tab chỉ ẩn) để không mất cuộc trò chuyện với Trợ lý.
  const [assistantMounted, setAssistantMounted] = useState(false);
  useEffect(() => {
    if (assistantTab && shown) setAssistantMounted(true);
  }, [assistantTab, shown]);
  const workTab = work.available && tab === 'work';
  // Trang riêng mà app chọn tab "Chat công việc" khi tài khoản không có chat công việc: báo rõ thay vì lặng lẽ hiện chat nội bộ.
  const workUnavailable = page && tab === 'work' && !work.available;
  const activeWork = activeWorkId ? work.find(activeWorkId) : undefined;
  // Số chưa đọc riêng của từng tab (huy hiệu trên tab); chấm đỏ của biểu tượng chat là tổng của cả hai (cùng một nguồn, xem ChatProvider).
  const messagesUnread = unreadMessages;
  const workUnread = unreadWork;
  const myId = me.userId.toLowerCase();

  const nameOf = useCallback(
    (userId: string) => (userId.toLowerCase() === myId ? 'Bạn' : (byId.get(userId.toLowerCase())?.fullName ?? 'Người dùng')),
    [byId, myId],
  );

  // Mở khung lần đầu mà chưa chọn cuộc nào: mở cuộc chung toàn công ty (màn hình rộng). Đang nhớ tab con Khách hàng thì để trống, chờ chọn khách
  // (xét tab đã nhớ chứ không xét `segment`: nguồn khách nạp sau, không để lúc chưa nạp lỡ mở cuộc chung rồi kéo tab con về Nội bộ).
  useEffect(() => {
    if (!shown || activeId || activeExternal || conversations.length === 0 || workTab || workUnavailable || assistantTab || savedSegment === 'customers') return;
    // Màn hẹp (một cột) thì để danh sách hiện trước. Ngưỡng một cột: khung nổi 720px, trang riêng 560px (xem chat.module.scss).
    if (typeof window !== 'undefined' && window.matchMedia?.(page ? '(max-width: 559px)' : '(max-width: 720px)').matches) return;
    setActiveId(conversations[0].id);
  }, [activeExternal, activeId, assistantTab, conversations, page, savedSegment, shown, setActiveId, workTab, workUnavailable]);

  // Esc đóng khung (bảng nổi bên trong tự chặn Esc trước khi tới đây).
  useEffect(() => {
    if (hidden || page) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hidden, page, setOpen]);

  const messagesTab = !workTab && !workUnavailable && !assistantTab && !extraActive;
  const tabBar = work.available || page || assistantAvailable || extraTab ? (
    <div className={styles.tabs} role="tablist" aria-label="Loại trò chuyện">
      <button
        type="button"
        role="tab"
        aria-selected={messagesTab}
        className={messagesTab ? `${styles.tab} ${styles.tabActive}` : styles.tab}
        onClick={() => {
          setExtraOpen(false);
          setTab('messages');
        }}
      >
        <MessageCircle size={15} aria-hidden="true" />
        Chat
        {messagesUnread > 0 ? <span className={styles.tabBadge}>{messagesUnread > 99 ? '99+' : messagesUnread}</span> : null}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={(workTab || workUnavailable) && !extraActive}
        className={(workTab || workUnavailable) && !extraActive ? `${styles.tab} ${styles.tabActive}` : styles.tab}
        onClick={() => {
          setExtraOpen(false);
          setTab('work');
        }}
      >
        <Briefcase size={15} aria-hidden="true" />
        {page ? 'Chat công việc' : 'Dự án & Công việc'}
        {workUnread > 0 ? <span className={styles.tabBadge}>{workUnread > 99 ? '99+' : workUnread}</span> : null}
      </button>
      {assistantAvailable ? (
        <button
          type="button"
          role="tab"
          aria-selected={assistantTab && !extraActive}
          className={assistantTab && !extraActive ? `${styles.tab} ${styles.tabActive}` : styles.tab}
          onClick={() => {
            setExtraOpen(false);
            setTab('assistant');
          }}
        >
          <AssistantAvatar src={assistant.avatarUrl} size={16} fallback={<Bot size={15} aria-hidden="true" />} />
          <span className={styles.tabLabel}>{assistant.name}</span>
        </button>
      ) : null}
      {extraTab ? (
        <button type="button" role="tab" aria-selected={extraActive} className={extraActive ? `${styles.tab} ${styles.tabActive}` : styles.tab} onClick={() => setExtraOpen(true)}>
          {extraTab.icon ?? <Briefcase size={15} aria-hidden="true" />}
          {extraTab.label}
          {(extraTab.unread ?? 0) > 0 ? <span className={styles.tabBadge}>{(extraTab.unread ?? 0) > 99 ? '99+' : extraTab.unread}</span> : null}
        </button>
      ) : null}
    </div>
  ) : null;

  return (
    <div
      className={[styles.panel, expanded && !page ? styles.panelExpanded : '', page ? styles.panelPage : '', page && !showTabs ? styles.panelEmbed : ''].filter(Boolean).join(' ')}
      hidden={page ? undefined : hidden}
      style={!page && panelSize ? ({ '--chat-w': `${panelSize.w}px`, '--chat-h': `${panelSize.h}px` } as CSSProperties) : undefined}
      role={page ? 'main' : 'dialog'}
      aria-label={page ? (assistantTab ? assistant.name : tab === 'work' ? 'Chat công việc' : 'Chat') : 'Chat'}
    >
      {page || expanded ? null : <PanelResizer onChange={setPanelSize} />}
      {page ? null : (
      <header className={styles.header}>
        <span className={chatBrand.hasCustom ? `${styles.headerIcon} ${styles.headerIconFilled}` : styles.headerIcon} aria-hidden="true">
          <AppIcon slot="module.chat" fallback={MessageCircle} />
        </span>
        <h2 className={styles.headerTitle}>Chat</h2>
        <span
          className={connected ? styles.connection : `${styles.connection} ${styles.connectionOff}`}
          title={connected ? 'Đang kết nối thời gian thực' : 'Mất kết nối thời gian thực, đang thử lại'}
        >
          {connected ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" />}
          <span>{connected ? 'Trực tuyến' : 'Đang kết nối lại'}</span>
        </span>
        <div className={styles.headerActions}>
          <button
            type="button"
            className={settingsOpen ? `${styles.iconButton} ${styles.iconButtonActive}` : styles.iconButton}
            aria-label="Cài đặt chat"
            title="Cài đặt chat"
            onClick={() => setSettingsOpen((value) => !value)}
          >
            <Settings aria-hidden="true" />
          </button>
          <button
            type="button"
            className={styles.iconButton}
            aria-label={expanded ? 'Thu nhỏ khung chat' : 'Phóng to khung chat'}
            title={expanded ? 'Thu nhỏ' : 'Phóng to'}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
          </button>
          <button type="button" className={styles.iconButton} aria-label="Đóng khung chat" title="Đóng" onClick={() => setOpen(false)}>
            <X aria-hidden="true" />
          </button>
        </div>
        {settingsOpen ? <SettingsPopover onClose={() => setSettingsOpen(false)} /> : null}
      </header>
      )}
      {page ? null : <NotificationBar />}
      {page && !showTabs ? null : tabBar}
      {assistantMounted ? <AssistantPane hidden={!assistantTab || extraActive} onClose={page ? undefined : () => setOpen(false)} /> : null}
      {extraActive && extraTab ? (
        <div className={`${styles.body} ${styles.bodySingle}`} data-chat-extra-tab={extraTab.key}>
          {extraTab.render({ meId: me.userId })}
        </div>
      ) : assistantTab ? null : workUnavailable ? (
        <div className={`${styles.body} ${styles.bodySingle}`}>
          <section className={styles.thread}>
            <div className={styles.empty} role="status">
              <Briefcase aria-hidden="true" />
              <strong>{work.loaded ? 'Chưa có chat công việc' : 'Đang tải…'}</strong>
            </div>
          </section>
        </div>
      ) : (
      // Khoá theo tab: đổi Nội bộ ↔ Công việc thì phần thân dựng lại (hai tab vốn là hai danh sách khác nhau), trong trợ lý thì hiện mờ dần.
      <div
        key={workTab ? 'work' : 'internal'}
        className={[styles.body, (workTab ? activeWorkId : active || activeExternal) ? styles.bodyThreadOpen : '', styles.bodyResizable].filter(Boolean).join(' ')}
        style={{ '--chat-list-w': `${listWidth}px` } as CSSProperties}
      >
        {workTab ? (
          <WorkInboxList />
        ) : (
          <ConversationList
            people={people}
            nameOf={nameOf}
            onCreateGroup={() => setCreating(true)}
            onOpenSettings={page ? () => setSettingsOpen((value) => !value) : undefined}
            external={
              listSource
                ? {
                    items: segment === 'customers' ? (external.listItems ?? externalItems) : externalItems,
                    activeId: activeExternal,
                    filter: listSource.Filter ? <listSource.Filter onChanged={reloadExternal} me={viewer} /> : undefined,
                    onOpen: openExternal,
                    renderToolbar: listSource.Toolbar ? (menuItems) => (listSource.Toolbar ? <listSource.Toolbar onOpen={openExternal} onChanged={reloadExternal} me={viewer} menuItems={menuItems} /> : null) : undefined,
                    actions: listSource.actions,
                    update: external.update,
                    onChanged: reloadExternal,
                    viewer,
                    ...(listSource.renderAvatar ? { renderAvatar: listSource.renderAvatar } : {}),
                    ...(listSource.search ? { search: listSource.search } : {}),
                  }
                : undefined
            }
            segments={
              listSource
                ? {
                    active: segment,
                    onChange: setSegment,
                    // Số của tab Tin nhắn (provider) đã gồm tin khách: tách ra cho từng tab con.
                    unread: { internal: Math.max(0, messagesUnread - external.unread), customers: external.unread },
                  }
                : undefined
            }
          />
        )}
        <ListResizer width={listWidth} onChange={setListWidth} defaultWidth={defaultListWidth} />
        {workTab ? (
          activeWorkId ? (
            <WorkThreadView key={activeWorkId} workItemId={activeWorkId} item={activeWork} onBack={() => setActiveWorkId(null)} />
          ) : (
            <section className={styles.thread}>
              <div className={styles.empty}>
                <Briefcase aria-hidden="true" />
                <strong>Chọn một công việc</strong>
                Trao đổi của các công việc trong dự án bạn tham gia hiện ở cột bên trái; nhắn nhanh ngay tại đây.
              </div>
            </section>
          )
        ) : activeExternal && listSource ? (
          <listSource.Thread key={`external:${activeExternal}`} id={activeExternal} me={viewer} onBack={closeExternal} onChanged={reloadExternal} onOpen={openExternal} />
        ) : active ? (
          <ThreadView key={active.id} conversation={active} onBack={() => setActiveId(null)} />
        ) : segment === 'customers' ? (
          <section className={styles.thread}>
            <div className={styles.empty}>
              <Headset aria-hidden="true" />
              <strong>Chọn một khách hàng</strong>
            </div>
          </section>
        ) : (
          <section className={styles.thread}>
            <div className={styles.empty}>
              <AppIcon slot="module.chat" fallback={MessageCircle} />
              <strong>Chọn một cuộc trò chuyện</strong>
              Hoặc chọn một người ở cột bên trái để bắt đầu nhắn tin.
            </div>
          </section>
        )}
      </div>
      )}
      {page && settingsOpen ? <SettingsPopover accountOnly onClose={() => setSettingsOpen(false)} /> : null}
      {creating ? (
        <CreateGroupDialog
          me={me.userId}
          people={people}
          onClose={() => setCreating(false)}
          onCreated={(conversation) => {
            setCreating(false);
            upsert(conversation);
            setActiveId(conversation.id);
          }}
        />
      ) : null}
    </div>
  );
}

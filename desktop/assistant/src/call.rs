//! Cuộc gọi trong trợ lý (phần thuần, có test). Cuộc gọi chạy NGAY TRONG trang `/desktop/chat` (WebView2 của khung, chế độ `embedded` của web);
//! app không vẽ gì của cuộc gọi, chỉ lo để trang đó luôn sống, luôn nghe được và nổi lên đúng lúc:
//!
//! - [`BROWSER_ARGS`]: cờ của trình duyệt WebView2 (tự phát chuông/tiếng không cần cú bấm, trang ẩn không bị hãm hẹn giờ/hạ ưu tiên).
//! - [`CallWatch`]: theo dõi tin cầu nối `{type:'call', state}` của trang chat để biết lúc nào đổ chuông (nổi khung lên trên cùng ở đúng trang chat),
//!   lúc nào đang gọi (giữ máy thức, giữ trang chat ở mức bộ nhớ bình thường, nút Đóng chỉ thu nhỏ), lúc nào hết.
//! - [`may_wake`] + [`WAKE_REALTIME_JS`]: máy vừa thức dậy / đổi mạng thì bảo trang chat nối lại realtime NGAY (không chờ hết hạn ping ~45 giây),
//!   để cuộc gọi đến sau đó đổ chuông kịp. Không bao giờ làm khi đang đổ chuông hay đang gọi (ngắt socket lúc đó là rời cuộc gọi).
//! - [`retry_delay`]: trang chat không tải được (mất mạng lúc bật máy...) thì tự thử lại, không chờ người dùng bấm "Thử lại".
//!
//! Xem docs/desktop-assistant.md mục 5m.

use std::time::Duration;

use crate::chat::CallBridgeState;

/// Cờ dòng lệnh cho trình duyệt WebView2 của app.
///
/// MỌI WebView dùng chung thư mục dữ liệu (`%LOCALAPPDATA%\SVN ERP Assistant\webview`) PHẢI mang đúng chuỗi này: WebView2 từ chối tạo môi trường
/// thứ hai khác cờ trên cùng thư mục khi trình duyệt đang chạy (`ERROR_INVALID_STATE`, 0x8007139F). Đặt chuỗi này là THAY mặc định của wry nên
/// phải giữ lại cờ mặc định của wry:
/// - `--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`: bỏ "mini menu" khi bôi chữ và SmartScreen (mặc định wry).
/// - `--autoplay-policy=no-user-gesture-required` (mặc định wry khi bật autoplay): chuông cuộc gọi (AudioContext tạo lúc có cuộc gọi đến) và
///   tiếng người kia (thẻ `<audio>` của LiveKit) phát được cả khi trang vừa tải lại / vừa tạo ở nền, người dùng chưa bấm gì vào trang.
///
/// Thêm cho cuộc gọi (trang chat thường nằm ẩn: khung ở khay, đang ở khu khác, thu nhỏ):
/// - `IntensiveWakeUpThrottling` (trong `--disable-features`) + `--disable-background-timer-throttling`: trang ẩn vẫn chạy hẹn giờ đúng nhịp.
///   Không có cờ này, trang ẩn quá 5 phút chỉ được thức 1 lần/phút: socket realtime của trang (nơi nhận `call.incoming`) nối lại chậm cả phút
///   sau khi bị ngắt, nhịp tim cuộc gọi trễ.
/// - `--disable-renderer-backgrounding`, `--disable-backgrounding-occluded-windows`: tiến trình của trang không bị hạ ưu tiên khi ẩn/bị che
///   (tiếng không rè, không trễ khi máy đang bận).
///
/// KHÔNG tắt `CalculateNativeWinOcclusion`: trang vẫn biết khi bị che hẳn (đánh dấu đã đọc theo `visibilityState` giữ như cũ).
pub const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,IntensiveWakeUpThrottling \
--autoplay-policy=no-user-gesture-required \
--disable-background-timer-throttling \
--disable-renderer-backgrounding \
--disable-backgrounding-occluded-windows";

/// Tạo môi trường WebView2 lỗi `ERROR_INVALID_STATE` (cờ khác bản đang chạy): thường là trình duyệt của BẢN CŨ chưa tắt hẳn ngay sau khi tự cập
/// nhật (bản cũ chưa có [`BROWSER_ARGS`]). Thử lại vài lần, cách nhau chừng này.
pub const ENV_RETRY_GAP: Duration = Duration::from_millis(700);
pub const ENV_RETRIES: u32 = 4;

/// Lỗi tạo WebView có phải "cờ trình duyệt khác bản đang chạy" không (đáng thử lại sau khi trình duyệt cũ tắt).
pub fn env_mismatch(error: &str) -> bool {
    error.to_ascii_lowercase().contains("8007139f")
}

/// Mở sẵn trang chat ở nền sau khi app chạy / vừa liên kết chừng này (để biểu tượng, khay, realtime của app lên trước).
pub const CHAT_BOOT_DELAY: Duration = Duration::from_secs(3);

/// Trạng thái cuộc gọi của trang chat theo tin cầu nối.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CallPhase {
    #[default]
    Idle,
    /// Có cuộc gọi đến đang đổ chuông (hộp Nhận/Từ chối đang hiện trong trang).
    Ringing,
    /// Đang gọi hoặc đang vào phòng (cả cuộc mình gọi đi lúc chờ người kia bắt máy, cả họp trong khung chat).
    Live,
}

impl CallPhase {
    pub fn label(self) -> &'static str {
        match self {
            CallPhase::Idle => "rảnh",
            CallPhase::Ringing => "đang đổ chuông",
            CallPhase::Live => "đang gọi",
        }
    }
}

/// App cần làm gì khi trạng thái cuộc gọi đổi.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CallChange {
    /// Vừa có cuộc gọi đến: hiện khung ở trang chat (đổi sang khu chat nếu trang chat đang không hiện), nổi trên cùng, đưa lên trước.
    pub ring: bool,
    /// Hết đổ chuông (đã nhận, từ chối, nhỡ, nhận ở máy khác, người gọi huỷ): bỏ "nổi trên cùng" tạm (về theo nút Ghim).
    pub ring_over: bool,
    /// Bắt đầu gọi: giữ máy không ngủ, giữ trang chat ở mức bộ nhớ bình thường.
    pub live: bool,
    /// Hết gọi: cho máy ngủ lại như thường.
    pub live_over: bool,
}

impl CallChange {
    pub fn is_empty(&self) -> bool {
        *self == CallChange::default()
    }
}

/// Theo dõi trạng thái cuộc gọi của trang chat.
#[derive(Debug, Clone, Default)]
pub struct CallWatch {
    phase: CallPhase,
}

impl CallWatch {
    pub fn phase(&self) -> CallPhase {
        self.phase
    }

    /// Đang đổ chuông hoặc đang gọi.
    pub fn busy(&self) -> bool {
        self.phase != CallPhase::Idle
    }

    /// Trang báo trạng thái mới. Báo lại đúng trạng thái đang có thì không làm gì.
    pub fn observe(&mut self, state: CallBridgeState) -> CallChange {
        let next = match state {
            CallBridgeState::Incoming => CallPhase::Ringing,
            CallBridgeState::Active => CallPhase::Live,
            CallBridgeState::Idle => CallPhase::Idle,
        };
        self.go(next)
    }

    /// Trang chat tải lại / về trống / đổi tài khoản: mọi cuộc gọi của trang cũ đã mất (trang mới sẽ tự báo lại nếu còn).
    pub fn reset(&mut self) -> CallChange {
        self.go(CallPhase::Idle)
    }

    fn go(&mut self, next: CallPhase) -> CallChange {
        let before = std::mem::replace(&mut self.phase, next);
        if before == next {
            return CallChange::default();
        }
        CallChange {
            ring: next == CallPhase::Ringing,
            ring_over: before == CallPhase::Ringing,
            live: next == CallPhase::Live,
            live_over: before == CallPhase::Live,
        }
    }
}

/// Hai lần "đánh thức" realtime của trang chat cách nhau ít nhất chừng này: máy thức dậy (Windows có thể báo hai lần liền: tự động + người dùng),
/// đổi địa chỉ mạng (báo thành chùm; máy có VPN/máy ảo có thể báo thường xuyên, mỗi lần đánh thức là một lần nối lại socket nên thưa hơn).
pub const WAKE_GAP_RESUME: Duration = Duration::from_secs(10);
pub const WAKE_GAP_NETWORK: Duration = Duration::from_secs(60);

/// Có được bảo trang chat nối lại realtime ngay không: chỉ khi trang rảnh (đang đổ chuông / đang gọi mà ngắt socket thì máy chủ coi như rời
/// cuộc gọi) và đã đủ lâu kể từ lần đánh thức trước (bất kể lý do).
pub fn may_wake(phase: CallPhase, reason: WakeReason, since_last: Option<Duration>) -> bool {
    let gap = match reason {
        WakeReason::Resume => WAKE_GAP_RESUME,
        WakeReason::Network => WAKE_GAP_NETWORK,
    };
    phase == CallPhase::Idle && since_last.is_none_or(|since| since >= gap)
}

/// Script bảo trang chat nối lại realtime ngay (máy vừa thức dậy / đổi mạng): phát sự kiện `offline` rồi `online` của trình duyệt.
/// - `offline`: engine.io-client (socket realtime của trang, bản 6.x) đóng kết nối đang treo ngay ("network connection lost") thay vì chờ hết hạn
///   ping (tới ~45 giây sau khi máy thức dậy), socket.io tự nối lại sau 0-4 giây (nhịp đầu đã đặt lại).
/// - `online`: trang làm mới phiên (`notification-client.ts`, `onWake`) và nhặt cuộc gọi đang đổ chuông khi nối lại (`useRingingPickup`).
///
/// LiveKit tự kiểm mạng thật trước khi làm gì nên hai sự kiện này vô hại với nó; app không bao giờ chạy script khi đang đổ chuông/đang gọi.
/// Kèm tin `{type:'wake', reason}` cho trang ([`wake_message`]): trang bản mới có thể tự nối lại/nhặt chuông theo tin này.
pub const WAKE_REALTIME_JS: &str = "(function(){try{window.dispatchEvent(new Event('offline'));setTimeout(function(){try{window.dispatchEvent(new Event('online'));}catch(e){}},300);}catch(e){}})();";

/// Lý do đánh thức (ghi nhật ký, gửi trang).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WakeReason {
    /// Máy vừa thức dậy sau khi ngủ.
    Resume,
    /// Windows báo địa chỉ mạng đổi (có mạng lại, đổi Wi-Fi, cắm dây...).
    Network,
}

impl WakeReason {
    pub fn as_str(self) -> &'static str {
        match self {
            WakeReason::Resume => "resume",
            WakeReason::Network => "network",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            WakeReason::Resume => "máy vừa thức dậy",
            WakeReason::Network => "mạng vừa đổi",
        }
    }
}

/// Tin app → trang chat: `{type:'wake', reason:'resume'|'network'}`. Trang chưa biết tin này thì bỏ qua (an toàn với web cũ).
pub fn wake_message(reason: WakeReason) -> String {
    serde_json::json!({ "type": "wake", "reason": reason.as_str() }).to_string()
}

/// Chờ bao lâu trước lần tự thử lại thứ `attempt` (0, 1, 2...) khi trang chat không tải được: 10 s, 20 s, 40 s, rồi mỗi 60 s.
pub fn retry_delay(attempt: u32) -> Duration {
    let secs = 10u64.saturating_mul(1u64 << attempt.min(6));
    Duration::from_secs(secs.min(60))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_args_keep_wry_defaults_and_a_single_disable_features() {
        // Chromium chỉ nhận cờ `--disable-features` CUỐI CÙNG: mọi tính năng tắt phải nằm trong một cờ.
        assert_eq!(BROWSER_ARGS.matches("--disable-features=").count(), 1);
        for feature in ["msWebOOUI", "msPdfOOUI", "msSmartScreenProtection", "IntensiveWakeUpThrottling"] {
            assert!(BROWSER_ARGS.contains(feature), "thiếu {feature}");
        }
        for flag in [
            "--autoplay-policy=no-user-gesture-required",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
        ] {
            assert!(BROWSER_ARGS.split(' ').any(|arg| arg == flag), "thiếu {flag}");
        }
        // Không tắt nhận biết bị che (đánh dấu đã đọc theo visibilityState giữ như cũ), không có khoảng trắng kép.
        assert!(!BROWSER_ARGS.contains("CalculateNativeWinOcclusion"));
        assert!(!BROWSER_ARGS.contains("  "));
        assert!(BROWSER_ARGS.split(' ').all(|arg| arg.starts_with("--")));
    }

    #[test]
    fn env_mismatch_detects_invalid_state() {
        assert!(env_mismatch("WebView2 error: The group or resource is not in the correct state (0x8007139F)"));
        assert!(env_mismatch("hresult 0x8007139f"));
        assert!(!env_mismatch("WebView2 error: The system cannot find the file specified. (0x80070002)"));
    }

    #[test]
    fn incoming_rings_then_answer_goes_live() {
        let mut watch = CallWatch::default();
        assert_eq!(watch.observe(CallBridgeState::Incoming), CallChange { ring: true, ..Default::default() });
        assert!(watch.busy());
        // Trang báo lại cùng trạng thái (đổi tên người gọi): không làm gì thêm.
        assert!(watch.observe(CallBridgeState::Incoming).is_empty());
        assert_eq!(watch.observe(CallBridgeState::Active), CallChange { ring_over: true, live: true, ..Default::default() });
        assert_eq!(watch.phase(), CallPhase::Live);
        assert_eq!(watch.observe(CallBridgeState::Idle), CallChange { live_over: true, ..Default::default() });
        assert!(!watch.busy());
    }

    #[test]
    fn missed_or_declined_only_stops_ringing() {
        let mut watch = CallWatch::default();
        watch.observe(CallBridgeState::Incoming);
        assert_eq!(watch.observe(CallBridgeState::Idle), CallChange { ring_over: true, ..Default::default() });
        assert!(watch.observe(CallBridgeState::Idle).is_empty());
    }

    #[test]
    fn outgoing_call_goes_live_without_ringing() {
        let mut watch = CallWatch::default();
        assert_eq!(watch.observe(CallBridgeState::Active), CallChange { live: true, ..Default::default() });
        // Cuộc gọi đến chen giữa (trang ưu tiên báo `incoming`): rời "đang gọi", đổ chuông; nhận xong lại "đang gọi".
        assert_eq!(watch.observe(CallBridgeState::Incoming), CallChange { ring: true, live_over: true, ..Default::default() });
        assert_eq!(watch.observe(CallBridgeState::Active), CallChange { ring_over: true, live: true, ..Default::default() });
    }

    #[test]
    fn reset_ends_everything_once() {
        let mut watch = CallWatch::default();
        watch.observe(CallBridgeState::Active);
        assert_eq!(watch.reset(), CallChange { live_over: true, ..Default::default() });
        assert!(watch.reset().is_empty());
        watch.observe(CallBridgeState::Incoming);
        assert_eq!(watch.reset(), CallChange { ring_over: true, ..Default::default() });
    }

    #[test]
    fn wake_only_when_idle_and_not_too_often() {
        use WakeReason::{Network, Resume};
        assert!(may_wake(CallPhase::Idle, Resume, None));
        assert!(may_wake(CallPhase::Idle, Network, None));
        assert!(may_wake(CallPhase::Idle, Resume, Some(WAKE_GAP_RESUME)));
        assert!(!may_wake(CallPhase::Idle, Resume, Some(Duration::from_secs(3))));
        // Đổi mạng thưa hơn (máy có VPN/máy ảo báo đổi địa chỉ thường xuyên).
        assert!(!may_wake(CallPhase::Idle, Network, Some(Duration::from_secs(30))));
        assert!(may_wake(CallPhase::Idle, Network, Some(WAKE_GAP_NETWORK)));
        // Đang đổ chuông / đang gọi: không bao giờ (ngắt socket = rời cuộc gọi ở máy chủ).
        assert!(!may_wake(CallPhase::Ringing, Resume, None));
        assert!(!may_wake(CallPhase::Live, Network, Some(Duration::from_secs(600))));
    }

    #[test]
    fn wake_script_and_message() {
        assert!(WAKE_REALTIME_JS.contains("new Event('offline')"));
        assert!(WAKE_REALTIME_JS.contains("new Event('online')"));
        assert_eq!(wake_message(WakeReason::Resume), r#"{"reason":"resume","type":"wake"}"#);
        assert_eq!(wake_message(WakeReason::Network), r#"{"reason":"network","type":"wake"}"#);
    }

    #[test]
    fn retry_backs_off_to_a_minute() {
        assert_eq!(retry_delay(0), Duration::from_secs(10));
        assert_eq!(retry_delay(1), Duration::from_secs(20));
        assert_eq!(retry_delay(2), Duration::from_secs(40));
        assert_eq!(retry_delay(3), Duration::from_secs(60));
        assert_eq!(retry_delay(40), Duration::from_secs(60));
    }
}

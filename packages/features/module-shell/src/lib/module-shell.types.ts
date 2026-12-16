import type { ReactNode } from 'react';

/**
 * Một mục trên thanh điều hướng dọc.
 *
 * `id` đồng thời là đoạn hash trên URL, nên nó phải ổn định: đổi id là làm hỏng
 * mọi link đã chia sẻ. Cần đổi nhãn thì sửa `label`, giữ nguyên `id`.
 */
export interface ModuleNavItem<TViewId extends string = string> {
  readonly id: TViewId;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly badge?: string | number;
  /** Tiêu đề nhóm; các mục liền nhau cùng `group` được gom lại dưới một tiêu đề. */
  readonly group?: string;
  /**
   * Menu cha thu gọn được (chỉ kiểu `light`): các mục liền nhau cùng `parent` hiện thành menu con dưới một dòng cha;
   * dòng cha tự mở khi có mục con đang chọn.
   */
  readonly parent?: string;
  /** Biểu tượng của dòng cha; lấy từ mục con đầu tiên của nhóm. */
  readonly parentIcon?: ReactNode;
  /** Module tự quyết định ẩn hiện; shell chỉ lọc chứ không xét quyền. */
  readonly hidden?: boolean;
}

/** Một dòng trong mục riêng của thanh bên, ví dụ một dự án. */
export interface ModuleSidebarItem {
  readonly id: string;
  readonly label: string;
  /** Chú thích khi rê chuột. Bỏ trống thì không có, trừ khi tên bị cắt (rê chuột hiện đủ tên). */
  readonly title?: string;
  /** Biểu tượng hoặc ô viết tắt bên trái. */
  readonly leading?: ReactNode;
  /** Chữ nhỏ bên phải, ví dụ tiến độ. */
  readonly trailing?: ReactNode;
  readonly active?: boolean;
  /**
   * Nhóm của dòng. Dòng liền nhau cùng nhóm đứng dưới một tiêu đề nhỏ; vì vậy
   * nơi gọi phải tự sắp các dòng theo nhóm.
   */
  readonly group?: string;
  readonly onSelect: () => void;
}

/**
 * Mục riêng của module trên thanh bên, nằm dưới các mục điều hướng: tiêu đề,
 * một nút thao tác (thường là "+"), danh sách dòng và một dòng cuối kiểu "Tất
 * cả …". Khung vẽ bằng đúng kiểu của mục điều hướng để hai phần cùng một nhịp.
 */
export interface ModuleSidebarSection {
  readonly id: string;
  readonly title: string;
  /** Số nhỏ cạnh tiêu đề, ví dụ tổng số dự án. */
  readonly count?: number;
  /** Bấm vào tiêu đề mục (kèm số đếm) để mở trang tương ứng, ví dụ trang danh sách dự án. */
  readonly onTitleClick?: () => void;
  /** Trang mà tiêu đề mục mở đang được xem: tô đậm tiêu đề. */
  readonly titleActive?: boolean;
  readonly action?: {
    readonly label: string;
    readonly icon?: ReactNode;
    readonly onClick: () => void;
  };
  /** Ô chọn nhỏ dưới tiêu đề mục, ví dụ lọc dự án theo loại. */
  readonly filter?: {
    readonly label: string;
    readonly value: string;
    readonly options: readonly { readonly value: string; readonly label: string }[];
    readonly onChange: (value: string) => void;
  };
  readonly items: readonly ModuleSidebarItem[];
  readonly footer?: { readonly label: string; readonly onClick: () => void };
  /** Hiện khi `items` rỗng. */
  readonly emptyText?: string;
}

export interface ModuleShellProps<TViewId extends string = string> {
  readonly moduleKey: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly nav: readonly ModuleNavItem<TViewId>[];
  readonly view: TViewId;
  readonly onViewChange: (next: TViewId) => void;
  /** Link "← Trang chủ" về Tenant Portal; bỏ trống thì không hiện. */
  readonly homeHref?: string;
  /**
   * Chỉ kiểu `light`: bấm khối tên người dùng ở thanh bên thì về trang này.
   * Mặc định là Bảng điều khiển của core (`/dashboard`).
   */
  readonly dashboardHref?: string;
  /** Nút thao tác riêng của từng view, do module dựng. */
  readonly actions?: ReactNode;
  /**
   * Chỉ kiểu `light`: khi trang mở NHÚNG trong trợ lý máy tính (không có thanh bên) thì các mục của `nav` hiện thành dải tab ngang ở đầu
   * nội dung, để vẫn chuyển được giữa các màn của module. Ngoài trợ lý không đổi gì.
   */
  readonly embedTabs?: boolean;
  /**
   * Chỉ kiểu `light`: KHÔNG bao giờ hiện dải tab ngang khi nhúng trong trợ lý máy tính, kể cả khi địa chỉ có `?tabs=1`. Dành cho khung của ứng
   * dụng lõi (Thư, Báo cáo, Lịch...) mà `nav` là các trang quản trị của công ty (Bảng điều khiển, Sơ đồ tổ chức...), không phải màn của ứng dụng.
   */
  readonly noEmbedTabs?: boolean;
  /**
   * Chỉ kiểu `light`: mục dùng riêng cho dải tab của khu nhúng trong trợ lý máy tính; không khai thì dùng `nav`. Dành cho module có thanh bên
   * lọc mục theo "phần" (ví dụ CRM: Quản lý khách hàng / Bán hàng) và bộ chuyển phần (`navSwitcher`) không có trong trang nhúng: truyền ở đây
   * ĐỦ các mục để mọi màn của module đều mở được từ dải tab. Ngoài trợ lý không đổi gì.
   */
  readonly embedNav?: readonly ModuleNavItem<TViewId>[];
  /**
   * Chỉ kiểu `light`: các bậc thêm vào cuối breadcrumb, sau tên trang — ví dụ
   * tên dự án đang mở: "Không gian làm việc › Dự án › SCADA nhà máy Tân Ân".
   */
  readonly crumbs?: readonly string[];
  /** Dải thông báo/lỗi nằm trên nội dung. */
  readonly banner?: ReactNode;
  /** Tên hoặc thông tin người thao tác hiển thị (tuỳ chọn ghi đè). */
  readonly actor?: string;
  /** Slug của Tenant (tuỳ chọn ghi đè). */
  readonly tenantSlug?: string;
  /**
   * Cho phép thu rail thành dải biểu tượng sát cạnh trái.
   *
   * Mặc định tắt: module nào không khai thì rail giữ nguyên như cũ, nên bật
   * tính năng này không đụng tới Kho, Bảo trì hay Quy trình.
   */
  readonly collapsible?: boolean;
  /** Trạng thái thu gọn, do module giữ để còn dùng cho bố cục của chính nó. */
  readonly collapsed?: boolean;
  readonly onCollapsedChange?: (next: boolean) => void;
  /**
   * Kiểu khung. `classic` là rail tối kèm thanh trên (mặc định);
   * `light` là thanh bên sáng có khối người dùng, không có thanh trên —
   * breadcrumb và nút thao tác nằm ngay đầu vùng nội dung.
   */
  readonly appearance?: 'classic' | 'light';
  /**
   * Chỉ kiểu `light`: có thì hiện ô "Tìm nhanh" trên thanh bên, và phím
   * Ctrl+K (Cmd+K) mở cùng chỗ đó từ bất kỳ đâu trong module.
   */
  readonly onQuickSearch?: () => void;
  /**
   * Chỉ kiểu `light`: vùng cố định ở cuối thanh bên, ngay trên hàng nút chân (Trang chủ, Thu gọn, Cài đặt).
   * Nằm ngoài vùng cuộn nên không cuộn theo menu và vẫn hiện khi thanh bên thu gọn; module tự vẽ nút khổ ngang
   * và tự xử lý lúc `collapsed`. Không khai thì thanh bên giữ nguyên như cũ.
   */
  readonly pinnedFooter?: ReactNode;
  /**
   * Chỉ kiểu `light`: vùng đầu danh sách điều hướng, ví dụ bộ chuyển hai phần của module. Cuộn cùng menu.
   * Không khai thì không đổi gì.
   */
  readonly navSwitcher?: ReactNode;
  /** Chỉ kiểu `light`: các mục riêng của module, vẽ dưới danh sách điều hướng. */
  readonly sidebarSections?: readonly ModuleSidebarSection[];
  /**
   * Chỉ kiểu `light`: có thì hiện nút Cài đặt (bánh răng) ở góc dưới bên trái
   * thanh bên, cạnh nút Trang chủ.
   */
  readonly settings?: {
    readonly label?: string;
    readonly active?: boolean;
    readonly onOpen: () => void;
  };
  /** Chỉ kiểu `light`: ẩn nút chuyển phân hệ trên đầu thanh bên (dùng cho Platform Superadmin). */
  readonly hideModuleSwitcher?: boolean;
  /** Chỉ kiểu `light`: ẩn nút Trang chủ ở chân thanh bên và breadcrumb (dùng cho Platform Superadmin). */
  readonly hideHomeButton?: boolean;
  /**
   * Chỉ kiểu `light`: bỏ hẳn thanh bên; vùng nội dung (kèm breadcrumb) chiếm cả bề ngang.
   * Module tự lo điều hướng trong nội dung.
   */
  readonly hideNavigation?: boolean;
  /** Chỉ kiểu `light`: thu hẹp lề của breadcrumb và vùng nội dung cho màn hình dày thông tin. */
  readonly compact?: boolean;
  /**
   * Chỉ kiểu `light`: giới hạn bề rộng nội dung (px, không tính lề) cho cả breadcrumb/nút thao tác, banner và vùng
   * nội dung, canh giữa cùng một khung để các hàng thẳng nhau trên màn rộng. Bỏ trống thì giữ như cũ (tràn bề ngang).
   */
  readonly contentMaxWidth?: number;
  /**
   * Chỉ kiểu `light`: bỏ breadcrumb (biểu tượng trang chủ và tên trang) cho module tự dựng thanh trên của riêng mình.
   * Hàng đầu trang chỉ còn lại khi có `actions`; không có thì bỏ hẳn hàng đó. Mặc định giữ breadcrumb như cũ.
   */
  readonly hideBreadcrumb?: boolean;
  readonly children: ReactNode;
}

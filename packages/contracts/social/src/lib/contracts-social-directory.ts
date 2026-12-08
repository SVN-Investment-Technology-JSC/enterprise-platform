/**
 * Hợp đồng trang `/directory` (Danh bạ) của Mạng nội bộ: số điện thoại, phòng ban, chức danh của người đang làm việc.
 * Dữ liệu thuộc HRM (`employee_profiles.phone`) và Tenant Core (sơ đồ tổ chức), đọc qua API nội bộ khi cần, không lưu
 * vào `social_schema`. Số liên hệ khẩn cấp KHÔNG đi qua hợp đồng này.
 *
 * `GET /api/social/v1/directory` -> `{ data: SocialDirectory }`.
 */
export interface SocialDirectoryPerson {
  /** Id người dùng Core; dùng để mở hồ sơ (`/profile/<userId>`) hoặc nhắn tin. */
  readonly userId: string;
  readonly displayName: string;
  /** Mã nhân viên trong HRM. Bỏ hẳn khi chưa có. */
  readonly employeeCode?: string;
  /** Chức danh theo sơ đồ tổ chức. */
  readonly position?: string;
  /** Phòng ban (đơn vị không phải chức danh gần nhất trong sơ đồ tổ chức). */
  readonly unitName?: string;
  /** Số điện thoại trong hồ sơ nhân sự, đã cắt khoảng trắng, giữ nguyên cách viết. Bỏ hẳn khi chưa khai. */
  readonly phone?: string;
  readonly email?: string;
}

export interface SocialDirectory {
  /** Đã sắp theo tên tiếng Việt (`localeCompare('vi')`). Chỉ người đang làm việc có trong sơ đồ tổ chức. */
  readonly people: readonly SocialDirectoryPerson[];
  /** Thời điểm dựng danh sách, ISO 8601 (UTC). */
  readonly generatedAt: string;
}

export interface SocialDirectoryResponse {
  readonly data: SocialDirectory;
}

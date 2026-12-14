/**
 * Che dữ liệu nhạy cảm của hồ sơ nhân viên (CCCD, mã số thuế, BHXH, tài khoản ngân hàng).
 * Chỉ người có quyền hrm.employee.sensitive (hoặc quản trị HRM) và chính chủ hồ sơ được xem nguyên.
 */
const CAMEL = [
  'identityCardNumber',
  'identityCardIssuedDate',
  'identityCardExpiryDate',
  'identityCardIssuedPlace',
  'taxCode',
  'socialInsuranceNumber',
  'bankAccountNumber',
  'bankName',
  'bankBranch',
] as const;

const SNAKE = [
  'identity_card_number',
  'identity_card_issued_date',
  'identity_card_expiry_date',
  'identity_card_issued_place',
  'tax_code',
  'social_insurance_number',
  'bank_account_number',
  'bank_name',
  'bank_branch',
] as const;

function nullify<T extends object>(value: T, keys: readonly string[]): T {
  const copy = { ...value } as Record<string, unknown>;
  for (const key of keys) if (key in copy) copy[key] = null;
  return copy as T;
}

/** Số CCCD và số điện thoại của thân nhân (HrmEmployeeDependent): che theo cùng luật `hrm.employee.sensitive`. */
const DEPENDENT_CAMEL = ['identityCardNumber', 'phone'] as const;

export function redactSensitiveDependent<T extends object>(dependent: T): T {
  return nullify(dependent, DEPENDENT_CAMEL);
}

/**
 * Hồ sơ đã map sang camelCase (mapProfile), kể cả thân nhân nhúng trong hồ sơ.
 * `keepInsurance`: người có quyền xem thông tin bảo hiểm (`hrm.insurance.read`) vẫn thấy số sổ BHXH.
 */
export function redactSensitiveProfile<T extends object>(profile: T, options: { keepInsurance?: boolean } = {}): T {
  const keys = options.keepInsurance ? CAMEL.filter((key) => key !== 'socialInsuranceNumber') : CAMEL;
  const redacted = nullify(profile, keys) as T & { dependents?: unknown };
  if (Array.isArray(redacted.dependents))
    return {
      ...redacted,
      dependents: redacted.dependents.map((d: object) => redactSensitiveDependent(d)),
    };
  return redacted;
}

/** Dòng thô từ bảng employee_profiles (snake_case). */
export function redactSensitiveRow<T extends object>(row: T): T {
  return nullify(row, SNAKE);
}

/** Trường định danh trong đơn điều chỉnh hồ sơ (`changes`, `previous_values`): che giá trị cũ và mới. */
const CORRECTION_KEYS = [
  'identityCardNumber',
  'identityCardIssuedDate',
  'identityCardIssuedPlace',
  'identityCardExpiryDate',
  'taxCode',
  'socialInsuranceNumber',
] as const;

/**
 * Dòng đơn điều chỉnh hồ sơ cho người chỉ xem được danh sách (`hrm.request.read`), không duyệt đơn, không có
 * `hrm.employee.sensitive` và không phải chủ đơn: giá trị định danh cũ và mới bị đặt null, các trường khác giữ nguyên.
 */
export function redactProfileCorrectionRow<T extends object>(row: T): T {
  const copy = { ...row } as Record<string, unknown>;
  for (const column of ['changes', 'previous_values'] as const) {
    const value = copy[column];
    if (value && typeof value === 'object' && !Array.isArray(value))
      copy[column] = nullify(value as object, CORRECTION_KEYS);
  }
  return copy as T;
}

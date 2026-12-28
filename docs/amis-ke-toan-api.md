# Open API MISA AMIS Kế toán: phần ERP dùng

Tóm từ tài liệu MISA (bản V1.0.0, cập nhật 21/12/2026). Bản đầy đủ: <https://developer.misa.vn/products-openapi/AMISKT>; dữ liệu thô
dạng JSON: `GET https://developer.misa.vn/backend/api/products/docs/AMISKT` (mã lỗi: `.../docs/AMISKT/error-codes`). Thiết kế ERP:
[amis-ke-toan.md](amis-ke-toan.md).

## Chung

- Base URL: `https://developer.misa.vn/apis`. Mọi hàm là `POST` (trừ xoá đề nghị sinh chứng từ là `DELETE`), thân JSON.
- Header **`ClientID`** bắt buộc cho mọi hàm. Hàm nghiệp vụ thêm **`X-MISA-AccessToken`**.
- Phản hồi: `{ Success, ErrorCode, ErrorMessage, Data, CustomData }`. Kiểm `Success` → `ErrorCode` → `Data`. `Data` có thể là mảng
  hoặc chuỗi JSON.
- Hàm ghi (chứng từ) **bất đồng bộ**: `Success:true` chỉ là đã nhận vào hàng đợi; kết quả qua callback hoặc hỏi trạng thái.

## Xác thực

`POST /amiskt/v1/token` — header `ClientID`; thân `{ "access_code": "...", "org_company_code": "..." }`. Trả `Data.access_token`
(hiệu lực **24 giờ**, `expired_time`). Lỗi `InvalidToken` / `ExpiredToken` / `InvalidAccessToken` thì xin token mới.

- `access_code`: quản trị AMIS của khách lấy ở AMIS Kế toán (`amisapp.misa.vn`): Các tiện ích và thiết lập → Kết nối ứng dụng → API
  kết nối (tích "Cho phép đẩy dữ liệu từ phần mềm khác qua kết nối API lên AMIS Kế toán").
- `org_company_code`: mã tự đặt cho khách (vd `posotec`), cũng là định danh khách trong callback.

## Danh mục

`POST /amiskt/v1/get_dictionary` — `{ "data_type": n, "skip": 0, "take": 1000, "last_sync_time": null, "branch_id": null }`.
`last_sync_time` (vd `"2026-12-25 14:15:02"`): chỉ lấy mục thay đổi từ mốc đó.

| `data_type` | Danh mục | Trường chính |
|---|---|---|
| 1 | Đối tượng (KH, NCC, nhân viên) | `account_object_id`, `account_object_code`, `account_object_name`, `is_vendor`, `is_customer`, `is_employee`, `inactive` |
| 2 | Vật tư hàng hoá | `inventory_item_id`, `inventory_item_code`, `inventory_item_name`, `inventory_item_type` (0 VTHH, 1 thành phẩm, 2 dịch vụ, 3 NVL), `unit_id`, `unit_name`, `inventory_item_category_code_list`, `default_stock_id`, `minimum_stock`, `tax_rate`, `unit_price` (giá mua gần nhất), `inactive` |
| 3 | Kho | `stock_id`, `stock_code`, `stock_name`, `inventory_account`, `inactive` |
| 4 | Đơn vị tính | `unit_id`, `unit_name`, `inactive` |
| 5 | Hệ thống tài khoản | |
| 6 | Cơ cấu tổ chức (chi nhánh) | |
| 9, 10, 11, 14 | Khoản mục chi phí, Công trình, Điều khoản thanh toán, Nhóm VTHH | |

`POST /amiskt/v1/save_dictionary` — tạo mới danh mục (dùng ở giai đoạn `push`).

`POST /amiskt/v1/get_dictionary_delete` — `{ data_type, skip, take (≤100), last_sync_time, branch_id }`, trả `SyncDeletedDI`
(`id` của mục bị xoá, `type`, `delete_date`, `data` gồm mã, tên).

## Tồn kho

`POST /amiskt/v1/get_list_inventory_balance` — `{ "org_company_code": "...", "stock_id": null, "branch_id": null, "skip": 0,
"take": 100, "last_sync_time": null }` (`take` tối đa 100). Mỗi dòng: `inventory_item_id/code/name`, `stock_id/code/name`,
`organization_unit_*`, `quantity_balance`, `amount_balance`, `unit_price`, `lot_no`, `expiry_date`.

`POST /amiskt/v1/get_list_inventory_balance_delete` — cùng thân, trả các dòng tồn đã xoá.

## Thông tin công ty

`POST /amiskt/v1/get_company_info` — `{ "branch_id": null }` (null = tổng công ty).

## Chứng từ (giai đoạn `push`)

`POST /amiskt/v1/save` — `{ "org_company_code": "...", "voucher": [ ... ], "dictionary": [] }`, tối đa **500 dòng chi tiết/chứng
từ**. Mỗi `voucher` có `voucher_type`, `org_refid` (id gốc, duy nhất), `org_refno` (số gốc), `reftype`, `refdate`, `posted_date`,
`account_object_code`, `journal_memo`, `detail[]` (`inventory_item_code`, `stock_code`, `unit_name`, `quantity`, `unit_price_finance`,
`amount_finance`, `debit_account`, `credit_account`, `lot_no`...). Cấu trúc từng loại: Nhập kho (`voucher_type 7`, `in_inward`,
`reftype` 2010–2017), Xuất kho (`in_outward`), Chuyển kho (`in_transfer`), Kiểm kê (`in_audit`), Mua hàng nhập kho (`pu_voucher`).
Tham chiếu chứng từ khác qua mảng `reference` (`org_refid`, `org_refno`, `org_reftype`, `org_refer_*`).

`POST /amiskt/v1/get_voucher_request_status` — thân là mảng `org_refid` (≤ 50). `status`: 0 chưa sinh, 1 đã sinh (`refno_finance`),
2 đang sinh, 3 lỗi (`error_code`, `error_message`).

`DELETE /amiskt/v1/delete` — xoá đề nghị sinh chứng từ (chưa lập).

`POST /amiskt/v1/get_call_back_detail_error` — danh sách kết quả xử lý (thay cho callback).

## Callback (tuỳ chọn)

MISA `POST` tới URL đối tác: `{ success, app_id, error_code, error_message, signature, data_type, org_company_code, data }`.
`signature = hex(HMAC-SHA256(data, key = ClientID))` (chữ thường). `data_type`: 1 kết quả lưu, 2 kết quả xoá. `data` là chuỗi JSON mảng
`{ org_refid, success, error_code, error_message, session_id, voucher_type }`. Đối tác trả `{ "Success": true, "ErrorMessage": "" }`.

## Giới hạn

| Loại | Giới hạn |
|---|---|
| Số lần gọi (theo `X-MISA-AccessToken`, mỗi 60 giây) | `token` 10; `save`, `save_dictionary`, `get_dictionary`, `get_call_back_detail_error`, `get_company_info`, `get_list_acc_obj_debt`, `get_list_inventory_balance` 200; `delete`, các hàm `*_delete` 100 |
| Vượt giới hạn | `ErrorCode: TooManyRequests`, `RetryAt` (giờ được gọi lại) |
| Khoá | **30 lời gọi lỗi (HTTP ≥ 400) trong 10 giây** → `KeyBlocked` (10 → 30 → 120 phút, lặp 3 vòng; lần vi phạm thứ 11 `KeyPermanentlyBlocked`). Tính theo **ClientID**; không gửi ClientID thì khoá IP. `UnblockAt` = giờ mở. |

## Mã lỗi

`Exception`, `InvalidAppID` (sai Client ID), `InvalidToken`, `ExpiredToken`, `InvalidAccessToken` (xin token mới), `InvalidParam`,
`IsCreatedVoucher` (chứng từ đã lập, muốn sửa phải xoá chứng từ trên AMIS), `VoucherNotFound`, `DBAmisNotConnectDBACT` (AMIS chưa chọn
dữ liệu kế toán để kết nối), `AppIDDisconnect` (ứng dụng đã bị ngắt, liên hệ MISA), `TooManyRequests`, `KeyBlocked`,
`KeyPermanentlyBlocked`.

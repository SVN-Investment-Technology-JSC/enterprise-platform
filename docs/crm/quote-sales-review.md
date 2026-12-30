# Kiểm tra luồng báo giá giữa Sales và Quản lý

Đợt này dùng màn **CRM → Báo giá** hiện có. Ví dụ dưới đây dùng số liệu minh họa. Dùng dữ liệu thử và tránh gửi tài liệu thật cho khách khi kiểm tra.

## Chuẩn bị

- Môi trường thử cần migration `0048-quote-review` của CRM. Mỗi tenant dùng cơ sở dữ liệu riêng.
- Sales có quyền `crm.quote.write` và là người phụ trách báo giá. Quản lý dùng `crm.quote.approve` hoặc `crm.manage` trong phạm vi dữ liệu được phép. Tài khoản quản trị tenant có quyền quản trị. Quyền xem theo nhánh đơn thuần không mở trao đổi nội bộ.
- Dùng một khách hàng thử và bảng giá còn hiệu lực. Các bước trình duyệt, đánh dấu đã gửi và xem lại phiên bản đi theo quy trình sẵn có.

## Lập báo giá kèm dự án bán hàng

Trên màn **Lập báo giá** hoặc hộp thoại cùng tên, Sales chọn khách hàng và thực hiện một trong ba cách.

- Với đơn lẻ, để trống **Dự án bán hàng**.
- Với công trình đang theo, chọn dự án có sẵn. Có thể chọn dự án trước để CRM điền khách hàng.
- Với công trình mới, chọn **Tạo nhanh dự án**, nhập tên, ví dụ **ORI GARDEN**, rồi nhập tên báo giá. Khi lưu báo giá lần đầu, kể cả khi bấm thêm dòng hàng, CRM tạo dự án theo luồng mặc định, cùng người phụ trách và gắn báo giá vào dự án. Hủy trước khi lưu hoặc gặp lỗi ghi báo giá sẽ không tạo dự án. Tạo nhanh cần cả quyền lập báo giá và quyền ghi dự án.

CRM so tên dự án trong cùng khách hàng, bỏ qua hoa thường, dấu tiếng Việt và khoảng trắng thừa. Với tên đã có, Sales có thể chọn **Dùng dự án này** nếu dự án đang mở và thuộc phạm vi được phép. Nếu là một gói thầu khác, ghi rõ tên gói để phân biệt. Dự án đã đóng vẫn được kiểm tra trùng. Hệ thống không tự gộp các dự án cũ.

Thử mở hai cửa sổ cùng tạo một dự án cho cùng khách hàng. Chỉ một lần lưu được tạo mới, kể cả khi người kia tạo từ màn dự án. Người còn lại có thể chọn dự án vừa có nếu được phép. Chỉ lưu thêm một báo giá nếu thật sự cần báo giá riêng. Khi khách sửa tệp đã gửi, mở báo giá gốc để tạo phiên bản tiếp theo.

## Thư viện mẫu Excel

Tại **CRM → Cấu hình → Mẫu và loại báo giá → Mẫu Excel**, quản trị viên có thể dùng bốn mẫu có sẵn.

| Mẫu | Cách thể hiện |
| --- | --- |
| Báo giá cơ bản | Mã hàng, tên hàng, đơn vị tính, số lượng, một đơn giá và thành tiền |
| Báo giá vật tư và nhân công | Hai cột vật tư và nhân công dưới tiêu đề đơn giá, có xuất xứ |
| Báo giá thiết bị | Mã thiết bị hoặc model, tên thiết bị, nhãn hiệu hoặc xuất xứ và giá |
| Báo giá dịch vụ | Mã và nội dung dịch vụ, đơn vị tính, khối lượng và đơn giá dịch vụ |

- **Tải tệp mẫu** để xem hoặc nhập thử. Thay dòng minh họa bằng dữ liệu thực tế trước khi nhập. Tệp mẫu không gắn khách hàng hay phiên bản báo giá.
- **Xem và thêm** để kiểm tra cấu trúc, đặt tên và chọn **Thêm vào mẫu công ty**. CRM chỉ lưu một bản sao khi xác nhận. Việc mở thư viện, xem trước, tải tệp và hủy đều giữ nguyên cấu hình.
- Nếu công ty chưa lưu mẫu, Sales xuất theo **Báo giá cơ bản**. Mẫu đầu tiên được lưu sẽ trở thành mặc định. Nếu công ty đã có mẫu, mẫu mới được thêm vào danh sách và chỉ thay mặc định khi quản trị viên chọn **Đặt làm mẫu mặc định**.
- Khi chỉ có một mẫu đang dùng, bấm **Xuất Excel chi tiết** để tải ngay. Khi có nhiều mẫu, bấm nút này rồi chọn một mẫu cho lần tải đó. Mẫu mặc định nằm đầu danh sách. Việc chọn khi xuất không thay đổi cách nhận diện tệp phản hồi.
- Nâng cấp ứng dụng không ghi các mẫu chuẩn vào cơ sở dữ liệu của tenant. Tệp theo mẫu chuẩn và tệp chuẩn hai hàng tiêu đề của các phiên bản CRM trước vẫn nhập được.

## Cấu hình mẫu Excel của từng công ty

1. Người có quyền `crm.manage` mở **CRM → Cấu hình → Mẫu và loại báo giá → Mẫu Excel → Thêm mẫu Excel**. Chọn một tệp .xlsx và trang tính có bảng chi tiết. Mỗi công ty có thể lưu tối đa 20 mẫu, trong đó một mẫu đang dùng được đặt làm mặc định.
2. Kiểm tra **Dòng đầu tiêu đề**, **Dòng đầu dữ liệu** và các cột CRM đề xuất. Bắt buộc có tên hàng, đơn vị tính, số lượng, đơn giá. Với mẫu chỉ có một đơn giá, ghép vào **Đơn giá / Vật tư** và để trống cột nhân công. Nên ghép mã vật tư và thành tiền khi tệp có hai cột này.
3. Xem trước các dòng đầu và kiểm tra vùng tiêu đề chỉ chứa nhãn cột. Đặt tên mẫu, điền đầu và cuối trang khi xuất nếu cần, rồi bấm **Lưu mẫu**. Không đưa dữ liệu riêng của khách hàng vào phần dùng chung. Khi sửa mẫu đã lưu, chọn lại tệp nếu muốn đổi vùng tiêu đề.
4. Mở báo giá bằng tài khoản Sales. Kiểm tra mẫu mặc định và thử xuất bằng mẫu khác. Đọc lại tệp vừa xuất để kiểm tra mã, đơn vị, giá và tổng. Khi nhận phản hồi, CRM nhận diện mẫu theo tiêu đề các cột đã ghép. Nếu nhiều mẫu cùng khớp, Sales chọn mẫu trước khi đọc.

| Ví dụ | Dòng tiêu đề | Dòng dữ liệu đầu | Cột cần kiểm tra |
| --- | --- | --- | --- |
| POSO, bảng chi tiết ORI GARDEN | 11–12 | 13 | A số thứ tự, B tên, C xuất xứ, D đơn vị, E số lượng, F vật tư, G nhân công, H thành tiền |
| Mẫu một đơn giá | 2 | 3 | A mã, B mô tả, C đơn giá, D số lượng, E đơn vị, F thành tiền |

Cấu hình được lưu trong `crm_schema.settings` của tenant đăng nhập, khóa `quote.excelTemplates`. Không phải chạy thêm migration cho mẫu Excel. Mỗi lần lưu có kiểm tra phiên bản và ghi nhật ký quản trị. Người có quyền duyệt báo giá chỉ được sửa mẫu khi có thêm quyền quản trị CRM.

## Chạy thử bằng hai tài khoản

| Bước | Người thao tác | Thao tác và kết quả cần kiểm tra |
| --- | --- | --- |
| 1 | Sales | Lập báo giá, chọn bảng giá và lưu nháp. Trên nháp trống, tại khối **Dòng hàng** chọn **Nhập Excel** (cạnh **Thêm dòng**). Chọn trang tính đúng lần, kiểm tra mẫu và cột, bỏ chọn dòng không muốn nhập, nhập mức VAT áp cho các dòng nhập (không cần khi mẫu tính thuế theo tổng đơn) và kiểm tra tổng. |
| 2 | Quản lý | Mở **Theo dõi nhóm**. Tìm báo giá vừa lập theo Sales hoặc mã. Bản hiện tại đã có giá trị, cột lần gửi gần nhất vẫn là “Chưa gửi”. |
| 3 | Sales | Dùng **Sửa hàng loạt** để chỉnh số lượng hoặc đơn giá theo từng dòng. Thử giảm 5% cho vật tư, nhân công hoặc cả hai. Chọn **Đặt lại** để bỏ phần xem thử. |
| 4 | Sales | Trình duyệt theo cấu hình. Xuất Excel chi tiết sau khi duyệt. Dùng trạng thái **Đã gửi khách** trên hồ sơ thử để mô phỏng phản hồi. |
| 5 | Sales | Trên bản sao Excel đổi số lượng, đề nghị đổi giá, đổi tên một hạng mục, bỏ một dòng và thêm một dòng mới. Tại bản đã gửi chọn **Nhận phản hồi Excel**. Ghép thủ công dòng chưa xác định, nhận số lượng, giữ đơn giá cũ và giữ dòng thiếu nếu chưa rõ. Chọn **Lưu và tạo nháp mới**. |
| 6 | Quản lý | Lọc **Có phản hồi Excel** hoặc **Cần hỗ trợ**. So sánh bản đã gửi với nháp. Mở **Trao đổi nội bộ**, mở tên tệp trong lịch sử để xem quyết định của Sales, gửi đề xuất kèm thời gian hẹn và tỷ lệ giảm. |
| 7 | Sales | Mở đề xuất mới nhất trên nháp, chọn **Xem thử trên nháp**. Chỉ khi bấm áp dụng thì giá mới thay đổi. Cập nhật nhận định, lịch hẹn hoặc **Sales đã xử lý**. Trình duyệt và kiểm tra bản gửi tiếp theo. |

## Kiểm tra đối chiếu ERP-430

- **Khách gửi tệp mới**. Nếu chưa có mẫu phù hợp, dùng **Ghép cột cho riêng tệp này → Đọc theo cột đã chọn**. Kiểm tra trang tính, các cột và xác nhận đúng báo giá nếu tệp thiếu mã phiên bản. Ghép tạm thời không sửa mẫu của công ty.
- **Ghép dòng**. CRM ưu tiên mã dòng ẩn khớp tên và đơn vị, sau đó dùng mã vật tư hoặc tên hàng duy nhất kèm đơn vị. Đổi thứ tự không làm đổi hạng mục. Với dòng không nhận diện được, Sales chọn dòng gốc cùng đơn vị hoặc quyết định thêm mới. Dòng thiếu chỉ bị loại khi Sales chọn bỏ.
- **Đổi mã**. Thử sửa riêng mã hàng. Chọn **Nhận mã trên báo giá** nếu đồng ý. Mã mới dùng cho báo giá và lần xuất sau, vẫn giữ mã và liên kết vật tư Kho. Nếu khách đổi cả quy cách hàng, cần kiểm tra lại mặt hàng thực tế.
- **Đổi thành tiền**. Thử chỉ sửa thành tiền, hoặc để trống ô đã ghép. CRM hiển thị chênh lệch, yêu cầu xác nhận tính lại từ số lượng và giá đã chọn. Không nhập đè số tiền sai. Giá mới, mã mới, thêm dòng và xoá dòng đều cần lựa chọn của Sales. Kiểm tra tổng đơn sau tính thuế, chiết khấu.
- **Kiểm tra sau khi lưu**. Bản đã gửi giữ nguyên dữ liệu. Quản lý mở lịch sử phản hồi để xem tên mẫu, các giá trị cũ, giá trị khách gửi, quyết định của Sales và các chênh lệch cần hỗ trợ.

## Các điểm cần duyệt

- Trạng thái **Khả thi** do Sales ghi nhận cùng căn cứ trong trao đổi. Số lần gửi không tự xác định khả năng chốt.
- Danh sách hiển thị một dòng cho mỗi báo giá. Hai báo giá độc lập thuộc cùng một dự án vẫn có hai dòng. Bản gửi gần nhất được giữ riêng khi Sales tạo nháp. Phiên bản cũ chuyển sang “Đã thay thế” theo quy trình CRM hiện có.
- Trao đổi ở ngay hồ sơ, hiển thị 50 mục gần nhất. Danh sách theo dõi và thông tin trao đổi được tải lại mỗi phút khi đang xem, không gửi email hoặc thông báo ngoài CRM. Bộ lọc hỗ trợ, khả thi và quá hẹn dựa trên cập nhật mới nhất. Bộ lọc phản hồi Excel dựa trên phiên bản hiện tại.
- Mẫu cấu hình dùng tối đa 64 cột, vùng tiêu đề kết thúc trong 80 dòng đầu. Chọn trang tính có dữ liệu chi tiết. Mỗi lần đọc một tệp .xlsx tối đa 5 MB. Mỗi báo giá tối đa 1.000 dòng. Bảng tính có công thức cần tính lại và lưu trong Excel trước khi nhập.
- Dòng nhập từ Excel là dòng tự do, chưa liên kết vật tư Kho. Kiểm tra VAT khi áp dụng, đặc biệt với nhiều mức thuế. Dùng chức năng sửa dòng của CRM để điều chỉnh riêng. Tệp xuất theo mẫu riêng dựng lại đầu, cuối trang, tiêu đề, các ô tiêu đề gộp, độ rộng và thứ tự cột. Ảnh, định dạng tùy chỉnh, công thức riêng và các trang khác của tệp gốc không được sao chép. Phạm vi nhập hiện tại là .xlsx, chưa gồm PDF.
- Tệp thiếu mã cần Sales xác nhận nguồn. Tệp xuất từ CRM có mã khác hoặc sai phiên bản bị chặn. CRM đọc trên trình duyệt và lưu các khác biệt khi Sales xác nhận, không lưu nguyên tệp. Quản lý thấy phản hồi sau khi lưu.
- Dùng một tài khoản ngoài nhóm để kiểm tra giới hạn truy cập. Xuất tệp và kiểm tra không có giá vốn, lợi nhuận hoặc trao đổi nội bộ.

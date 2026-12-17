import type { Metadata } from 'next';
import { LegalPage, legalContactEmail } from '../_legal/legal-page';

export const metadata: Metadata = {
  title: 'Chính sách riêng tư - SVN ERP',
  description: 'Cách SVN ERP thu thập, sử dụng và bảo vệ dữ liệu, gồm dữ liệu lấy từ Google Drive khi người dùng chủ động kết nối.',
};

export default function PrivacyPage() {
  const email = legalContactEmail();
  return (
    <LegalPage title="Chính sách riêng tư">
      <p>
        SVN ERP là nền tảng quản trị doanh nghiệp do Công ty Cổ phần Đầu tư Công nghệ SVN (&quot;SVN&quot;) cung cấp cho các doanh nghiệp (&quot;Doanh nghiệp&quot;). Văn bản
        này nêu cách dữ liệu được thu thập, sử dụng, lưu trữ và bảo vệ khi bạn dùng SVN ERP trên web, ứng dụng di động và ứng dụng máy tính.
      </p>

      <h2>1. Vai trò của SVN và của Doanh nghiệp</h2>
      <p>
        Dữ liệu nghiệp vụ trong SVN ERP (nhân sự, chấm công, tài chính, tài liệu, trao đổi...) thuộc về Doanh nghiệp mà bạn làm việc cùng. Doanh nghiệp quyết định mục đích
        và phạm vi sử dụng; SVN xử lý dữ liệu theo hướng dẫn của Doanh nghiệp để vận hành dịch vụ. Mỗi Doanh nghiệp có kho dữ liệu riêng, tách biệt với Doanh nghiệp khác.
      </p>

      <h2>2. Dữ liệu chúng tôi xử lý</h2>
      <ul>
        <li>Thông tin tài khoản: họ tên, email hoặc số điện thoại, chức danh, đơn vị, ảnh đại diện do Doanh nghiệp hoặc bạn cung cấp.</li>
        <li>Dữ liệu bạn tạo khi sử dụng: nội dung trao đổi, tệp tải lên, đơn từ, chấm công, hồ sơ và các thao tác nghiệp vụ.</li>
        <li>Dữ liệu kỹ thuật: nhật ký truy cập, loại thiết bị, phiên bản ứng dụng, mã thiết bị để gửi thông báo đẩy, địa chỉ IP.</li>
        <li>Dữ liệu theo quyền bạn cấp trên thiết bị (micro, camera, vị trí, thông báo, tệp): chỉ dùng cho đúng chức năng tương ứng như gọi, họp, chấm công, đính kèm tệp.</li>
      </ul>

      <h2>3. Mục đích sử dụng</h2>
      <p>
        Cung cấp và bảo trì dịch vụ; xác thực và bảo mật tài khoản; gửi thông báo liên quan đến công việc; hỗ trợ kỹ thuật; phát hiện và ngăn chặn lạm dụng; tuân thủ
        pháp luật. Chúng tôi không bán dữ liệu của bạn và không dùng dữ liệu của bạn để quảng cáo.
      </p>

      <h2>4. Kết nối Google Drive cá nhân (tuỳ chọn)</h2>
      <p>
        Tính năng này chỉ hoạt động khi chính bạn chủ động kết nối tài khoản Google của mình. Khi đó:
      </p>
      <ul>
        <li>
          SVN ERP yêu cầu quyền truy cập Google ở mức tối thiểu cần cho tính năng: quyền <em>drive.file</em> (chỉ các tệp, thư mục bạn chọn qua cửa sổ chọn tệp của Google, hoặc tệp do
          SVN ERP tạo ra). Chế độ duyệt đầy đủ (quyền đọc Drive) chỉ được bật nếu Doanh nghiệp yêu cầu và bạn đồng ý trên màn hình cấp quyền của Google.
        </li>
        <li>
          Tệp vẫn nằm ở Google Drive của bạn. SVN ERP chỉ lưu thông tin lối tắt (mã tệp, tên, loại, đường dẫn, thời điểm sửa) và mã làm mới phiên (refresh token) đã được mã hoá,
          gắn riêng với tài khoản của bạn. Nội dung tệp chỉ được truyền thẳng từ Google đến trình duyệt hoặc ứng dụng của bạn khi bạn xem hoặc tải; chỉ khi bạn chọn
          &quot;Nhập bản sao&quot; thì một bản sao mới được lưu vào kho tài liệu của Doanh nghiệp.
        </li>
        <li>Quản trị viên của Doanh nghiệp không đọc được mã truy cập hay duyệt Drive của bạn. Mỗi người chỉ dùng kết nối của chính mình.</li>
        <li>
          Dữ liệu nhận từ Google không được dùng để quảng cáo, không bán, không chuyển cho bên thứ ba ngoài mức cần để cung cấp tính năng, và không dùng để huấn luyện mô hình
          trí tuệ nhân tạo.
        </li>
        <li>
          Bạn có thể ngắt kết nối bất cứ lúc nào trong SVN ERP (hệ thống thu hồi quyền ở Google và xoá mã làm mới khỏi hệ thống), hoặc thu hồi tại trang quản lý quyền truy cập
          của tài khoản Google (myaccount.google.com/permissions).
        </li>
      </ul>
      <p>
        Việc SVN ERP sử dụng và chuyển giao thông tin nhận được từ các API của Google tuân thủ{' '}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer">
          Chính sách dữ liệu người dùng của Dịch vụ API Google
        </a>
        , bao gồm các yêu cầu về Sử dụng giới hạn (Limited Use).
      </p>
      <p>
        SVN ERP&apos;s use and transfer to any other app of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements.
      </p>

      <h2>5. Chia sẻ dữ liệu</h2>
      <p>
        Dữ liệu chỉ được chia sẻ trong phạm vi Doanh nghiệp theo phân quyền do Doanh nghiệp cấu hình. Chúng tôi chỉ chuyển dữ liệu cho nhà cung cấp hạ tầng và dịch vụ cần thiết để
        vận hành (máy chủ, thông báo đẩy, gửi tin nhắn xác thực, gọi video) theo hợp đồng bảo mật, hoặc khi pháp luật yêu cầu.
      </p>

      <h2>6. Lưu trữ và bảo mật</h2>
      <p>
        Dữ liệu được tách riêng theo từng Doanh nghiệp, truyền qua kết nối mã hoá, kiểm soát truy cập theo vai trò và có nhật ký hoạt động. Thông tin xác thực nhạy cảm (như mã
        làm mới của Google) được mã hoá khi lưu. Dữ liệu được giữ trong thời gian Doanh nghiệp còn sử dụng dịch vụ và theo thời hạn lưu trữ Doanh nghiệp quy định hoặc pháp luật yêu cầu; sau
        đó được xoá hoặc ẩn danh hoá.
      </p>

      <h2>7. Quyền của bạn</h2>
      <p>
        Bạn có quyền được biết, truy cập, chỉnh sửa, yêu cầu xoá, rút lại sự đồng ý và phản đối việc xử lý dữ liệu cá nhân của mình theo quy định pháp luật Việt Nam về bảo vệ dữ liệu
        cá nhân. Vì dữ liệu nghiệp vụ do Doanh nghiệp quản lý, vui lòng gửi yêu cầu đến quản trị viên của Doanh nghiệp; chúng tôi hỗ trợ Doanh nghiệp thực hiện yêu cầu đó.
      </p>

      <h2>8. Trẻ em</h2>
      <p>SVN ERP dành cho người lao động và đối tác của Doanh nghiệp, không hướng đến trẻ em dưới 16 tuổi.</p>

      <h2>9. Thay đổi chính sách</h2>
      <p>Khi chính sách thay đổi, chúng tôi cập nhật trang này và ngày &quot;Cập nhật lần cuối&quot;. Thay đổi quan trọng sẽ được thông báo trong ứng dụng.</p>

      <h2>10. Liên hệ</h2>
      <p>
        Công ty Cổ phần Đầu tư Công nghệ SVN (SVN Investment Technology JSC).
        {email ? (
          <>
            {' '}
            Email: <a href={`mailto:${email}`}>{email}</a>.
          </>
        ) : (
          ' Vui lòng liên hệ quản trị viên của Doanh nghiệp bạn đang làm việc để được chuyển yêu cầu đến chúng tôi.'
        )}
      </p>
    </LegalPage>
  );
}

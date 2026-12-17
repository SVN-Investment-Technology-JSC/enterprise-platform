import type { Metadata } from 'next';
import { LegalPage, legalContactEmail } from '../_legal/legal-page';

export const metadata: Metadata = {
  title: 'Điều khoản sử dụng - SVN ERP',
  description: 'Điều khoản sử dụng nền tảng SVN ERP.',
};

export default function TermsPage() {
  const email = legalContactEmail();
  return (
    <LegalPage title="Điều khoản sử dụng">
      <p>
        Khi truy cập hoặc sử dụng SVN ERP (web, ứng dụng di động, ứng dụng máy tính), bạn đồng ý với các điều khoản dưới đây. Nếu bạn dùng SVN ERP thay mặt một doanh nghiệp, bạn cam
        kết có thẩm quyền ràng buộc doanh nghiệp đó.
      </p>

      <h2>1. Dịch vụ</h2>
      <p>
        SVN ERP là nền tảng quản trị doanh nghiệp nhiều đơn vị, gồm các phân hệ như nhân sự, chấm công, tài chính, quy trình, tài liệu, trao đổi và gọi nội bộ. Các phân hệ và tính năng
        được cấp theo gói của từng doanh nghiệp và có thể thay đổi, bổ sung hoặc ngừng khi cần.
      </p>

      <h2>2. Tài khoản</h2>
      <ul>
        <li>Tài khoản do doanh nghiệp cấp hoặc đăng ký theo hướng dẫn của doanh nghiệp. Bạn chịu trách nhiệm giữ bí mật thông tin đăng nhập và mọi hoạt động dưới tài khoản của mình.</li>
        <li>Thông báo ngay cho quản trị viên khi nghi ngờ tài khoản bị lộ hoặc bị truy cập trái phép.</li>
        <li>Quyền truy cập do doanh nghiệp phân quyền; bạn không được dùng quá phạm vi được cấp.</li>
      </ul>

      <h2>3. Sử dụng được chấp nhận</h2>
      <p>Bạn không được:</p>
      <ul>
        <li>vi phạm pháp luật, xâm phạm quyền của người khác, hoặc đăng tải nội dung trái pháp luật, độc hại, mã độc;</li>
        <li>truy cập trái phép, dò quét lỗ hổng, vượt qua biện pháp bảo mật, làm quá tải hoặc gián đoạn hệ thống;</li>
        <li>sao chép, bán lại, dịch ngược hoặc khai thác thương mại phần mềm ngoài phạm vi được cho phép bằng văn bản;</li>
        <li>dùng thông tin của người khác trong hệ thống cho mục đích ngoài công việc đã được giao.</li>
      </ul>

      <h2>4. Dữ liệu và nội dung</h2>
      <p>
        Dữ liệu và nội dung nhập vào SVN ERP thuộc về doanh nghiệp và/hoặc người tạo ra chúng. Bạn cấp cho SVN quyền xử lý dữ liệu ở mức cần thiết để vận hành dịch vụ. Cách
        xử lý dữ liệu cá nhân được nêu tại <a href="/privacy">Chính sách riêng tư</a>.
      </p>

      <h2>5. Dịch vụ của bên thứ ba</h2>
      <p>
        Một số tính năng kết nối dịch vụ bên ngoài do chính bạn chủ động bật, ví dụ Google Drive. Việc dùng các dịch vụ đó còn chịu điều khoản và chính sách riêng của nhà cung cấp.
        Bạn có thể ngắt kết nối bất cứ lúc nào.
      </p>

      <h2>6. Sở hữu trí tuệ</h2>
      <p>Phần mềm, giao diện, thương hiệu SVN ERP và tài liệu kèm theo thuộc quyền sở hữu của SVN hoặc bên cấp phép. Bạn chỉ được dùng theo quyền sử dụng không độc quyền, không chuyển nhượng.</p>

      <h2>7. Tính sẵn sàng và giới hạn trách nhiệm</h2>
      <p>
        Chúng tôi nỗ lực duy trì dịch vụ ổn định nhưng không bảo đảm dịch vụ không gián đoạn hay không có lỗi. Trong phạm vi pháp luật cho phép, SVN không chịu trách nhiệm đối với thiệt hại
        gián tiếp hoặc mất mát dữ liệu do nguyên nhân ngoài tầm kiểm soát hợp lý; trách nhiệm (nếu có) được giới hạn theo hợp đồng giữa SVN và doanh nghiệp sử dụng.
      </p>

      <h2>8. Tạm ngừng và chấm dứt</h2>
      <p>
        Chúng tôi hoặc doanh nghiệp có thể tạm ngừng hoặc chấm dứt quyền truy cập khi có vi phạm điều khoản, rủi ro bảo mật hoặc khi hợp đồng kết thúc. Việc xử lý dữ liệu sau khi chấm dứt theo
        hợp đồng và Chính sách riêng tư.
      </p>

      <h2>9. Thay đổi điều khoản</h2>
      <p>Chúng tôi có thể cập nhật điều khoản này; bản mới có hiệu lực khi đăng tại trang này. Tiếp tục sử dụng sau khi cập nhật nghĩa là bạn chấp nhận bản mới.</p>

      <h2>10. Luật áp dụng và liên hệ</h2>
      <p>
        Điều khoản này tuân theo pháp luật Việt Nam. Tranh chấp được giải quyết thương lượng; nếu không được, thuộc thẩm quyền Toà án có thẩm quyền tại Việt Nam.
        Công ty Cổ phần Đầu tư Công nghệ SVN (SVN Investment Technology JSC).
        {email ? (
          <>
            {' '}
            Email: <a href={`mailto:${email}`}>{email}</a>.
          </>
        ) : null}
      </p>
    </LegalPage>
  );
}

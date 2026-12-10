# Students Management Backend

Backend Express sử dụng MySQL 8.0.17 trở lên. Các route vẫn dùng tiền tố `/v1/api`.

## Chạy với MySQL

1. Tạo một database MySQL trống với charset `utf8mb4` và cấp quyền truy cập cho tài khoản backend.
2. Dùng `.env.example` làm mẫu để cấu hình `MYSQL_URL` và các secret JWT. Mã hóa ký tự đặc biệt trong tên đăng nhập hoặc mật khẩu theo cú pháp URL. Đặt `MYSQL_TLS=true` nếu MySQL yêu cầu TLS. Với CA riêng, cung cấp chứng chỉ dạng PEM qua `MYSQL_CA_CERT`.
3. Chạy `npm ci` và `npm start`. Khi khởi động, backend tạo các bảng InnoDB còn thiếu. Sau khi đã tạo bảng, có thể đặt `MYSQL_INIT_SCHEMA=false` để chạy API với tài khoản không có quyền tạo bảng.

Mỗi model có một bảng. Các giá trị như mã, vai trò và ID tham chiếu được lưu ở cột SQL. Các danh sách lồng nhau như điểm, hạnh kiểm, lịch sử và tiết học dùng cột JSON để giữ cấu trúc phản hồi hiện tại. ID vẫn dùng chuỗi 24 ký tự để các tham chiếu cũ tiếp tục hoạt động.

## Chuyển dữ liệu hiện có

Tạm dừng các tác vụ ghi vào MongoDB trước khi lấy bản xuất cuối cùng. Dùng `mongoexport` để xuất mỗi collection thành một tệp Extended JSON, mỗi dòng một bản ghi, vào một thư mục riêng. Ví dụ cho collection học sinh:

```sh
mongoexport --uri "$MONGODB_EXPORT_URI" --collection students --out ./mongo-export/students.json
npm run import:mysql -- ./mongo-export
```

Tên tệp tương ứng với các collection `classes`, `conductsettings`, `departments`, `grades`, `materials`, `periods`, `scoretypes`, `students`, `subjects`, `teachers`, `timetables`, `tokenblacklists` và `users`. Để chuyển toàn bộ dữ liệu, xuất tất cả collection đang có trước khi chạy lệnh import. Thư mục export chứa dữ liệu cá nhân và thông tin xác thực, nên lưu ngoài Git và giới hạn quyền truy cập.

Công cụ import ghi các tệp được cung cấp trong một transaction, giữ nguyên ID và ghi đè bản ghi trùng ID theo nội dung bản xuất khi chạy lại. Bản ghi có trong MySQL và vắng mặt trong bản xuất vẫn được giữ. Sau khi import, đối chiếu số lượng theo collection và kiểm tra đăng nhập, hồ sơ học sinh, điểm và thời khóa biểu trên MySQL trước khi chuyển lưu lượng.

## Kiểm thử

Chạy `npm test` để kiểm tra chuyển đổi trường dữ liệu và truy vấn SQL. Để chạy thêm kiểm thử tích hợp, đặt `MYSQL_TEST_URL` trỏ tới database MySQL dành riêng cho kiểm thử.

## Tạo tài khoản quản trị đầu tiên

Chạy trên máy có quyền truy cập MySQL. Nhập mật khẩu ít nhất 12 ký tự khi shell chờ nhập, rồi nhấn Enter. Mật khẩu được đọc qua stdin.

```sh
read -rs admin_password
printf '%s\n' "$admin_password" | npm run create:admin -- ten_quan_tri
unset admin_password
```

Sau khi đăng nhập, admin có thể tạo tài khoản qua `POST /v1/api/users/register`.

Các API hồ sơ giới hạn quyền theo chủ tài khoản hoặc lớp chủ nhiệm. Giáo viên bộ môn cần truyền `classId` khi lấy danh sách học sinh, và chỉ được xem hoặc sửa điểm môn được phân công tại lớp đó. Giáo viên chủ nhiệm được cập nhật hạnh kiểm và tính kết quả học kỳ cho lớp mình phụ trách. Bộ API yêu cầu hai secret JWT khác nhau khi khởi động.

## JWT và phiên đăng nhập

- JWT dùng hai secret khác nhau, mỗi secret ít nhất 32 byte. Có thể chạy `openssl rand -hex 32` hai lần để tạo giá trị cho từng môi trường.
- Access token sống tối đa 15 phút. Phiên sống tối đa 30 ngày kể từ lần đăng nhập. Mỗi lần gọi `POST /v1/api/users/refresh-token`, frontend phải lưu cả `accessToken` và `refreshToken` mới, rồi bỏ refresh token cũ. Các request đồng thời nên dùng chung một lần refresh.
- Mỗi tài khoản có một phiên đang hoạt động. Đăng nhập lại thay phiên cũ. Đăng xuất, đổi và đặt lại mật khẩu kết thúc phiên, bao gồm mọi access token đã cấp trong phiên.
- MySQL lưu mã phiên và hash SHA-256 của refresh token mới trong cột `users.refreshToken` hiện có. Bản cập nhật yêu cầu đăng nhập lại vì token cấp trước đó dùng định dạng cũ.

## Dữ liệu demo THCS

`npm run seed:thcs -- --dry-run` kiểm tra dữ liệu trước khi ghi. Chạy `npm run seed:thcs` để thêm bộ dữ liệu THCS năm học 2026–2027 vào MySQL cục bộ. Cần có sẵn ba tài khoản `demo_admin`, `demo_teacher` và `demo_student`. Lệnh giữ mật khẩu của cả ba, đồng thời dùng hồ sơ giáo viên và học sinh demo trong lớp 6A1.

Bộ dữ liệu gồm 4 khối, 8 lớp, 240 học sinh, 24 giáo viên, 6 tổ chuyên môn, 12 môn hoặc hoạt động giáo dục, thời khóa biểu và điểm mẫu học kỳ I. Lịch của khối 8–9 là tuần mẫu có 2 tiết Công nghệ. Điểm cuối kỳ được để trống. Lệnh chạy lại giữ nguyên dữ liệu đã seed và không tạo bản ghi trùng.

## Ngôn ngữ API

Gửi `Accept-Language: vi` hoặc `Accept-Language: en` để nhận thông báo theo ngôn ngữ tương ứng. Các phản hồi được dịch có header `Content-Language`. Khi thiếu header hoặc ngôn ngữ gửi lên không được hỗ trợ, API dùng thông báo gốc.

API dùng gói `i18n` với danh mục tại `src/locales/`. Nội dung hồ sơ, mã học kỳ và các giá trị nghiệp vụ trong dữ liệu trả về được giữ nguyên.

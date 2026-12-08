# AI Spaces trên Docker Compose

Stack staging chạy trên một máy chủ. Caddy phục vụ Admin App, Provider và Medplum API qua ba tên miền HTTPS. PostgreSQL, Redis và dịch vụ nhận yêu cầu giả lập dùng mạng nội bộ của Compose. Cấu hình này dành cho project chứa dữ liệu giả lập.

## Dựng và cấu hình

1. Trỏ ba tên miền Admin, Provider và API về máy chủ. Mở cổng 80 và 443 cho Caddy. Cài Docker Compose và Node.js theo phiên bản trong `package.json` nếu chạy script cài bot trên máy chủ.
2. Từ thư mục gốc, sao chép `deploy/spaces/.env.example` thành `deploy/spaces/.env`. Điền tên miền, URL HTTPS gốc của API và mật khẩu riêng cho admin, PostgreSQL, Redis, tài khoản chỉ đọc và nhân viên được phép tạo đề xuất. Điền `SPACES_REVISION` bằng commit của bản chuẩn bị triển khai. Giữ `SPACES_STAGING_PROJECT_ID` trống lần đầu.
3. Kiểm tra cấu hình, build và khởi động stack từ cùng revision của repo. Chạy các lệnh dưới đây từ thư mục gốc.

   ```sh
   docker compose -p spaces-staging --env-file deploy/spaces/.env -f deploy/spaces/compose.yaml config --quiet
   docker compose -p spaces-staging --env-file deploy/spaces/.env -f deploy/spaces/compose.yaml build
   docker compose -p spaces-staging --env-file deploy/spaces/.env -f deploy/spaces/compose.yaml up -d --no-build --wait
   ```

4. Kiểm tra ba URL từ bên ngoài máy chủ để xác nhận DNS và chứng chỉ HTTPS. Thay các tên miền ví dụ bằng tên miền staging.

   ```sh
   curl --fail --silent --show-error --output /dev/null https://spaces-api.example.com/healthcheck
   curl --fail --silent --show-error --output /dev/null https://spaces-admin.example.com/
   curl --fail --silent --show-error --output /dev/null https://spaces.example.com/
   ```

5. Tạo project giả lập và cài ba bot.

   ```sh
   npm ci
   node --env-file=deploy/spaces/.env examples/medplum-demo-bots/scripts/setup-spaces-local.mjs --staging --create-project --fixtures --activate
   ```

6. Sao chép ID project script in ra vào `SPACES_STAGING_PROJECT_ID`. Chạy lại lệnh `up -d --no-build --wait` để API nhận ID. Script đã bật `ai`, `bots`, `ai-realtime` và `spacesStagingActions` trên project giả lập. Dùng **Project Admin → Details** để kiểm tra đang đứng đúng project.
7. Mở Admin App, vào **Project Admin → Secrets**, tạo Secret `OPENAI_API_KEY` kiểu `string` và dán key vào Value. Lưu rồi mở Provider trong cùng project. Biến môi trường của stack dùng cho hạ tầng và tài khoản staging. Đổi key và lưu ngay trong Admin.

Để cập nhật bot và fixture trên project đã có, chạy script với `--staging --fixtures --activate`. Với người duyệt không phải admin, thêm một Project Setting có tên `spacesStagingReviewer`, kiểu `string` và giá trị `Practitioner/<id>`. AccessPolicy của nhân viên và người duyệt vẫn phải cho phép các thao tác FHIR tương ứng.

## Kiểm thử

```sh
node --env-file=deploy/spaces/.env examples/medplum-demo-bots/scripts/setup-spaces-local.mjs --staging --verify --verify-actions
```

Script dùng dữ liệu giả lập để kiểm tra bot, SSE, quyền của tài khoản chỉ đọc, xác nhận, gửi lại, tranh chỗ, audit và báo cáo. Trên trình duyệt, mở Spaces và chạy các kịch bản sau.

| Luồng                      | Kết quả cần kiểm tra                                                                                                                                                                                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tra cứu và lịch sử         | Tìm `Phạm Kiểm Thử` rồi chọn đúng ngày sinh. Tài khoản chỉ đọc chỉ thấy hồ sơ được cấp. Tải lại hội thoại, mở nguồn FHIR và kiểm tra dữ liệu còn khớp.                                                                                                                   |
| Báo cáo lịch               | Hỏi mức sử dụng lịch của `Bác sĩ Spaces` ngày `2027-02-02` theo giờ Việt Nam. Kết quả là 80 phút đã đặt, 120 phút mở và 66,7%. Kiểm tra lịch đã đặt của bác sĩ này trong cùng ngày.                                                                                      |
| Báo cáo xét nghiệm         | Hỏi số yêu cầu xét nghiệm ngày `2027-02-02`. Bộ dữ liệu có 15 yêu cầu qua nhiều trang, gồm 14 bản nháp và một bản đã thu hồi.                                                                                                                                            |
| Biểu đồ                    | Hỏi biểu đồ tăng trưởng theo tuổi của `Nguyễn Bé Giả Lập` hoặc HbA1c của `Phạm Kiểm Thử` sinh `1985-03-01` từ `2025-01-01` đến `2026-12-31`. Kiểm tra ngày, giá trị, đơn vị và nguồn.                                                                                    |
| Ghi có xác nhận            | Tạo xem trước cho đặt lịch, tạo công việc hoặc cập nhật liên hệ. Hủy một đề xuất, xác nhận một đề xuất và kiểm tra audit cùng kết quả FHIR.                                                                                                                              |
| Xét nghiệm và chuyển tuyến | Lưu nháp, mở yêu cầu và duyệt. Kiểm tra phản hồi có mã tiếp nhận. Dùng tiền tố `[simulation:reject]` hoặc `[simulation:drop-response]` trong nội dung thử do kỹ thuật viên nhập để kiểm tra từ chối và mất phản hồi ở lần gửi đầu. Khi duyệt gửi lại, dùng cùng yêu cầu. |
| Giọng nói tiếng Việt       | Cho phép micro, đọc một câu có tên giả lập và ngày sinh. Sửa văn bản có dấu trước khi bấm Gửi. Thử lại khi từ chối micro và kiểm tra vẫn gõ được.                                                                                                                        |

## Cập nhật và quay lại phiên bản trước

Ghi lại tag đang chạy. Sao lưu PostgreSQL và lưu cấu hình staging trước khi thay phiên bản. Có thể dùng `docker compose exec -T postgres pg_dump -U medplum -Fc medplum` với bộ tham số Compose ở trên để xuất bản sao. Giữ dữ liệu `binary` và `simulation` cùng bản sao để giữ mã bot và phản hồi. Sau khi build tag mới, chạy lại `up --no-build --wait` và bộ kiểm thử. Nếu cần quay lại, chọn tag trước và sử dụng bản sao lưu tương thích khi bản cập nhật có migration schema.

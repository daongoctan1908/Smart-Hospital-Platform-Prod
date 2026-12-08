<h1 align="center">Medplum Provider</h1>
<p align="center">A starter application for building a health record system on Medplum.</p>
<p align="center">
<a href="https://github.com/medplum/medplum-hello-world/blob/main/LICENSE.txt">
    <img src="https://img.shields.io/badge/license-Apache-blue.svg" />
  </a>
</p>

This example app demonstrates the following:

- Using [Medplum React Components](https://storybook.medplum.com/?path=/docs/medplum-introduction--docs) to display a chart that provides visibility on a patient
  - More information on a [charting experience](https://www.medplum.com/docs/charting)
- Using [Medplum GraphQL](https://graphiql.medplum.com/) queries to fetch linked resources

### Workflows

The application will feature the following core workflows:

- Visit documentation
- Task creation and assignment
- Appointment scheduling
- Patient registration/onboarding
- Lab orders
- Ordering medications
- Claim creation and billing
- Patient/Provider Messaging

### Getting Started

If you haven't already done so, follow the instructions in [this tutorial](https://www.medplum.com/docs/tutorials/register) to register a Medplum project to store your data.

[Fork](https://github.com/medplum/medplum-provider/fork) and clone the repo. Alternatively, this app lives in the [Medplum monorepo](https://github.com/medplum/medplum) at `examples/medplum-provider` — if you are working from the monorepo, run `npm ci` and `npm run build` at the repo root first so the workspace packages are built.

Next, install the dependencies.

```bash
npm install
```

Then, run the app

```bash
npm run dev
```

This app should run on `http://localhost:3001/`

By default, the app connects to the hosted Medplum service at `https://api.medplum.com/`.

### Running against a local Medplum server

To run against a Medplum server on your own machine, follow the [Run the stack](https://www.medplum.com/docs/contributing/run-the-stack) guide to start the API server on port 8103, then edit `.env` in this directory:

```
MEDPLUM_BASE_URL=http://localhost:8103/
```

Restart `npm run dev` after changing `.env`.

### OpenAI key for local and deployed Spaces

Open Medplum App for the same API and project used by Provider. Go to **Project Admin → Secrets**, add a secret with the name `OPENAI_API_KEY` and type `string`, paste the key in **Value**, and click **Save**. The server reads the secret from the active project during AI requests.

For a deployment, configure the Admin App and Provider to use the deployed API URL (`MEDPLUM_BASE_URL`). Select the target project in the deployed Admin App and save its key there. The project needs the `ai` feature. Use the [direct AI setup](../../packages/docs/content/docs/provider/spaces.md#run-spaces-with-the-fhir-ai-operation) or provision the [Spaces bots](../../packages/docs/content/docs/provider/spaces.md#request-the-spaces-bots) for the target project. Send a test message in Spaces after signing in to that project.

Xem hướng dẫn [triển khai và nghiệm thu AI Spaces trên Docker Compose](../../deploy/spaces/README.md) cho bản staging dùng dữ liệu giả lập.

### Spaces với dữ liệu giả lập trên local

1. Khởi động API trên `http://localhost:8103/` với PostgreSQL, Redis và `vmContextBotsEnabled: true`. Tạo một project demo riêng. Tài khoản dùng để cài đặt cần quyền quản trị project này. Tùy chọn `--enable-features` dùng phiên Super Admin local để bật `ai` và `bots`.
2. Mở [trang Secrets trên Admin local](http://localhost:3000/admin/secrets), chọn project demo và lưu `OPENAI_API_KEY` với kiểu `string`. Lấy ID của project demo trong **Project Admin → Details**.
3. Chạy các lệnh sau từ thư mục gốc repo bằng PowerShell. Với tài khoản quản trị local khác tài khoản mặc định, đặt thêm `SPACES_LOCAL_EMAIL` và `SPACES_LOCAL_PASSWORD` trong phiên PowerShell.

   ```powershell
   $env:SPACES_LOCAL_PROJECT_ID = '<ID-project-demo>'
   node examples/medplum-demo-bots/scripts/setup-spaces-local.mjs --enable-features --fixtures --verify --activate
   $env:MEDPLUM_BASE_URL = 'http://localhost:8103/'
   npm run dev --workspace medplum-provider
   ```

4. Mở [Spaces local](http://localhost:3001/Spaces/Communication), đăng nhập project demo và chọn **GPT-6 Luna**. Ba bot và các bản ghi fixture giữ nguyên định danh khi cài lại. `--verify` gọi model thật bằng câu hỏi giả lập. `--activate` chọn chế độ ba bot cho project.

Các kịch bản nghiệm thu:

| Luồng               | Câu hỏi hoặc thao tác                                                                                                                                                        | Kết quả mong đợi                                                                                                                                                         |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tìm bệnh nhân       | Tìm bệnh nhân tên Phạm Kiểm Thử. Sau đó tìm lại với ngày sinh `1985-03-01`.                                                                                                  | Lần đầu hỏi chọn giữa hai hồ sơ. Lần sau trả đúng một hồ sơ.                                                                                                             |
| Tóm tắt và xu hướng | Vẽ huyết áp tâm thu mã `8480-6` cho Phạm Kiểm Thử sinh ngày `1985-03-01`.                                                                                                    | Ba số đo `112`, `121`, `116 mmHg`, có liên kết Observation. Mở lại hội thoại vẫn xem được biểu đồ.                                                                       |
| Báo cáo             | Vẽ số lượng Task theo trạng thái của cùng bệnh nhân.                                                                                                                         | Biểu đồ đếm theo trạng thái trong các bản ghi trả về. Có thông báo nếu dữ liệu trả về chỉ là một phần.                                                                   |
| Đặt lịch            | Đặt lịch tái khám cho bệnh nhân trên, dịch vụ **Khám giả lập 1**, chọn giờ trống trong các ngày tới.                                                                         | Thẻ hiện bệnh nhân, bác sĩ, địa điểm và giờ địa phương. **Cancel** đóng đề xuất. **Confirm** tạo đúng một lịch.                                                          |
| Task và liên hệ     | Tạo Task gọi nhắc tái khám hoặc thay số điện thoại/email cho bệnh nhân đã chọn.                                                                                              | Xem nội dung Task hoặc giá trị cũ/mới trước khi xác nhận.                                                                                                                |
| Lệnh giả lập        | Đề xuất xét nghiệm hoặc chuyển tuyến cho bệnh nhân đã chọn.                                                                                                                  | Xác nhận lần đầu lưu ServiceRequest nháp. Mở bản ghi và chọn **Review simulated order** để duyệt mô phỏng. Bản ghi được đánh dấu đã duyệt và giữ ở trạng thái `on-hold`. |
| Quyền đọc           | Đăng nhập tại `/signin?project=<ID-project-demo>` bằng `spaces-viewer@example.com` với mật khẩu fixture `spaces_demo_viewer_2026`. Tìm Phạm Kiểm Thử sinh ngày `1991-09-14`. | Tài khoản chỉ đọc không thấy hồ sơ ngoài phạm vi và không thể thực hiện luồng ghi.                                                                                       |

Chạy nghiệm thu backend bằng `node examples/medplum-demo-bots/scripts/setup-spaces-local.mjs --verify-actions`. Lệnh tạo các bản ghi kiểm thử trong project giả lập để đối chiếu xác nhận lặp, tranh chỗ, phiên thiếu quyền, bản ghi thay đổi và AuditEvent.

### A note on value sets

Some fields in this app (diagnoses, medications, race/ethnicity, and others) autocomplete against clinical terminologies such as ICD-10, RxNorm, and US Core / VSAC value sets. On hosted Medplum, these are provided by shared projects [linked](https://www.medplum.com/docs/access/projects#project-linking) into your project. A fresh self-hosted or local server includes only the base FHIR R4 terminology, so these fields will show a "ValueSet not found" message inline and you will need to enter codes manually. To enable them, upload the value sets and import their code systems into a shared project (see [`CodeSystem/$import`](https://www.medplum.com/docs/api/fhir/operations/codesystem-import)) and link that project, or contact Medplum for access to the hosted terminology.

### About Medplum

[Medplum](https://www.medplum.com/) is an open-source, API-first EHR. Medplum makes it easy to build healthcare apps quickly with less code.

Medplum supports self-hosting and provides a [hosted service](https://app.medplum.com/). Medplum Hello World uses the hosted service as a backend.

- Read our [documentation](https://www.medplum.com/docs)
- Browse our [react component library](https://storybook.medplum.com/)
- Join our [Discord](https://discord.gg/medplum)

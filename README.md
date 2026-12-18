# Money Log

개인용 재무 기록 웹 앱입니다. 계좌와 보유 상품을 관리하고 월별 가계부, 정기납입, Gmail 청구서, 아이폰 알림을 한곳에서 확인합니다. 상담용 재무 현황은 Markdown으로 저장하고 내려받을 수 있습니다.

## 현재 기능

| 화면        | 기능                                                                                            |
| ----------- | ----------------------------------------------------------------------------------------------- |
| 홈          | 계산 잔액, 투자 순납입, 당월 수입·지출·상환, 최근 거래, 납입 현황, 예정 알림                    |
| 월별 가계부 | 수입·지출·계좌이체·부채 상환 기록과 수정·삭제, CMA 출금 후 지출 연결, 월별 집계 및 CSV 다운로드 |
| 출금 확인   | 현대·우리카드 명세서 및 건강보험료 고지서 수집, 정정 확인, 실제 출금 거래 연결 또는 생성        |
| 정기 납입   | 저축·청약 등 월별 납입 계획, 적용 월·만기·계좌 설정, 기존 이체 연결 및 CMA 자금 이동            |
| 계좌 현황   | 계좌 등록·수정·보관, 확인 잔액과 이력, 투자 초기 납입·인출·평가액·보유 상품, IRP 위험/안전 구분 |
| 보고서      | 기준일별 Markdown 미리보기·확정 저장·다운로드, 과거 보고서 보존                                 |
| 알림        | 자동출금 당일·정기납입 전날 오후 6시 알림, 아이폰 홈 화면 앱 구독 및 예정 알림 조회             |

비밀번호 로그인, 기기별 7일 세션, 로그인 시도 제한, 라이트·다크·시스템 테마를 지원합니다. 데스크톱은 사이드바, 모바일은 하단 메뉴를 사용합니다.

현재 범위 밖의 기능은 금융기관 직접 연동, 계약 관리, 부채 잔액·목표 관리, 실시간 시세·매매 원장, Android 푸시입니다. 거래 집계는 2026년 11월 1일부터입니다. 재무 계산과 저장 기준은 [설계 문서](docs/design.md)를 참고하세요.

## 기술 구성

- React Router Framework Mode, React 19, TypeScript, Vite
- Tailwind CSS 4, shadcn/ui, Radix UI, Lucide
- Cloudflare Workers에서 SSR 및 요청·예약 처리, D1(SQLite) 직접 SQL
- Gmail API OAuth 읽기 전용, SEED 복호화 및 unpdf PDF 텍스트 추출
- Web Push(VAPID, Service Worker), npm과 Node.js 24

| 경로                             | 역할                                        |
| -------------------------------- | ------------------------------------------- |
| `app/routes/`, `app/components/` | 화면, loader/action, UI                     |
| `app/lib/`                       | 인증, 금융 도메인, DB, Gmail·푸시, 캐시     |
| `workers/app.ts`                 | Worker 요청 처리 및 Cron                    |
| `migrations/`                    | 순서대로 적용하는 D1 스키마 변경            |
| `public/`                        | 웹 앱 manifest, Service Worker, 정적 리소스 |
| `scripts/`, `tests/`             | 개발·배포 도구 및 회귀 테스트               |

## 로컬 실행

Node.js 24 이상과 npm이 필요합니다. nvm을 사용한다면 `nvm use`로 맞춥니다.

```sh
npm ci
npm run password:setup
npm run db:migrate
npm run dev
```

터미널에 표시되는 주소에 접속합니다. 비밀번호는 9자 이상으로 설정하고, 변경할 때는 `npm run password:setup -- --replace` 후 서버를 재시작합니다. 비밀번호 해시는 Git에서 제외된 `.dev.vars`에 저장됩니다. 초기 DB에는 실제 계좌나 금액을 자동 생성하지 않습니다.

### 환경 변수와 Secrets

로컬 `.dev.vars`는 `password:setup`으로 만들고 [.dev.vars.example](.dev.vars.example)의 선택 항목을 추가합니다. 운영 비밀값은 Cloudflare Worker Secrets로 입력합니다. `APP_ORIGIN`은 운영 설정의 공개 환경 변수이며 서비스 주소의 프로토콜·호스트와 정확히 일치해야 합니다.

| 이름                      | 설정                  | 용도                                                  |
| ------------------------- | --------------------- | ----------------------------------------------------- |
| `PASSWORD_HASH`           | 필수, Secret          | 로그인 비밀번호 해시. 설정 스크립트 사용              |
| `AUTH_VERSION`            | 필수, Secret          | 현재 인증 버전. 비밀번호 변경 시 기존 세션 무효화     |
| `APP_ORIGIN`              | 운영 필수             | 서비스 HTTPS origin (경로 없음)                       |
| `GMAIL_CLIENT_ID`         | Gmail 사용 시, Secret | OAuth Desktop 앱 클라이언트 ID                        |
| `GMAIL_CLIENT_SECRET`     | Gmail 사용 시, Secret | OAuth 클라이언트 비밀값                               |
| `GMAIL_REFRESH_TOKEN`     | Gmail 사용 시, Secret | 읽기 전용 권한 갱신 토큰                              |
| `CARD_STATEMENT_PASSWORD` | Gmail 사용 시, Secret | 카드 및 건강보험료 명세서 해독 암호                   |
| `HEALTH_WITHDRAWAL_DAY`   | 선택                  | `10`으로 설정 시 정기 건강보험료 자동출금 예정일 추정 |
| `PUSH_VAPID_JWK`          | 푸시 사용 시, Secret  | 비공개 P-256 JWK JSON. 기존 구독 유지 시 같은 키 사용 |
| `PUSH_SCHEDULE_ENABLED`   | 선택                  | `1`이면 정규 예약 알림 활성화                         |

## Gmail 연동

1. Google Cloud의 Gmail API를 활성화하고 OAuth Desktop app 클라이언트(읽기 전용)를 생성합니다.
2. 대상 Gmail 계정에 `카드명세서`, `보험명세서` 라벨을 만들고 해당 메일을 분류합니다.
3. `.dev.vars`에 명세서 암호를 설정한 뒤 로컬 연결 스크립트를 실행합니다.

   ```sh
   node scripts/gmail-oauth-local.mjs /path/to/oauth-client.json your@gmail.com
   ```

4. 브라우저에서 대상 계정에 권한을 승인합니다. 스크립트는 자격 증명을 `.dev.vars`에 저장합니다.
5. 운영에서는 Gmail의 세 OAuth 값과 명세서 암호를 각각 `npx wrangler secret put <NAME> --config wrangler.production.jsonc`로 등록합니다.

**월별 가계부 → 출금 확인 → Gmail 지금 가져오기**에서 수동 수집합니다. 한국 시간 매일 오전 9시·오후 6시에도 자동 수집합니다. 카드 원본은 메모리에서 해독하고, 건강보험료 PDF는 파싱이 완료될 때까지 D1에 임시 저장합니다. 건강보험 고지서의 다운로드 링크는 한 번만 사용될 수 있어 다운로드 실패·중단 건은 공단에서 새 고지서를 발송받아 수집하는 방식으로 복구합니다. 저장된 PDF의 파싱 실패는 암호나 파서를 확인하고 다시 가져오면 재처리합니다.

ChatGPT Gmail 연결과 앱의 OAuth 자격 증명은 서로 독립적입니다.

## 아이폰 웹 푸시

1. iOS 16.4 이상에서 HTTPS 운영 주소를 Safari로 열고 홈 화면에 추가합니다.
2. 홈 화면 앱에서 로그인 후 **출금 확인 → 아이폰 알림 → 알림 켜기**를 선택하고 권한을 허용합니다.
3. **테스트 알림**으로 수신과 알림 탭 이동을 확인합니다. **알림 끄기**로 이 기기 구독을 해제할 수 있습니다.
4. 테스트가 완료되면 `PUSH_SCHEDULE_ENABLED=1`을 운영 Secret에 등록해 정규 발송을 활성화합니다.

출금 확인은 카드대금·출금일이 확인된 건강보험료의 출금 당일 오후 6시, 정기납입은 납입일 전날 오후 6시에 발송합니다. 확인 완료·0원 항목은 제외하고 같은 유형은 기기별 한 건으로 묶습니다. 푸시에는 금융 정보가 포함되지 않습니다. `HEALTH_WITHDRAWAL_DAY`와 카드 출금일·공휴일 규칙은 [설계 문서](docs/design.md)에 설명되어 있습니다.

## Cloudflare 운영 배포

최초 준비 시 다음 절차를 따릅니다. 기존 운영 DB가 있다면 해당 리소스를 사용합니다.

```sh
npx wrangler login
npx wrangler d1 create money-log-production
cp wrangler.production.example.jsonc wrangler.production.jsonc
```

`wrangler.production.jsonc`에 실제 D1 ID와 HTTPS `APP_ORIGIN`을 입력합니다. 이 파일은 Git에서 제외됩니다. 비밀번호·인증 버전은 다음 명령으로 운영 Secrets에 설정합니다. 재실행 시 기존 세션 전체가 만료됩니다.

```sh
npm run password:setup -- --remote
```

운영 변경 전 백업 후 미적용 마이그레이션을 확인하고 적용합니다. 이후 검증·운영 빌드·배포를 수행합니다.

```sh
npx wrangler d1 migrations list DB --remote --config wrangler.production.jsonc
npx wrangler d1 migrations apply DB --remote --config wrangler.production.jsonc
npm run deploy
npx wrangler deployments list --config wrangler.production.jsonc
```

`npm run deploy`는 실제 운영 설정이 있어야 실행되며 `npm run check` 후 Worker를 배포합니다. DB 마이그레이션은 별도로 적용합니다. 이번 정리의 신규 `0012_import_tracking_and_indexes.sql`은 기존 `0011`까지의 DB에 순차 적용합니다.

### Workers Builds에서 GitHub 연동

- Cloudflare에서 저장소와 `main` 브랜치를 연결할 수 있습니다. 자동 배포가 활성화되어 있다면 `main` 푸시 시 배포 여부를 확인하세요.
- 빌드 환경 변수 `MONEY_LOG_PRODUCTION=1`, `MONEY_LOG_D1_ID`, `MONEY_LOG_ORIGIN`을 등록합니다.
- 빌드 명령은 `node scripts/production-config.mjs && npm run check`, 배포 명령은 `npx wrangler deploy --config build/server/wrangler.json`입니다.
- 비밀값은 런타임 Secrets에 둡니다. 개발·미리보기에는 별도의 D1 및 Secrets를 연결합니다.

### 사용량 확인

Workers Free의 일 요청 100,000건, 실행당 CPU 10ms·외부 하위 요청 50건, D1 일 읽기 500만 행·쓰기 10만 행 한도와 실제 사용량을 비교합니다. PDF 파싱, 카드 복호화, 로그인, 예약 Gmail 및 푸시가 겹치는 날은 CPU 지표를 확인합니다.

2026-12-18 운영 Analytics 점검에서는 최근 24시간 Worker 실행 70건(HTTP 68건, Cron 2건) 및 실행 오류 0건이 확인됐습니다. HTTP CPU P99는 약 164ms이고 Cron은 약 8.95ms였습니다. 해당 기간 외부 하위 요청은 HTTP 전체 2건, Cron 전체 12건이었습니다. D1은 12월 17일 UTC 기준 읽기 1,839행·쓰기 30행이었습니다. 운영 실행의 사용 모델과 계정 기본 설정은 `standard`로 조회됐습니다. 청구 플랜 확인과 Free CPU 제한에서의 실기기·실데이터 검증은 남아 있습니다.

[Workers 한도](https://developers.cloudflare.com/workers/platform/limits/) · [Workers 요금](https://developers.cloudflare.com/workers/platform/pricing/) · [D1 사용량](https://developers.cloudflare.com/d1/observability/metrics-analytics/)

## 테스트 및 운영 검증

```sh
npm run typecheck
npm test
npm run build
# 전체 검사
npm run check
```

테스트는 메모리 SQLite에 모든 실제 마이그레이션을 적용하고 가상 데이터로 실행합니다. 폐기 가능한 로컬 DB에 테스트 비밀번호를 설정하고 개발 서버를 실행한 뒤 HTTP 통합 검증을 추가할 수 있습니다.

```sh
MONEY_LOG_TEST_URL=http://127.0.0.1:5173 MONEY_LOG_TEST_PASSWORD='<테스트 비밀번호>' npm run test:http
```

이 명령은 가상 계좌 8개 및 보고서를 생성합니다. 실제 데이터를 기록한 로컬·운영 DB에 실행하지 않습니다.

| 구현·자동 검증 범위                          | 운영에서 확인할 항목                                         |
| -------------------------------------------- | ------------------------------------------------------------ |
| 계좌·상품·잔액·원장·정기납입·보고서          | 실데이터 변경 전후 계산, CSV/MD 다운로드                     |
| 카드·건강보험료 수집, 거래 연결 및 중복 방지 | 다음 실제 청구서의 자동 수집, 정정 양식과 PDF 실패 복구      |
| Web Push 암호화·구독·예약 대상 및 중복 방지  | iPhone 신규 등록·해제·재등록·테스트 알림, 오후 6시 정규 수신 |
| 로컬 SSR, 마이그레이션, 인증                 | 운영 배포 후 로그인·화면 연결 및 CPU·D1 지표                 |

## 백업 및 복원

운영 변경 전 SQL 백업을 생성해 Git 밖에 보관합니다. `backups/`도 Git 제외 대상입니다.

```sh
mkdir -p backups
npx wrangler d1 export DB --remote --config wrangler.production.jsonc --output backups/money-log.sql
```

복원은 데이터를 넣지 않은 별도의 개발 D1에서 연습하고 계좌·거래·보고서를 확인합니다.

```sh
npx wrangler d1 execute DB --remote --config wrangler.restore.jsonc --file backups/money-log.sql
```

Cloudflare D1 Time Travel도 복구 수단으로 사용할 수 있습니다. Markdown은 상담용 보고서이며 전체 DB 복구는 SQL 백업을 사용합니다. 복원 후 인증 버전을 갱신해 백업에 포함됐을 수 있는 과거 세션을 만료시킵니다.

## 추가 문서

- [설계 및 데이터 정책](docs/design.md)
- [오픈소스 고지](THIRD_PARTY_NOTICES.md)

실제 금융 데이터, 명세서 원본, 백업, 보고서, OAuth 및 인증 비밀값을 Git에 커밋하지 않습니다.

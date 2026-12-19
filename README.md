# 서버 메시지 콘솔

공유 비밀번호로 로그인해 Discord 봇이 들어가 있는 서버의 텍스트·공지 채널을 읽고, 봇 계정으로 메시지를 보내는 개인용 웹 앱입니다. 웹 화면과 서버 API, Discord Gateway 연결은 하나의 Node.js 서비스에서 실행합니다.

## 필요한 것

- Node.js 22.12 이상
- Discord 계정과 Discord Developer Portal 접근 권한
- Render 계정 및 GitHub 저장소 (배포할 때)

## 로컬 실행

1. 저장소를 내려받고 의존성을 설치합니다.

   ```sh
   npm install
   ```

2. `.env.example`을 `.env`로 복사하고 값을 채웁니다.

   ```env
   DISCORD_BOT_TOKEN=Developer-Portal에서-복사한-봇-토큰
   SITE_PASSWORD=사이트-접속용-공유-비밀번호
   SESSION_SECRET=32자-이상의-임의-비밀값
   PORT=3000
   ```

   PowerShell에서는 `Copy-Item .env.example .env`로 복사할 수 있습니다. 세션 키는 `openssl rand -base64 32`로 생성할 수 있습니다. `.env`와 봇 토큰은 GitHub에 올리지 마세요.

3. 개발 서버를 실행합니다.

   ```sh
   npm run dev
   ```

4. 브라우저에서 `http://localhost:5173`을 열고 `SITE_PASSWORD`로 로그인합니다. 개발용 Vite 서버가 화면 요청을 Node API로 전달합니다.

## Discord 봇 만들기 및 초대

1. [Discord Developer Portal](https://discord.com/developers/applications)에서 **New Application**을 만들고 **Bot** 메뉴에서 봇을 추가합니다.
2. 봇 토큰을 복사해 `.env`의 `DISCORD_BOT_TOKEN`에 저장합니다. 토큰을 공개 저장소나 채팅에 올리지 마세요. 노출되면 Developer Portal에서 재발급합니다.
3. Bot 설정의 **Privileged Gateway Intents**에서 다음 세 항목을 켭니다.
   - **Message Content Intent**: 메시지 내용과 이미지 첨부 표시
   - **Server Members Intent**: 멤버 목록과 멘션 추천
   - **Presence Intent**: 온라인·자리 비움·방해 금지·오프라인 표시
4. **OAuth2 → URL Generator**에서 `bot` scope를 선택하고 다음 권한만 고릅니다.
   - View Channels
   - Read Message History
   - Send Messages
   - Connect
   - Speak
5. 생성된 초대 URL을 열어 봇을 서버에 추가합니다. 서버 채널별 권한 덮어쓰기도 확인하세요. 관리자 권한은 필요하지 않습니다.
6. 로컬에서 앱을 실행해 로그인하고, 왼쪽 서버 목록과 읽기 가능한 텍스트·공지 채널이 나타나는지 확인합니다.

봇이 볼 수 있는 채널 목록에는 `View Channel`과 `Read Message History`가 모두 있는 채널만 표시됩니다. `Send Messages`가 없으면 해당 채널은 읽기 전용으로 표시됩니다. 사이트의 멘션 추천에서 선택한 사용자·역할만 호출되며 `@everyone`/`@here`는 허용하지 않습니다. 멤버 및 상태 인텐트를 켜면 봇이 서버 구성원과 접속 상태 정보를 받습니다.

## Render 무료 배포

저장소에 이미 포함된 `render.yaml`을 이용하는 방법입니다.

1. 프로젝트를 GitHub 저장소에 올립니다. `.env`가 커밋되지 않았는지 확인합니다.
2. Render Dashboard에서 **New → Blueprint**를 선택해 GitHub 저장소를 연결하고 `render.yaml`을 적용합니다.
3. 서비스 환경변수 입력 화면에서 아래 비밀값을 설정합니다.
   - `DISCORD_BOT_TOKEN`: Discord Developer Portal의 Bot Token
   - `SITE_PASSWORD`: 사이트 공유 비밀번호
   - `SESSION_SECRET`: 32자 이상의 임의 문자열
4. Blueprint가 Web Service를 만들면 빌드와 배포가 자동으로 진행됩니다. 설정은 `npm ci --include=dev && npm run build`, 시작 명령은 `npm start`, 상태 확인 경로는 `/api/health`입니다.
5. Render가 제공하는 `onrender.com` 주소를 열어 접속 비밀번호를 입력합니다. 이후 GitHub에 푸시하면 자동 배포됩니다.

Render 무료 웹 서비스는 수신 요청이 15분간 없으면 잠들 수 있습니다. 잠든 뒤 첫 접속은 약 1분 걸릴 수 있고, 이 시간에는 봇의 Gateway 연결이 중단됩니다. 서비스가 다시 켜지면 Discord에 재접속하며, 채널을 열 때 최근 메시지를 Discord에서 다시 가져옵니다. 무료 서비스의 파일 시스템은 재시작 때 초기화되므로 이 앱은 메시지 기록을 로컬 파일에 저장하지 않습니다.

항상 켜진 봇이 필요해지면 Render Dashboard에서 서비스의 **Instance Type**을 유료 컴퓨트로 변경합니다. 현재 최저 컴퓨트는 Render 가격표를 확인하세요. 변경 시점의 요금과 무료 플랜 한도는 [Render 공식 문서](https://render.com/docs/free), [가격표](https://render.com/pricing)를 참고합니다.

## API 및 동작

- `GET /api/health`: 로그인 없이 확인하는 liveness 상태. 앱 프로세스가 응답하면 HTTP 200을 반환하고, 봇 연결 여부·가동 시간·확인 시각을 JSON으로 보여줍니다. 봇이 Discord에 재연결 중이어도 Render가 웹 서비스를 불필요하게 재시작하지 않도록 봇 상태는 `status: "degraded"`로 표시합니다.
- `GET /api/ready`: 로그인 없이 확인하는 readiness 상태. 봇이 Discord에 연결되면 HTTP 200 (`ready: true`), 연결되지 않았으면 HTTP 503 (`ready: false`)을 반환합니다.
- `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`: 공유 비밀번호와 보안 세션
- `GET /api/guilds`, `GET /api/guilds/:guildId/channels`: 봇이 속한 서버와 읽을 수 있는 채널
- `GET /api/guilds/:guildId/voice-channels`, `POST /api/voice/join`, `POST /api/voice/leave`: 음성 채널과 브라우저 음성 연결
- `GET /api/guilds/:guildId/members`, `GET /api/guilds/:guildId/mentions?q=...`: 온라인 멤버 목록과 멘션 추천
- `GET /api/guilds/:guildId/channels/:channelId/messages?before=<messageId>`: 최근 50개 또는 이전 메시지 50개
- `POST /api/guilds/:guildId/channels/:channelId/messages`: 텍스트 전송 (최대 2,000자)
- `/ws`: 로그인 쿠키와 요청 Origin을 확인하는 실시간 채널 업데이트 연결

채팅 입력창에 포커스가 없어도 텍스트 키를 누르면 현재 채널 입력란으로 이어집니다. `@` 멘션 추천은 위·아래 화살표로 이동하고 Enter로 선택할 수 있습니다. 설정은 브라우저에 저장되며 일반 다크, Liquid Glass, 인스타그램, 라이트 테마와 알림음·촘촘한 메시지·Enter 전송 방식을 고를 수 있습니다. 음성 채널은 브라우저 마이크 권한이 필요하며 앱은 브라우저 음성을 Discord의 봇 계정으로 전달하고 Discord 사용자 음성을 브라우저에서 재생합니다. 통화 음성은 보관하지 않습니다. 현재 음성 브리지는 한 번에 한 음성 채널에 연결합니다.

메시지 작성·수정·삭제 이벤트는 현재 선택된 채널에만 화면에 반영됩니다. 기록은 Discord에서 읽어오고 앱 데이터베이스에는 보관하지 않습니다. 일반 텍스트와 공지 채널, 이미지 첨부 미리보기, 실제 Discord 답장, 링크 클릭, 메시지 복사와 날짜 구분을 지원합니다. 브라우저에서 마이크 권한을 허용하면 봇이 음성 채널에 참가해 브라우저 마이크를 전달하고 Discord 참가자의 음성을 재생합니다. 음성 설정의 입력 감도는 작은 소리를 걸러내고, 수신 음량은 들리는 소리를 조절합니다. 표시 이름은 이 사이트의 통화 패널에만 적용되며 Discord에서는 봇 계정 이름이 표시됩니다. 파일 업로드, 포럼/스레드 채널, 개인별 Discord 로그인은 포함하지 않습니다. 다른 봇의 버튼과 투표 응답은 Discord의 사용자 계정에서 발생하는 상호작용이라 봇 토큰으로 대신 클릭하거나 투표할 수 없습니다.

## 확인 방법

자동 검증:

```sh
npm test
npm run build
```

실제 Discord 서버와 연결한 뒤 다음 항목도 확인합니다.

- 잘못된 비밀번호는 거부되고, 로그인하지 않은 API 및 WebSocket 연결은 차단됩니다.
- 봇이 속한 서버와 읽기 권한이 있는 텍스트·공지 채널만 나옵니다.
- 기록 읽기 권한이 없는 채널은 목록에서 빠지고, 보내기 권한이 없는 채널에서는 작성란이 비활성화됩니다.
- 최근 메시지, 이전 50개 페이지, 이미지 미리보기, 사이트에서 보낸 메시지가 표시됩니다.
- Discord 앱에서 보낸 새 메시지와 수정·삭제가 화면에 실시간 반영됩니다.
- Render에서 잠든 서비스를 다시 연 뒤 봇이 재접속하고 최신 메시지를 읽어옵니다.


import "dotenv/config";
import { createServer } from "node:http";
import { createApp, attachRealtime, createAppConfigFromEnv } from "./app";
import { createDiscordClient } from "./discord";
import { VoiceBridge } from "./voice";

const config = createAppConfigFromEnv();
const client = createDiscordClient(process.env.DISCORD_BOT_TOKEN);
const voiceBridge = new VoiceBridge();
const app = createApp(client, config, voiceBridge);
const server = createServer(app);
const realtime = attachRealtime(server, client, config.sessionSecret, voiceBridge);
const port = Number(process.env.PORT ?? 3000);

server.listen(port, "0.0.0.0", () => {
  console.log(`서버가 ${port} 포트에서 실행 중입니다.`);
  if (!process.env.DISCORD_BOT_TOKEN) {
    console.warn("DISCORD_BOT_TOKEN이 설정되지 않아 서버 및 채널 API는 사용할 수 없습니다.");
  }
});

const shutdown = () => {
  void voiceBridge.leave();
  realtime.close();
  client?.destroy();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);


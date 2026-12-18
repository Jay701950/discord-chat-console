import "dotenv/config";
import { createServer } from "node:http";
import { createApp, attachRealtime, createAppConfigFromEnv } from "./app";
import { createDiscordClient } from "./discord";

const config = createAppConfigFromEnv();
const client = createDiscordClient(process.env.DISCORD_BOT_TOKEN);
const app = createApp(client, config);
const server = createServer(app);
const realtime = attachRealtime(server, client, config.sessionSecret);
const port = Number(process.env.PORT ?? 3000);

if (client) {
  client.once("ready", () => {
    console.log(`Discord 봇 ${client.user?.tag ?? "unknown"} 연결 완료. 서버 ${client.guilds.cache.size}개`);
  });
  client.on("guildCreate", () => {
    console.log(`Discord 서버 가입 이벤트. 현재 서버 ${client.guilds.cache.size}개`);
  });
  client.on("guildDelete", () => {
    console.log(`Discord 서버 나가기 이벤트. 현재 서버 ${client.guilds.cache.size}개`);
  });
}

server.listen(port, "0.0.0.0", () => {
  console.log(`서버가 ${port} 포트에서 실행 중입니다.`);
  if (!process.env.DISCORD_BOT_TOKEN) {
    console.warn("DISCORD_BOT_TOKEN이 설정되지 않아 서버 및 채널 API는 사용할 수 없습니다.");
  }
});

const shutdown = () => {
  realtime.close();
  client?.destroy();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { ChannelType, PermissionFlagsBits, type Client, type VoiceBasedChannel } from "discord.js";
import { WebSocket, WebSocketServer } from "ws";
import { AppError, botIsReady, fetchMessages, isReadableByBot, isSnowflake, isSupportedChannel, listGuildMembers, listReadableChannels, listVoiceChannels, listVoiceParticipants, searchGuildMentions, sendMessage, toGuildSummary, toMemberSummary, toMessageDto } from "./discord";
import type { VoiceBridge } from "./voice";
import { clearSessionCookie, createSessionValue, isAuthenticatedCookie, passwordsMatch, sessionCookie } from "./auth";
import type { RealtimeEvent } from "../shared/types";

interface AppConfig {
  sitePassword: string;
  sessionSecret: string;
  secureCookies: boolean;
}

const loginSchema = z.object({ password: z.string().min(1).max(256) });
const sendSchema = z.object({ content: z.string().trim().min(1).max(2000), replyToId: z.string().optional() });
const voiceJoinSchema = z.object({ guildId: z.string(), channelId: z.string(), outputVolume: z.number().min(0).max(1).default(0.8) });

function cookieIsValid(req: Request, secret: string): boolean {
  return isAuthenticatedCookie(req.headers.cookie, secret);
}

function requireAuth(secret: string): express.RequestHandler {
  return (req, res, next) => {
    if (!cookieIsValid(req, secret)) {
      res.status(401).json({ error: "로그인이 필요합니다." });
      return;
    }
    next();
  };
}

function requireSameOrigin(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get("origin");
  if (!origin) {
    next();
    return;
  }
  try {
    if (new URL(origin).host !== req.get("host")) {
      res.status(403).json({ error: "허용되지 않은 요청입니다." });
      return;
    }
  } catch {
    res.status(403).json({ error: "허용되지 않은 요청입니다." });
    return;
  }
  next();
}

function assertSnowflake(value: string, label: string): void {
  if (!isSnowflake(value)) throw new AppError(400, `${label} 형식이 올바르지 않습니다.`);
}

function routeSnowflake(value: string | string[], label: string): string {
  if (typeof value !== "string") throw new AppError(400, `${label} 형식이 올바르지 않습니다.`);
  assertSnowflake(value, label);
  return value;
}

export function createApp(client: Client | null, config: AppConfig, voiceBridge?: VoiceBridge) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' https://cdn.discordapp.com https://media.discordapp.net; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    );
    next();
  });
  app.use(express.json({ limit: "32kb" }));

  const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "로그인 시도가 너무 많습니다. 잠시 후 다시 시도하세요." },
  });
  const sendLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "메시지를 너무 빠르게 보내고 있습니다." },
  });

  app.get("/api/health", (_req, res) => {
    const botOnline = botIsReady(client);
    res.setHeader("Cache-Control", "no-store");
    res.json({
      status: botOnline ? "ok" : "degraded",
      service: "discord-chat-console",
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
      bot: { online: botOnline },
    });
  });

  app.get("/api/ready", (_req, res) => {
    const botOnline = botIsReady(client);
    res.setHeader("Cache-Control", "no-store");
    res.status(botOnline ? 200 : 503).json({
      ready: botOnline,
      service: "discord-chat-console",
      bot: { online: botOnline },
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/auth/me", (req, res) => {
    res.json({ authenticated: cookieIsValid(req, config.sessionSecret) });
  });

  app.post("/api/auth/login", loginLimiter, requireSameOrigin, (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success || !passwordsMatch(parsed.data.password, config.sitePassword)) {
      res.status(401).json({ error: "비밀번호가 올바르지 않습니다." });
      return;
    }
    res.setHeader("Set-Cookie", sessionCookie(createSessionValue(config.sessionSecret), config.secureCookies));
    res.json({ authenticated: true });
  });

  app.post("/api/auth/logout", requireSameOrigin, (_req, res) => {
    res.setHeader("Set-Cookie", clearSessionCookie(config.secureCookies));
    res.json({ authenticated: false });
  });

  app.get("/api/bot/status", requireAuth(config.sessionSecret), (_req, res) => {
    res.json({ online: botIsReady(client), username: client?.user?.tag ?? null });
  });

  app.get("/api/guilds", requireAuth(config.sessionSecret), (_req, res) => {
    if (!botIsReady(client)) {
      res.status(503).json({ error: client ? "봇이 Discord에 연결 중입니다." : "DISCORD_BOT_TOKEN 환경변수를 설정하세요." });
      return;
    }
    res.json({ guilds: [...client.guilds.cache.values()].map(toGuildSummary) });
  });

  app.get("/api/guilds/:guildId/channels", requireAuth(config.sessionSecret), async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      if (!botIsReady(client)) throw new AppError(503, "봇이 아직 Discord에 연결되지 않았습니다.");
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new AppError(404, "서버를 찾을 수 없습니다.");
      res.json({ channels: await listReadableChannels(guild) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/guilds/:guildId/members", requireAuth(config.sessionSecret), async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      if (!botIsReady(client)) throw new AppError(503, "봇이 아직 Discord에 연결되지 않았습니다.");
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new AppError(404, "서버를 찾을 수 없습니다.");
      res.json({ members: await listGuildMembers(guild) });
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/guilds/:guildId/voice-channels", requireAuth(config.sessionSecret), async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      if (!botIsReady(client)) throw new AppError(503, "봇이 아직 Discord에 연결되지 않았습니다.");
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new AppError(404, "서버를 찾을 수 없습니다.");
      res.json({ channels: await listVoiceChannels(guild) });
    } catch (error) { next(error); }
  });

  app.post("/api/voice/join", requireAuth(config.sessionSecret), requireSameOrigin, async (req, res, next) => {
    try {
      if (!voiceBridge) throw new AppError(503, "음성 통화 기능을 사용할 수 없습니다.");
      const parsed = voiceJoinSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, "음성 채널 정보가 올바르지 않습니다.");
      assertSnowflake(parsed.data.guildId, "서버 ID");
      assertSnowflake(parsed.data.channelId, "채널 ID");
      try {
        const room = await voiceBridge.join(client, parsed.data.guildId, parsed.data.channelId, parsed.data.outputVolume);
        res.json({ joined: true, ...room });
      } catch (error) {
        throw new AppError(400, error instanceof Error ? error.message : "음성 채널에 연결하지 못했습니다.");
      }
    } catch (error) { next(error); }
  });

  app.post("/api/voice/leave", requireAuth(config.sessionSecret), requireSameOrigin, async (_req, res, next) => {
    try {
      const room = await voiceBridge?.leave();
      res.json({ joined: false, ...(room ?? {}) });
    } catch (error) { next(error); }
  });

  app.get("/api/guilds/:guildId/mentions", requireAuth(config.sessionSecret), async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      const query = typeof req.query.q === "string" ? req.query.q.slice(0, 64) : "";
      if (!botIsReady(client)) throw new AppError(503, "봇이 아직 Discord에 연결되지 않았습니다.");
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new AppError(404, "서버를 찾을 수 없습니다.");
      res.json(await searchGuildMentions(guild, query));
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/guilds/:guildId/channels/:channelId/messages", requireAuth(config.sessionSecret), async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      const channelId = routeSnowflake(req.params.channelId, "채널 ID");
      const before = typeof req.query.before === "string" ? req.query.before : undefined;
      if (before) assertSnowflake(before, "메시지 ID");
      const page = await fetchMessages(client, guildId, channelId, before);
      res.json({ messages: page.messages, hasMore: page.hasMore, canSend: page.canSend });
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/guilds/:guildId/channels/:channelId/messages", requireAuth(config.sessionSecret), requireSameOrigin, sendLimiter, async (req, res, next) => {
    try {
      const guildId = routeSnowflake(req.params.guildId, "서버 ID");
      const channelId = routeSnowflake(req.params.channelId, "채널 ID");
      const parsed = sendSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(400, "메시지는 1~2000자여야 합니다.");
      if (parsed.data.replyToId) assertSnowflake(parsed.data.replyToId, "답장 메시지 ID");
      const message = await sendMessage(client, guildId, channelId, parsed.data.content, parsed.data.replyToId);
      res.status(201).json({ message });
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API 경로를 찾을 수 없습니다." });
  });

  app.use(express.static("dist/public", { index: false, maxAge: "1h" }));
  app.get(/.*/, (_req, res, next) => {
    res.sendFile("index.html", { root: "dist/public" }, (error) => {
      if (error) next(error);
    });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    if (error instanceof AppError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    const discordCode = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (discordCode === 50001 || discordCode === 50013) {
      res.status(403).json({ error: "봇에 필요한 Discord 채널 권한이 없습니다." });
      return;
    }
    console.error("요청 처리 중 오류가 발생했습니다.", error instanceof Error ? error.message : "unknown error");
    res.status(500).json({ error: "요청을 처리하지 못했습니다. 잠시 후 다시 시도하세요." });
  });

  return app;
}

export function attachRealtime(server: import("node:http").Server, client: Client | null, sessionSecret: string, voiceBridge?: VoiceBridge) {
  const sockets = new Set<WebSocket>();
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 8192 });

  const broadcast = (event: RealtimeEvent) => {
    const data = JSON.stringify(event);
    for (const socket of sockets) {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    }
  };

  server.on("upgrade", (req, socket, head) => {
    let pathname = "";
    try {
      pathname = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`).pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== "/ws" && pathname !== "/ws/voice") {
      socket.destroy();
      return;
    }

    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
      } catch {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    if (!isAuthenticatedCookie(req.headers.cookie, sessionSecret)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wsServer.handleUpgrade(req, socket, head, (websocket) => {
      wsServer.emit("connection", websocket, req);
    });
  });

  wsServer.on("connection", (socket, req) => {
    const requestUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    if (requestUrl.pathname === "/ws/voice") {
      voiceBridge?.bindSocket(socket, requestUrl.searchParams.get("guildId") ?? "", requestUrl.searchParams.get("channelId") ?? "");
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => sockets.delete(socket));
    socket.send(JSON.stringify({ type: "bot.status", online: botIsReady(client) } satisfies RealtimeEvent));
  });

  if (client) {
    client.once("ready", () => broadcast({ type: "bot.status", online: true }));
    client.on("shardDisconnect", () => broadcast({ type: "bot.status", online: false }));
    client.on("shardReconnecting", () => broadcast({ type: "bot.status", online: false }));
    client.on("shardReady", () => broadcast({ type: "bot.status", online: true }));
    client.on("messageCreate", (message) => {
      if (!message.guildId || !isSupportedChannel(message.channel) || !isReadableByBot(message.channel)) return;
      broadcast({ type: "message.create", message: toMessageDto(message) });
    });
    client.on("messageUpdate", async (_oldMessage, newMessage) => {
      try {
        const message = newMessage.partial ? await newMessage.fetch() : newMessage;
        if (!message.guildId || !isSupportedChannel(message.channel) || !isReadableByBot(message.channel)) return;
        broadcast({ type: "message.update", message: toMessageDto(message) });
      } catch {
        // If Discord no longer exposes the message, the next history fetch will reconcile the view.
      }
    });
    client.on("messageDelete", (message) => {
      const channel = message.channel;
      if (!message.guildId || !isSupportedChannel(channel) || !isReadableByBot(channel)) return;
      broadcast({ type: "message.delete", channelId: message.channelId, messageId: message.id });
    });
    client.on("presenceUpdate", (_oldPresence, presence) => {
      if (!presence.guild || !presence.member || presence.member.user.bot) return;
      broadcast({ type: "member.update", guildId: presence.guild.id, member: toMemberSummary(presence.member) });
    });
    client.on("guildMemberAdd", (member) => {
      if (!member.user.bot) broadcast({ type: "member.update", guildId: member.guild.id, member: toMemberSummary(member) });
    });
    client.on("guildMemberRemove", (member) => {
      if (!member.user.bot) broadcast({ type: "member.delete", guildId: member.guild.id, memberId: member.id });
    });
    client.on("voiceStateUpdate", (oldState, newState) => {
      const channelIds = new Set([oldState.channelId, newState.channelId].filter((id): id is string => Boolean(id)));
      for (const channelId of channelIds) {
        const channel = newState.guild.channels.cache.get(channelId);
        if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) continue;
        const botMember = newState.guild.members.me;
        const permissions = botMember ? channel.permissionsFor(botMember) : null;
        if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.Connect) || !permissions.has(PermissionFlagsBits.Speak)) continue;
        broadcast({
          type: "voice.channel.members",
          guildId: newState.guild.id,
          channelId,
          members: listVoiceParticipants(channel as VoiceBasedChannel, voiceBridge?.speakingUsersFor(newState.guild.id, channelId)),
        });
      }
    });
  }

  return { wsServer, broadcast, close: () => wsServer.close() };
}

export function createAppConfigFromEnv() {
  const sitePassword = process.env.SITE_PASSWORD;
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sitePassword) throw new Error("SITE_PASSWORD 환경변수를 설정해야 합니다.");
  if (!sessionSecret || sessionSecret.length < 32) throw new Error("SESSION_SECRET은 32자 이상이어야 합니다.");
  return {
    sitePassword,
    sessionSecret,
    secureCookies: process.env.NODE_ENV === "production",
  } satisfies AppConfig;
}



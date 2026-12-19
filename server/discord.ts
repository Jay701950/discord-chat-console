import {
  ChannelType,
  Client,
  GatewayIntentBits,
  PermissionFlagsBits,
  type Channel,
  type Guild,
  type GuildMember,
  type Message,
  type Snowflake,
  type VoiceBasedChannel,
} from "discord.js";
import { channelAccess, isImageAttachment } from "./access";
import type { ChannelSummary, GuildSummary, ImageAttachment, MemberSummary, MessageDto, RoleSummary, VoiceChannelSummary, VoiceParticipantSummary } from "../shared/types";

export const supportedChannelTypes = new Set<number>([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
]);

export class AppError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function isSupportedChannel(channel: Channel | null): channel is Extract<
  Channel,
  { type: ChannelType.GuildText | ChannelType.GuildAnnouncement }
> {
  return channel !== null && supportedChannelTypes.has(channel.type);
}

export function createDiscordClient(token: string | undefined): Client | null {
  if (!token) return null;
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.GuildMembers,
      GatewayIntentBits.GuildPresences,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });
  void client.login(token).catch(() => {
    console.error("Discord 로그인에 실패했습니다. 봇 토큰과 Developer Portal 설정을 확인하세요.");
  });
  return client;
}

export async function listVoiceChannels(guild: Guild): Promise<VoiceChannelSummary[]> {
  const me = guild.members.me ?? await guild.members.fetchMe();
  const fetched = await guild.channels.fetch();
  return [...fetched.values()]
    .filter((channel): channel is VoiceBasedChannel => channel?.type === ChannelType.GuildVoice)
    .filter((channel) => {
      const permissions = channel.permissionsFor(me);
      return Boolean(permissions?.has(PermissionFlagsBits.ViewChannel) && permissions.has(PermissionFlagsBits.Connect) && permissions.has(PermissionFlagsBits.Speak));
    })
    .sort((a, b) => (a.parent?.position ?? -1) - (b.parent?.position ?? -1) || a.position - b.position)
    .map((channel) => {
      const members = listVoiceParticipants(channel);
      return { id: channel.id, name: channel.name, parentId: channel.parentId, parentName: channel.parent?.name ?? null, memberCount: members.length, members };
    });
}

export function listVoiceParticipants(channel: VoiceBasedChannel, speakingUsers: ReadonlySet<string> = new Set()): VoiceParticipantSummary[] {
  return [...channel.members.values()]
    .map((member): VoiceParticipantSummary => ({
      id: member.id,
      name: member.user.username,
      displayName: member.displayName,
      avatarUrl: member.displayAvatarURL({ size: 64 }),
      isBot: member.user.bot,
      muted: Boolean(member.voice.selfMute || member.voice.serverMute),
      deafened: Boolean(member.voice.selfDeaf || member.voice.serverDeaf),
      speaking: speakingUsers.has(member.id),
    }))
    .sort((a, b) => Number(a.isBot) - Number(b.isBot) || a.displayName.localeCompare(b.displayName, "ko"));
}

export function botIsReady(client: Client | null): client is Client {
  return client !== null && client.isReady();
}

export function toGuildSummary(guild: Guild): GuildSummary {
  return {
    id: guild.id,
    name: guild.name,
    iconUrl: guild.iconURL({ size: 128 }),
    memberCount: guild.memberCount ?? null,
  };
}

export function toMemberSummary(member: GuildMember): MemberSummary {
  const presenceStatus = member.presence?.status;
  return {
    id: member.id,
    name: member.user.username,
    displayName: member.displayName,
    avatarUrl: member.displayAvatarURL({ size: 64 }),
    status: presenceStatus === "online" || presenceStatus === "idle" || presenceStatus === "dnd" ? presenceStatus : "offline",
  };
}

export async function listGuildMembers(guild: Guild): Promise<MemberSummary[]> {
  await guild.members.fetch({ withPresences: true });
  return [...guild.members.cache.values()]
    .filter((member) => !member.user.bot)
    .map(toMemberSummary)
    .sort((a, b) => statusRank(a.status) - statusRank(b.status) || a.displayName.localeCompare(b.displayName, "ko"));
}

export async function searchGuildMentions(guild: Guild, query: string): Promise<{ members: MemberSummary[]; roles: RoleSummary[] }> {
  const normalized = query.trim().toLocaleLowerCase("ko");
  let candidates = [...guild.members.cache.values()];
  if (normalized) {
    try {
      const fetched = await guild.members.fetch({ query: normalized, limit: 25 });
      candidates = [...new Map([...candidates, ...fetched.values()].map((member) => [member.id, member])).values()];
    } catch {
      // The member cache still gives useful suggestions if Discord search is temporarily unavailable.
    }
  }
  const members = candidates
    .filter((member) => !member.user.bot && (!normalized || `${member.displayName} ${member.user.username}`.toLocaleLowerCase("ko").includes(normalized)))
    .slice(0, 12)
    .map(toMemberSummary);
  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed && (!normalized || role.name.toLocaleLowerCase("ko").includes(normalized)))
    .sort((a, b) => b.position - a.position)
    .slice(0, 8)
    .map((role): RoleSummary => ({ id: role.id, name: role.name, color: role.color }));
  return { members, roles };
}

function statusRank(status: MemberSummary["status"]): number {
  return status === "online" ? 0 : status === "idle" ? 1 : status === "dnd" ? 2 : 3;
}

function permissionsFor(channel: Extract<Channel, { type: ChannelType.GuildText | ChannelType.GuildAnnouncement }>, member: GuildMember) {
  const permissions = channel.permissionsFor(member);
  return channelAccess({
    viewChannel: permissions?.has(PermissionFlagsBits.ViewChannel) ?? false,
    readMessageHistory: permissions?.has(PermissionFlagsBits.ReadMessageHistory) ?? false,
    sendMessages: permissions?.has(PermissionFlagsBits.SendMessages) ?? false,
  });
}

export async function listReadableChannels(guild: Guild): Promise<ChannelSummary[]> {
  const me = guild.members.me ?? await guild.members.fetchMe();
  const fetched = await guild.channels.fetch();
  const channels = [...fetched.values()].filter(isSupportedChannel);
  const rows: ChannelSummary[] = [];

  for (const channel of channels) {
    const access = permissionsFor(channel, me);
    if (!access.visible || !access.readable) continue;
    const parent = channel.parentId ? guild.channels.cache.get(channel.parentId) : null;
    const parentPosition = parent && "position" in parent && typeof parent.position === "number" ? parent.position : -1;
    rows.push({
      id: channel.id,
      name: channel.name,
      parentId: channel.parentId,
      parentName: parent?.name ?? null,
      parentPosition,
      position: channel.position,
      kind: channel.type === ChannelType.GuildAnnouncement ? "announcement" : "text",
      canSend: access.canSend,
    });
  }

  return rows.sort((a, b) => {
    if (a.parentId !== b.parentId) return a.parentPosition - b.parentPosition || (a.parentName ?? "").localeCompare(b.parentName ?? "", "ko");
    return a.position - b.position || a.name.localeCompare(b.name, "ko");
  });
}

export async function getReadableChannel(client: Client | null, guildId: string, channelId: string) {
  if (!botIsReady(client)) throw new AppError(503, "봇이 아직 Discord에 연결되지 않았습니다.");
  const guild = client.guilds.cache.get(guildId);
  if (!guild) throw new AppError(404, "서버를 찾을 수 없습니다.");

  let channel: Channel | null;
  try {
    channel = await client.channels.fetch(channelId);
  } catch {
    channel = null;
  }
  if (!isSupportedChannel(channel) || channel.guildId !== guild.id) {
    throw new AppError(404, "텍스트 채널을 찾을 수 없습니다.");
  }

  const me = guild.members.me ?? await guild.members.fetchMe();
  const access = permissionsFor(channel, me);
  if (!access.visible || !access.readable) {
    throw new AppError(403, "봇에 채널 보기 및 메시지 기록 읽기 권한이 필요합니다.");
  }
  return { channel, canSend: access.canSend };
}

export function toMessageDto(message: Message): MessageDto {
  const images: ImageAttachment[] = [...message.attachments.values()]
    .filter((attachment) => isImageAttachment(attachment.contentType, attachment.name))
    .map((attachment) => ({
      id: attachment.id,
      url: attachment.url,
      filename: attachment.name,
      width: attachment.width ?? null,
      height: attachment.height ?? null,
    }));

  return {
    id: message.id,
    channelId: message.channelId,
    author: {
      id: message.author.id,
      name: message.author.username,
      displayName: message.member?.displayName ?? message.author.globalName ?? message.author.username,
      avatarUrl: message.author.displayAvatarURL({ size: 64 }),
      isBot: message.author.bot,
    },
    content: message.content.replace(/<@!?([0-9]{15,22})>|<@&([0-9]{15,22})>/g, (mention, userId: string | undefined, roleId: string | undefined) => {
      if (userId) {
        const member = message.mentions.members?.get(userId) ?? message.guild?.members.cache.get(userId);
        const user = message.mentions.users.get(userId) ?? message.client.users.cache.get(userId);
        return `@${member?.displayName ?? user?.globalName ?? user?.username ?? "사용자"}`;
      }
      if (roleId) {
        const role = message.mentions.roles.get(roleId) ?? message.guild?.roles.cache.get(roleId);
        return `@${role?.name ?? "역할"}`;
      }
      return mention;
    }),
    timestamp: message.createdAt.toISOString(),
    editedTimestamp: message.editedAt?.toISOString() ?? null,
    replyToId: message.reference?.messageId ?? null,
    images,
  };
}

export function isReadableByBot(channel: Extract<Channel, { type: ChannelType.GuildText | ChannelType.GuildAnnouncement }>): boolean {
  const member = channel.guild.members.me;
  const permissions = channel.permissionsFor(member ?? channel.client.user!);
  const access = channelAccess({
    viewChannel: permissions?.has(PermissionFlagsBits.ViewChannel) ?? false,
    readMessageHistory: permissions?.has(PermissionFlagsBits.ReadMessageHistory) ?? false,
    sendMessages: permissions?.has(PermissionFlagsBits.SendMessages) ?? false,
  });
  return access.visible && access.readable;
}

export async function fetchMessages(
  client: Client | null,
  guildId: string,
  channelId: string,
  before?: Snowflake,
) {
  const { channel, canSend } = await getReadableChannel(client, guildId, channelId);
  const batch = await channel.messages.fetch({ limit: 50, ...(before ? { before } : {}) });
  const messages = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  return {
    messages: messages.map(toMessageDto),
    hasMore: batch.size === 50,
    canSend,
  };
}

export async function sendMessage(
  client: Client | null,
  guildId: string,
  channelId: string,
  content: string,
  replyToId?: string,
) {
  const { channel, canSend } = await getReadableChannel(client, guildId, channelId);
  if (!canSend) throw new AppError(403, "봇에 이 채널의 메시지 보내기 권한이 없습니다.");
  if (replyToId) {
    try {
      await channel.messages.fetch(replyToId);
    } catch {
      throw new AppError(404, "답장할 메시지를 찾을 수 없습니다.");
    }
  }
  const users = [...content.matchAll(/<@!?(\d{15,22})>/g)].map((match) => match[1]!);
  const roles = [...content.matchAll(/<@&(\d{15,22})>/g)].map((match) => match[1]!);
  const message = await channel.send({
    content,
    ...(replyToId ? { reply: { messageReference: replyToId, failIfNotExists: false } } : {}),
    allowedMentions: { users, roles, parse: [] },
  });
  return toMessageDto(message);
}

export function isSnowflake(value: string): boolean {
  return /^\d{15,22}$/.test(value);
}



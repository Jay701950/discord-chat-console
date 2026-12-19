export interface GuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
  memberCount: number | null;
}

export interface MemberSummary {
  id: string;
  name: string;
  displayName: string;
  avatarUrl: string | null;
  status: "online" | "idle" | "dnd" | "offline";
}

export interface RoleSummary {
  id: string;
  name: string;
  color: number;
}

export interface MentionResults {
  members: MemberSummary[];
  roles: RoleSummary[];
}

export interface ChannelSummary {
  id: string;
  name: string;
  parentId: string | null;
  parentName: string | null;
  parentPosition: number;
  position: number;
  kind: "text" | "announcement";
  canSend: boolean;
}

export interface VoiceChannelSummary {
  id: string;
  name: string;
  parentId: string | null;
  parentName: string | null;
  memberCount: number;
  members: VoiceParticipantSummary[];
}

export interface VoiceParticipantSummary {
  id: string;
  name: string;
  displayName: string;
  avatarUrl: string | null;
  isBot: boolean;
  muted: boolean;
  deafened: boolean;
  speaking: boolean;
}

export interface ImageAttachment {
  id: string;
  url: string;
  filename: string;
  width: number | null;
  height: number | null;
}

export interface MessageDto {
  id: string;
  channelId: string;
  author: {
    id: string;
    name: string;
    displayName: string;
    avatarUrl: string | null;
    isBot: boolean;
  };
  content: string;
  timestamp: string;
  editedTimestamp: string | null;
  replyToId?: string | null;
  images: ImageAttachment[];
}

export interface MessagePage {
  messages: MessageDto[];
  hasMore: boolean;
}

export type RealtimeEvent =
  | { type: "message.create"; message: MessageDto }
  | { type: "message.update"; message: MessageDto }
  | { type: "message.delete"; channelId: string; messageId: string }
  | { type: "member.update"; guildId: string; member: MemberSummary }
  | { type: "member.delete"; guildId: string; memberId: string }
  | { type: "voice.channel.members"; guildId: string; channelId: string; members: VoiceParticipantSummary[] }
  | { type: "bot.status"; online: boolean };

import { PassThrough } from "node:stream";
import { ChannelType, PermissionFlagsBits, type Client, type VoiceBasedChannel, type VoiceChannel, type VoiceState } from "discord.js";
import {
  AudioPlayerStatus,
  EndBehaviorType,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
  StreamType,
  type AudioPlayer,
  type AudioResource,
  type VoiceConnection,
} from "@discordjs/voice";
import prism from "prism-media";
import type WebSocket from "ws";
import { listVoiceParticipants } from "./discord";
import type { VoiceParticipantSummary } from "../shared/types";

const PCM_FRAME_BYTES = 960 * 2 * 2;

export class VoiceBridge {
  private connection: VoiceConnection | null = null;
  private player: AudioPlayer | null = null;
  private resource: AudioResource | null = null;
  private microphone: PassThrough | null = null;
  private guildId: string | null = null;
  private channelId: string | null = null;
  private readonly sockets = new Set<WebSocket>();
  private readonly decoders = new Set<prism.opus.Decoder>();
  private readonly speakingUsers = new Set<string>();
  private client: Client | null = null;
  private voiceStateListener: ((oldState: VoiceState, newState: VoiceState) => void) | null = null;
  private speakingStartListener: ((userId: string) => void) | null = null;
  private speakingEndListener: ((userId: string) => void) | null = null;
  private recoveringConnection: VoiceConnection | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;

  async join(client: Client | null, guildId: string, channelId: string, outputVolume: number): Promise<{ guildName: string; channelName: string }> {
    if (!client?.isReady()) throw new Error("봇이 Discord에 연결되지 않았습니다.");
    const guild = client.guilds.cache.get(guildId);
    if (!guild) throw new Error("서버를 찾을 수 없습니다.");
    const fetched = await guild.channels.fetch(channelId);
    if (!fetched || fetched.type !== ChannelType.GuildVoice) throw new Error("음성 채널을 찾을 수 없습니다.");
    const channel = fetched as VoiceChannel;
    const botMember = guild.members.me ?? await guild.members.fetchMe();
    const permissions = channel.permissionsFor(botMember);
    if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.Connect) || !permissions.has(PermissionFlagsBits.Speak)) {
      throw new Error("봇에 채널 보기, 연결, 말하기 권한이 필요합니다.");
    }
    await this.leave();
    const connection = joinVoiceChannel({
      channelId,
      guildId,
      adapterCreator: guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: false,
    });
    this.connection = connection;
    this.guildId = guildId;
    this.channelId = channelId;
    this.client = client;
    try {
      await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    } catch {
      await this.leave();
      throw new Error("Discord 음성 채널에 연결하지 못했습니다. 봇 권한과 채널을 확인해 주세요.");
    }

    connection.on("error", (error) => console.error("Discord 음성 연결 오류:", error.message));
    connection.on("stateChange", (_oldState, newState) => {
      if (newState.status === VoiceConnectionStatus.Ready) {
        this.recoveringConnection = null;
        this.broadcastParticipants();
      } else if (newState.status === VoiceConnectionStatus.Disconnected && this.recoveringConnection !== connection) {
        this.recoveringConnection = connection;
        void entersState(connection, VoiceConnectionStatus.Ready, 15_000)
          .then(() => { if (this.connection === connection) this.broadcastParticipants(); })
          .catch(() => {
            if (this.connection === connection) this.sendControl({ type: "voice.error", message: "Discord 음성 연결이 끊겼습니다. 음성 채널에서 다시 참여해 주세요." });
          })
          .finally(() => { if (this.recoveringConnection === connection) this.recoveringConnection = null; });
      }
    });

    this.voiceStateListener = (oldState, newState) => {
      if (newState.guild.id === this.guildId && (oldState.channelId === this.channelId || newState.channelId === this.channelId)) this.broadcastParticipants();
    };
    client.on("voiceStateUpdate", this.voiceStateListener);

    const player = createAudioPlayer();
    const { microphone, resource } = this.createMicrophoneResource(outputVolume);
    this.microphone = microphone;
    this.player = player;
    this.resource = resource;
    player.on("error", (error) => console.error("웹 마이크 오디오 재생 오류:", error.message));
    player.play(resource);
    connection.subscribe(player);

    this.speakingStartListener = (userId) => {
      if (userId === client.user?.id) return;
      this.speakingUsers.add(userId);
      this.broadcastParticipants();
      const opus = connection.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 180 } });
      const decoder = opus.pipe(new prism.opus.Decoder({ frameSize: 960, channels: 2, rate: 48_000 }));
      this.decoders.add(decoder);
      decoder.on("data", (pcm: Buffer) => this.broadcastAudio(userId, pcm));
      decoder.on("close", () => this.decoders.delete(decoder));
      decoder.on("error", () => this.decoders.delete(decoder));
    };
    this.speakingEndListener = (userId) => {
      this.speakingUsers.delete(userId);
      this.broadcastParticipants();
    };
    connection.receiver.speaking.on("start", this.speakingStartListener);
    connection.receiver.speaking.on("end", this.speakingEndListener);
    player.on(AudioPlayerStatus.Idle, () => {
      if (this.connection !== connection || this.player !== player) return;
      // An AudioResource cannot be replayed after its PCM stream ends. Rotate the
      // live input stream so the still-open browser socket can continue writing.
      const next = this.createMicrophoneResource(outputVolume);
      this.microphone = next.microphone;
      this.resource = next.resource;
      try {
        player.play(next.resource);
      } catch (error) {
        console.error("웹 마이크 오디오 스트림을 다시 시작하지 못했습니다:", error instanceof Error ? error.message : error);
      }
    });
    return { guildName: guild.name, channelName: channel.name };
  }

  speakingUsersFor(guildId: string, channelId: string): ReadonlySet<string> {
    return this.guildId === guildId && this.channelId === channelId ? this.speakingUsers : new Set<string>();
  }

  bindSocket(socket: WebSocket, guildId: string, channelId: string): void {
    if (guildId !== this.guildId || channelId !== this.channelId) {
      socket.send(JSON.stringify({ type: "voice.error", message: "음성 세션이 준비되지 않았습니다. 채널에서 다시 참여해 주세요." }));
      socket.close(4404, "No active voice connection");
      return;
    }
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.disconnectTimer = null;
    this.sockets.add(socket);
    socket.on("message", (data, isBinary) => {
      if (!isBinary || !this.microphone || this.microphone.destroyed) return;
      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      const alignedBytes = pcm.length - (pcm.length % PCM_FRAME_BYTES);
      if (alignedBytes > 0) this.microphone.write(pcm.subarray(0, alignedBytes));
    });
    const remove = () => {
      this.sockets.delete(socket);
      if (this.sockets.size === 0) {
        this.disconnectTimer = setTimeout(() => { if (this.sockets.size === 0) void this.leave(); }, 5_000);
        this.disconnectTimer.unref();
      }
    };
    socket.on("close", (code, reason) => {
      remove();
      if (code !== 1000) console.warn("음성 웹 연결이 종료됐습니다.", code, reason.toString("utf8").slice(0, 120));
    });
    socket.on("error", remove);
    socket.send(JSON.stringify({ type: "voice.ready", guildId, channelId, members: this.currentParticipants() }));
  }

  async leave(): Promise<{ guildId: string | null; channelId: string | null; members: VoiceParticipantSummary[] }> {
    if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
    this.disconnectTimer = null;
    const guildId = this.guildId;
    const channelId = this.channelId;
    const botId = this.client?.user?.id;
    const members = this.currentParticipants().filter((member) => member.id !== botId);
    if (this.client && this.voiceStateListener) this.client.off("voiceStateUpdate", this.voiceStateListener);
    if (this.connection && this.speakingStartListener) this.connection.receiver.speaking.off("start", this.speakingStartListener);
    if (this.connection && this.speakingEndListener) this.connection.receiver.speaking.off("end", this.speakingEndListener);
    this.voiceStateListener = null;
    this.speakingStartListener = null;
    this.speakingEndListener = null;
    this.recoveringConnection = null;
    this.speakingUsers.clear();
    if (guildId && channelId) this.broadcastParticipants(members);
    for (const decoder of this.decoders) decoder.destroy();
    this.decoders.clear();
    const connection = this.connection;
    this.connection = null;
    this.microphone?.destroy();
    this.microphone = null;
    this.player?.stop(true);
    this.player = null;
    this.resource = null;
    connection?.destroy();
    this.client = null;
    this.guildId = null;
    this.channelId = null;
    for (const socket of this.sockets) socket.close(1000, "Voice call ended");
    this.sockets.clear();
    return { guildId, channelId, members };
  }

  private broadcastAudio(userId: string, pcm: Buffer): void {
    const id = Buffer.from(userId, "utf8");
    const header = Buffer.allocUnsafe(1 + id.length);
    header.writeUInt8(Math.min(255, id.length), 0);
    id.copy(header, 1);
    const frame = Buffer.concat([header, pcm]);
    for (const socket of this.sockets) if (socket.readyState === 1) socket.send(frame, { binary: true });
  }

  private currentParticipants() {
    if (!this.client || !this.guildId || !this.channelId) return [];
    const channel = this.client.guilds.cache.get(this.guildId)?.channels.cache.get(this.channelId);
    if (!channel || (channel.type !== ChannelType.GuildVoice && channel.type !== ChannelType.GuildStageVoice)) return [];
    return listVoiceParticipants(channel as VoiceBasedChannel, this.speakingUsers);
  }

  private broadcastParticipants(members = this.currentParticipants()): void {
    if (!this.guildId || !this.channelId) return;
    const message = JSON.stringify({ type: "voice.participants", guildId: this.guildId, channelId: this.channelId, members });
    for (const socket of this.sockets) if (socket.readyState === 1) socket.send(message);
  }

  private createMicrophoneResource(outputVolume: number): { microphone: PassThrough; resource: AudioResource } {
    const microphone = new PassThrough({ highWaterMark: 64 * 1024 });
    const resource = createAudioResource(microphone, { inputType: StreamType.Raw, inlineVolume: true });
    resource.volume?.setVolume(Math.min(1, Math.max(0, outputVolume)));
    return { microphone, resource };
  }

  private sendControl(message: { type: string; message?: string }): void {
    const payload = JSON.stringify(message);
    for (const socket of this.sockets) if (socket.readyState === 1) socket.send(payload);
  }
}


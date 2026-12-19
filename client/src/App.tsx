import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import {
  ArrowDown,
  ArrowLeft,
  Copy,
  ChevronDown,
  Hash,
  Image as ImageIcon,
  LogOut,
  MicOff,
  MessageCircle,
  MessageSquare,
  Mic,
  Phone,
  PhoneOff,
  Send,
  RefreshCw,
  Reply,
  Server,
  Settings as SettingsIcon,
  SlidersHorizontal,
  Users,
  ShieldCheck,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { ChannelSummary, GuildSummary, MemberSummary, MessageDto, MentionResults, RealtimeEvent, VoiceChannelSummary, VoiceParticipantSummary } from "../../shared/types";

type AuthState = "checking" | "locked" | "open";
type ThemeName = "discord" | "glass" | "instagram" | "light";
interface Preferences {
  theme: ThemeName;
  displayName: string;
  messageSounds: boolean;
  compactMessages: boolean;
  focusComposer: boolean;
  enterToSend: boolean;
  micSensitivity: number;
  speakerVolume: number;
}
const PREFERENCES_KEY = "discord-console-preferences-v1";
const DEFAULT_PREFERENCES: Preferences = {
  theme: "discord", displayName: "", messageSounds: true, compactMessages: false,
  focusComposer: true, enterToSend: true, micSensitivity: 35, speakerVolume: 80,
};
function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? "null") as Partial<Preferences> | null;
    return { ...DEFAULT_PREFERENCES, ...saved };
  } catch { return DEFAULT_PREFERENCES; }
}

class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (response.status === 401 && path !== "/api/auth/login") {
    window.dispatchEvent(new Event("auth:expired"));
  }
  if (!response.ok) throw new ApiError(payload.error ?? "요청을 처리하지 못했습니다.", response.status);
  return payload;
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("ko-KR", { year: "numeric", month: "long", day: "numeric" }).format(new Date(value));
}

function playNotificationSound(): void {
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(740, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(520, context.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.07, context.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.16);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.17);
    oscillator.onended = () => void context.close();
  } catch { /* Audio may be unavailable or blocked before a user gesture. */ }
}

function playVoiceSound(kind: "join" | "leave", context?: AudioContext): void {
  let audio = context;
  try {
    audio ??= new AudioContext();
    if (audio.state === "suspended") void audio.resume();
    const now = audio.currentTime;
    const notes = kind === "join" ? [{ frequency: 587.33, at: 0 }, { frequency: 783.99, at: 0.12 }] : [{ frequency: 783.99, at: 0 }, { frequency: 523.25, at: 0.12 }];
    notes.forEach((note, index) => {
      const oscillator = audio!.createOscillator();
      const gain = audio!.createGain();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(note.frequency, now + note.at);
      gain.gain.setValueAtTime(0.0001, now + note.at);
      gain.gain.exponentialRampToValueAtTime(0.055, now + note.at + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + note.at + 0.19);
      oscillator.connect(gain).connect(audio!.destination);
      oscillator.start(now + note.at);
      oscillator.stop(now + note.at + 0.2);
      if (!context && index === notes.length - 1) oscillator.onended = () => { if (audio?.state !== "closed") void audio?.close(); };
    });
  } catch { /* Browser audio may be unavailable or blocked. */ }
}

function imageHostAllowed(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["cdn.discordapp.com", "media.discordapp.net"].includes(url.hostname);
  } catch {
    return false;
  }
}

function imagePreviewUrl(value: string, filename: string): string {
  try {
    const url = new URL(value);
    if (url.hostname === "cdn.discordapp.com") url.hostname = "media.discordapp.net";
    if (!/\.(gif|apng)$/i.test(filename)) {
      url.searchParams.set("width", "960");
      url.searchParams.set("height", "720");
      url.searchParams.set("quality", "80");
      url.searchParams.set("format", "webp");
    } else {
      url.searchParams.set("width", "960");
      url.searchParams.set("height", "720");
    }
    return url.toString();
  } catch {
    return value;
  }
}

export default function App() {
  const [auth, setAuth] = useState<AuthState>("checking");
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  useEffect(() => {
    let active = true;
    api<{ authenticated: boolean }>("/api/auth/me")
      .then(({ authenticated }) => active && setAuth(authenticated ? "open" : "locked"))
      .catch(() => active && setAuth("locked"));
    const expire = () => setAuth("locked");
    window.addEventListener("auth:expired", expire);
    return () => {
      active = false;
      window.removeEventListener("auth:expired", expire);
    };
  }, []);

  const login = async (event: FormEvent) => {
    event.preventDefault();
    setLoginError("");
    setLoggingIn(true);
    try {
      await api("/api/auth/login", { method: "POST", body: JSON.stringify({ password }) });
      setPassword("");
      setAuth("open");
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : "로그인하지 못했습니다.");
    } finally {
      setLoggingIn(false);
    }
  };

  if (auth === "checking") {
    return <div className="boot-screen"><div className="loader-orbit" /><span>연결을 확인하고 있어요</span></div>;
  }
  if (auth === "locked") {
    return <LoginScreen password={password} setPassword={setPassword} error={loginError} loading={loggingIn} onSubmit={login} />;
  }
  return <ChatDashboard onLogout={() => setAuth("locked")} />;
}

function LoginScreen({
  password,
  setPassword,
  error,
  loading,
  onSubmit,
}: {
  password: string;
  setPassword: (value: string) => void;
  error: string;
  loading: boolean;
  onSubmit: (event: FormEvent) => void;
}) {
  return (
    <main className="login-shell">
      <div className="login-glow login-glow-a" />
      <div className="login-glow login-glow-b" />
      <section className="login-card">
        <div className="brand-mark login-mark"><MessageSquare size={25} strokeWidth={2.3} /></div>
        <div className="login-eyebrow"><span className="eyebrow-dot" />PRIVATE WORKSPACE</div>
        <h1>서버 메시지 콘솔</h1>
        <p className="login-copy">비밀번호를 입력하면 봇이 연결된 서버와 채널을 확인할 수 있어요.</p>
        <form onSubmit={onSubmit} className="login-form">
          <label htmlFor="site-password">접속 비밀번호</label>
          <input
            id="site-password"
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="비밀번호를 입력하세요"
            required
          />
          {error && <p className="form-error" role="alert">{error}</p>}
          <button className="primary-button login-button" type="submit" disabled={loading || !password}>
            {loading ? <span className="button-spinner" /> : <ShieldCheck size={17} />}
            {loading ? "확인 중..." : "안전하게 입장"}
          </button>
        </form>
        <div className="login-footnote"><ShieldCheck size={14} /> 비밀번호는 서버에서만 확인됩니다</div>
      </section>
      <div className="login-footer">개인용 Discord 봇 메시지 도구</div>
    </main>
  );
}

function ChatDashboard({ onLogout }: { onLogout: () => void }) {
  const [guilds, setGuilds] = useState<GuildSummary[]>([]);
  const [channels, setChannels] = useState<ChannelSummary[]>([]);
  const [voiceChannels, setVoiceChannels] = useState<VoiceChannelSummary[]>([]);
  const [guildId, setGuildId] = useState("");
  const [channelId, setChannelId] = useState("");
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [botOnline, setBotOnline] = useState(false);
  const [canSend, setCanSend] = useState(false);
  const [loadingGuilds, setLoadingGuilds] = useState(true);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [dashboardError, setDashboardError] = useState("");
  const [members, setMembers] = useState<MemberSummary[]>([]);
  const [showMembers, setShowMembers] = useState(false);
  const [mentionResults, setMentionResults] = useState<MentionResults>({ members: [], roles: [] });
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [replyTo, setReplyTo] = useState<MessageDto | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [preferences, setPreferences] = useState<Preferences>(readPreferences);
  const [voiceRoom, setVoiceRoom] = useState<{ guildId: string; channelId: string; guildName: string; channelName: string } | null>(null);
  const [voiceConnecting, setVoiceConnecting] = useState(false);
  const [voiceError, setVoiceError] = useState("");
  const [micMuted, setMicMuted] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [mobileChannelList, setMobileChannelList] = useState(true);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const messageContainerRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const restoreScrollRef = useRef<{ top: number; height: number } | null>(null);
  const shouldStickToBottom = useRef(true);
  const activeChannelRef = useRef("");
  const activeGuildRef = useRef("");
  const olderLock = useRef(false);
  const mentionMenuRef = useRef<HTMLDivElement>(null);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  const micMutedRef = useRef(micMuted);
  micMutedRef.current = micMuted;
  const localSpeakingRef = useRef(false);
  const localSpeakingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceSessionRef = useRef<{ socket: WebSocket; stream: MediaStream; context: AudioContext; processor: ScriptProcessorNode; source: MediaStreamAudioSourceNode; silentGain: GainNode } | null>(null);
  const playbackCursorsRef = useRef(new Map<string, number>());
  const playbackGainsRef = useRef(new Set<GainNode>());

  const currentGuild = useMemo(() => guilds.find((guild) => guild.id === guildId) ?? null, [guilds, guildId]);
  const currentChannel = useMemo(() => channels.find((channel) => channel.id === channelId) ?? null, [channels, channelId]);
  activeChannelRef.current = channelId;
  activeGuildRef.current = guildId;

  useEffect(() => {
    document.documentElement.dataset.theme = preferences.theme;
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
    for (const gain of playbackGainsRef.current) gain.gain.value = preferences.speakerVolume / 100;
  }, [preferences]);

  useEffect(() => () => {
    const session = voiceSessionRef.current;
    if (!session) return;
    session.processor.disconnect(); session.source.disconnect(); session.silentGain.disconnect();
    session.stream.getTracks().forEach((track) => track.stop());
    session.socket.close(); void session.context.close();
  }, []);

  const loadGuilds = useCallback(async () => {
    setLoadingGuilds(true);
    setDashboardError("");
    try {
      const result = await api<{ guilds: GuildSummary[] }>("/api/guilds");
      setGuilds(result.guilds);
      setGuildId((selected) => result.guilds.some((guild) => guild.id === selected) ? selected : result.guilds[0]?.id ?? "");
    } catch (error) {
      setDashboardError(error instanceof Error ? error.message : "서버 목록을 불러오지 못했습니다.");
    } finally {
      setLoadingGuilds(false);
    }
  }, []);

  useEffect(() => {
    void loadGuilds();
    api<{ online: boolean }>("/api/bot/status").then(({ online }) => setBotOnline(online)).catch(() => setBotOnline(false));
  }, [loadGuilds]);

  useEffect(() => {
    if (!guildId) {
      setChannels([]);
      setChannelId("");
      return;
    }
    let active = true;
    setLoadingChannels(true);
    setCanSend(false);
    setChannels([]);
    setChannelId("");
    setMessages([]);
    api<{ channels: ChannelSummary[] }>(`/api/guilds/${guildId}/channels`)
      .then(({ channels: result }) => {
        if (!active) return;
        setChannels(result);
        setChannelId(result[0]?.id ?? "");
      })
      .catch((error) => active && setDashboardError(error instanceof Error ? error.message : "채널 목록을 불러오지 못했습니다."))
      .finally(() => active && setLoadingChannels(false));
    return () => { active = false; };
  }, [guildId]);

  useEffect(() => {
    if (!guildId) { setMembers([]); return; }
    let active = true;
    api<{ members: MemberSummary[] }>(`/api/guilds/${guildId}/members`)
      .then(({ members: result }) => active && setMembers(result))
      .catch(() => active && setMembers([]));
    return () => { active = false; };
  }, [guildId]);

  useEffect(() => {
    if (!guildId) { setVoiceChannels([]); return; }
    let active = true;
    api<{ channels: VoiceChannelSummary[] }>(`/api/guilds/${guildId}/voice-channels`)
      .then(({ channels: result }) => active && setVoiceChannels(result))
      .catch(() => active && setVoiceChannels([]));
    return () => { active = false; };
  }, [guildId]);

  useEffect(() => {
    if (!guildId || mentionQuery === null) { setMentionResults({ members: [], roles: [] }); return; }
    let active = true;
    const timer = setTimeout(() => {
      api<MentionResults>(`/api/guilds/${guildId}/mentions?q=${encodeURIComponent(mentionQuery)}`)
        .then((result) => active && setMentionResults(result))
        .catch(() => active && setMentionResults({ members: [], roles: [] }));
    }, 140);
    return () => { active = false; clearTimeout(timer); };
  }, [guildId, mentionQuery]);

  useEffect(() => {
    if (!guildId || !channelId) {
      setMessages([]);
      setCanSend(false);
      return;
    }
    let active = true;
    setLoadingMessages(true);
    setCanSend(false);
    setMessages([]);
    setHasMore(false);
    setDashboardError("");
    shouldStickToBottom.current = true;
    const url = `/api/guilds/${guildId}/channels/${channelId}/messages`;
    api<{ messages: MessageDto[]; hasMore: boolean; canSend: boolean }>(url)
      .then((result) => {
        if (!active) return;
        setMessages(result.messages);
        setHasMore(result.hasMore);
        setCanSend(result.canSend);
      })
      .catch((error) => active && setDashboardError(error instanceof Error ? error.message : "메시지를 불러오지 못했습니다."))
      .finally(() => active && setLoadingMessages(false));
    return () => { active = false; };
  }, [guildId, channelId]);

  useEffect(() => {
    setReplyTo(null);
    if (!channelId) return;
    if (window.matchMedia("(max-width: 560px)").matches || !preferences.focusComposer) return;
    const focus = requestAnimationFrame(() => composerRef.current?.focus());
    return () => cancelAnimationFrame(focus);
  }, [channelId, preferences.focusComposer]);

  useEffect(() => {
    const onGlobalKey = (event: globalThis.KeyboardEvent) => {
      if (!channelId || !canSend || settingsOpen || event.defaultPrevented || event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select, [role='dialog']"))) return;
      event.preventDefault();
      const typed = event.key;
      setDraft((previous) => {
        const next = `${previous}${typed}`.slice(0, 2000);
        const match = next.match(/(?:^|\s)@([^\s@]*)$/);
        setMentionQuery(match ? match[1]! : null);
        return next;
      });
      requestAnimationFrame(() => composerRef.current?.focus());
    };
    document.addEventListener("keydown", onGlobalKey);
    return () => document.removeEventListener("keydown", onGlobalKey);
  }, [channelId, canSend, settingsOpen]);

  useEffect(() => { setMentionIndex(0); }, [mentionQuery, mentionResults]);
  useEffect(() => {
    mentionMenuRef.current?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView({ block: "nearest" });
  }, [mentionIndex]);

  useEffect(() => {
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
    let socket: WebSocket | undefined;
    let disposed = false;
    const connect = () => {
      if (disposed) return;
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${scheme}//${window.location.host}/ws`);
      socket.onmessage = (event) => {
        let update: RealtimeEvent;
        try {
          update = JSON.parse(event.data as string) as RealtimeEvent;
        } catch {
          return;
        }
        if (update.type === "bot.status") {
          setBotOnline(update.online);
          return;
        }
        if (update.type === "message.delete") {
          if (update.channelId === activeChannelRef.current) {
            setMessages((previous) => previous.filter((message) => message.id !== update.messageId));
          }
          return;
        }
        if (update.type === "member.update") {
          if (update.guildId === activeGuildRef.current) setMembers((previous) => [...previous.filter((member) => member.id !== update.member.id), update.member].sort((a, b) => Number(b.status !== "offline") - Number(a.status !== "offline") || a.displayName.localeCompare(b.displayName, "ko")));
          return;
        }
        if (update.type === "member.delete") {
          if (update.guildId === activeGuildRef.current) setMembers((previous) => previous.filter((member) => member.id !== update.memberId));
          return;
        }
        if (update.type === "voice.channel.members") {
          if (update.guildId === activeGuildRef.current) {
            setVoiceChannels((previous) => previous.map((channel) => channel.id === update.channelId ? { ...channel, members: update.members, memberCount: update.members.length } : channel));
          }
          return;
        }
        if (update.type === "message.create" && update.message.channelId !== activeChannelRef.current && preferencesRef.current.messageSounds) {
          playNotificationSound();
        }
        if (update.message.channelId !== activeChannelRef.current) return;
        setMessages((previous) => upsertMessage(previous, update.message));
        if (!shouldStickToBottom.current) setShowScrollButton(true);
      };
      socket.onclose = () => {
        setBotOnline(false);
        if (!disposed) reconnectTimer = setTimeout(connect, 3000);
      };
      socket.onerror = () => socket?.close();
    };
    connect();
    return () => {
      disposed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, []);

  useLayoutEffect(() => {
    const container = messageContainerRef.current;
    if (restoreScrollRef.current && container) {
      const restore = restoreScrollRef.current;
      container.scrollTop = restore.top + (container.scrollHeight - restore.height);
      restoreScrollRef.current = null;
      return;
    }
    if (shouldStickToBottom.current) bottomRef.current?.scrollIntoView({ behavior: "auto" });
  }, [messages]);

  const selectGuild = (id: string) => {
    setGuildId(id);
    setDashboardError("");
    setMobileChannelList(true);
  };

  const selectChannel = (id: string) => {
    setChannelId(id);
    setDashboardError("");
    setMobileChannelList(false);
  };

  const loadOlder = async () => {
    if (olderLock.current || !hasMore || !messages.length || !guildId || !channelId) return;
    olderLock.current = true;
    setLoadingOlder(true);
    const container = messageContainerRef.current;
    const previousPosition = container ? { top: container.scrollTop, height: container.scrollHeight } : null;
    try {
      const before = messages[0]!.id;
      const result = await api<{ messages: MessageDto[]; hasMore: boolean; canSend: boolean }>(
        `/api/guilds/${guildId}/channels/${channelId}/messages?before=${before}`,
      );
      if (previousPosition) restoreScrollRef.current = previousPosition;
      setMessages((previous) => mergeMessages(result.messages, previous));
      setHasMore(result.hasMore);
      setCanSend(result.canSend);
    } catch (error) {
      restoreScrollRef.current = null;
      setDashboardError(error instanceof Error ? error.message : "이전 메시지를 불러오지 못했습니다.");
    } finally {
      olderLock.current = false;
      setLoadingOlder(false);
    }
  };

  const handleMessageScroll = () => {
    const container = messageContainerRef.current;
    if (!container) return;
    shouldStickToBottom.current = container.scrollHeight - container.scrollTop - container.clientHeight < 130;
    setShowScrollButton(!shouldStickToBottom.current && container.scrollHeight - container.scrollTop - container.clientHeight > 450);
    if (container.scrollTop < 70 && hasMore && !loadingOlder) void loadOlder();
  };

  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || !guildId || !channelId || !canSend || sending) return;
    setSending(true);
    setDashboardError("");
    try {
      const result = await api<{ message: MessageDto }>(`/api/guilds/${guildId}/channels/${channelId}/messages`, {
        method: "POST",
        body: JSON.stringify({ content, ...(replyTo ? { replyToId: replyTo.id } : {}) }),
      });
      setMessages((previous) => upsertMessage(previous, result.message));
      setDraft("");
      setReplyTo(null);
      setMentionQuery(null);
      shouldStickToBottom.current = true;
    } catch (error) {
      setDashboardError(error instanceof Error ? error.message : "메시지를 보내지 못했습니다.");
    } finally {
      setSending(false);
    }
  };

  const onComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionQuery !== null && event.key === "Escape") { setMentionQuery(null); return; }
    const optionCount = mentionResults.members.length + mentionResults.roles.length;
    if (mentionQuery !== null && optionCount > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setMentionIndex((current) => (current + (event.key === "ArrowDown" ? 1 : optionCount - 1)) % optionCount);
      return;
    }
    if (mentionQuery !== null && optionCount > 0 && event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const member = mentionResults.members[mentionIndex];
      if (member) insertMention("member", member.id, member.displayName);
      else {
        const role = mentionResults.roles[mentionIndex - mentionResults.members.length];
        if (role) insertMention("role", role.id, role.name);
      }
      return;
    }
    if (replyTo && event.key === "Escape") { setReplyTo(null); return; }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      if (preferences.enterToSend) { event.preventDefault(); void send(); }
      else if (event.ctrlKey) { event.preventDefault(); void send(); }
    }
  };

  const updateDraft = (value: string) => {
    setDraft(value.slice(0, 2000));
    const cursor = (document.activeElement as HTMLTextAreaElement | null)?.selectionStart ?? value.length;
    const beforeCursor = value.slice(0, cursor);
    const match = beforeCursor.match(/(?:^|\s)@([^\s@]*)$/);
    setMentionQuery(match ? match[1]! : null);
  };

  const insertMention = (kind: "member" | "role", id: string, label: string) => {
    const input = document.querySelector<HTMLTextAreaElement>(".composer textarea");
    const cursor = input?.selectionStart ?? draft.length;
    const before = draft.slice(0, cursor);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    const start = match ? before.length - match[0].length + (match[0].startsWith(" ") ? 1 : 0) : cursor;
    const token = kind === "member" ? `<@${id}>` : `<@&${id}>`;
    const next = `${draft.slice(0, start)}${token} ${draft.slice(cursor)}`.slice(0, 2000);
    setDraft(next);
    setMentionQuery(null);
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(start + token.length + 1, start + token.length + 1); });
    void label;
  };

  const leaveVoice = async () => {
    const session = voiceSessionRef.current;
    voiceSessionRef.current = null;
    if (session) {
      playVoiceSound("leave", session.context);
      session.processor.disconnect();
      session.source.disconnect();
      session.silentGain.disconnect();
      session.stream.getTracks().forEach((track) => track.stop());
      session.socket.close();
      window.setTimeout(() => { if (session.context.state !== "closed") void session.context.close(); }, 360);
    }
    if (localSpeakingTimerRef.current) clearTimeout(localSpeakingTimerRef.current);
    localSpeakingTimerRef.current = null;
    localSpeakingRef.current = false;
    setLocalSpeaking(false);
    setVoiceRoom(null);
    setMicMuted(false);
    playbackCursorsRef.current.clear();
    try {
      const result = await api<{ joined: false; channelId?: string | null; members?: VoiceParticipantSummary[] }>("/api/voice/leave", { method: "POST", body: JSON.stringify({}) });
      if (result.channelId && result.members) {
        setVoiceChannels((previous) => previous.map((voice) => voice.id === result.channelId ? { ...voice, members: result.members!, memberCount: result.members!.length } : voice));
      }
    } catch { /* the connection may already be gone */ }
  };

  const joinVoice = async (channel: VoiceChannelSummary) => {
    if (!guildId) return;
    setVoiceError("");
    setVoiceConnecting(true);
    let stream: MediaStream | undefined;
    let context: AudioContext | undefined;
    let pendingSocket: WebSocket | undefined;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("이 브라우저에서 마이크를 사용할 수 없습니다. HTTPS 주소로 접속해 주세요.");
      await leaveVoice();
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      context = new AudioContext({ sampleRate: 48_000 });
      await context.resume();
      const room = await api<{ joined: boolean; guildName: string; channelName: string }>("/api/voice/join", {
        method: "POST", body: JSON.stringify({ guildId, channelId: channel.id, outputVolume: 1 }),
      });
      const scheme = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = pendingSocket = new WebSocket(`${scheme}//${location.host}/ws/voice?guildId=${guildId}&channelId=${channel.id}`);
      socket.binaryType = "arraybuffer";
      let readySettled = false;
      let readyTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveReady!: () => void;
      let rejectReady!: (error: Error) => void;
      const voiceReady = new Promise<void>((resolve, reject) => {
        resolveReady = () => {
          if (readySettled) return;
          readySettled = true;
          if (readyTimer) clearTimeout(readyTimer);
          resolve();
        };
        rejectReady = (error) => {
          if (readySettled) return;
          readySettled = true;
          if (readyTimer) clearTimeout(readyTimer);
          reject(error);
        };
      });
      readyTimer = setTimeout(() => rejectReady(new Error("음성 서버가 준비되지 않았습니다. 권한과 서버 연결을 확인하고 다시 참여해 주세요.")), 12_000);
      socket.addEventListener("error", () => rejectReady(new Error("음성 데이터 연결에 실패했습니다.")), { once: true });
      socket.addEventListener("close", (event) => {
        const reason = event.reason || (event.code ? `연결 코드 ${event.code}` : "연결 종료");
        rejectReady(new Error(`음성 서버 연결이 닫혔습니다. (${reason})`));
        const session = voiceSessionRef.current;
        if (session?.socket !== socket) return;
        voiceSessionRef.current = null;
        session.processor.disconnect(); session.source.disconnect(); session.silentGain.disconnect();
        session.stream.getTracks().forEach((track) => track.stop());
        if (localSpeakingTimerRef.current) clearTimeout(localSpeakingTimerRef.current);
        localSpeakingTimerRef.current = null;
        localSpeakingRef.current = false;
        setLocalSpeaking(false);
        void session.context.close();
        setVoiceRoom(null);
        setVoiceError(`음성 연결이 끊겼습니다. (${reason}) 채널에서 다시 참여해 주세요.`);
      });
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string") {
          let control: { type?: string; guildId?: string; channelId?: string; message?: string; members?: VoiceParticipantSummary[] };
          try { control = JSON.parse(event.data) as typeof control; } catch { return; }
          if ((control.type === "voice.ready" || control.type === "voice.participants") && control.guildId === guildId && control.channelId === channel.id && Array.isArray(control.members)) {
            setVoiceChannels((previous) => previous.map((voice) => voice.id === channel.id ? { ...voice, members: control.members!, memberCount: control.members!.length } : voice));
            if (control.type === "voice.ready") resolveReady();
          } else if (control.type === "voice.error") {
            rejectReady(new Error(control.message ?? "Discord 음성 연결이 끊겼습니다."));
            setVoiceError(control.message ?? "Discord 음성 연결이 끊겼습니다.");
          }
          return;
        }
        if (!(event.data instanceof ArrayBuffer) || event.data.byteLength < 5 || !context) return;
        const packet = new Uint8Array(event.data);
        const idLength = packet[0]!;
        const pcmOffset = 1 + idLength;
        const speakerId = new TextDecoder().decode(packet.subarray(1, pcmOffset));
        const sampleCount = Math.floor((packet.length - pcmOffset) / 4);
        if (!sampleCount) return;
        const buffer = context.createBuffer(2, sampleCount, 48_000);
        const left = buffer.getChannelData(0); const right = buffer.getChannelData(1);
        const view = new DataView(event.data, pcmOffset);
        for (let i = 0; i < sampleCount; i++) {
          left[i] = view.getInt16(i * 4, true) / 32768;
          right[i] = view.getInt16(i * 4 + 2, true) / 32768;
        }
        const player = context.createBufferSource();
        const gain = context.createGain();
        player.buffer = buffer;
        gain.gain.value = preferencesRef.current.speakerVolume / 100;
        playbackGainsRef.current.add(gain);
        player.onended = () => playbackGainsRef.current.delete(gain);
        player.connect(gain).connect(context.destination);
        const startAt = Math.max(context.currentTime + 0.03, playbackCursorsRef.current.get(speakerId) ?? 0);
        player.start(startAt);
        playbackCursorsRef.current.set(speakerId, startAt + buffer.duration);
      });
      await voiceReady;
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(2048, 1, 1);
      const silentGain = context.createGain();
      silentGain.gain.value = 0;
      let pending = new Float32Array(0);
      processor.onaudioprocess = (event) => {
        const input = event.inputBuffer.getChannelData(0);
        const joined = new Float32Array(pending.length + input.length);
        joined.set(pending); joined.set(input, pending.length);
        let offset = 0;
        while (joined.length - offset >= 960) {
          const mono = joined.subarray(offset, offset + 960);
          let energy = 0;
          for (let i = 0; i < mono.length; i++) energy += mono[i]! * mono[i]!;
          const rms = Math.sqrt(energy / mono.length);
          const gated = micMutedRef.current || rms < 0.002 + (preferencesRef.current.micSensitivity / 100) * 0.08;
          if (!gated) {
            if (!localSpeakingRef.current) { localSpeakingRef.current = true; setLocalSpeaking(true); }
            if (localSpeakingTimerRef.current) clearTimeout(localSpeakingTimerRef.current);
            localSpeakingTimerRef.current = setTimeout(() => {
              localSpeakingRef.current = false;
              setLocalSpeaking(false);
            }, 240);
          }
          const pcm = new Int16Array(960 * 2);
          if (!gated) for (let i = 0; i < 960; i++) {
            const value = Math.max(-1, Math.min(1, mono[i]!));
            const sample = value < 0 ? value * 32768 : value * 32767;
            pcm[i * 2] = sample;
            pcm[i * 2 + 1] = sample;
          }
          if (socket.readyState === WebSocket.OPEN) socket.send(pcm.buffer);
          offset += 960;
        }
        pending = joined.slice(offset);
      };
      source.connect(processor);
      processor.connect(silentGain).connect(context.destination);
      voiceSessionRef.current = { socket, stream, context, processor, source, silentGain };
      setVoiceRoom({ guildId, channelId: channel.id, guildName: room.guildName, channelName: room.channelName });
      setMicMuted(false);
      playVoiceSound("join", context);
      setMobileChannelList(false);
    } catch (error) {
      pendingSocket?.close();
      stream?.getTracks().forEach((track) => track.stop());
      if (context && context.state !== "closed") void context.close();
      try { await api("/api/voice/leave", { method: "POST", body: JSON.stringify({}) }); } catch { /* ignored */ }
      setVoiceError(error instanceof Error ? error.message : "음성 채널에 연결하지 못했습니다.");
    } finally { setVoiceConnecting(false); }
  };

  const logout = async () => {
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* local state still closes */ }
    onLogout();
  };

  const groupedChannels = useMemo(() => {
    const groups = new Map<string, { label: string; channels: ChannelSummary[] }>();
    for (const channel of channels) {
      const key = channel.parentId ?? "__uncategorized__";
      const group = groups.get(key) ?? { label: channel.parentName ?? "채널", channels: [] };
      group.channels.push(channel);
      groups.set(key, group);
    }
    return [...groups.entries()];
  }, [channels]);

  return (
    <main className="chat-app">
      <aside className="server-rail">
        <button className="brand-mark rail-home" title="서버 메시지 콘솔" aria-label="서버 메시지 콘솔">
          <MessageSquare size={21} />
        </button>
        <div className="rail-divider" />
        <div className="server-list" aria-label="서버 목록">
          {guilds.map((guild) => (
            <button
              key={guild.id}
              className={`server-button ${guild.id === guildId ? "active" : ""}`}
              title={guild.name}
              aria-label={guild.name}
              onClick={() => selectGuild(guild.id)}
            >
              {guild.iconUrl ? <img src={guild.iconUrl} alt="" /> : <span>{guild.name.slice(0, 2).toUpperCase()}</span>}
              <i />
            </button>
          ))}
          {!loadingGuilds && guilds.length === 0 && <div className="rail-empty" title="서버가 없습니다"><Server size={18} /></div>}
        </div>
        <div className="rail-bottom">
          <div className={`connection-pill ${botOnline ? "online" : "offline"}`} title={botOnline ? "봇 연결됨" : "봇 연결 끊김"}>
            {botOnline ? <Wifi size={15} /> : <WifiOff size={15} />}
          </div>
          <button className="rail-settings" onClick={() => setSettingsOpen(true)} title="설정" aria-label="설정"><SettingsIcon size={17} /></button>
          <button className="rail-logout" onClick={logout} title="로그아웃" aria-label="로그아웃"><LogOut size={17} /></button>
        </div>
      </aside>

      <aside className={`channel-sidebar ${mobileChannelList ? "mobile-visible" : "mobile-hidden"}`}>
        <button className="server-heading" onClick={() => void loadGuilds()} title="서버 목록 새로고침">
          <span>{currentGuild?.name ?? (loadingGuilds ? "불러오는 중" : "서버 선택")}</span>
          <RefreshCw size={15} className={loadingGuilds ? "spin" : ""} />
        </button>
        <div className="channel-scroll">
          {!currentGuild && !loadingGuilds && (
            <div className="sidebar-empty">
              <div className="empty-icon"><Server size={19} /></div>
              <strong>봇이 연결된 서버가 없어요</strong>
              <p>Discord에서 봇을 서버에 초대한 뒤 새로고침해 주세요.</p>
            </div>
          )}
          {loadingChannels && <div className="sidebar-loading"><span className="mini-spinner" /> 채널을 불러오는 중</div>}
          {!loadingChannels && currentGuild && channels.length === 0 && (
            <div className="sidebar-empty compact">
              <div className="empty-icon"><Hash size={18} /></div>
              <strong>읽을 수 있는 채널이 없어요</strong>
              <p>봇에 채널 보기와 메시지 기록 읽기 권한을 부여해 주세요.</p>
            </div>
          )}
          {groupedChannels.map(([key, group]) => (
            <section className="channel-group" key={key}>
              {key !== "__uncategorized__" && <div className="channel-category"><ChevronDown size={13} /><span>{group.label}</span></div>}
              {group.channels.map((channel) => (
                <button
                  key={channel.id}
                  className={`channel-button ${channel.id === channelId ? "selected" : ""}`}
                  onClick={() => selectChannel(channel.id)}
                  title={channel.name}
                >
                  <Hash size={17} className="channel-hash" />
                  <span>{channel.name}</span>
                  {channel.kind === "announcement" && <span className="announcement-mark">↗</span>}
                  {!channel.canSend && <span className="read-only-dot" title="읽기 전용" />}
                </button>
              ))}
            </section>
          ))}
              {voiceChannels.length > 0 && <section className="channel-group voice-group">
                <div className="channel-category"><Mic size={13} /><span>음성 채널</span></div>
                {voiceChannels.map((voice) => <Fragment key={voice.id}>
                  <button className={`channel-button voice-channel-button ${voiceRoom?.channelId === voice.id ? "selected" : ""}`} onClick={() => void joinVoice(voice)} disabled={voiceConnecting} title={`${voice.name} 통화 참여`}><Mic size={15} className="channel-hash" /><span>{voice.name}</span><small>{voice.memberCount}</small><Phone size={13} /></button>
                  {(voice.members.length > 0 || voiceRoom?.channelId === voice.id) && <div className="voice-member-list" aria-label={`${voice.name} 음성 참가자`}>
                    {voiceRoom?.channelId === voice.id && <div className="voice-member-row voice-web-member">
                      <div className={`voice-member-avatar ${localSpeaking && !micMuted ? "speaking" : ""}`}><span>{(preferences.displayName.trim() || "웹").slice(0, 1)}</span></div>
                      <div className="voice-member-name"><span>{preferences.displayName.trim() || "웹 관리자"}</span><small>{micMuted ? "마이크 꺼짐" : "웹 음성"}</small></div>
                      {micMuted && <MicOff size={13} className="voice-member-muted" />}
                    </div>}
                    {voice.members.map((member) => <div className="voice-member-row" key={member.id}>
                      <div className={`voice-member-avatar ${member.speaking ? "speaking" : ""}`}>
                        {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : <span>{member.displayName.slice(0, 1)}</span>}
                      </div>
                      <div className="voice-member-name"><span>{member.displayName}</span>{member.isBot && <small>봇</small>}</div>
                      {member.muted && <MicOff size={13} className="voice-member-muted" />}
                    </div>)}
                  </div>}
                </Fragment>)}
              </section>}
              {voiceError && <div className="voice-error" role="alert">{voiceError}</div>}
        </div>
        <div className="sidebar-user">
          <div className="user-avatar"><ShieldCheck size={16} /></div>
          <div className="user-meta"><strong>{preferences.displayName.trim() || "닉네임 설정"}</strong><span>{voiceRoom ? `${voiceRoom.channelName} · 음성 통화 중` : "공유 비밀번호 접속"}</span></div>
          {voiceRoom && <>
            <button className={`user-voice-control ${micMuted ? "muted" : ""}`} onClick={() => setMicMuted((value) => !value)} title={micMuted ? "마이크 켜기" : "마이크 끄기"} aria-label={micMuted ? "마이크 켜기" : "마이크 끄기"}>{micMuted ? <MicOff size={15} /> : <Mic size={15} />}</button>
            <button className="user-voice-leave" onClick={() => void leaveVoice()} title="통화 나가기" aria-label="통화 나가기"><PhoneOff size={15} /></button>
          </>}
          <button className="user-logout" onClick={logout} aria-label="로그아웃" title="로그아웃"><LogOut size={16} /></button>
        </div>
      </aside>

      <section className={`chat-main ${mobileChannelList ? "mobile-hidden" : "mobile-visible"}`}>
        <header className="chat-header">
          <button className="mobile-back" onClick={() => setMobileChannelList(true)} aria-label="채널 목록"><ArrowLeft size={19} /></button>
          {currentChannel ? <Hash size={18} className="header-hash" /> : <MessageCircle size={18} className="header-hash" />}
          <div className="header-title">
            <strong>{currentChannel?.name ?? "메시지"}</strong>
            {currentGuild && <span>{currentGuild.name}</span>}
          </div>
          <div className="header-status">
            <span className={`status-dot ${botOnline ? "online" : "offline"}`} />
            <span>{botOnline ? "실시간 연결" : "다시 연결 중"}</span>
          </div>
          <button className={`members-toggle ${showMembers ? "active" : ""}`} onClick={() => setShowMembers((value) => !value)} title="서버 멤버" aria-label="서버 멤버 목록"><Users size={17} /></button>
          <button className="members-toggle" onClick={() => setSettingsOpen(true)} title="설정" aria-label="설정"><SettingsIcon size={17} /></button>
        </header>
        {voiceRoom && <div className="mobile-voice-strip"><span className="voice-live-dot" /><strong>{voiceRoom.channelName} 통화 중</strong><button className={micMuted ? "muted" : ""} onClick={() => setMicMuted((value) => !value)} aria-label={micMuted ? "마이크 켜기" : "마이크 끄기"}>{micMuted ? <MicOff size={16} /> : <Mic size={16} />}</button><button className="leave" onClick={() => void leaveVoice()} aria-label="통화 나가기"><PhoneOff size={16} /></button></div>}

        <div
          className="message-list"
          ref={messageContainerRef}
          onScroll={handleMessageScroll}
        >
          {!currentGuild && !loadingGuilds && (
            <div className="welcome-panel">
              <div className="welcome-icon"><Server size={28} /></div>
              <h2>서버를 선택해 주세요</h2>
              <p>왼쪽에서 봇이 들어가 있는 Discord 서버를 선택하면 채널과 메시지가 표시됩니다.</p>
              <button className="subtle-button" onClick={() => void loadGuilds()}><RefreshCw size={15} /> 서버 목록 새로고침</button>
            </div>
          )}
          {currentGuild && !currentChannel && !loadingChannels && (
            <div className="welcome-panel">
              <div className="welcome-icon"><Hash size={28} /></div>
              <h2>채널을 선택해 주세요</h2>
              <p>채널을 선택하면 최근 메시지를 불러옵니다.</p>
            </div>
          )}
          {loadingMessages && <div className="message-loading"><span className="loader-orbit small" /><span>메시지를 불러오고 있어요</span></div>}
          {currentChannel && !loadingMessages && messages.length > 0 && (
            <div className="channel-welcome">
              <div className="channel-welcome-icon"><Hash size={23} /></div>
              <h2>{currentChannel.name}에 오신 것을 환영해요</h2>
              <p>#{currentChannel.name} 채널의 최근 메시지입니다.</p>
              <div className="message-date-divider"><span>최근 메시지</span></div>
            </div>
          )}
          {loadingOlder && <div className="older-loader"><span className="mini-spinner" /> 이전 메시지를 불러오는 중</div>}
          {!loadingMessages && messages.map((message, index) => {
            const previous = messages[index - 1];
            const grouped = Boolean(previous && previous.author.id === message.author.id && new Date(message.timestamp).getTime() - new Date(previous.timestamp).getTime() < 5 * 60 * 1000);
            const startsNewDay = !previous || new Date(previous.timestamp).toDateString() !== new Date(message.timestamp).toDateString();
            const replyTarget = message.replyToId ? messages.find((candidate) => candidate.id === message.replyToId) ?? null : null;
            return <Fragment key={message.id}>{startsNewDay && <div className="message-date-divider day-divider"><span>{formatDate(message.timestamp)}</span></div>}<MessageRow message={message} grouped={grouped} replyTarget={replyTarget} onReply={setReplyTo} compact={preferences.compactMessages} /></Fragment>;
          })}
          {currentChannel && !loadingMessages && messages.length === 0 && !dashboardError && (
            <div className="empty-messages">
              <div className="empty-icon"><MessageCircle size={22} /></div>
              <strong>아직 메시지가 없어요</strong>
              <p>이 채널에 첫 메시지를 남겨 보세요.</p>
            </div>
          )}
          {dashboardError && (
            <div className="error-banner" role="alert">
              <span>{dashboardError}</span>
              <button onClick={() => setDashboardError("")} aria-label="닫기"><X size={15} /></button>
            </div>
          )}
          <div ref={bottomRef} className="message-bottom-anchor" />
        </div>

        {showScrollButton && (
          <button className="scroll-bottom" onClick={() => { shouldStickToBottom.current = true; bottomRef.current?.scrollIntoView({ behavior: "smooth" }); }}>
            <ArrowDown size={15} /> 최신 메시지
          </button>
        )}

        <div className="composer-wrap">
          {!currentChannel ? (
            <div className="composer-empty">메시지를 볼 채널을 선택하세요</div>
          ) : !canSend ? (
            <div className="composer-readonly"><ShieldCheck size={16} /> 이 채널은 봇이 읽기만 할 수 있어요</div>
          ) : (
            <>
            {replyTo && <div className="reply-compose-preview"><Reply size={14} /><span><strong>{replyTo.author.displayName}</strong>에게 답장 중</span><small>{replyTo.content || "첨부 파일"}</small><button type="button" onClick={() => setReplyTo(null)} aria-label="답장 취소"><X size={14} /></button></div>}
            <form className="composer" onSubmit={send}>
              <div className="composer-left"><div className="composer-avatar"><MessageSquare size={15} /></div></div>
              <textarea
                ref={composerRef}
                rows={1}
                aria-label={`${currentChannel.name}에 메시지 보내기`}
                value={draft}
                onChange={(event) => updateDraft(event.target.value)}
                onKeyDown={onComposerKeyDown}
                placeholder={`# ${currentChannel.name}에 메시지 보내기`}
                disabled={sending}
              />
              {mentionQuery !== null && (mentionResults.members.length > 0 || mentionResults.roles.length > 0) && (
                <div ref={mentionMenuRef} className="mention-menu" role="listbox" aria-label="멘션 대상">
                  {mentionResults.members.map((member, index) => (
                    <button key={`member-${member.id}`} type="button" role="option" aria-selected={mentionIndex === index} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention("member", member.id, member.displayName)}>
                      {member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : <span className="mention-avatar-fallback">{member.displayName.slice(0, 1)}</span>}
                      <span>{member.displayName}<small>@{member.name}</small></span><i className={`status-dot ${member.status === "offline" ? "offline" : "online"}`} />
                    </button>
                  ))}
                  {mentionResults.roles.map((role, index) => (
                    <button key={`role-${role.id}`} type="button" role="option" aria-selected={mentionIndex === mentionResults.members.length + index} onMouseDown={(event) => event.preventDefault()} onClick={() => insertMention("role", role.id, role.name)}>
                      <span className="mention-role-icon" style={{ color: role.color ? `#${role.color.toString(16).padStart(6, "0")}` : undefined }}>@</span>
                      <span>{role.name}<small>역할 멘션</small></span>
                    </button>
                  ))}
                </div>
              )}
              <div className="composer-tools">
                <span className="composer-limit">{draft.length > 1800 ? `${draft.length}/2000` : ""}</span>
                <button type="submit" className={`send-button ${draft.trim() ? "ready" : ""}`} disabled={!draft.trim() || sending} aria-label="메시지 보내기">
                  {sending ? <span className="button-spinner" /> : <Send size={16} />}
                </button>
              </div>
              <div className="composer-hint">{preferences.enterToSend ? "Enter로 전송 · Shift + Enter로 줄 바꿈" : "Ctrl + Enter로 전송 · Enter로 줄 바꿈"}</div>
            </form>
            </>
          )}
          <div className="composer-footnote"><span className={`status-dot ${botOnline ? "online" : "offline"}`} /> 메시지는 Discord 봇 계정으로 전송됩니다</div>
        </div>
      </section>
      {showMembers && currentGuild && (
        <aside className="members-panel">
          <div className="members-heading">멤버 — {members.length}</div>
          {(["online", "idle", "dnd", "offline"] as const).map((status) => {
            const rows = members.filter((member) => member.status === status);
            if (!rows.length) return null;
            const title = status === "online" ? "온라인" : status === "idle" ? "자리 비움" : status === "dnd" ? "방해 금지" : "오프라인";
            return <section className="member-group" key={status}><h3>{title} — {rows.length}</h3>{rows.map((member) => <div className="member-row" key={member.id}>{member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : <span className="mention-avatar-fallback">{member.displayName.slice(0, 1)}</span>}<span>{member.displayName}</span><i className={`status-dot ${status === "offline" ? "offline" : "online"}`} /></div>)}</section>;
          })}
          {!members.length && <div className="members-empty">멤버 정보를 불러오지 못했어요. Developer Portal의 Server Members와 Presence Intent 설정을 확인해 주세요.</div>}
        </aside>
      )}
      {settingsOpen && <SettingsDialog preferences={preferences} onChange={(next) => setPreferences((current) => ({ ...current, ...next }))} onClose={() => setSettingsOpen(false)} />}
    </main>
  );
}

function SettingsDialog({ preferences, onChange, onClose }: { preferences: Preferences; onChange: (value: Partial<Preferences>) => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const themes: { id: ThemeName; label: string; caption: string }[] = [
    { id: "discord", label: "일반", caption: "Discord 다크" },
    { id: "glass", label: "Liquid Glass", caption: "반투명 유리" },
    { id: "instagram", label: "인스타그램", caption: "보라·분홍 그라데이션" },
    { id: "light", label: "라이트", caption: "밝은 화면" },
  ];
  return (
    <div className="settings-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <header className="settings-heading"><div><span className="settings-kicker">WORKSPACE</span><h2 id="settings-title"><SlidersHorizontal size={19} /> 설정</h2></div><button onClick={onClose} aria-label="설정 닫기"><X size={18} /></button></header>
        <div className="settings-content">
          <section className="settings-section"><h3>테마</h3><p>이 브라우저에만 저장됩니다.</p><div className="theme-grid">
            {themes.map((theme) => <button key={theme.id} className={`theme-choice theme-${theme.id} ${preferences.theme === theme.id ? "selected" : ""}`} onClick={() => onChange({ theme: theme.id })} aria-pressed={preferences.theme === theme.id}><span className="theme-preview"><i /><i /><i /></span><strong>{theme.label}</strong><small>{theme.caption}</small></button>)}
          </div></section>
          <section className="settings-section"><h3>프로필</h3><label className="setting-field"><span>내 닉네임</span><input maxLength={24} value={preferences.displayName} onChange={(event) => onChange({ displayName: event.target.value })} placeholder="예: Jay" /><small>왼쪽 프로필과 통화 상태에 표시됩니다. 공유 비밀번호 로그인이라 닉네임은 직접 입력해 주세요. Discord에서는 봇 계정 이름이 표시됩니다.</small></label></section>
          <section className="settings-section"><h3>채팅</h3>
            <SettingToggle title="새 메시지 소리" description="현재 채널 밖에서 새 메시지가 올 때 알림음을 재생합니다." checked={preferences.messageSounds} onChange={(value) => onChange({ messageSounds: value })} />
            <SettingToggle title="촘촘한 메시지 보기" description="메시지 사이의 간격을 줄입니다." checked={preferences.compactMessages} onChange={(value) => onChange({ compactMessages: value })} />
            <SettingToggle title="채널 선택 후 입력창 포커스" description="데스크톱에서 채널을 열면 바로 입력할 수 있습니다." checked={preferences.focusComposer} onChange={(value) => onChange({ focusComposer: value })} />
            <SettingToggle title="Enter로 전송" description="끄면 Enter는 줄 바꿈, Ctrl + Enter는 전송입니다." checked={preferences.enterToSend} onChange={(value) => onChange({ enterToSend: value })} />
          </section>
          <section className="settings-section"><h3>음성</h3>
            <SettingSlider title="마이크 입력 감도" description="높일수록 더 큰 소리부터 전송해 주변 잡음을 줄입니다." value={preferences.micSensitivity} onChange={(value) => onChange({ micSensitivity: value })} />
            <SettingSlider title="수신 음량" description="통화에서 들리는 다른 참가자의 소리 크기입니다." value={preferences.speakerVolume} onChange={(value) => onChange({ speakerVolume: value })} />
          </section>
        </div>
      </section>
    </div>
  );
}

function SettingToggle({ title, description, checked, onChange }: { title: string; description: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <label className="setting-toggle"><span><strong>{title}</strong><small>{description}</small></span><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><i aria-hidden="true" /></label>;
}

function SettingSlider({ title, description, value, onChange }: { title: string; description: string; value: number; onChange: (value: number) => void }) {
  return <label className="setting-slider"><span><strong>{title}</strong><small>{description}</small></span><input type="range" min="0" max="100" value={value} onChange={(event) => onChange(Number(event.target.value))} /><b>{value}%</b></label>;
}

function MessageRow({ message, grouped, replyTarget, onReply, compact = false }: { message: MessageDto; grouped: boolean; replyTarget: MessageDto | null; onReply: (message: MessageDto) => void; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copyMessage = async () => {
    try {
      await navigator.clipboard.writeText(message.content || message.images[0]?.url || "");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch { /* Clipboard access may be unavailable on non-secure origins. */ }
  };
  return (
    <article className={`message-row ${grouped ? "grouped" : ""} ${compact ? "compact" : ""}`}>
      {!grouped ? (
        <div className="message-avatar-wrap">
          {message.author.avatarUrl ? <img className="message-avatar" src={message.author.avatarUrl} alt="" /> : <div className={`message-avatar fallback ${message.author.isBot ? "bot" : ""}`}>{message.author.displayName.slice(0, 1).toUpperCase()}</div>}
        </div>
      ) : <div className="message-time-hover">{formatTime(message.timestamp)}</div>}
      <div className="message-content">
        {replyTarget && <div className="message-reply-reference"><Reply size={12} /><strong>{replyTarget.author.displayName}</strong><span>{replyTarget.content || "첨부 파일"}</span></div>}
        {!grouped && (
          <div className="message-meta">
            <strong>{message.author.displayName}</strong>
            {message.author.isBot && <span className="bot-badge">봇</span>}
            <time title={formatDate(message.timestamp)}>{formatTime(message.timestamp)}</time>
            {message.editedTimestamp && <span className="edited-label">(수정됨)</span>}
          </div>
        )}
        {message.content && <div className="message-text">{renderMessageText(message.content)}</div>}
        {message.images.length > 0 && (
          <div className="message-images">
            {message.images.map((image) => imageHostAllowed(image.url) && (
              <a key={image.id} href={image.url} target="_blank" rel="noreferrer" title={image.filename}>
                <img
                  src={imagePreviewUrl(image.url, image.filename)}
                  alt={image.filename}
                  loading="lazy"
                  decoding="async"
                  width={image.width ?? undefined}
                  height={image.height ?? undefined}
                  onError={(event) => {
                    if (event.currentTarget.src !== image.url) event.currentTarget.src = image.url;
                  }}
                />
              </a>
            ))}
          </div>
        )}
        {!message.content && message.images.length === 0 && <div className="message-unsupported"><ImageIcon size={14} /> 표시할 수 없는 첨부 메시지</div>}
      </div>
      <div className="message-actions">
        <button type="button" onClick={() => onReply(message)} title="답장" aria-label="메시지에 답장"><Reply size={14} /></button>
        <button type="button" onClick={() => void copyMessage()} title={copied ? "복사됨" : "메시지 복사"} aria-label="메시지 복사">{copied ? <span>✓</span> : <Copy size={14} />}</button>
      </div>
    </article>
  );
}

function renderMessageText(content: string) {
  const parts = content.split(/(https?:\/\/[^\s]+)/gi);
  return parts.map((part, index) => {
    if (!/^https?:\/\//i.test(part)) return part;
    let url = part;
    let trailing = "";
    while (/[.,!?;:)]$/.test(url)) { trailing = url.slice(-1) + trailing; url = url.slice(0, -1); }
    return <Fragment key={`${index}-${part}`}><a href={url} target="_blank" rel="noopener noreferrer">{url}</a>{trailing}</Fragment>;
  });
}

function upsertMessage(messages: MessageDto[], message: MessageDto): MessageDto[] {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index < 0) return [...messages, message].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  const next = [...messages];
  next[index] = message;
  return next;
}

function mergeMessages(older: MessageDto[], current: MessageDto[]): MessageDto[] {
  const byId = new Map<string, MessageDto>();
  for (const message of [...older, ...current]) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}


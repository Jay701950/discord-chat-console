export interface ChannelCapabilities {
  viewChannel: boolean;
  readMessageHistory: boolean;
  sendMessages: boolean;
}

export interface ChannelAccess {
  visible: boolean;
  readable: boolean;
  canSend: boolean;
}

export function channelAccess(capabilities: ChannelCapabilities): ChannelAccess {
  return {
    visible: capabilities.viewChannel,
    readable: capabilities.viewChannel && capabilities.readMessageHistory,
    canSend: capabilities.viewChannel && capabilities.sendMessages,
  };
}

export function isImageAttachment(contentType: string | null, filename: string): boolean {
  if (contentType?.toLowerCase().startsWith("image/")) return true;
  return /\.(avif|bmp|gif|jpe?g|png|svg|webp)$/i.test(filename);
}

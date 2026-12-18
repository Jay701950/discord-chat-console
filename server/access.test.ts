import { describe, expect, it } from "vitest";
import { channelAccess, isImageAttachment } from "./access";

describe("channel permission mapping", () => {
  it("hides channels the bot cannot view", () => {
    expect(channelAccess({ viewChannel: false, readMessageHistory: true, sendMessages: true })).toEqual({
      visible: false,
      readable: false,
      canSend: false,
    });
  });

  it("requires history permission to read and send permission to post", () => {
    expect(channelAccess({ viewChannel: true, readMessageHistory: false, sendMessages: false })).toEqual({
      visible: true,
      readable: false,
      canSend: false,
    });
    expect(channelAccess({ viewChannel: true, readMessageHistory: true, sendMessages: false })).toEqual({
      visible: true,
      readable: true,
      canSend: false,
    });
  });
});

describe("image attachment detection", () => {
  it("recognizes image MIME types and common extensions", () => {
    expect(isImageAttachment("image/png", "upload.bin")).toBe(true);
    expect(isImageAttachment(null, "screen-shot.JPEG")).toBe(true);
    expect(isImageAttachment("application/pdf", "notes.pdf")).toBe(false);
  });
});

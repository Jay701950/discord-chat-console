import { describe, expect, it } from "vitest";
import {
  clearSessionCookie,
  createSessionValue,
  isAuthenticatedCookie,
  isValidSessionValue,
  passwordsMatch,
  readCookie,
  sessionCookie,
} from "./auth";

const secret = "a-session-secret-that-is-long-enough-for-tests";

describe("session authentication", () => {
  it("accepts a signed, unexpired session and rejects a modified value", () => {
    const value = createSessionValue(secret, 1_800_000_000_000);
    expect(isValidSessionValue(value, secret, 1_800_000_001_000)).toBe(true);
    expect(isValidSessionValue(`${value}x`, secret, 1_800_000_001_000)).toBe(false);
    expect(isValidSessionValue(value, "a-different-secret-that-is-long-enough", 1_800_000_001_000)).toBe(false);
  });

  it("rejects expired sessions", () => {
    const value = createSessionValue(secret, 1_700_000_000_000);
    expect(isValidSessionValue(value, secret, 1_700_000_000_000 + 8 * 60 * 60 * 1000 + 1000)).toBe(false);
  });

  it("reads cookies and marks the session cookie HttpOnly and Secure in production", () => {
    const value = createSessionValue(secret);
    const cookie = sessionCookie(value, true);
    expect(readCookie(cookie, "discord_console_session")).toBe(value);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Strict");
    expect(clearSessionCookie(true)).toContain("Max-Age=0");
    expect(isAuthenticatedCookie(cookie, secret)).toBe(true);
  });

  it("compares passwords without treating unequal lengths as an error", () => {
    expect(passwordsMatch("correct horse", "correct horse")).toBe(true);
    expect(passwordsMatch("wrong", "correct horse")).toBe(false);
  });
});

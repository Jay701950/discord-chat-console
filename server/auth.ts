import { createHmac, timingSafeEqual } from "node:crypto";

const COOKIE_NAME = "discord_console_session";
const SESSION_TTL_SECONDS = 60 * 60 * 8;

interface SessionPayload {
  authenticated: true;
  expiresAt: number;
}

function signature(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function passwordsMatch(candidate: string, expected: string): boolean {
  const candidateDigest = createHmac("sha256", "discord-console-password")
    .update(candidate)
    .digest();
  const expectedDigest = createHmac("sha256", "discord-console-password")
    .update(expected)
    .digest();
  return timingSafeEqual(candidateDigest, expectedDigest);
}

export function createSessionValue(secret: string, now = Date.now()): string {
  const payload: SessionPayload = {
    authenticated: true,
    expiresAt: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encodedPayload}.${signature(encodedPayload, secret)}`;
}

export function isValidSessionValue(
  value: string | undefined,
  secret: string,
  now = Date.now(),
): boolean {
  if (!value) return false;
  const separator = value.lastIndexOf(".");
  if (separator <= 0) return false;

  const encodedPayload = value.slice(0, separator);
  const receivedSignature = value.slice(separator + 1);
  const expectedSignature = signature(encodedPayload, secret);
  const received = Buffer.from(receivedSignature);
  const expected = Buffer.from(expectedSignature);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as SessionPayload;
    return payload.authenticated === true && Number.isFinite(payload.expiresAt) && payload.expiresAt > Math.floor(now / 1000);
  } catch {
    return false;
  }
}

export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sessionCookie(value: string, secure: boolean): string {
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_SECONDS}${secure ? "; Secure" : ""}`;
}

export function clearSessionCookie(secure: boolean): string {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}

export function isAuthenticatedCookie(header: string | undefined, secret: string, now = Date.now()): boolean {
  return isValidSessionValue(readCookie(header, COOKIE_NAME), secret, now);
}

export const sessionCookieName = COOKIE_NAME;

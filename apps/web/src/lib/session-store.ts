import { createHash, randomBytes } from "node:crypto";
export type WebSession = {
  accessToken: string;
  actorId: string;
  storeId: string;
  expiresAt: number;
};
export const sessionCookie = "sales_session";
const opaque = /^[A-Za-z0-9_-]{43}$/;
const digest = (id: string) => createHash("sha256").update(id).digest("hex");
export class SessionStore {
  private readonly sessions = new Map<string, WebSession>();
  constructor(privateClock: () => number = Date.now, max = 1000) {
    this.clock = privateClock;
    this.max = max;
  }
  private readonly clock: () => number;
  private readonly max: number;
  private purge() {
    for (const [id, s] of this.sessions)
      if (s.expiresAt <= this.clock()) this.sessions.delete(id);
  }
  create(value: WebSession) {
    this.purge();
    if (
      this.sessions.size >= this.max ||
      !value.accessToken ||
      value.accessToken.length > 16384 ||
      !Number.isFinite(value.expiresAt) ||
      value.expiresAt <= this.clock()
    )
      throw new Error("Session unavailable");
    const id = randomBytes(32).toString("base64url");
    this.sessions.set(digest(id), {
      ...value,
      expiresAt: Math.min(value.expiresAt, this.clock() + 900000),
    });
    return id;
  }
  get(id: string | undefined) {
    this.purge();
    if (!id || !opaque.test(id)) return undefined;
    const value = this.sessions.get(digest(id));
    return value ? { ...value } : undefined;
  }
  remove(id: string | undefined) {
    if (id && opaque.test(id)) this.sessions.delete(digest(id));
  }
}
const holder = globalThis as typeof globalThis & {
  __salesWebSessions?: SessionStore;
};
if (!holder.__salesWebSessions) holder.__salesWebSessions = new SessionStore();
export const webSessions = holder.__salesWebSessions;

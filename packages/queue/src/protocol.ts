/**
 * Shared wire protocol for `@reactor-team/queue`.
 *
 * Both the PartyKit server (`@reactor-team/queue/server`) and the browser
 * client (`@reactor-team/queue`) import these types so the messages they
 * exchange over the WebSocket stay in lockstep. Nothing here depends on
 * PartyKit, the Reactor SDK, React, or the DOM — it is plain data.
 */

/** Current protocol version. Bumped only on breaking wire changes. */
export const PROTOCOL_VERSION = 2 as const;

/** Default PartyKit room id. A single room is the source of truth for one queue. */
export const DEFAULT_ROOM = "reactor-queue";

/** Query-string key used to carry the stable per-browser id on connect. */
export const CLIENT_ID_QUERY_KEY = "rqClientId";

/** Set to `1` on the WebSocket URL to open an admin connection (not queued). */
export const ADMIN_MODE_QUERY_KEY = "rqAdmin";

/**
 * Default tunables. Every one of these is overridable from server config and/or
 * environment variables (see `@reactor-team/queue/server`).
 */
export const DEFAULTS = {
  /** Max concurrent Reactor sessions (GPU ceiling). */
  maxSessions: 1,
  /** Members per session (default 1 = today's behavior; >1 when platform allows N). */
  usersPerSession: 1,
  /** Full session budget once a user has `claim()`ed their slot. */
  sessionDurationMs: 120_000,
  /**
   * Grace window an admitted user gets to actually start (claim) their session
   * before the slot is reclaimed. Prevents an idle admit from wasting a slot.
   */
  admissionGraceMs: 45_000,
  /** How long before expiry to emit a `time_warning`. */
  warningBeforeMs: 30_000,
  /** Lifetime requested for each minted Reactor JWT. Deliberately short. */
  tokenTtlSeconds: 60,
  /** Largest `claim()` input the server accepts, in UTF-8 bytes of its JSON. */
  maxClaimInputBytes: 1024,
  /**
   * How often the server re-checks tracked live sessions against the Reactor
   * API to catch sessions that ended without a clean `session_ended`/close.
   */
  pollIntervalMs: 15_000,
  /** Client-side skew: refresh the JWT this long before it actually expires. */
  tokenSkewMs: 10_000,
} as const;

/** Reactor session states that mean "the slot is free again". */
export const TERMINAL_SESSION_STATES = ["CLOSED", "INACTIVE"] as const;

// ─────────────────────────────────────────────────────────────────────────────
// Server → Client messages
// ─────────────────────────────────────────────────────────────────────────────

/** You are waiting in line. `position` is 1-based. */
export interface QueuePositionMessage {
  type: "queue_position";
  position: number;
  total: number;
  active: number;
  capacity: number;
}

/**
 * You reached the front and a capacity slot is reserved for you. No Reactor
 * session exists yet — the server creates it only when you `claim()`, so an
 * abandoned grace never leaves an orphaned GPU session. You have until the
 * admission grace expires to `claim()`.
 */
export interface AdmittedMessage {
  type: "admitted";
  active: number;
  /** Total live users = maxSessions * usersPerSession. */
  capacity: number;
  /** ms the client has to `claim()` before the slot is reclaimed. */
  graceMs: number;
  /** Full session budget (ms) the client receives once it `claim()`s. For countdown UI. */
  sessionDurationMs: number;
}

/**
 * Sent after `claim()`: the server has created (or reused) the Reactor session
 * and minted a WebRTC connection under it for this member. Attach with
 * `connect({ sessionId, connectionId })` — the server owns both, so the client
 * never creates or stops anything.
 */
export interface SessionReadyMessage {
  type: "session_ready";
  /** Reactor session id created by the server — pass to connect({ sessionId }). */
  sessionId: string;
  /**
   * Server-minted WebRTC connection id for this member — pass to
   * connect({ connectionId }). The server registered it under `sessionId`, so
   * the client adopts it instead of registering its own.
   */
  connectionId: number;
  /** Full session budget (ms). */
  sessionDurationMs: number;
  /** Unix epoch ms when the session ends. */
  expiresAt: number;
}

/** A freshly minted, short-lived Reactor JWT. Sent on admission and on each `request_token`. */
export interface TokenMessage {
  type: "token";
  jwt: string;
  /** Unix epoch seconds at which the JWT expires. */
  expiresAt: number;
}

/** Your session is about to end. */
export interface TimeWarningMessage {
  type: "time_warning";
  secondsLeft: number;
  /** Unix epoch ms when the session ends. */
  expiresAt: number;
}

/** Your session ended (time ran out, or the server reclaimed the slot). */
export interface ExpiredMessage {
  type: "expired";
  reason: "timeout" | "grace_timeout" | "server";
}

/** You were refused entry. */
export interface RejectedMessage {
  type: "rejected";
  reason: "already_connected" | "server_error" | "forbidden_origin" | string;
}

/** A non-fatal error (e.g. token mint failed); the client may retry. */
export interface ErrorMessage {
  type: "error";
  message: string;
}

export type ServerMessage =
  | QueuePositionMessage
  | AdmittedMessage
  | SessionReadyMessage
  | TokenMessage
  | TimeWarningMessage
  | ExpiredMessage
  | RejectedMessage
  | ErrorMessage;

// ─────────────────────────────────────────────────────────────────────────────
// Client → Server messages
// ─────────────────────────────────────────────────────────────────────────────

/** Any value that survives a `JSON.stringify` / `JSON.parse` round trip unchanged. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * Per-user data a member sends with `claim()`, e.g. `{ character: "witch" }`.
 * Reaches a custom `acquireSession` when the claim creates the slot's session;
 * capped by the server's `maxClaimInputBytes`.
 */
export type ClaimInput = JsonValue;

/** "I'm actually entering the demo" — upgrades the grace window to the full session. */
export interface ClaimMessage {
  type: "claim";
  /** Omitted when `claim()` is called without input, keeping 0.0.5 servers unaffected. */
  input?: ClaimInput;
}

/** Ask for a fresh JWT. The server only answers if you currently hold a slot. */
export interface RequestTokenMessage {
  type: "request_token";
}

/** The user ended the Reactor session from the client; free the slot now. */
export interface SessionEndedMessage {
  type: "session_ended";
}

/** Leave the queue / release the slot without intending to rejoin. */
export interface LeaveMessage {
  type: "leave";
}

export type ClientMessage = ClaimMessage | RequestTokenMessage | SessionEndedMessage | LeaveMessage;

// ─────────────────────────────────────────────────────────────────────────────
// Admin mode (server → admin client)
// ─────────────────────────────────────────────────────────────────────────────

/** Read-only server tunables included in every admin snapshot. */
export interface AdminConfigSnapshot {
  maxSessions: number;
  usersPerSession: number;
  capacity: number;
  model: string;
  webrtcVersion: string;
  sessionDurationMs: number;
  admissionGraceMs: number;
  warningBeforeMs: number;
  tokenTtlSeconds: number;
  pollIntervalMs: number;
  coordinatorUrl: string;
  apiVersion: number;
  stopSessionsOnExpiry: boolean;
  allowDuplicateConnections: boolean;
  /** "default" = queue creates/stops sessions; "custom" = acquire/release overridden. */
  sessionSource: "default" | "custom";
}

/** One person waiting in the FIFO queue. */
export interface AdminQueuedUserSnapshot {
  connId: string;
  /** 1-based position in line. */
  position: number;
  clientId: string | null;
}

/** One admitted member (may or may not have claimed yet). */
export interface AdminMemberSnapshot {
  connId: string;
  /** Reactor session id once claimed; null while still in grace (no session yet). */
  sessionId: string | null;
  /** Server-minted WebRTC connection id once claimed; null while still in grace. */
  connectionId: number | null;
  clientId: string | null;
  claimed: boolean;
  expiresAt: number;
  msLeft: number;
}

/** One capacity slot and its member connection ids. */
export interface AdminSessionSnapshot {
  /** Reactor session id, or null while the slot is reserved but unclaimed (no GPU session yet). */
  sessionId: string | null;
  members: string[];
  createdAt: number;
  msSinceCreated: number;
}

/** Full room state pushed to authenticated admin connections. */
export interface AdminSnapshotMessage {
  type: "admin_snapshot";
  at: number;
  activeCount: number;
  sessionCount: number;
  config: AdminConfigSnapshot;
  queue: AdminQueuedUserSnapshot[];
  sessions: AdminSessionSnapshot[];
  members: AdminMemberSnapshot[];
}

/** Admin WebSocket authenticated; snapshots follow on changes. */
export interface AdminReadyMessage {
  type: "admin_ready";
}

export interface AdminRejectedMessage {
  type: "admin_rejected";
  reason: "admin_disabled" | "invalid_password" | "auth_required" | "forbidden_origin";
}

export interface AdminActionResultMessage {
  type: "admin_action_result";
  action: "kick_member" | "kick_queued" | "close_session";
  ok: boolean;
  message?: string;
}

/** Severity of an {@link AdminLogEntry}. Mirrors `console.log`/`warn`/`error`. */
export type AdminLogLevel = "info" | "warn" | "error";

/**
 * One structured server event. The queue server emits these for every notable
 * thing that happens in a room — a user joining, an admission, a session being
 * created or closed, and crucially the **reason an API call failed** (e.g. a
 * Coordinator quota rejection, with its HTTP status and body in `data`). They
 * are streamed live to admins and kept in a bounded server-side ring buffer so
 * a freshly-connected admin sees recent history.
 */
export interface AdminLogEntry {
  /** Stable unique id (also usable as a React key). */
  id: string;
  /** Unix epoch ms when the event happened. */
  at: number;
  level: AdminLogLevel;
  /** Machine-readable event code, e.g. `"user_admitted"`, `"session_create_failed"`. */
  event: string;
  /** Human-readable, already-formatted summary line. */
  message: string;
  /** The connection this event concerns, when applicable. */
  connId?: string;
  /** The Reactor session this event concerns, when applicable. */
  sessionId?: string;
  /** Extra structured context (HTTP status, response body, reason, …). */
  data?: Record<string, unknown>;
}

/** A single new log line, pushed live to authenticated admins as it happens. */
export interface AdminLogMessage {
  type: "admin_log";
  entry: AdminLogEntry;
}

/** Recent log history (oldest → newest), sent once right after admin auth. */
export interface AdminLogHistoryMessage {
  type: "admin_log_history";
  entries: AdminLogEntry[];
}

export type AdminServerMessage =
  | AdminReadyMessage
  | AdminRejectedMessage
  | AdminSnapshotMessage
  | AdminActionResultMessage
  | AdminLogMessage
  | AdminLogHistoryMessage;

// ─────────────────────────────────────────────────────────────────────────────
// Admin mode (admin client → server)
// ─────────────────────────────────────────────────────────────────────────────

/** First message on an admin connection; password must match `RQ_ADMIN_PASSWORD`. */
export interface AdminAuthMessage {
  type: "admin_auth";
  password: string;
}

/** Remove a member from their session and free capacity (same as forced expiry). */
export interface AdminKickMemberMessage {
  type: "admin_kick_member";
  connId: string;
}

/** Drop a still-waiting connection from the queue and close its socket. */
export interface AdminKickQueuedMessage {
  type: "admin_kick_queued";
  connId: string;
}

/** Stop the Reactor session and evict all members. */
export interface AdminCloseSessionMessage {
  type: "admin_close_session";
  sessionId: string;
}

/** Request a fresh snapshot (also sent automatically on room changes). */
export interface AdminRefreshMessage {
  type: "admin_refresh";
}

export type AdminClientMessage =
  | AdminAuthMessage
  | AdminKickMemberMessage
  | AdminKickQueuedMessage
  | AdminCloseSessionMessage
  | AdminRefreshMessage;

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Narrowing parse for an inbound server message. Returns null on garbage. */
export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const msg = JSON.parse(raw) as ServerMessage;
    return typeof msg?.type === "string" ? msg : null;
  } catch {
    return null;
  }
}

/** Narrowing parse for an inbound client message. Returns null on garbage. */
export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const msg = JSON.parse(raw) as ClientMessage;
    if (typeof msg?.type !== "string") return null;
    if (msg.type.startsWith("admin_")) return null;
    return msg;
  } catch {
    return null;
  }
}

/** Parse an admin client message. Returns null on garbage or non-admin types. */
export function parseAdminClientMessage(raw: string): AdminClientMessage | null {
  try {
    const msg = JSON.parse(raw) as AdminClientMessage;
    if (typeof msg?.type !== "string" || !msg.type.startsWith("admin_")) return null;
    return msg;
  } catch {
    return null;
  }
}

/** Parse a server message sent to an admin connection. */
export function parseAdminServerMessage(raw: string): AdminServerMessage | null {
  try {
    const msg = JSON.parse(raw) as AdminServerMessage;
    if (typeof msg?.type !== "string" || !msg.type.startsWith("admin_")) return null;
    return msg;
  } catch {
    return null;
  }
}

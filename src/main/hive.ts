/**
 * The Hive — the on-disk multi-agent coordination layer.
 *
 * Lives under `<harnessHome>/hive/` as a single git repo that ONLY this main
 * process commits to (agents never call git — they just write files). See
 * HIVE.md for the full design. Responsibilities:
 *   - per-agent workspace (identity.md, memory.md, inbox/, outbox/)
 *   - hive identity (registry.json: id/role/cwd/session — what agents read),
 *     separate from the UI floor roster (`<harnessHome>/roster.json`)
 *   - shared blackboard (board.md), task ledger, and an append-only event log (log.jsonl)
 *   - a router that drains each agent's outbox into recipients' inboxes
 *
 * Human-in-the-loop is native to each agent's Claude Code session: permission
 * prompts surface in the agent's own terminal (and can be approved remotely via
 * `/remote-control`). The hive keeps no separate approval queue — a message aimed
 * at "human" is routed to the god/orchestrator, the human's proxy on the floor.
 *
 * Everything here runs in the Electron main process.
 */
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, renameSync,
  readdirSync, statSync, rmSync, appendFileSync, symlinkSync, copyFileSync, chmodSync,
  lstatSync, readlinkSync, unlinkSync,
  openSync, readSync, closeSync,
  type FSWatcher, type Stats
} from 'node:fs';
import { promises as fsPromises } from 'node:fs';
import { basename, join, dirname, isAbsolute, win32, posix } from 'node:path';
import { homedir } from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { AppendFile, LOG_KEEP_ROTATED, filesInOrderAsync, rotatedFiles } from './appendLog';
import { GOD_ADDRESSES, MailCardIndex, NO_CARD, indexEntries, indexLinkContext, isNoCard, linkMail, replyChainGap, resolveMailTo, TRUSTED_METHODS, type LinkContext, type MailLink } from './mailCards';
import { atomicWriteJson as atomicWriteJsonFile, atomicWriteJsonAsync, atomicWriteTextAsync, readFileTracked } from './atomicJson';
import { flushAppendsSync } from './writeBehind';
import { removePathLinkSafe, removePathLinkSafeSync } from './linkSafeRemove';
import { ASK_BACKSTOP_MS, ASK_CLOSE_REASON_MAX, MailLedger, answeredByMessage, cardIdValue, freshMailId, isValidMailId, owesWork, replyTracked, staleObligations, supersededByMessage, type CardEvidence, type MailLedgerDoc, type ReleaseRun, type StaleObligation } from './mailLedger';
import { mailObligationsView, type MailObligationsAgent } from './mailReaders';
import { UNDELIVERED_DIR, dropUndeliveredItems, mailMigrationDone, markUndeliveredSeen, readUndeliveredReport, readUndeliveredReportAsync, restoreUndeliveredFiles, runMailMigration, setAsideUndelivered, type MailMigrationResult, type UndeliveredReport } from './mailMigration';
import { mailChannelMode, mailPromptMode, type MailPromptMode } from './mailSurface';
import { CARD_FACT_RULE } from './claims/cardFactRule';
import { rolloverMemory, seedPinnedSection, pinnedOverCapDue, PINNED_SEED, PINNED_SOFT_CAP_BYTES, MEMORY_STOP_ROLLOVER_BYTES, type RolloverResult } from './memoryRollover';
import { shouldSeedCodexTrust, withAgentTrust, codexProjectLayerRiskKeys } from './codexTrustSeed';
import { codexProjectLayers, decideCodexLayers, type CodexLayerNotice, type CodexLayerReport } from './codexProjectLayers';
import { AGY_OWN_KEY, GROK_OWN_FILE, findingsText, foreignHookFiles, scanCodexToml, scanForeignHookFile, stripCodexModelHooks, stripHookMap, stripSettingsHooks, type ForeignHookFile, type HookFinding, type HookFs, type HookProvider } from './hookTypeGuard';
import { CODEX_TUI_KEYS, codexAutoCompactTokenLimitForAgent, disableCodexPlugins, isCodexAutoCompactTokenLimitOverride, isolateCodexHomePaths, codexTopLevelString, setCodexFeatureFlags, setCodexModel, setCodexReasoningEffort, setCodexRootTableKeys, setCodexTuiKeys } from './codexAgentConfig';
import { applyLiveModel, CODEX_EFFORT_KEY, normEffort, resolveSpawnModel, type ModelPinFields } from '../shared/modelPin';
import { codexToolOutputLimitForConfig } from '../shared/codexToolOutputLimit';
import { claudePromptTrimFor, withSkillOverrides } from '../shared/claudePromptTrim';
import { randomBytes, createHash } from 'node:crypto';
import {
  DEV_ISOLATION, sanitizeCodexConfigForDev, hookPipeId,
  codexAuthSeedSource, migrateCodexAuthLink
} from './devIsolation';
import type { AgentUsageSample } from './usage';
import { COMMAND_GROUPS } from '../shared/claudeCommands';
import {
  isClaudeProvider,
  isHiveAwareProvider,
  canReceiveInbox,
  providerPreset,
  bridgeOf,
  normalizeAgentProvider,
  type AgentProvider
} from '../shared/agentProvider';
import { MCP_CATALOG } from '../shared/mcpCatalog';
import { heavyActivity, rosterActivity, type HeavyLockView } from '../shared/activityView';
import { heldInboxText, silentTurnText, type SilentTurnView } from '../shared/agentBadges';
import type { LivenessV1 } from '../shared/livenessV1';
import { selectBroadcastTargets } from '../shared/broadcast';
import { normalizeWakeField } from '../shared/mailWakeClass';
import { preferredAgentRole } from '../shared/agentRole';
import { introducedErrors, mergeTaskLedger, validateLedger, type LedgerIssue } from '../shared/taskLedger';
import { TaskLedgerGuard, type CardMeta, type TaskEditSource, type TaskLedgerRead } from './taskLedgerGuard';
import {
  ARCHIVE_DIR, ARCHIVE_PASS_MS, appendArchivedAsync, appendRevivedAsync, archiveStamp, archiveWriteGen, landedCardsAsync, mergeHotCold, parseArchive, planArchive,
  readArchive, readArchiveAsync, readArchiveTextsAsync
} from './taskArchive';
import { expandTilde } from './fs';
import { CATCHUP_SLICE_MS, MAIL_BATCH, TICK_EVERY, batchOp, byCodeUnit, drainMail, filterSteps, listOp, mergeSteps, runMailSliced, sortSteps, statOp, tick, type MailSliceDeps, type MailStat, type MailSteps } from './mailSteps';
import { provenStatKey, statKey } from './statCacheKey';
import {
  AgyStatuslineOwner, PROCESS_STARTED_AT, buildStatuslineCommand, newOwnerToken, osLiveness,
  recoverStatuslineLeftovers, removeStatuslineLocator, writeStatuslineLocator, type StatuslineEnv
} from './agyStatuslineOwnership';

/** How often a live instance refreshes its statusline lease (see LEASE_STALE_MS). */
const AGY_LEASE_HEARTBEAT_MS = 60 * 60 * 1000;
import { AGY_STATUSLINE_SHIM } from './agyStatuslineShim';
import { geminiHome } from './capacityScope';
import { codexMcpHookToml, MCP_HOOK_EVENTS, type McpHookEvent } from './codexHookMcp';
import { CANONICAL_PROMPT, canonicalPromptFingerprint, promptVariant, withSessionStamp } from './sessionRotation';
import { godHandoffFit } from './godStartup';
import { MAIL_JOINED_BUDGET } from './mailSurface';
import { FLOOR_DIGEST_FILE, recordBackstopClosed, recordFlaggedForHuman, type DigestModelHooks } from './floorDigest';
import { BOARD_STATUS_FILE } from './boardStatus';
import { watchDirectorySafely } from './safeDirectoryWatch';

/** The subset of HarnessConfig the hive consumes for the default-MCP merge.
 *  Kept as a local shape so hive.ts never imports the foundation-owned config
 *  module just for a type. */
type McpDefaultsMap = { [id: string]: { enabled: boolean } } | undefined;

// ─── Types ──────────────────────────────────────────────────────────────────

export type MessageAct = 'request' | 'inform' | 'propose' | 'query' | 'agree' | 'refuse' | 'done';
const MESSAGE_ACTS = new Set<MessageAct>(['request', 'inform', 'propose', 'query', 'agree', 'refuse', 'done']);

function isMessageAct(value: unknown): value is MessageAct {
  return typeof value === 'string' && MESSAGE_ACTS.has(value as MessageAct);
}

export interface HiveMessage {
  id: string;
  conversation: string;
  in_reply_to: string | null;
  from: string;
  to: string;                 // an agentId, 'god', or 'broadcast'
  act: MessageAct;
  subject: string;
  body: string;
  hops: number;
  requires_reply: boolean;
  needs_human: boolean;
  created_at: string;
  /** MIDTURN-MAIL-BLIND (1.1.55): the ids of earlier messages this one cancels or corrects
   *  (a retraction, a changed decision). Optional; the router uses it to flag a reply that was
   *  written before its sender read this. */
  supersedes?: string[];
  /** Set by the ROUTER, never trusted from a sender: this message answers one that the sender's
   *  own unread inbox had already superseded when it was sent (see routeMessage). */
  superseded_by?: string;
  /** ZT-I1-MAIL §4.1: set by the ROUTER only, when it replaced an invalid or colliding
   *  sender-supplied id: the sender's original value. in_reply_to / supersedes resolve against
   *  either value. */
  sender_id?: string;
  /** READS-QUIET-NOREPLY (1.1.81): "now" = wake the recipient at once even for an inform/agree
   *  that would otherwise wait for its next turn (shared/mailWakeClass.ts). Any other value is
   *  dropped. */
  wake?: 'now';
  /** REQUESTS-BADGE-84 rule A: the task card this message is about (a sender's `card`, or the
   *  ledger op's card id); kept only when well-formed (cardIdValue). */
  card?: string;
}

/** A sender's `supersedes` (a string or an array), bounded: up to 10 non-empty ids of at most
 *  200 characters. Anything else is dropped rather than failing the whole message. */
export function normalizeSupersedes(v: unknown): { supersedes?: string[] } {
  const list = (Array.isArray(v) ? v : typeof v === 'string' ? [v] : [])
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0 && x.length <= 200)
    .map((x) => x.trim())
    .slice(0, 10);
  return list.length ? { supersedes: list } : {};
}

/** One hive message reshaped for the voice read-layer (`hive:messages`): the
 *  operator-briefing view of an inbox/outbox message. `subject` and `body` are
 *  REDACTED main-side (see {@link redactSecrets}) before this ever leaves the
 *  main process — the renderer/voice layer never sees a raw body, and never a
 *  secret. PII-free + secret-free by construction. */
export interface VoiceMessage {
  id: string;
  conversation: string;
  from: string;
  to: string;
  act: MessageAct;
  /** REDACTED subject line. */
  subject: string;
  /** REDACTED message body. */
  body: string;
  requires_reply: boolean;
  /** Which mailbox folder this copy was read from, relative to `owner`. */
  direction: 'inbox' | 'outbox';
  /** The agent whose mailbox this copy lives in. */
  owner: string;
  /** True when read from an archived/handled subfolder (inbox/.done, outbox/.sent). */
  archived: boolean;
  created_at: string;
}

/** One question→answer exchange with the human, recorded ON the task card so
 *  the decision trail stays with the work it unblocked. */
export interface HumanQA {
  q: string;
  a?: string;
  askedAt?: string;
  answeredAt?: string;
  dismissedAt?: string;
  /** NEEDS-HUMAN-NO-ESCALATE-192: why it was dismissed (`superseded by <msg id>`). */
  dismissedReason?: string;
  /** ASKME-REVAMP (optional; a string-only entry still works): choices shown as buttons, */
  /** the index of the recommended one, whether several may be picked, and the indexes the */
  /** human picked (written with `a`, which carries the chosen labels and any note). */
  options?: Array<{ label: string; detail?: string }>;
  recommended?: number;
  multi?: boolean;
  chosen?: number[];
  /** NEEDS-HUMAN-NO-ESCALATE-192: set when the router added the entry from an agent's needs_human
   *  ask: the asker (the answer is mailed to it as well as god) and the message id. */
  from?: string;
  msgId?: string;
}

/** A card patch, or (LAG-TASKS-WRITE-SYNC-READ-108) a function of the current card computed inside the queued write. */
export type TaskPatch = Partial<Omit<HiveTask, 'id'>> | ((current: HiveTask) => Partial<Omit<HiveTask, 'id'>>);

export interface HiveTask {
  id: string;
  title: string;
  description?: string;
  assignee?: string;
  status: 'todo' | 'doing' | 'blocked' | 'done';
  dependsOn: string[];
  priority: number;
  createdAt: string;
  /** First-class human feedback: the god appends {q} when a card can only
   *  proceed with the human's input (status goes blocked); the harness UI
   *  fills in {a}. The full history stays on the card forever. */
  humanQA?: HumanQA[];
  /** Outcome summary, surfaced by the Slack done-notifier when this card reaches
   *  'done'. Optional; the notifier falls back to description/title. */
  result?: string;
  /** Set when this task originated from a Slack message — the thread the
   *  done-summary reply is posted back into. Consumed OUTBOUND only; populating
   *  it is the inbound/kanban side's job and does not affect routing. */
  slack?: { channel: string; thread_ts: string };
  /** Set when this task originated from a generic webhook POST. Stores the SHA-256
   *  of the capability token (never the raw token — that's returned to the caller
   *  once and never persisted), so a GET status lookup can match by hashing the
   *  presented token. Read-only capability: it never widens routing or exposure. */
  webhook?: { tokenHash: string };
  /** Free-text history god (and the harness's one auto-move, ZT-I3 §3.3) appends to.
   *  Typed for Jim C8; the raw patch path keeps every other untyped field. */
  notes?: string;
  /** TASKS-JSON-SPLIT: when the card last came back from tasks-archive/; it restarts the
   *  48 h keep window (taskArchive.doneTime). */
  revivedAt?: string;
}

export interface AgentMeta {
  id: string;
  name: string;
  /** Creation-only character declaration supplied by a project theme pack. */
  appearance?: { bodyId: string; colors?: { skin?: string; shirt?: string; hair?: string }; presetId?: string };
  /** Which CLI this agent runs on. Defaults to 'claude' when unset (legacy). */
  provider?: AgentProvider;
  role?: string;
  capabilities?: string[];
  cwd: string;
  isGod?: boolean;
  /** Michael's prep assistant — enriches prompts and forwards them to Michael.
   *  Send-only: excluded from broadcast fan-out so it never drains an inbox. */
  isAssistant?: boolean;
}

/** Q32: why an agent is archived (see RegistryAgent.archiveReason). */
export type ArchiveReason = 'explicit' | 'orphan' | 'pty-exit';
/** Q32: the archive reasons that keep mail flowing (delivered, surfaced on restore). */
const NON_BOUNCING_ARCHIVE_REASONS: ReadonlySet<string> = new Set<ArchiveReason>(['orphan', 'pty-exit']);
/** Q32 / §4.2: an archived agent whose mail bounces (and whose inbox the §7.1 step-2 migration
 *  sets aside): archived for an explicit reason, or with no reason (archived before 1.1.75). */
export function archivedForMail(a: { archived?: boolean; archiveReason?: string } | undefined | null): boolean {
  return a?.archived === true && !NON_BOUNCING_ARCHIVE_REASONS.has(a.archiveReason ?? '');
}

export interface RegistryAgent extends AgentMeta {
  status: 'idle' | 'working' | 'blocked' | 'gone';
  lastSeen: number;
  /** True once the agent's terminal/PTY tab is closed. The record is retained
   *  (not deleted) so its history/memory survive; only agents with a live PTY
   *  are 'active'. Broadcast fan-out + roster reads skip archived agents. */
  archived?: boolean;
  /** ZT-I1-MAIL Q32 (god 7048a1 + 0f1672): WHY the agent is archived; absent while active.
   *  'explicit' (a Human/god archive: IPC, realtime action, tab kill, voice kill) bounces mail
   *  (§4.2); 'orphan' (the boot sweep) and 'pty-exit' (the process died on its own) do NOT: the
   *  mail is delivered and surfaced when the agent is restored. Absent on an archived agent =
   *  archived before 1.1.75, counted as explicit. Cleared on restore. */
  archiveReason?: ArchiveReason;
  /** READS-ROTATE-AT-SIZE pilot (1.1.81): this agent's Claude Code auto-compact window (tokens,
   *  100k-1M) or "off"; wins over the config settings (shared/autoCompactWindow.ts). Unset = the
   *  config's window, 150k by default for every Claude agent (READS-AUTOCOMPACT-ROLLOUT). */
  autoCompactWindow?: number | 'off';
  /** The human has this agent 1:1 and Michael must leave it alone until they
   *  flip it back. Held agents stay ACTIVE and keep their terminal — this is
   *  "do not dispatch to them", not "they are gone", which is why it is its own
   *  flag rather than a reuse of `archived` or a breaker level. */
  onHold?: boolean;
  /** READS-181 B: this agent's tool-output cap (overrides the config's `toolOutputCap`; 0 = off). */
  toolOutputCap?: number;
  /** READS-MAIL-CAP (1.1.83): this agent's mail body cap (overrides the config's `godMailCapChars`
   *  for god; any agent may set one; 0 = off). */
  mailCapChars?: number;
  /** Most recent Claude Code session_id seen for this agent (Lane A #6.6a),
   *  captured from hook payloads. Doubles as the `--resume` key (idempotent
   *  resume after a crash/restart) AND the cost accounting/dedup key on every
   *  AgentUsageSample / cost-ledger row. */
  sessionId?: string;
  /** The `sessionId` before the current one (START-FIXES-163 (1)): the fallback resume
   *  key when the current one has no transcript, e.g. a phantom OTel start-up id. */
  previousSessionId?: string;
  /** SESSION-CROSSWIRE: who wrote `sessionId`. 'hook' = a hook payload from this
   *  agent's own process (authoritative); 'sample' = the OTel cost sample. Absent on
   *  keys written before 1.1.70. A sample never replaces a 'hook' key. */
  sessionSource?: 'hook' | 'sample';
  /** SESSION-CROSSWIRE: the session ids this agent's own hooks have reported (newest
   *  last, capped). The ownership record: a restart never resumes, and a sample is
   *  never charged against, a session id another agent's hooks claim. */
  hookSessionIds?: string[];
  /** SESSION-PROMPT-ROTATION: session id -> fingerprint of the system prompt the session was
   *  STARTED with (newest last, capped). An automatic resume of a session whose stamp differs
   *  from the prompt it would now get, or that has none, starts fresh (sessionRotation.ts). */
  sessionPrompts?: Record<string, string>;
  /** The PINNED model: a live in-TUI `/model` switch (Claude status line, Codex rollout
   *  turn_context, Antigravity statusline), kept so a respawn stays on it. Per agent because a
   *  CLI's global settings cannot preserve independent choices across a hive. See
   *  src/shared/modelPin.ts (MODEL-PINBACK) for when it is set, used and dropped. */
  model?: string;
  /** MODEL-PINBACK: the requested (picker) model the pin replaced; the pin applies only while
   *  the spawn still requests it. Absent = pinned while nothing was requested. */
  modelPinnedFrom?: string;
  /** MODEL-PINBACK: the renderer's `--model` at the last spawn (absent = none). */
  requestedModel?: string;
  /** MODEL-PINBACK: the `--model` the current process was launched with (absent = CLI default). */
  launchModel?: string;
  /** MODEL-PINBACK: the last live model observed from the current process. */
  liveModel?: string;
  /** MODEL-PINBACK: when the current process was launched (ms since epoch). */
  launchedAt?: number;
  /** MODEL-PINBACK: who made the pin: 'user' (human terminal input preceded it, kept on
   *  respawn) or 'auto' (none did: shown and logged, not kept). Absent = a pre-rule pin. */
  modelPinSource?: 'user' | 'auto';
  /** AGENT-MODEL-NOT-KEPT M2: the reasoning effort that goes with the model (Codex), as the
   *  pin, the picker's request, this process's launch, the last live observation, and the
   *  no-switch default. See src/shared/modelPin.ts (EFFORT). */
  modelEffort?: string;
  modelPinnedFromEffort?: string;
  requestedEffort?: string;
  launchEffort?: string;
  liveEffort?: string;
  defaultEffort?: string;
  /** Whether `cwd` is actually usable for a (re)spawn — i.e. an ABSOLUTE path
   *  that exists as a directory. Computed + persisted at spawn so the roster
   *  reliably exposes each worker's environment validity. A non-absolute fragment
   *  (e.g. "ClaudeTerminalHarness") spawns into a nonexistent dir and fails; this
   *  flag makes that visible instead of letting it slip through silently. */
  cwdValid?: boolean;
  /** Optional operator-set per-agent Codex compaction threshold. Unset keeps the fleet default;
   * applied into the agent's generated config.toml on its next spawn. */
  codexAutoCompactTokenLimit?: number;
}

export interface Registry {
  godId: string | null;
  agents: Record<string, RegistryAgent>;
}

/** A read-only warning for a damaged source of truth.  Writes which would use
 * this source remain refused; the UI can still show the rest of the floor. */
export interface HiveIntegrityIssue {
  file: string;
  quarantine: string | null;
  error: string;
  /** ZT-I1-MAIL: the source was already rebuilt (a mail ledger); nothing is paused. */
  repaired?: boolean;
  /** ZT-I1-MAIL N1: a notice that is not a damaged file (mail-evidence-missing); nothing is paused. */
  notice?: string;
}

/** ZT-I3: an API write refused because it would INTRODUCE a ledger error (a new duplicate id,
 *  an unknown status). Errors already in the file never refuse a write (Jim C1). */
export class TaskLedgerInvalidError extends Error {
  constructor(readonly issues: LedgerIssue[]) {
    super(`Task ledger write refused: ${issues.map((i) => i.message).join('; ')}`);
  }
}

/** LAG-TASKS-WRITE-SYNC-READ-108: an outside writer changed tasks.json during every one of a card
 *  write's attempts (TASK_WRITE_REMERGES re-merges). The write is refused; the outside edit stays. */
export class TaskLedgerBusyError extends Error {
  readonly code = 'ETASKSBUSY';
  constructor(readonly attempts: number) {
    super(`Task ledger write refused: an outside writer changed tasks.json during each of ${attempts} attempts; the outside edit is kept`);
    this.name = 'TaskLedgerBusyError';
  }
}

class HiveAuthorityCorruptError extends Error {
  constructor(readonly issue: HiveIntegrityIssue) {
    super(`Hive authority ${issue.file} is invalid JSON; refusing to overwrite it.`);
    this.name = 'HiveAuthorityCorruptError';
  }
}

/** How many hook-reported session ids an agent keeps as its ownership record. */
export const HOOK_SESSION_IDS_CAP = 20;

/** SESSION-CROSSWIRE: does an agent other than `agentId` claim `sessionId`?
 *  - This agent's own hooks reported it → never foreign.
 *  - Another agent's hooks reported it → foreign.
 *  - Another agent holds it as its current or previous key → foreign too. That also
 *    covers keys written before 1.1.70, which carry no hook record: an id two agents
 *    both hold is contested and resumes for neither, rather than for the wrong one. */
export function sessionClaimedByOther(reg: Registry, agentId: string, sessionId: string): boolean {
  if (!sessionId) return false;
  if (reg.agents[agentId]?.hookSessionIds?.includes(sessionId)) return false;
  for (const [id, a] of Object.entries(reg.agents)) {
    if (id === agentId) continue;
    if (a.hookSessionIds?.includes(sessionId) || a.sessionId === sessionId || a.previousSessionId === sessionId) return true;
  }
  return false;
}

/** Build env + extra spawn args that make an agent process hive-aware. */
export interface SpawnInjection {
  args: string[];
  env: Record<string, string>;
  /** The hive-protocol seed to TYPE into the TUI after boot rather than pass on
   *  argv — set only for `seedDelivery:'type-into-tui'` providers (Crush), whose
   *  bare TUI rejects a positional seed. The renderer types it through the same
   *  per-pty write-chain as the inbox-wake nudge. (ondev-b) */
  seedPrompt?: string;
  /** NEWFLOOR-STARTUP-MAIL-109: set when the CLI starts with NO user turn and no prompt on argv
   *  (Codex with its protocol in developer_instructions), so main may add the worker start-up
   *  prompt as the initial prompt. */
  startsIdle?: true;
  /** F1 — set when provisioning REFUSED to make this agent safe to start, and the
   *  spawn must be BLOCKED rather than downgraded. Today the only source is the
   *  Dev Codex credential migration: if an external credential link cannot be
   *  classified or removed, starting Codex anyway would leave that live link in
   *  place, which is exactly the state F1 exists to prevent. The caller must check
   *  this BEFORE merging `args`/`env` and before reaching `ptyManager.spawn` — an
   *  empty injection would silently downgrade the spawn instead of refusing it. */
  refusal?: string;
  /** CODEX-TRUST-LAYER: with a refusal for an unreviewed codex project layer, the folder key
   *  the one-click opt-in records (HarnessConfig.codexLayerOptIns). */
  codexLayerOptIn?: string;
}

const HOP_CAP = 12;
/**
 * Agents normally write mail atomically, but the protocol also permits ordinary
 * file writers. A poll can see one of those files between its create and close;
 * give it a few later polls to become valid JSON before declaring it rejected.
 */
const OUTBOX_PARSE_RETRY_LIMIT = 3;
const OUTBOX_PARSE_RETRY_DEBOUNCE_MS = 250;
const OUTBOX_FRESH_WRITE_GRACE_MS = 1_000;

/**
 * HIVE-DUP-DONE-MAIL: an exact repeat of a message the same sender had delivered within this window
 * is archived (outbox/.sent/<file>.duplicate-<ms>, kept, not listed as sent) and NOT delivered. An
 * agent that checks "is my file still in outbox/?" sees it gone (it was delivered and moved) and
 * writes it again; one sender did so 22 times in a month. The window survives a router restart:
 * recent keys are kept in <root>/OUTBOX_DEDUP_FILE.
 * ROUTER-ASYNC-DELIVER-107: that file is an append-only log, one JSON line per delivery. The old
 * file was the whole window rewritten on every delivery (at 60 mails a minute, 600 entries and
 * 80 KB per write: the cost grew with the square of the mail rate). A line is appended (awaited
 * before the .sent rename); expired lines are dropped when it is loaded, and it is compacted to the
 * live window only when its dead lines outnumber the live ones.
 */
export const OUTBOX_DEDUP_WINDOW_MS = 10 * 60_000;
export const OUTBOX_DEDUP_FILE = 'outbox-dedup.jsonl';
/** The pre-1.1.107 whole-window file: read once into the log, then removed by the first compaction. */
export const OUTBOX_DEDUP_LEGACY_FILE = 'outbox-dedup.json';
/** The log is compacted once it holds at least this many lines and more dead lines than live ones. */
export const OUTBOX_DEDUP_COMPACT_MIN_LINES = 64;
/** A recorded delivery further than this in the future means the clock went back: it is dropped. */
export const OUTBOX_DEDUP_CLOCK_SLACK_MS = 60_000;
/** The notices a stopped pass still owes, one record per file, in `<hive root>/outbox-owed/<agent id>/`:
 *  the router's own state beside outbox-dedup.jsonl, not in a folder an agent writes to. */
export const OUTBOX_OWED_DIR = 'outbox-owed';
/** What a record holds: the router's own fields. The notice is built from them again; no notice text is stored. */
type OutboxOwedFields =
  | { kind: 'rejected'; id: string; detail: string }
  | { kind: 'duplicate'; id: string; kept: string; priorId: string; firstAt: string };
/** Tests only: the router's clock for the duplicate window. */
export const outboxDedupClock = { now: (): number => Date.now() };
/** Same sender, to, act, in_reply_to, subject, body, requires_reply and needs_human: an exact repeat
 *  (an escalated resend, needs_human now true, is a new message: Jim S2). */
export function outboxDedupKey(from: string, msg: Pick<HiveMessage, 'to' | 'act' | 'in_reply_to' | 'subject' | 'body' | 'requires_reply' | 'needs_human'>): string {
  return createHash('sha256').update(JSON.stringify([from, msg.to, msg.act, msg.in_reply_to ?? null, msg.subject, msg.body, !!msg.requires_reply, !!msg.needs_human])).digest('hex');
}

/** First window logTail() reads off the end of log.jsonl. Sized so the default 200 rows
 *  (~170 B each on this floor) land in one read with room to spare; it quadruples from
 *  here if a caller asks for more than fits, so a large `n` still works, just not for free. */
const LOG_TAIL_WINDOW_BYTES = 256 * 1024;

/** One window of a bounded tail read (the last `want` bytes of a `size`-byte log, as `text`):
 *  the last `n` rows when the window holds them, or null when it must grow. Shared by the
 *  synchronous tail and the async one, so the two cannot answer differently. */
function tailWindowRows(text: string, want: number, size: number, n: number, parse: (l: string) => unknown): unknown[] | null {
  // A window that starts mid-file almost certainly starts mid-LINE. Drop that
  // fragment: keeping it would hand back a corrupt row, and JSON.parse failing on
  // it would surface as a bogus {raw} event rather than an error anyone notices.
  if (size - want > 0) {
    const nl = text.indexOf('\n');
    if (nl === -1) return want >= size ? [] : null;
    text = text.slice(nl + 1);
  }
  const lines = text.split('\n').filter(Boolean);
  return lines.length >= n || want >= size ? lines.slice(-n).map(parse) : null;
}

function sleepSync(ms: number): void {
  const sab = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(sab), 0, 0, ms);
}

/** Filesystem- and sort-safe timestamp, e.g. 2026-05-30T14-03-11-123Z. */
function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** MAIN-SYNC-LOG-LEDGER: the stat of a cached authority file (null when it cannot be stat'ed). */
function authorityStat(p: string): Stats | null {
  try { return statSync(p); } catch { return null; }
}
function authorityDeepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) authorityDeepFreeze(v);
  }
  return value;
}

function shortRand(): string {
  return randomBytes(3).toString('hex');
}

/**
 * HOOK-BROKER P4 (AGY): `<hive>/bin/agy-oneway.cmd`, the cheap one-way delivery for AGY's
 * observational hooks and its statusline. AGY 1.2.11 can only run commands (no http or MCP hook,
 * no socket statusline), so every event is a process: this makes it cmd built-ins + findstr.exe
 * (~34 ms, two small signed OS binaries) instead of cmd + the Electron shim (~450 ms).
 *   - A .cmd, because AGY already runs our .cmd hooks, whatever way it launches commands, and
 *     because AGY passes quote characters literally (so no quotes appear anywhere).
 *   - AGENT_ID is read from the environment inside the batch (empty for a user's own session).
 *   - One-way: nothing is printed (AGY fail-closes on stdout JSON) and no reply is read, so only
 *     events that never need a directive come this way. The OUTER `2>nul` also swallows cmd's
 *     own "cannot find the file" when the pipe is gone (measured: an inner one does not), and
 *     `exit /b 0`: a closed app fails fast and silently.
 *   - BARE-SPAWN-CWD-HIJACK-108: the batch runs in the AGY agent's workspace, and cmd looks for a
 *     bare `findstr` in its current directory before PATH, so a findstr.bat there would run.
 *     NoDefaultCurrentDirectoryInExePath=1, set before the lookup, makes cmd skip that directory.
 */
export function agyOnewayCmd(pipe: string): string {
  return ['@echo off', `set NoDefaultCurrentDirectoryInExePath=1& ((echo %1 %2 %HIVE_HOOK_TOKEN% %AGENT_ID%& findstr /v /c:@@m@@) > ${pipe}) 2>nul`, 'exit /b 0', ''].join('\r\n');
}

/** HOOK-BROKER: what the hive asks the in-process hook endpoint for at spawn. */
export interface HookBroker {
  /** A Claude agent's HTTP hook URL (fresh token), or null: command hooks. */
  urlFor(agentId: string): string | null;
  /** P3: a Codex agent's MCP endpoint + the token its mcp_tool hooks carry, or null. */
  mcpFor?(agentId: string): { url: string; token: string } | null;
  /** Current spawn's capability for command/pipe hooks; does not mint a new one. */
  tokenFor?(agentId: string): string | null;
  revoke(agentId: string): void;
}

/** HOOK-BROKER: how long Claude waits for an HTTP hook (seconds). A hung app never holds an
 *  agent longer than this, and a failed HTTP hook is non-blocking in Claude. */
export const HOOK_HTTP_TIMEOUT_S = 30;

/** The exact `.gitignore` older builds wrote into each agent dir for a retired indexer (see
 *  pruneRetiredHiveFiles). Line endings normalised to \n before comparing. */
export const RETIRED_AGENT_GITIGNORE = 'settings.json\ncursor.json\ninbox/\noutbox/\n.codex/\n';

/** NO_PROXY with loopback added (merged with any existing value, no duplicates). */
export function mergeNoProxy(existing: string | undefined): string {
  const parts = (existing ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  for (const host of ['127.0.0.1', 'localhost']) if (!parts.includes(host)) parts.push(host);
  return parts.join(',');
}

/**
 * Strip secret-shaped substrings out of free text before it leaves the main
 * process toward the voice / renderer layer. This is the MAIN-SIDE privacy gate
 * for the voice read-layer's message-content path (`hive:messages`): a message
 * body can quote a key, paste a token, or echo a credential, so every body and
 * subject is run through this before it crosses IPC. The renderer holds ZERO
 * redaction policy — it only ever receives the already-cleaned string.
 *
 * Deliberately CONSERVATIVE: it matches known credential SHAPES (provider key
 * prefixes, JWTs, PEM private keys, bearer tokens) and sensitive key=value /
 * key: value assignments, then replaces the secret with `[redacted]`. It does
 * NOT blanket-redact on entropy, so operator-meaningful content the briefing
 * needs — git SHAs, agent ids, file paths, ordinary prose — survives intact.
 * Over-redaction (e.g. a non-secret `apikey:openai` ref) is acceptable; leaking
 * a real secret is not.
 *
 * LOCKSTEP: the regex battery below is mirrored character-identically in
 * test/voice-messages.test.cjs (a .cjs test cannot import this TS module). If
 * you change a pattern here, mirror it there — the test is what PROVES a
 * secret-shaped value is stripped.
 */
export function redactSecrets(text: unknown): string {
  if (typeof text !== 'string' || !text) return typeof text === 'string' ? text : '';
  let s = text;
  // 1. PEM private-key blocks (RSA/EC/OPENSSH/PGP — header through footer).
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted]');
  // 2. JSON Web Tokens — three base64url segments separated by dots.
  s = s.replace(/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}/g, '[redacted]');
  // 3. Known credential prefixes: OpenAI/Anthropic (sk-, sk-ant-), Slack
  //    (xoxb/xoxp/xoxa/xoxr/xoxs-, xapp-), GitHub (ghp_/gho_/ghu_/ghs_/ghr_,
  //    github_pat_), AWS access-key ids (AKIA…), Google API keys (AIza…).
  s = s.replace(
    /(?:sk-(?:ant-)?[A-Za-z0-9_-]{16,}|xox[bpaors]-[A-Za-z0-9-]{10,}|xapp-[A-Za-z0-9-]{10,}|gh[posru]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_-]{20,})/g,
    '[redacted]'
  );
  // 4. Bearer tokens — keep the label, drop the credential.
  s = s.replace(/\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]');
  // 5. Sensitive key = value / key: value — keep the key name, drop the value.
  //    An optional namespace prefix (aws_, gcp_, …) is folded into the captured
  //    key so a LABELED secret survives the \b boundary: `aws_secret_access_key`
  //    is all word chars, so a bare `\b(secret)\b` never sees it. Listing
  //    secret_access_key / private_key alone is not enough — the prefix run is
  //    what lets `aws_secret_access_key=…` (no AKIA shape on the value) redact.
  s = s.replace(
    /\b((?:[a-z0-9]+[_-])*(?:api[_-]?key|secret[_-]?access[_-]?key|secret|token|password|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|signing[_-]?secret|webhook[_-]?secret|auth[_-]?token|bot[_-]?token|private[_-]?key))(\s*[:=]\s*)(["']?)[^\s"',}]{6,}\3/gi,
    (_m, k) => `${k}=[redacted]`
  );
  return s;
}

// ─── HiveManager ────────────────────────────────────────────────────────────

/** Pre-M1 event-wake bridge: one successful, durable inbox write (see `deliver()`). */
export interface InboxDelivery {
  agentId: string;
  messageId: string;
}

/**
 * The router's effects, injectable so a test can drive the event path with no timer at
 * all. `watch` is only a LATENCY HINT: its callback never carries meaning (no filename,
 * no count), it only asks for one authoritative whole-tree scan.
 */
/** ROUTER-ASYNC-DELIVER-107: one inbox write the routing steps ask for. The steps never write
 *  themselves: a runner does, sync (send()) or awaited (routeOnce), then resumes them, so nothing
 *  after the write (the ledger entry, the wake, the .sent rename) runs before the file is on disk. */
interface InboxWrite { file: string; msg: HiveMessage }
/** LAG-SYNC-FS-LOG-108: "does this folder exist?", asked of the runner for the same reason: on
 *  routeOnce the answer comes from off the main thread (existsSync stalled it for 253 ms on a slow
 *  disk); send() answers on its own thread. The steps resume with the answer. */
interface InboxProbe { exists: string }
type RouteSteps<T> = Generator<InboxWrite | InboxProbe, T, boolean | void>;

export interface RouterRuntime {
  watch: (dir: string, onHint: () => void) => Pick<FSWatcher, 'close' | 'on'>;
  setImmediate: (fn: () => void) => void;
  /** The node implementation unrefs this: a parse retry never keeps Guppy alive. */
  setTimeout: (fn: () => void, ms: number) => unknown;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

/** ROUTER-ASYNC-DELIVER-107: a watch hint names the entry that changed. Only a *.json file can be
 *  mail, so a hint for anything else (a writer's temp file, the .sent/ directory) schedules no scan.
 *  A hint with no name is kept: the platform could not say what changed. The 10 s reconcile stays
 *  the backstop for a hint that was dropped. */
export function outboxHintMatters(filename: string | Buffer | null | undefined): boolean {
  if (filename === null || filename === undefined) return true;
  const name = String(filename);
  return name === '' || name.endsWith('.json');
}

const NODE_ROUTER_RUNTIME: RouterRuntime = {
  watch: (dir, onHint) => watchDirectorySafely(dir, (_event, name) => { if (outboxHintMatters(name)) onHint(); }),
  setImmediate: (fn) => { setImmediate(fn); },
  setTimeout: (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref(); return timer; },
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as NodeJS.Timeout)
};

/** REQUESTS-TAB-STALE: when a done card became done (ms), or null (no proof). First the
 *  harness's own record (state/task-meta.json): the newest `to:'done'` transition, or the card's
 *  `statusSince` when it was created done; a time the guard only BOUNDED (found at start, not
 *  exact) is late by an unknown amount, so it does not count. Then the card's `doneAt`, then the
 *  earliest stamp in its result (appendResult writes `[<ISO>] …`). A card not done now never
 *  counts. Every fallback must be a LOWER bound: a late time closes asks that came after the done. */
export function cardDoneAt(card: unknown, meta?: CardMeta | null): number | null {
  const c = card as { status?: unknown; doneAt?: unknown; result?: unknown } | null;
  if (!c || c.status !== 'done') return null;
  if (meta && meta.status === 'done') {
    const last = [...(meta.history ?? [])].reverse().find((h) => h && h.to === 'done' && Number.isFinite(h.at));
    const bounded = (at: number): boolean => at === meta.statusSince && !meta.statusSinceExact;
    if (last && !bounded(last.at)) return last.at;
    if (!last && meta.statusSinceExact && Number.isFinite(meta.statusSince)) return meta.statusSince;
  }
  if (typeof c.doneAt === 'string' && Number.isFinite(Date.parse(c.doneAt))) return Date.parse(c.doneAt);
  if (typeof c.doneAt === 'number' && Number.isFinite(c.doneAt)) return c.doneAt;
  // The EARLIEST stamp: notes appended after the done (a later "shipped") would move a newest
  // stamp past asks that came after the real done (Creed). Earliest can only close fewer.
  const stamps = typeof c.result === 'string' ? c.result.match(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g) ?? [] : [];
  const times = stamps.map((s) => Date.parse(s)).filter(Number.isFinite);
  return times.length ? Math.min(...times) : null;
}

/** REQUESTS-TAB-STALE one-time cleanup (god, 2026-10-03): the stale asks the strict rules cannot
 *  prove finished, each verified by god, closed once at the first 1.1.83 start. Mail ids only
 *  (unique across the hive); an id already closed or absent is skipped. */
export const CLEANUP_183_IDS: readonly string[] = [
  '2026-10-01T19-28-20-526Z-7841c0', '2026-10-01T19-46-49-472Z-cd74b1', '2026-10-01T19-48-30-408Z-815910', // DISK-USAGE x3
  '2026-10-03T09-23-39-167Z-5ece4b', '2026-10-03T09-29-31-135Z-b56655', // claude-init-kill AUDIT + DELTA
  '2026-10-03T08-57-53-890Z-6ccb84', // rebrand/a DELTA
  '2026-10-02T17-37-48-985Z-205dd1', // GUPPYOS identity-scrub
  '2026-10-02T18-19-18-439Z-c2efc8', // CODEX-MODEL-NOT-KEPT-179 (the card tracks the work)
  '2026-09-30T17-36-43-459Z-7e384a', // WAKE-SCREEN-GUARD round 3
  '2026-10-01T14-10-37-572Z-b97a1b', // "END your turn"
  '2026-10-03T10-05-00-025Z-andy-pub182-jim' // PUBLISHED v1.1.82 verify ask
];
export const CLEANUP_183_REASON = 'cleanup-183:god-verified';
const CLEANUP_183_FILE = 'cleanup-183.json';
/** REQUESTS-BADGE-84: marks the one-time replay of rules B and C over the sent mail as done. */
const REPLAY_84_FILE = 'replay-84.json';
/** The largest sent file the replay reads (a message body is at most 64 KB). */
const REPLAY_84_MAX_BYTES = 1_000_000;

/** READS-PROMPT-TRIM: the names of the skills Claude Code synced from the user's claude.ai account
 *  (~/.claude/skills/synced/<org_user>/manifest.json, Claude Code 2.1.288). Best-effort: none on
 *  any error, which only leaves those skills listed in full. */
export function syncedClaudeSkillNames(home: string = homedir()): string[] {
  const names = new Set<string>();
  try {
    const root = join(home, '.claude', 'skills', 'synced');
    for (const d of readdirSync(root)) {
      try {
        const m = JSON.parse(readFileSync(join(root, d, 'manifest.json'), 'utf8')) as { skills?: Array<{ name?: unknown }> };
        for (const s of m.skills ?? []) if (typeof s?.name === 'string' && /^[\w.:-]{1,80}$/.test(s.name)) names.add(s.name);
      } catch { /* not a synced folder */ }
    }
  } catch { /* no synced skills */ }
  return [...names].sort();
}

/** One mail file as last statted, with its parsed {id, created_at} once read (null = not a message). */
type MailFileEntry = { mtimeMs: number; size: number; meta?: { id: unknown; created_at: unknown } | null };
/**
 * The racy-mtime rule (as git uses for its index): a directory or file mtime is not unique per change
 * (NTFS often gives two moves in one clock tick the SAME folder mtime), so anything cached against an
 * mtime is trusted only if it was taken at least RACY_MS after that mtime: any later change then has
 * to carry a newer mtime. 2 s also covers FAT/SMB's 2 s timestamp granularity.
 */
const RACY_MS = 2000;
/** Newest file first; equal mtimes by name, so an order merged from an older listing is the same as
 *  a fresh sort (a total order: no tie is left to the readdir order). */
const byMtimeDescName = (a: [string, MailFileEntry], b: [string, MailFileEntry]): number => b[1].mtimeMs - a[1].mtimeMs || byCodeUnit(a[0], b[0]);
/** SCALE-DONE-STAT: a handled-mail folder's listing as of the folder mtime `mtimeMs`, taken at
 *  wall-clock `listedAt` (read before the folder was statted). Its two orders (by name for
 *  hive:messages, newest first for hive:inbox) are built on first use, and a listing that follows an
 *  earlier one derives them from that one's orders: keep the surviving entries, sort only the new
 *  ones, merge. So a folder that gains a file costs O(n) sliced steps, never a full re-sort. */
class ArchivedMailDir {
  private names: string[] | undefined;
  private byMtime: Array<[string, MailFileEntry]> | undefined;
  constructor(readonly mtimeMs: number, readonly files: Map<string, MailFileEntry>, readonly listedAt = Number.NaN, private base?: ArchivedMailDir) {
    if (base) base.base = undefined; // one level only: the chain never grows
  }
  /** Whether this listing can stand for the folder while its mtime stays `mtimeMs` (racy-mtime rule). */
  trusted(): boolean { return this.listedAt - this.mtimeMs >= RACY_MS; }
  /** File names in code-unit order (the order Array#sort() gives). */
  *namesSteps(): MailSteps<string[]> {
    if (this.names) return this.names;
    const keys = [...this.files.keys()];
    const prev = this.base?.names;
    let out: string[];
    if (prev) {
      const was = this.base!.files;
      const kept = yield* filterSteps(prev, (n) => this.files.has(n));
      const fresh = yield* sortSteps(yield* filterSteps(keys, (n) => !was.has(n)), byCodeUnit);
      out = yield* mergeSteps(kept, fresh, byCodeUnit);
    } else out = yield* sortSteps(keys, byCodeUnit);
    return (this.names = out);
  }
  /** Newest file first (byMtimeDescName). */
  *byMtimeSteps(): MailSteps<Array<[string, MailFileEntry]>> {
    if (this.byMtime) return this.byMtime;
    const entries = [...this.files];
    const prev = this.base?.byMtime;
    let out: Array<[string, MailFileEntry]>;
    if (prev) {
      const was = this.base!.files;
      const kept = yield* filterSteps(prev, ([n, f]) => this.files.get(n) === f);
      const fresh = yield* sortSteps(yield* filterSteps(entries, ([n, f]) => was.get(n) !== f), byMtimeDescName);
      out = yield* mergeSteps(kept, fresh, byMtimeDescName);
    } else out = yield* sortSteps(entries, byMtimeDescName);
    return (this.byMtime = out);
  }
}
const EMPTY_MAIL_DIR = new ArchivedMailDir(Number.NaN, new Map());

/**
 * MAIL-EPOCHS-TEARDOWN-RACE-108: an async read asked of a manager after dispose(). The folder is
 * about to be deleted or copied, so the read is not started. Never swallowed as "missing" or
 * "unreadable" by the readers below: a pass that gets it stops.
 */
export class HiveDisposedError extends Error {
  readonly code = 'EHIVEDISPOSED';
  constructor(p: string) { super(`hive disposed: ${basename(p)} not read`); this.name = 'HiveDisposedError'; }
}

export class HiveManager {
  /**
   * @param getHome  Lazily resolve harnessHome so the hive follows config changes.
   * @param emit     Optional sink for renderer-facing events (set by the main
   *                 process to `webContents.send`). Used to animate routed
   *                 messages on the office floor; a no-op in tests/headless.
   */
  constructor(
    private getHome: () => string | null,
    private emit?: (channel: string, payload: unknown) => boolean | void,
    routerRuntime: Partial<RouterRuntime> = {},
    /**
     * May THIS hive write the user's GLOBAL provider config? See `mayWriteGlobalConfig`.
     *
     * DEFAULT-CLOSED, AND THAT IS THE POINT. A HiveManager built anywhere other than the
     * app's one live instance - a probe, a test, a script - refuses every global write
     * without having to know it should. Only `index.ts` supplies the real predicate.
     */
    private isLiveHarnessHome: (home: string) => boolean = () => false
  ) {
    this.routerRuntime = { ...NODE_ROUTER_RUNTIME, ...routerRuntime };
  }

  /**
   * The one gate in front of every write to the USER'S GLOBAL provider config:
   * `~/.gemini/config/hooks.json` and `~/.gemini/antigravity-cli/hooks.json`
   * (`installAgyHooks`), `~/.grok/hooks/munder-hive.json` (`installGrokHooks`), and the
   * Antigravity `statusLine` lease (`startAgyStatusline`). Everything else this class
   * writes lives under the hive root or an agent directory and is not affected.
   *
   * WHY IT EXISTS. These files are global and single-valued: whoever writes them last
   * owns the user's Antigravity and Grok integrations. On 2026-09-23 a scratch probe
   * built a HiveManager on a temp hive without redirecting HOME, and `installAgyHooks`
   * pointed the human's real `~/.gemini` hooks at a directory that was then deleted -
   * breaking hook delivery for the live floor AND for the user's own `agy` sessions.
   * Nothing was malicious and nothing was wrong with the probe's intent: the writer was
   * simply reachable from any HiveManager at all.
   *
   * So a global write now needs BOTH: this hive's home is the one the app is configured
   * to run (not a temp dir, not a second hive), and we are not the dev build (which has
   * its own pipe and would silently re-point Stable's agents at it). A refusal is named
   * and logged, never silent - the same shape as the existing dev-isolation skip.
   */
  private mayWriteGlobalConfig(what: string): boolean {
    if (DEV_ISOLATION) {
      console.warn(`[dev-isolation] skipping global ${what} install (would re-point Stable agents)`);
      return false;
    }
    const home = this.getHome();
    if (!home || !this.isLiveHarnessHome(home)) {
      console.warn(`[hive] refusing to write global ${what} config: ${home ? 'not the live harness home' : 'no home'}`);
      try { this.appendLog({ kind: 'global-config-skipped', what, reason: home ? 'not-live-home' : 'no-home' }); }
      catch { /* a hive we may not write to may have nowhere to log either */ }
      return false;
    }
    return true;
  }

  private readonly routerRuntime: RouterRuntime;
  private claimLedgerLevel?: (agentId: string) => 'off' | 'shadow' | 'reader' | 'writer';
  setClaimLedgerLevelProvider(fn: ((agentId: string) => 'off' | 'shadow' | 'reader' | 'writer') | undefined): void { this.claimLedgerLevel = fn; }
  /** CLAIMS-DEFAULT C2: run once when ensureHive creates a hive (no registry.json yet); main seeds memory-sources.json. */
  private newHiveSeed?: (root: string) => void;
  setNewHiveSeed(fn: ((root: string) => void) | undefined): void { this.newHiveSeed = fn; }
  /** CLAIM-LEDGER G4.5 (god's M-4 ruling): the claims working set (and W5's reconcile text) a Codex
   *  agent gets in its instruction file, written once per spawn, so it is session-stable. */
  private codexClaimContext?: (agentId: string) => Promise<string | null>;
  setCodexClaimContextProvider(fn: ((agentId: string) => Promise<string | null>) | undefined): void { this.codexClaimContext = fn; }
  /** G4.5: a Codex agent's developer_instructions: the protocol, then the claims view (the same
   *  bytes `memory wake-up` appends at the same state). Never part of the prompt fingerprint. */
  static codexDeveloperInstructions(prompt: string, claimContext: string | null): string {
    return claimContext ? `${prompt}\n\n${claimContext}` : prompt;
  }
  /** HOOK-BROKER: the in-process HTTP hook endpoint (HookServer), injected by main. Null in
   *  tests and until wired; every spawn then writes command hooks exactly as before. */
  private hookBroker: HookBroker | null = null;
  /** CODEX-TRUST-LAYER: where a refused or warned Codex spawn is shown (index.ts pushes it to
   *  the window). Null in tests and before the app wires it; the log row is written anyway. */
  codexLayerSink: ((notice: CodexLayerNotice) => void) | null = null;
  /** LOG-STALL-AV: the kept-open, rotated append files, per hive root (see appendLog.ts). */
  private readonly appendFiles = new Map<string, AppendFile>();
  private keepAppendOpen = true;
  private appendFileFor(path: string, keep: number): AppendFile {
    let f = this.appendFiles.get(path);
    if (!f) { f = new AppendFile(path, { keep, keepOpen: this.keepAppendOpen }); this.appendFiles.set(path, f); }
    return f;
  }
  /** The log and ledger descriptors stay open by default (no antivirus rescan per row). Off
   *  opens and closes per row (the old cost); kept for a caller that measures that path. */
  keepAppendFilesOpen(on: boolean): void {
    if (on === this.keepAppendOpen) return;
    this.closeAppendFiles();
    this.keepAppendOpen = on;
  }
  /** Close the kept-open log and ledger descriptors. Rows are already on disk; the next row
   *  reopens. */
  closeAppendFiles(): void {
    for (const f of this.appendFiles.values()) f.close();
    this.appendFiles.clear();
  }
  /**
   * Release what this manager holds open in the hive folder (Jim, LOG-STALL-AUDIT-153 B1/B3):
   * the log and ledger descriptors. Call it BEFORE deleting or copying the folder (reset,
   * change home) and at quit: Windows cannot remove a directory while a file in it is open,
   * and a copy must see the rows. Safe to call more than once; a later row simply reopens.
   */
  dispose(): void {
    // MAIL-EPOCHS-TEARDOWN-RACE-108: no new async read from here on; drainReads() waits for the open ones.
    this.readsRefused = true;
    // HIVE-DISPOSE-INFLIGHT-REARM: the router's timer and outbox watchers go with the rest, so a
    // caller that forgets stopRouter() leaves no watcher in the folder and starts no new pass.
    this.stopRouter();
    // ZT-I1-MAIL: the coalesced ledger writes land before the log closes (quit, home change).
    try { this.mail.dispose(); } catch (e) { try { this.appendLog({ kind: 'mail-ledger-write-failed', error: String(e) }); } catch { /* noop */ } }
    // LAG-SYNC-WRITES-107: mail-card rows still queued for a write-behind append land now.
    try { flushAppendsSync(); } catch (e) { try { this.appendLog({ kind: 'mail-card-error', op: 'flush', error: String(e) }); } catch { /* noop */ } }
    this.closeAppendFiles();
    this.closeAuthorityWatchers();
  }
  /**
   * MAIL-EPOCHS-TEARDOWN-RACE-108: this manager's own async file reads. Node's async readFile holds
   * the file open across several turns, and under Electron 45 a recursive delete of the folder
   * fails with ENOTEMPTY while one is open (plain Node deletes it). dispose() is synchronous and
   * cannot wait for them, so it refuses new ones and the caller that goes on to DELETE or COPY the
   * folder awaits drainReads() in between. reopen() is for a caller that keeps the manager after
   * all (a home change whose copy failed).
   */
  private asyncReads = 0;
  private readsRefused = false;
  private readDrained: Array<() => void> = [];
  private readTextAsync(p: string): Promise<string> {
    return this.countedRead(p, () => fsPromises.readFile(p, 'utf8'));
  }
  /** Runs one async read of p as this manager's own: refused after dispose(), waited for by drainReads().
   * An admitted child belongs to a pass that started before dispose(), so it keeps that pass's
   * admission while still contributing its own open I/O to the drain. */
  private async countedRead<T>(p: string, read: () => Promise<T>, admitted = false): Promise<T> {
    if (this.readsRefused && !admitted) throw new HiveDisposedError(p);
    this.asyncReads++;
    try { return await read(); } finally {
      if (--this.asyncReads === 0) for (const done of this.readDrained.splice(0)) done();
    }
  }
  /**
   * LAG-NAMED-STALLS-RESIDUAL-108: for each agent asked, the newest mtime (ms) of its own
   * coordination files: outbox, outbox/.sent and memory.md; 0 when it has none. The breaker beat
   * awaits this instead of three statSync calls per agent on the main thread. The inbox and
   * inbox/.done are deliberately not here: they are the sender's and the harness's doing.
   * After dispose() nothing is read (countedRead refuses) and every agent is 0.
   *
   * The wait is bounded: a stat still open after `waitMs` (a stalled drive, a scanner) counts as 0
   * for this call, so the beat goes on. The open stat is kept and reused, never asked twice, and
   * one `coordination-stat-stuck` row is logged per stuck spell.
   */
  private coordinationStats = new Map<string, Promise<number>>();
  private coordinationStuck = false;
  async coordinationFileTimes(agentIds: string[], waitMs = 10_000): Promise<Map<string, number>> {
    const root = this.root();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), waitMs); });
    const stuck: string[] = [];
    const mtime = async (p: string): Promise<number> => {
      if (!root) return 0;
      let open = this.coordinationStats.get(p);
      if (!open) {
        const stat: Promise<number> = this.countedRead(p, () => fsPromises.stat(p)).then((s) => s.mtimeMs, () => 0);
        open = stat;
        this.coordinationStats.set(p, stat);
        void stat.then(() => { if (this.coordinationStats.get(p) === stat) this.coordinationStats.delete(p); });
      }
      const at = await Promise.race([open, late]);
      if (at === null) { stuck.push(p); return 0; }
      return at;
    };
    const rows = await Promise.all(agentIds.map(async (id): Promise<[string, number]> => {
      const dir = join(root ?? '', 'agents', id);
      return [id, Math.max(0, ...await Promise.all([mtime(join(dir, 'outbox')), mtime(join(dir, 'outbox', '.sent')), mtime(join(dir, 'memory.md'))]))];
    }));
    clearTimeout(timer);
    if (stuck.length && !this.coordinationStuck && root && !this.readsRefused) {
      this.appendLog({ kind: 'coordination-stat-stuck', paths: stuck.length, first: stuck[0].slice(root.length + 1).split(win32.sep).join('/'), waitMs });
    }
    this.coordinationStuck = stuck.length > 0;
    return new Map(rows);
  }
  /** Resolves once none of this manager's async reads is open. Call after dispose(), before the delete. */
  drainReads(): Promise<void> {
    const reads: Promise<void> = this.asyncReads === 0 ? Promise.resolve() : new Promise((done) => { this.readDrained.push(done); });
    // HIVE-DISPOSE-INFLIGHT-REARM: a route pass in flight at dispose() runs on between its reads
    // (directory listings, a delivery it had already read), so the delete waits for it too.
    return reads.then(() => this.routerIdle()).then(() => (this.asyncReads === 0 ? undefined : this.drainReads()));
  }
  /** Async reads are allowed again (the folder was kept after a dispose()). */
  reopen(): void { this.readsRefused = false; }
  private stopIfDisposed(): void { if (this.readsRefused) throw new HiveDisposedError('route pass'); }
  private readonly owedChecked = new Set<string>();
  /** The router's own folder of owed records for the agent that owns `outbox` (never inside agents/<id>/). */
  private owedDir(outbox: string): string {
    return join(dirname(dirname(dirname(outbox))), OUTBOX_OWED_DIR, basename(dirname(outbox)));
  }
  /** The notice a sender gets for a rejected outbox file. Always from 'system', always to the owner of the outbox. */
  private rejectedNotice(to: string, file: string, detail: string, archived: boolean, id?: string): HiveMessage {
    return this.normalize({
      ...(id ? { id } : {}),
      to,
      act: 'inform',
      subject: `[outbox rejected — ${detail}] ${file}`,
      body: `The hive router rejected this outbox file: ${detail}. It${archived ? ' was archived' : ' could not be archived yet'} as bad-${file}; rewrite and resend it if it is still needed.`
    }, 'system');
  }
  /** The notice a sender gets for an exact repeat that was kept aside as outbox/.sent/<kept>. */
  private duplicateNotice(to: string, file: string, priorId: string, firstAt: string, kept: string, id?: string): HiveMessage {
    // Jim M1: never silent. Tell the sender, as a rejection does: an intended identical repeat
    // must be resent with changed text, and "it vanished from outbox/" is answered at its source.
    return this.normalize({
      ...(id ? { id } : {}),
      to,
      act: 'inform',
      in_reply_to: null,
      subject: `[duplicate not delivered] ${file}`,
      body: `The hive router did not deliver ${file}: it repeats ${priorId} (delivered ${firstAt}) exactly (same to, act, reply-to, subject and body, within ${OUTBOX_DEDUP_WINDOW_MS / 60_000} minutes). The first one WAS delivered: a file gone from outbox/ was delivered (it moves to outbox/.sent/). This repeat is kept as outbox/.sent/${kept}. To send it again on purpose, change its text.`
    }, 'system');
  }
  /**
   * Written BEFORE the move that takes a file out of outbox/: what the router needs to build the
   * sender's notice again once the move has landed. A record that cannot be written is logged and
   * the pass goes on (null): the notice is then owed by this manager alone, as before the records.
   */
  private async writeOwedNotice(outbox: string, file: string, fields: OutboxOwedFields): Promise<string | null> {
    try {
      const dir = this.owedDir(outbox);
      await fsPromises.mkdir(dir, { recursive: true });
      this.stopIfDisposed();
      const owed = join(dir, `${file}.owed`);
      await fsPromises.writeFile(owed, JSON.stringify({ ...fields, fp: this.outboxFingerprint(join(outbox, file)) }), 'utf8');
      this.stopIfDisposed();
      return owed;
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      this.appendLog({ kind: 'outbox-owed-save-failed', from: basename(dirname(outbox)), file, error: String(error) });
      return null;
    }
  }
  /** Removes a record. A record that cannot be removed is logged and left: its notice, sent again under the same id, is dropped at admission. */
  private async dropOwedNotice(owed: string | null): Promise<void> {
    if (owed === null) return;
    try {
      // whatever sits at a record's name in the router's own folder goes, a folder too; a link there
      // is removed as a link and never followed (no recursive rm: test/recursive-rm-census.test.cjs)
      await removePathLinkSafe(owed);
      this.stopIfDisposed();
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      this.appendLog({ kind: 'outbox-owed-drop-failed', file: basename(owed), error: String(error) });
    }
  }
  /**
   * The notice a record stands for, or null when the move it was written for did not land. Every
   * field is checked, and the notice is built here: its sender is 'system', its recipient is the
   * owner of the outbox, and the kept file is a plain name inside outbox/.sent/.
   */
  private async owedNoticeOf(id: string, outbox: string, name: string, owed: string): Promise<HiveMessage | null> {
    if (!name.endsWith('.owed')) return null;
    const file = name.slice(0, -'.owed'.length);
    const rec = JSON.parse(await fsPromises.readFile(owed, 'utf8')) as Record<string, unknown> | null;
    this.stopIfDisposed();
    if (!rec || typeof rec !== 'object' || typeof rec.fp !== 'string' || typeof rec.id !== 'string' || !isValidMailId(rec.id)) return null;
    const kept = rec.kind === 'rejected' ? `bad-${file}` : rec.kind === 'duplicate' ? rec.kept : null;
    if (typeof kept !== 'string' || /[\\/]/.test(kept) || kept === '.' || kept === '..') return null;
    if (this.outboxFingerprint(join(outbox, '.sent', kept)) !== rec.fp) return null;
    if (rec.kind === 'rejected') return typeof rec.detail === 'string' ? this.rejectedNotice(id, file, rec.detail, true, rec.id) : null;
    return typeof rec.priorId === 'string' && typeof rec.firstAt === 'string' ? this.duplicateNotice(id, file, rec.priorId, rec.firstAt, kept, rec.id) : null;
  }
  /** Once per manager and outbox: the records a stopped pass left. Where the move landed (the kept file is the recorded one) the notice is sent under its recorded id. No record can end the pass. */
  private async deliverOwedNotices(id: string, outbox: string): Promise<void> {
    if (this.owedChecked.has(outbox)) return;
    const dir = this.owedDir(outbox);
    let names: string[] = [];
    try { names = await fsPromises.readdir(dir); } catch { names = []; }
    this.stopIfDisposed();
    for (const n of names) {
      const owed = join(dir, n);
      try {
        const notice = await this.owedNoticeOf(id, outbox, n, owed);
        if (notice) {
          const notified = await this.runRouteAsync(this.deliverSteps(notice, id));
          this.emitMessage(notice, notified ? [id] : []);
          this.appendLog({ kind: 'outbox-owed-notice', from: id, file: n, notified, noticeId: notice.id });
        }
      } catch (error) {
        if (error instanceof HiveDisposedError) throw error;
        this.stopIfDisposed();
        this.appendLog({ kind: 'outbox-owed-failed', from: id, file: n, error: String(error) });
      }
      await this.dropOwedNotice(owed);
    }
    this.owedChecked.add(outbox);
  }
  /** One outbox file, one mail id: the same on every pass over it, so a pass that runs again after a stop is dropped at admission.
   *  The time is the file's CHANGE time, not its mtime: a sender can set mtime (a backdated file would sort before older mail,
   *  and a file recreated with the same bytes and mtime would pass for the one already delivered); it cannot set the change time. */
  private outboxFileMailId(from: string, file: string, full: string, text: string): string | undefined {
    try { return `${new Date(statSync(full).ctimeMs).toISOString().replace(/[:.]/g, '-')}-${createHash('sha256').update(JSON.stringify([from, file, text])).digest('hex').slice(0, 6)}`; } catch { return undefined; }
  }
  setHookBroker(broker: HookBroker | null): void {
    this.hookBroker = broker;
  }

  /** ZT-I1-MAIL: the harness-owned per-agent mail ledger (`hive/state/mail/<agentId>.json`).
   *  Lazy per agent; every closure reads the live root, so a home change needs no rewiring. */
  readonly mail = new MailLedger({
    root: () => this.root(),
    appendLog: (row) => this.appendLog(row),
    // A corrupt-ledger rebuild reads the recent log (bounded; rotated files included).
    readLogRows: () => this.logTail(HiveManager.MAIL_REBUILD_LOG_ROWS),
    readLogRowsAsync: () => this.logTailAsync(HiveManager.MAIL_REBUILD_LOG_ROWS)
  });
  static readonly MAIL_REBUILD_LOG_ROWS = 50_000;

  private routerTimer: unknown = null;
  /** A slow recovery scan is allowed to run late, never concurrently. */
  private routerReconciling = false;
  /** One non-recursive watcher per active outbox, keyed by its absolute path. */
  private readonly outboxWatchers = new Map<string, Pick<FSWatcher, 'close' | 'on'>>();
  /** Outboxes named by watch hints; the immediate drain never re-enumerates agents. */
  private readonly routeDirtyOutboxes = new Set<string>();
  /** Parse failures awaiting the next polling debounce, keyed by full outbox path. */
  private readonly outboxParseRetries = new Map<string, { attempts: number; retryAfter: number }>();
  /** A rejected file whose archival is temporarily locked has already notified its sender. */
  private readonly outboxRejectNotices = new Map<string, string | null>();
  /** A delivered file whose normal archive failed must never be delivered twice. */
  private readonly outboxDeliveredArchives = new Map<string, string | null>();
  /** Archive failures already reported for the current contents of each live outbox file. */
  private readonly outboxArchiveFailures = new Map<string, string | null>();
  /** HIVE-DUP-DONE-MAIL: recent deliveries by outboxDedupKey, loaded from the hive root's OUTBOX_DEDUP_FILE. */
  private outboxDedup: {
    root: string;
    entries: Map<string, { id: string; ts: number }>;
    /** Lines in the log file now (live and dead), to decide a compaction. */
    lines: number;
    /** The file ends without a newline (a torn append): the next append starts a new line. */
    torn: boolean;
    /** The legacy whole-window file still exists: the next pass compacts, which removes it. */
    legacy: boolean;
  } | null = null;
  /** A corrupt authority file is copied aside once per bad contents. Repeating a
   *  read must still fail closed, but must not fill the hive with identical copies. */
  private readonly quarantinedJsonFingerprints = new Map<string, string>();
  /** Sources currently known corrupt. Kept separately from the fingerprint so
   * the renderer can make the safety stop visible to the human. */
  private readonly authorityIssues = new Map<string, HiveIntegrityIssue>();
  /** TASKS-JSON-SPLIT: the hourly archive pass and the archive reader's cache. */
  private archiveTimer: ReturnType<typeof setInterval> | null = null;
  /** `stamp` is null after one of main's own archive writes was applied to the cards in memory:
   *  the files' stamp is then unknown until the asynchronous revalidation reads it. */
  private archiveCache: { root: string; stamp: string | null; cards: Map<string, Record<string, unknown>>; checkedAt: number } | null = null;
  private archiveFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private archiveRevalidating = false;
  /** LAG-SYNC-IO-107: the archive revalidation's period. Shorter than ARCHIVE_REVALIDATE_MS, so
   *  the cache's last check is renewed (async stats) before a reader finds it expired and stats or
   *  reads the archive itself on the main thread. */
  static readonly ARCHIVE_FALLBACK_MS = 1_000;
  /** SCALE-TASKS-MAP (Jim B1): archived() trusts its last stamp check this long, so a burst of
   *  lookups (taskStatus per claim) costs no readdir/stat of tasks-archive/. Main's own archive
   *  writes (archivePass, revive) drop the cache at once; only an OUTSIDE append waits <= this. */
  static readonly ARCHIVE_REVALIDATE_MS = 2_000;
  private allTasksCache: { root: string | null; hot: unknown[]; archived: Map<string, Record<string, unknown>> | null; value: { tasks: unknown[] }; byId: Map<string, unknown> | null } | null = null;
  /** C90-MAILCARD: the per-card mail index of the current hive root (mailCards.ts). */
  private mailCardIndex: MailCardIndex | null = null;
  /** ZT-I3: watches tasks.json (never writes it) and keeps the per-card sidecar. */
  readonly ledgerGuard = new TaskLedgerGuard({
    root: () => this.root(),
    agentIds: () => {
      try { return new Set(Object.keys(this.registry().agents)); } catch { return new Set<string>(); }
    },
    archivedIds: () => {
      const root = this.root();
      try { return root ? new Set(this.archived(root).keys()) : new Set<string>(); } catch { return new Set<string>(); }
    },
    appendLog: (row) => this.appendLog(row),
    // MAIN-SYNC: the guard just read a tasks.json whose cards changed. Its listeners (the board
    // tick, board status, the ASSIGNEE_ARCHIVED auto-move) call tasks(), so drop the cached entry
    // first: they see at least what the guard saw, never the value from before the change.
    // opts.onChange runs before every onChange() listener.
    // LAG-SYNC-IO-107: a change the guard got from readLedger is already IN the cache (that read
    // installed it before the guard announced), so the listeners' tasks() is served from memory.
    // Dropping the entry here made each of them re-read ~670 KB synchronously on main.
    onChange: (_change, info) => {
      if (info?.primed) return;
      const root = this.root();
      if (root) this.invalidateAuthorityCache(join(root, 'tasks.json'));
    },
    // LAG-SYNC-IO-107: the guard's watch and poll read tasks.json through the authority cache's
    // async load: one read off the main thread serves the guard and refreshes the cache.
    readLedger: (root, known) => this.loadAuthorityAsync(join(root, 'tasks.json'), true, known)
  });
  /** At most one queued scan; hints arriving before it starts (in this turn, or while an earlier
   *  pass is still awaiting its writes) coalesce into it. */
  private routeQueued = false;
  /** ROUTER-ASYNC-DELIVER-107: the tail of the routeOnce passes. A pass starts only when the one
   *  before it has settled, so two passes never overlap or deliver one file twice. */
  private routeChain: Promise<unknown> = Promise.resolve();
  /** Bumped by start/stop, so a scan queued before a stop never runs after it. */
  private routerGeneration = 0;

  /** The embedded OTLP collector's loopback URL, set by the main process once the
   *  collector is bound (telemetry.ts). null = telemetry off → no OTel env is
   *  injected at spawn (the transcript reconciler remains the cost source). */
  private _otelEndpoint: string | null = null;
  /** Point newly-spawned agents at the live telemetry collector. Call after the
   *  collector starts; only affects spawns made afterwards. */
  setOtelEndpoint(url: string | null): void {
    this._otelEndpoint = url;
  }
  /** The collector URL agents are pointed at, or null when telemetry is off. */
  otelEndpoint(): string | null {
    return this._otelEndpoint;
  }

  /** What the app running this hive actually IS: its version, and whether it is a
   *  packaged build or a local dev run.
   *
   *  Agents could not see this before, and it cost real time. A multi-agent
   *  investigation into anomalous file modes ran for hours before the explanation
   *  turned out to be that the operator had quit a downloaded build and started a
   *  local one, which inherits the launching shell's umask instead of Finder's
   *  022. No agent could observe that, several published conclusions had to be
   *  withdrawn, and log.jsonl carried no app-start marker to notice the switch
   *  from either. */
  private _runtime: { version: string; packaged: boolean; appPath?: string } | null = null;
  setRuntimeInfo(info: { version: string; packaged: boolean; appPath?: string } | null): void {
    this._runtime = info;
  }
  runtimeInfo(): { version: string; packaged: boolean; appPath?: string } | null {
    return this._runtime;
  }

  /** Whether config.orchestratorMaySpawn is on, mirrored here so the prompt
   *  builder can decide whether to tell god the spawn queue is available. Set at
   *  bootstrap and on every config write; hive.ts deliberately does not import
   *  the config module. */
  private _maySpawn = false;
  setOrchestratorMaySpawn(on: boolean): void {
    this._maySpawn = on;
  }
  orchestratorMaySpawn(): boolean {
    return this._maySpawn;
  }

  // — paths —
  root(): string | null {
    const home = this.getHome();
    return home ? join(home, 'hive') : null;
  }
  enabled(): boolean {
    return this.root() !== null;
  }
  /** L0 — the per-agent CODEX_HOME, when this agent actually has one.
   *  Existence of the directory IS the discriminator: installCodexHooks creates it
   *  only for Codex workers, so no roster lookup is needed to tell a Codex agent
   *  from a Claude one. Returns null otherwise. */
  codexHomeFor(id: string): string | null {
    const home = join(this.agentDir(id), '.codex');
    return existsSync(home) ? home : null;
  }

  /** MIDTURN-MAIL-BLIND L1: the message file names in an agent's inbox (not inbox/.done), with
   *  no parsing: a directory listing is all a per-hook check may cost. [] when there is none. */
  inboxFileNames(id: string): string[] {
    try { return readdirSync(join(this.agentDir(id), 'inbox')).filter((f) => f.endsWith('.json')); } catch { return []; }
  }

  /** MIDTURN-MAIL-BLIND L1: one inbox message's header (read once per new file), or null. */
  inboxHeader(id: string, file: string): { id: string; from: string; subject: string; supersedes?: string[] } | null {
    if (!/^[^\\/]+\.json$/.test(file)) return null;
    try {
      const m = JSON.parse(readFileSync(join(this.agentDir(id), 'inbox', file), 'utf8')) as Partial<HiveMessage>;
      return { id: String(m.id ?? file.replace(/\.json$/, '')), from: String(m.from ?? '?'), subject: String(m.subject ?? ''), ...normalizeSupersedes(m.supersedes) };
    } catch { return null; }
  }

  /** ZT-I1-MAIL slice 2: one inbox message, parsed, for the <hive-mail> block (bounded: a file
   *  over 1 MB or unparseable is null, as is a file the agent already moved). */
  inboxMessage(agentId: string, id: string): { path: string; msg: Partial<HiveMessage> } | null {
    // A ledger id is valid (§4.1), or a legacy file stem imported from this inbox: never a path.
    if (!isValidMailId(id) && !/^[^\\/:*?"<>|]+$/.test(id)) return null;
    if (id.includes('..')) return null;
    const path = join(this.agentDir(agentId), 'inbox', `${id}.json`);
    try {
      if (statSync(path).size > HiveManager.INBOX_MESSAGE_MAX_BYTES) return null;
      const msg = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      return msg && typeof msg === 'object' && !Array.isArray(msg) ? { path, msg: msg as Partial<HiveMessage> } : null;
    } catch { return null; }
  }
  static readonly INBOX_MESSAGE_MAX_BYTES = 1024 * 1024;

  /**
   * ZT-I1-MAIL Q13 (god's ruling): a delivered message's body for the <hive-mail> block. From
   * inbox/, else from inbox/.done/ when the agent already moved it (`moved`: the 1.1.74 habit; a
   * move is never "handled"). Failures say why: `missing` (in neither place), `unreadable`
   * (oversize, not JSON, not an object), or `transient` (a lock or permission error the next hook
   * retries). `sig` fingerprints both files, so a skipped body is retried once either changes.
   */
  mailBody(agentId: string, id: string):
    | { ok: true; path: string; msg: Partial<HiveMessage>; moved: boolean }
    | { ok: false; reason: 'missing' | 'unreadable' | 'transient' | 'set-aside'; sig: string } {
    const sig = (): string => this.mailBodySig(agentId, id);
    if ((!isValidMailId(id) && !/^[^\\/:*?"<>|]+$/.test(id)) || id.includes('..')) return { ok: false, reason: 'unreadable', sig: 'invalid' };
    const inbox = join(this.agentDir(agentId), 'inbox');
    let transient = false;
    for (const [path, moved] of [[join(inbox, `${id}.json`), false], [join(inbox, '.done', `${id}.json`), true]] as const) {
      let raw: string;
      try {
        if (statSync(path).size > HiveManager.INBOX_MESSAGE_MAX_BYTES) return { ok: false, reason: 'unreadable', sig: sig() };
        raw = readFileSync(path, 'utf8');
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue;
        transient = true;   // EBUSY / EPERM / EACCES / EMFILE ...: try again at the next hook
        continue;
      }
      try {
        const msg = JSON.parse(raw) as unknown;
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) return { ok: true, path, msg: msg as Partial<HiveMessage>, moved };
      } catch { /* unparseable */ }
      return { ok: false, reason: 'unreadable', sig: sig() };
    }
    // God db52b8: set aside by an explicit archive (inbox/.undelivered/): not missing. Skipped
    // until the restore brings it back.
    if (!transient && existsSync(join(inbox, UNDELIVERED_DIR, `${id}.json`))) return { ok: false, reason: 'set-aside', sig: sig() };
    return { ok: false, reason: transient ? 'transient' : 'missing', sig: sig() };
  }

  /**
   * LAG-SYNC-IO-107: `mailBody` through node:fs/promises, decision for decision. The hook server
   * reads the bodies a hook will show with this before it handles the hook, so the read of a mail
   * file (readFileSync:<mail id>.json held Electron main for 817 ms under disk load, 1.1.106
   * stall row) is no longer on the main thread.
   */
  async mailBodyAsync(agentId: string, id: string): Promise<ReturnType<HiveManager['mailBody']>> {
    const inbox = join(this.agentDir(agentId), 'inbox');
    const sig = async (): Promise<string> => (await Promise.all([join(inbox, `${id}.json`), join(inbox, '.done', `${id}.json`)].map(async (p) => {
      try { const s = await this.countedRead(p, () => fsPromises.stat(p)); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; }
    }))).join('|');
    if ((!isValidMailId(id) && !/^[^\\/:*?"<>|]+$/.test(id)) || id.includes('..')) return { ok: false, reason: 'unreadable', sig: 'invalid' };
    let transient = false;
    for (const [path, moved] of [[join(inbox, `${id}.json`), false], [join(inbox, '.done', `${id}.json`), true]] as const) {
      let raw: string;
      try {
        if ((await this.countedRead(path, () => fsPromises.stat(path))).size > HiveManager.INBOX_MESSAGE_MAX_BYTES) return { ok: false, reason: 'unreadable', sig: await sig() };
        raw = await this.readTextAsync(path);
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') continue;
        transient = true;
        continue;
      }
      try {
        const msg = JSON.parse(raw) as unknown;
        if (msg && typeof msg === 'object' && !Array.isArray(msg)) return { ok: true, path, msg: msg as Partial<HiveMessage>, moved };
      } catch { /* unparseable */ }
      return { ok: false, reason: 'unreadable', sig: await sig() };
    }
    if (!transient && await this.countedRead(join(inbox, UNDELIVERED_DIR, `${id}.json`), () => fsPromises.stat(join(inbox, UNDELIVERED_DIR, `${id}.json`))).then(() => true, (e) => {
      if (e instanceof HiveDisposedError) throw e;
      return false;
    })) return { ok: false, reason: 'set-aside', sig: await sig() };
    return { ok: false, reason: transient ? 'transient' : 'missing', sig: await sig() };
  }

  /** The inbox/ and .done/ files of one message (size + mtime, or absent), as one string. */
  mailBodySig(agentId: string, id: string): string {
    const inbox = join(this.agentDir(agentId), 'inbox');
    return [join(inbox, `${id}.json`), join(inbox, '.done', `${id}.json`)].map((p) => {
      try { const s = statSync(p); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; }
    }).join('|');
  }

  private agentDir(id: string): string {
    return join(this.root()!, 'agents', id);
  }

  /** READS-181 A: a registered agent's folder (<hive>/agents/<id>), or null. */
  agentHome(id: string): string | null {
    const root = this.root();
    if (!root || !id || !this.registry().agents[id]) return null;
    return join(root, 'agents', id);
  }

  /**
   * ZT-I2-CONDENSE (replaces the hidden Haiku condense, reflect.ts): at a registered agent's Stop,
   * roll memory.md over when it is above MEMORY_STOP_ROLLOVER_BYTES. Spawn keeps its own 32 KB
   * rollover; this covers an agent that never respawns. The same rows as at spawn, with at 'stop'.
   * Null for an unknown agent. Best-effort: never throws.
   */
  rolloverMemoryAtStop(id: string): RolloverResult | null {
    const dir = this.agentHome(id);
    if (!dir) return null;
    try {
      const r = rolloverMemory(dir, Date.now(), MEMORY_STOP_ROLLOVER_BYTES);
      this.logRolloverSide(id, r, 'stop');
      if (r.rotated) this.appendLog({ kind: 'memory-rollover', agentId: id, at: 'stop', bytesBefore: r.bytesBefore, bytesAfter: r.bytesAfter, archive: r.archive ? basename(r.archive) : null });
      else if (r.raced) this.appendLog({ kind: 'memory-rollover-raced', agentId: id, at: 'stop', bytesBefore: r.bytesBefore, ...(r.undoFailed ? { undoFailed: r.undoFailed } : {}) });
      else if (r.replaceFailed) this.appendLog({ kind: 'memory-rollover-failed', agentId: id, at: 'stop', bytesBefore: r.bytesBefore, code: r.replaceFailed, ...(r.undoFailed ? { undoFailed: r.undoFailed } : {}) });
      else if (r.pinnedTooLarge) this.appendLog({ kind: 'memory-pinned-too-large', agentId: id, at: 'stop', pinnedBytes: r.pinnedBytes, bytesBefore: r.bytesBefore });
      return r;
    } catch (e) { console.warn('[hive] memory rollover at stop failed:', e); return null; }
  }

  /** ZT-I2 (Andy SHOULD-1, NIT-2): what a rollover did beside its own result. */
  private logRolloverSide(agentId: string, r: RolloverResult, at: 'spawn' | 'stop'): void {
    if (r.recovered?.length || r.recoverFailed) this.appendLog({ kind: 'memory-rollover-recovered', agentId, at, files: r.recovered ?? [], ...(r.recoverFailed ? { failed: r.recoverFailed } : {}) });
    if (r.noLink) this.appendLog({ kind: 'memory-rollover-nolink', agentId, at });
  }

  /** READS-181 B: where an agent's condensed tool outputs are kept in full, or null (no hive). */
  toolOutputDir(id: string): string | null {
    const root = this.root();
    return root && id ? join(root, 'agents', id, 'tool-output') : null;
  }
  /** IPC endpoint the cth-hook shim talks to (Phase 1 autonomy).
   *  On POSIX this is a Unix-domain socket file under the hive root. On Windows,
   *  Node's `net` IPC uses named pipes (a flat `\\.\pipe\` namespace, not the
   *  filesystem), so a raw file path fails to bind with EACCES — derive a stable,
   *  per-root pipe name instead. Both the server (`listen`) and the shim
   *  (`createConnection`) read this same value, so they stay in sync. */
  sockPath(): string | null {
    const root = this.root();
    if (!root) return null;
    if (process.platform === 'win32') {
      const id = createHash('sha1').update(root).digest('hex').slice(0, 12);
      // MUNDER_DEV=1 adds a `dev-` marker: the id already differs (it hashes the
      // dev hive root) but the marker makes the pipe obviously not Stable's.
      return `\\\\.\\pipe\\munder-difflin-${DEV_ISOLATION ? 'dev-' : ''}${id}`;
    }
    return join(root, 'hooks.sock');
  }
  private shimPath(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'cth-hook.cjs') : null;
  }
  /** The proxy-bridge sidecar (qwen). Pure-Node loopback reverse-proxy that
   *  observes a hookless CLI's LLM traffic and synthesizes the same HIVE_SOCK
   *  payloads the hook shims emit. Written in ensureHive alongside cth-hook.cjs. */
  private proxyShimPath(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'hive-proxy.cjs') : null;
  }

  /**
   * The BUNDLED-NODE launcher: `<root>/bin/hive-node` (POSIX) / `hive-node.cmd`
   * (Windows). Every `.cjs` shim in the hive is executed through it.
   *
   * Why it exists: hooks are run by the agent CLI through a plain
   * `/bin/sh -c` with a bare `PATH=/usr/bin:/bin:/usr/sbin:/sbin`. A user whose
   * node comes from nvm (PATH set only by an interactive login shell) has NO node
   * there, so a hook written as `node "<shim>"` exits **127 — command not found**
   * and every payload is silently lost: no live status, no Stop→inbox drain, no
   * session ids. Electron's own binary IS a full Node runtime under
   * `ELECTRON_RUN_AS_NODE=1`, and it is guaranteed present (it is us).
   *
   * A wrapper SCRIPT rather than an inline `ELECTRON_RUN_AS_NODE=1 "<exe>" …`
   * prefix because that prefix is POSIX-sh syntax — it is a hard error under
   * cmd.exe, which is what runs hook commands on Windows. The wrapper also gives
   * agents a `$HIVE_NODE` they can invoke directly (running the Electron binary
   * WITHOUT the env var would launch a second app window, not a script).
   *
   * Rewritten on every bootstrap, so an app update/move re-bakes execPath.
   */
  private nodeLauncherPath(): string | null {
    const root = this.root();
    if (!root) return null;
    return join(root, 'bin', process.platform === 'win32' ? 'hive-node.cmd' : 'hive-node');
  }

  /** Write the launcher described above. Best-effort: on failure callers fall
   *  back to bare `node`, i.e. exactly the pre-fix behavior. */
  private writeNodeLauncher(): void {
    const p = this.nodeLauncherPath();
    if (!p) return;
    try {
      if (process.platform === 'win32') {
        writeFileSync(p, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`, 'utf8');
      } else {
        writeFileSync(p, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`, 'utf8');
        chmodSync(p, 0o755);
      }
    } catch (e) {
      console.error('[hive] writeNodeLauncher failed:', e);
    }
  }

  /**
   * NATIVE-MEMORY section 6: `<root>/bin/memory/`, the directory the app PREPENDS to an agent's
   * PATH (whenever semantic memory is on), so `memory` resolves to the app's memory command.
   * Two wrappers, both running the command's script on Electron-as-Node: `memory.cmd` (cmd.exe,
   * PowerShell) and `memory` (Git bash, POSIX sh). The directory holds ONLY these: anything else
   * in it (a wrapper an older build wrote) is removed, so no other command name resolves from it.
   * Written only when the content changed, via temp + rename: a shell may be reading it.
   * Returns the directory, or null (no hive, or the write failed).
   */
  writeMemoryCommand(script: string): string | null {
    return this.writeCommandDir('memory', script);
  }

  /**
   * READS-181 A: `<root>/bin/ledger/`, the `ledger` command (one call that updates a card, writes
   * an outbox message and appends to memory.md, through the app). Same shape and rules as
   * writeMemoryCommand; prepended to every hive agent's PATH. Returns the directory, or null.
   */
  writeLedgerCommand(script: string): string | null {
    return this.writeCommandDir('ledger', script);
  }

  /** GOD-TERMINAL-CONTROL: `<root>/bin/term/`, god's `term` command (read/type/keys/send another
   *  agent's terminal). Prepended to god's PATH only; the broker refuses every other caller. */
  writeTermCommand(script: string): string | null {
    return this.writeCommandDir('term', script);
  }

  /** CLAIMS-BOOTSTRAP: god's floor-wide legacy claims import command. */
  writeClaimsCommand(script: string): string | null {
    return this.writeCommandDir('claims', script);
  }

  /** HEAVY-LOCK-RESERVATION-RELEASE: `<root>/bin/heavy/`, the `heavy` command (`heavy status`,
   *  `heavy release`) on the heavy lock's route. Prepended to every hive agent's PATH. */
  writeHeavyCommand(script: string): string | null {
    return this.writeCommandDir('heavy', script);
  }

  /** Managed _work lifecycle command, authenticated through the hook broker. */
  writeScratchCommand(script: string): string | null {
    return this.writeCommandDir('scratch', script);
  }

  /** TASKS-JSON-SPLIT: `<root>/bin/tasks/`, the `tasks-all`, `tasks-revive` and `tasks-unsplit`
   *  commands (resources/tasks-cli.cjs), each bound to this hive's root. On every hive agent's PATH. */
  writeTasksCommands(script: string): string | null {
    const root = this.root();
    if (!root) return null;
    return this.writeCommandDir('tasks', script, ['all', 'revive', 'unsplit'].map((sub) => [`tasks-${sub}`, [sub, '--root', root]]));
  }

  /** `<root>/bin/<name>/` holding ONLY `<cmd>.cmd` + `<cmd>` (Windows) or `<cmd>` (POSIX) for each
   *  command, by default the one command `<name>`; a command's leading args come before the caller's. */
  private writeCommandDir(name: string, script: string, commands: Array<[string, string[]]> = [[name, []]]): string | null {
    const root = this.root();
    if (!root) return null;
    const dir = join(root, 'bin', name);
    const exe = process.execPath;
    const files: Array<[string, string, number]> = commands.flatMap(([cmd, lead]): Array<[string, string, number]> => {
      const winLead = lead.map((a) => ` "${a}"`).join('');
      const shLead = lead.map((a) => ` "${a.replace(/\\/g, '/')}"`).join('');
      return process.platform === 'win32'
        ? [
            [`${cmd}.cmd`, `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${exe}" "${script}"${winLead} %*\r\n`, 0o644],
            [cmd, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${exe.replace(/\\/g, '/')}" "${script.replace(/\\/g, '/')}"${shLead} "$@"\n`, 0o755]
          ]
        : [[cmd, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${exe}" "${script}"${lead.map((a) => ` "${a}"`).join('')} "$@"\n`, 0o755]];
    });
    try {
      mkdirSync(dir, { recursive: true });
      const keep = new Set(files.map(([f]) => f));
      for (const f of readdirSync(dir)) {
        if (keep.has(f)) continue;
        try { removePathLinkSafeSync(join(dir, f)); } catch { /* in use: retried at the next spawn */ }
      }
      for (const [f, content, mode] of files) {
        const p = join(dir, f);
        let cur: string | null = null;
        try { cur = readFileSync(p, 'utf8'); } catch { /* not yet written */ }
        if (cur === content) continue;
        const tmp = `${p}.${process.pid}.tmp`;
        writeFileSync(tmp, content, 'utf8');
        if (process.platform !== 'win32') chmodSync(tmp, mode);
        renameSync(tmp, p);
      }
      return dir;
    } catch (e) {
      console.error(`[hive] write the ${name} command failed:`, e);
      return null;
    }
  }

  /** The launcher path if it is actually on disk, else null (→ callers fall back
   *  to bare `node`, i.e. exactly the pre-fix behavior — never worse than before). */
  private nodeLauncher(): string | null {
    const p = this.nodeLauncherPath();
    return p && existsSync(p) ? p : null;
  }

  /** The ABSOLUTE bundled-node command to BAKE into any text an agent is expected
   *  to run (`<launcher> <script> …`), falling back to bare `node`.
   *
   *  Exactly the value of the agent's `HIVE_NODE` env var — but agent-facing text
   *  must never spell it as `$HIVE_NODE`: that is POSIX shell syntax. A Windows
   *  agent runs its commands through cmd.exe/PowerShell, where `$HIVE_NODE`
   *  expands to NOTHING (cmd) or to an undefined variable (PowerShell), so every
   *  such instruction is dead on arrival there. The absolute path is correct on
   *  every platform and needs no expansion at all. */
  nodeCommand(): string {
    return this.nodeLauncher() ?? 'node';
  }

  /**
   * `<root>/bin/runtime` — the same bundled-node trick as `hive-node`, but the
   * wrapper is NAMED `node`, so anything that resolves `node` off PATH finds one.
   *
   * `hive-node` only covers commands WE generate. It does nothing for node that
   * the agent's own work needs at runtime: an MCP server declared as
   * `node ./server.js`, a provider CLI that shells out to node, a `.cjs` helper an
   * agent wrote itself. On a machine with no system node those all die with 127
   * exactly like the hooks did.
   *
   * This dir is APPENDED to the agent's PATH (see pty.spawn), never prepended: a
   * user who has their own node keeps their own version — we are strictly the
   * fallback. Prepending would silently swap every agent's node for Electron's
   * (20.18.1 as of Electron 32.3.3) underneath the user's own projects.
   *
   * NOTE: `node` only — deliberately no `npm`/`npx`. Electron bundles the Node
   * RUNTIME, not the npm CLI (which is ~12MB of JS we do not ship), so an `npm`
   * wrapper here could only be a stub that fails confusingly. A missing `npm` is
   * the honest signal; the install ladder (main/cliInstall.ts) detects it and
   * installs a REAL system Node — which brings npm with it. This shim is only the
   * last resort for when that install could not run (offline, or a platform with
   * no official installer).
   */
  runtimeBinDir(): string | null {
    const root = this.root();
    return root ? join(root, 'bin', 'runtime') : null;
  }

  /** Write the `node` shim described above. Best-effort: on failure the dir is
   *  simply absent from PATH and behavior is exactly as before. */
  private writeRuntimeShims(): void {
    const dir = this.runtimeBinDir();
    if (!dir) return;
    try {
      mkdirSync(dir, { recursive: true });
      if (process.platform === 'win32') {
        writeFileSync(
          join(dir, 'node.cmd'),
          `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" %*\r\n`,
          'utf8'
        );
      } else {
        const p = join(dir, 'node');
        writeFileSync(p, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "$@"\n`, 'utf8');
        chmodSync(p, 0o755);
      }
    } catch (e) {
      console.error('[hive] writeRuntimeShims failed:', e);
    }
  }

  /** Build a hook command string that runs `script` under the guaranteed node,
   *  DOUBLE-QUOTED (safe for paths with spaces). */
  private nodeRun(script: string, ...args: string[]): string {
    const launcher = this.nodeLauncher();
    return [launcher ? `"${launcher}"` : 'node', `"${script}"`, ...args].join(' ');
  }

  /** Same, but UNQUOTED — for the CLIs whose hook config mangles embedded quotes
   *  (agy on cmd.exe) or stores the command in a quote-sensitive literal (codex's
   *  single-quoted TOML). Safe because both the hive root and the launcher inside
   *  it are space-free by construction; this only preserves each installer's
   *  existing quoting convention while swapping `node` for the bundled runtime. */
  private nodeRunUnquoted(script: string, ...args: string[]): string {
    return [this.nodeLauncher() ?? 'node', script, ...args].join(' ');
  }

  /** One proxy sidecar per live proxy-tier agent, keyed by agentId. Spawned in
   *  ensureAgent, killed on PTY exit / removeAgent / app quit (index.ts) — so a
   *  dead agent never leaks an orphan loopback listener. */
  private proxyChildren = new Map<string, ChildProcess>();

  /** AGY 1.1.48 - this run's lease on Antigravity's global statusline, or null when it
   *  was never started (dev isolation, no hive) or has been stopped. */
  private agyStatusline: AgyStatuslineOwner | null = null;
  /** The owner token the locator was last written with, so a new lease rewrites it. */
  private agyLocatorToken: string | null = null;
  /** The lease heartbeat, running only while a lease is held. */
  private agyHeartbeat: NodeJS.Timeout | null = null;

  // — bootstrap —

  /** Create the hive skeleton + git repo if missing. Idempotent. */
  ensureHive(): void {
    const root = this.root();
    if (!root) return;
    mkdirSync(join(root, 'agents'), { recursive: true });

    // Refreshed each bootstrap, like COMMANDS.md just below. It used to be
    // written only when absent, which meant a hive created once never saw a
    // protocol change again: this repo's own hive still carried the file from
    // the day it was initialised, so every protocol addition since had reached
    // new hives only. The file is generated, not user-authored, and agents are
    // pointed at it as the authority, so a stale copy is worse than a rewrite.
    writeFileSync(join(root, 'PROTOCOL.md'), PROTOCOL_MD, 'utf8');

    const registry = join(root, 'registry.json');
    if (!existsSync(registry)) {
      // CLAIMS-DEFAULT C2/C4: a hive created now is a new floor; it starts on the claim ledger.
      try { this.newHiveSeed?.(root); } catch (e) { console.error('[hive] new floor seed:', e); }
      this.writeJson(registry, { godId: null, agents: {} } as Registry);
    }
    const board = join(root, 'board.md');
    if (!existsSync(board)) {
      writeFileSync(board, '# Hive board\n\n_Shared plans live here. The god agent is the scribe._\n', 'utf8');
    }
    const tasks = join(root, 'tasks.json');
    if (!existsSync(tasks)) this.writeJson(tasks, { tasks: [] });
    const log = join(root, 'log.jsonl');
    if (!existsSync(log)) writeFileSync(log, '', 'utf8');

    // The Claude Code command reference Michael consults (refreshed each bootstrap
    // so it tracks the bundled list).
    writeFileSync(join(root, 'COMMANDS.md'), COMMANDS_MD, 'utf8');

    // The hook shim: a dumb pipe between a `claude` hook and our UDS. Refreshed
    // on every bootstrap so it tracks code changes.
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(this.shimPath()!, HOOK_SHIM, 'utf8');
    // The proxy-bridge sidecar for hookless CLIs (qwen). Same refresh policy.
    writeFileSync(this.proxyShimPath()!, PROXY_BRIDGE_SHIM, 'utf8');
    // The bundled-node launcher every shim above is invoked through — MUST be
    // written before any hook installer runs (they probe for it).
    this.writeNodeLauncher();
    // …and the PATH-visible `node` fallback for the agent's OWN subprocesses.
    this.writeRuntimeShims();

    // 1.1.53 (the Human's decision): the hive is no longer a git repo the app maintains. Nothing
    // read its history, and every commit cost ~59 process starts (git plus the identity-guard
    // hooks), each an antivirus scan. A new hive is not git-initialised; an existing hive/.git
    // is LEFT ON DISK untouched (the Human can remove it), and its hooks simply stop firing.
    this.pruneRetiredHiveFiles(root);
  }

  /**
   * 1.1.60: remove files older builds generated that nothing reads any more. Only files the app
   * wrote itself go: `<hive>/memory-engine.json` (the old memory mode switch), and an agent's
   * `.gitignore` whose content is EXACTLY the list the app used to write there (an edited one is
   * the user's and stays). Idempotent and best-effort: a failure leaves the file for next time.
   */
  pruneRetiredHiveFiles(root: string): void {
    try { rmSync(join(root, 'memory-engine.json'), { force: true }); } catch { /* next start */ }
    let ids: string[] = [];
    try { ids = readdirSync(join(root, 'agents')); } catch { return; }
    for (const id of ids) {
      const p = join(root, 'agents', id, '.gitignore');
      try {
        if (readFileSync(p, 'utf8').replace(/\r\n/g, '\n') === RETIRED_AGENT_GITIGNORE) rmSync(p, { force: true });
      } catch { /* absent or unreadable: leave it */ }
    }
  }

  /** Validate an agent's cwd the way a spawn does — it must be an ABSOLUTE path
   *  that exists as a directory. Surfaced as `cwdValid` on the registry entry so
   *  the roster reliably exposes whether a worker's working directory is usable.
   *  Best-effort; never throws (a stat error degrades to invalid). */
  private cwdValidity(cwd: string | undefined): { valid: boolean; issue: string | null } {
    if (!cwd || typeof cwd !== 'string') return { valid: false, issue: 'missing' };
    // Defense-in-depth: a `~/…` cwd from an older registry entry (written before
    // ingestion-time expansion) would read as 'not-absolute' forever. Expand first
    // so the roster reports the truth about the directory the spawn would use.
    cwd = expandTilde(cwd);
    if (!isAbsolute(cwd)) return { valid: false, issue: 'not-absolute' };
    try {
      return statSync(cwd).isDirectory()
        ? { valid: true, issue: null }
        : { valid: false, issue: 'not-a-directory' };
    } catch {
      return { valid: false, issue: 'missing-dir' };
    }
  }

  /**
   * Ensure an agent's workspace + registry entry, returning the spawn injection
   * (provider-specific args + env) that makes the process hive-aware.
   */
  async ensureAgent(
    meta: AgentMeta,
    opts: {
      semanticMemory?: boolean;
      knowledgeGraph?: boolean;
      /** ABSOLUTE path to the Knowledge-Graph CLI (`knowledge.env().KG_CLI`), baked
       *  into the agent's prompt instead of a `$KG_CLI` shell reference — `$VAR` is
       *  POSIX-only and expands to nothing under cmd.exe/PowerShell, so the KG
       *  instructions were unusable on Windows. Optional: undefined degrades to the
       *  old env-var spelling. */
      kgCliPath?: string;
      theme?: 'light' | 'dark';
      /** Consent state for the default-MCP bundle (W3). Threaded from the live
       *  HarnessConfig by the caller; undefined → catalog defaults apply. */
      mcpDefaults?: { [id: string]: { enabled: boolean } };
      /** App-resources `skills/` source dir (W3). The bundled read-only skills are
       *  copied into the agent's `.claude/skills/` per spawn; undefined or missing
       *  is a no-op (tolerated until Kevin populates the resource dir). */
      skillsDir?: string;
      /** CODEX-WAKE-161 (a): add `--no-daemon`. CODEX-NODAEMON-HARDENING: only an explicit
       *  `false` (a CLI KNOWN to predate the flag, codexNoDaemonGate) leaves it out; absent = on. */
      codexNoDaemon?: boolean;
      /** CODEX-BLOAT-165 fix 2: HarnessConfig.codexToolOutputTokenLimit (a number, 'off', or
       *  absent = the default), written into this agent's own config.toml. */
      codexToolOutputTokenLimit?: number | 'off';
      /** CODEX-BLOAT-165 fix 5: HarnessConfig.codexInheritPlugins. Only `true` keeps the
       *  inherited plugins; absent or false turns them off in this agent's config.toml. */
      codexInheritPlugins?: boolean;
      /** READS-PROMPT-TRIM: HarnessConfig.claudePromptTrim. Only `false` spawns a Claude agent
       *  with every tool and skill listing; absent or true trims what its role never uses. */
      claudePromptTrim?: boolean;
      /** MODEL-PINBACK: the spawn's model. `requested` is the renderer's `--model`, `launch` the
       *  one the CLI is really given (the pin, when it applies). Recorded on the registry entry;
       *  a Codex agent's config.toml carries `launch`. Absent = not recorded (older callers).
       *  AGENT-MODEL-NOT-KEPT M2 (Codex): `requestedEffort` is the picker's effort, `launchEffort`
       *  the one this spawn runs (config.toml `model_reasoning_effort`), `defaultEffort` the
       *  seed's (what runs with neither). */
      spawnModel?: { requested?: string; launch?: string; requestedEffort?: string; launchEffort?: string; defaultEffort?: string };
      /** CODEX-TRUST-LAYER: the codex CLI version this agent gets (null = unknown), and the
       *  folders the Human allowed (HarnessConfig.codexLayerOptIns). */
      codexVersion?: string | null;
      codexLayerOptIns?: string[];
    } = {}
  ): Promise<SpawnInjection> {
    const root = this.root();
    if (!root) return { args: [], env: {} };
    this.ensureHive();

    const dir = this.agentDir(meta.id);
    mkdirSync(join(dir, 'inbox', '.done'), { recursive: true });
    mkdirSync(join(dir, 'outbox', '.sent'), { recursive: true });
    // MAIL-CHANNEL-STUCK-DEGRADED (1.1.89): every spawn, respawn and relaunch starts on the
    // provider's own mail channel. A degrade (§11.10) is persisted in the ledger and used to outlive
    // them all; it is undone here, BEFORE the prompt's mail mode and the session fingerprint read it.
    // A channel that really fails degrades again after 3 more wakes. Codex: its running session is
    // never told of a degrade, so the first spawn after one applies it and the next restores.
    // Best-effort: never blocks a spawn.
    try { this.mail.restoreChannel(meta.id, 'respawn', {}, { applyFirst: normalizeAgentProvider(meta.provider) === 'codex' }); } catch (e) { console.warn('[hive] mail channel restore failed:', e); }
    // A newly hired agent's outbox is watched at once, not at the next reconciliation.
    if (this.routerTimer) this.refreshOutboxWatchers();

    // Resolve role BEFORE writing identity.md. A restart passes the floor
    // roster's `description`, which can be a status caption ("on standby").
    // identity.md and registry.role are the durable job from the hire.
    const reg = this.registryForMutation();
    const prev = reg.agents[meta.id];
    if (meta.cwd) meta = { ...meta, cwd: expandTilde(meta.cwd) };
    const role = preferredAgentRole(meta.role, prev?.role, !!meta.isGod);
    meta = { ...meta, role };

    const identity = join(dir, 'identity.md');
    writeFileSync(identity, this.identityText(meta), 'utf8'); // refresh on each spawn

    // W3 — bundled read-only skills: refresh the agent's .claude/skills/ from the
    // app-resources skills/ dir on every spawn (same policy as identity.md), so an
    // agent always rides with the shipped safe skill set. Tolerant: a missing or
    // partial source dir is a no-op (Kevin populates the resource dir in lp-manifest).
    if (opts.skillsDir) this.copyBundledSkills(opts.skillsDir, join(dir, '.claude', 'skills'));

    const memory = join(dir, 'memory.md');
    if (!existsSync(memory)) {
      writeFileSync(memory, `# Memory — ${meta.name} (${meta.id})\n\n_Append durable facts, decisions, and context below._\n\n${PINNED_SEED}`, 'utf8');
    } else {
      // PINNED-MEMORY: seed an empty "## How I work (standing lessons)" section under the header
      // (idempotent; an existing one is adopted). BEFORE the rollover, which keeps it at the top.
      let pinnedBytes = 0;
      try {
        const sd = seedPinnedSection(dir);
        pinnedBytes = sd.pinnedBytes;
        if (sd.raced) this.appendLog({ kind: 'memory-pinned-seed-raced', agentId: meta.id });
      } catch (e) { console.warn('[hive] memory pinned seed failed:', e); }
      // CODEX-BLOAT-165 fix 3: cap memory.md. Above MEMORY_ROLLOVER_BYTES the older part moves
      // to memory-archive-<date>.md (still indexed and searchable). At spawn, so no live
      // process of this agent is appending to it. Best-effort: never blocks a spawn.
      try {
        const r = rolloverMemory(dir);
        this.logRolloverSide(meta.id, r, 'spawn');
        if (r.pinnedBytes !== undefined) pinnedBytes = r.pinnedBytes;
        if (r.rotated) this.appendLog({ kind: 'memory-rollover', agentId: meta.id, bytesBefore: r.bytesBefore, bytesAfter: r.bytesAfter, archive: r.archive ? basename(r.archive) : null });
        // undoFailed: the archive append stayed (the next rollover may archive the same notes again).
        else if (r.raced) this.appendLog({ kind: 'memory-rollover-raced', agentId: meta.id, bytesBefore: r.bytesBefore, ...(r.undoFailed ? { undoFailed: r.undoFailed } : {}) });
        // CL-HARNESS-ROLLOVER-RENAME-CRASH: an antivirus can hold the new file; memory.md is kept as it was.
        else if (r.replaceFailed) this.appendLog({ kind: 'memory-rollover-failed', agentId: meta.id, bytesBefore: r.bytesBefore, code: r.replaceFailed, ...(r.undoFailed ? { undoFailed: r.undoFailed } : {}) });
        else if (r.pinnedTooLarge) this.appendLog({ kind: 'memory-pinned-too-large', agentId: meta.id, pinnedBytes: r.pinnedBytes, bytesBefore: r.bytesBefore });
      } catch (e) { console.warn('[hive] memory rollover failed:', e); }
      // Over the soft cap nothing is cut; the row (once per agent per day) makes it visible.
      try {
        if (pinnedBytes > PINNED_SOFT_CAP_BYTES && pinnedOverCapDue(dir)) this.appendLog({ kind: 'memory-pinned-over-cap', agentId: meta.id, pinnedBytes });
      } catch (e) { console.warn('[hive] memory pinned cap check failed:', e); }
    }

    // upsert registry — spread the PRIOR entry first so a respawn preserves
    // fields the spawn `meta` doesn't carry, above all `sessionId`. Without this,
    // ensureAgent (which runs before the resume lookup in the pty:spawn handler)
    // would wipe the recorded session id, so `lastSession()` returns undefined and
    // `--resume` is never attached — i.e. every restart starts a fresh thread.
    // Validate the working directory at the source so a bad value is visible on
    // the roster (cwdValid) rather than silently spawning into a nonexistent dir.
    // Store the EXPANDED cwd, never the raw `~/…` the user typed — the registry is
    // read by hooks, the roster and the worker watcher, none of which run a shell.
    const cwd = this.cwdValidity(meta.cwd);
    reg.agents[meta.id] = {
      ...prev,
      ...meta,
      capabilities: meta.capabilities ?? prev?.capabilities ?? [],
      role,
      status: 'idle',
      cwdValid: cwd.valid,
      // A (re)spawn always means a live terminal — clear any prior archived flag.
      archived: false,
      lastSeen: Date.now()
    };
    // Q32: a restore clears the archive reason with the flag.
    delete reg.agents[meta.id].archiveReason;
    if (opts.spawnModel) this.recordLaunchModel(reg.agents[meta.id], meta.id, opts.spawnModel, meta.provider);
    if (meta.isGod) reg.godId = meta.id;
    this.atomicWriteJson(join(root, 'registry.json'), reg);
    // Jim LOW residual (god-approved): the registry entry (its provider above all) was just
    // (re)written by a spawn, respawn or relaunch; a reader's cached copy is stale NOW.
    for (const cb of this.provisionedListeners) { try { cb(meta.id); } catch { /* a listener never breaks a spawn */ } }
    // ZERO-TOKEN-LIVENESS (Dwight F2): a (re)spawn of an ARCHIVED agent is a restore edge.
    if (prev?.archived === true) {
      // LOG-ARCHIVE-CLEAR: the restore's flag clear gets its own row, so log.jsonl shows the
      // boot sweep's archived:true being undone (the 'spawn' row alone did not say so).
      this.appendLog({ kind: 'archive', agentId: meta.id, archived: false, via: 'spawn', ...(prev.archiveReason ? { prevReason: prev.archiveReason } : {}) });
      this.emitArchiveChange(meta.id, false);
    }

    this.appendLog({ kind: 'spawn', agentId: meta.id, name: meta.name, isGod: !!meta.isGod });
    // Q32 refinement (god 0f1672): a restore brings back mail set aside in inbox/.undelivered/.
    this.restoreUndelivered(meta.id);
    // Only logs on an invalid cwd (rare) — not a per-spawn line, so no log spam.
    if (!cwd.valid) {
      this.appendLog({ kind: 'cwd_invalid', agentId: meta.id, cwd: meta.cwd, issue: cwd.issue });
    }

    const env: Record<string, string> = {
      AGENT_ID: meta.id,
      AGENT_NAME: meta.name,
      HIVE_ROOT: root,
      AGENT_DIR: dir
    };
    // The bundled-node launcher, so an agent can run the hive's .cjs helpers (KG
    // CLI, Slack reply helper) even when `node` is not on its PATH. Invoking the
    // Electron binary directly would open a second app window, so this must stay
    // the wrapper path and never process.execPath.
    //
    // Kept as an env var for agent CONVENIENCE and for anything that reads it
    // programmatically — but agent-facing TEXT no longer references it by name:
    // `$HIVE_NODE` is POSIX-only syntax and expands to nothing under cmd.exe /
    // PowerShell, so every such instruction was dead on a Windows floor. Commands
    // we write for an agent to run bake `nodeCommand()`'s absolute path instead.
    env.HIVE_NODE = this.nodeCommand();
    // HOOK-BROKER: loopback must never go through a proxy. Claude refuses an HTTP hook when its
    // proxy settings would route it, and uses the env proxy when one is set.
    env.NO_PROXY = mergeNoProxy(process.env.NO_PROXY ?? process.env.no_proxy);
    env.no_proxy = env.NO_PROXY;
    // Generic light/dark hint for TUIs that paint their own background. The app
    // defaults to light but every agent CLI assumed a dark terminal, so Crush and
    // OpenCode looked pasted into a light window. COLORFGBG is the classic
    // "fg;bg" convention (rxvt/konsole) that lipgloss/termenv fall back to when
    // an OSC 11 query gets no answer. Claude Code gets the same hint through its
    // per-session settings.json (hookSettings); Crush and OpenCode through their
    // per-agent config dirs below. A running TUI does not re-read this: new
    // agents pick up the current theme, running ones keep the one they started with.
    if (opts.theme) env.COLORFGBG = opts.theme === 'dark' ? '15;0' : '0;15';

    const claudeProvider = isClaudeProvider(meta.provider ?? 'claude');

    // Non-hive-aware providers (Antigravity's `agy`, OpenAI's `codex`, xAI's
    // `grok`) don't
    // understand Claude Code's flags (no `--append-system-prompt`, no telemetry,
    // no `--settings`). Instead: (1) the hive identity+protocol rides in as the
    // session's INITIAL prompt — the closest thing to `--append-system-prompt`
    // these CLIs offer (after the first turn the session continues normally); and
    // (2) lifecycle hooks are wired via the preset's `hookBridge` below. Together
    // that makes a Gemini/Codex worker a full hive citizen — live status +
    // Stop→inbox-drain — without Claude installed at all.
    //
    // How the prompt rides in differs by CLI:
    //  - agy takes it under a flag (`agy -i "<prompt>"`) → push [flag, prompt].
    //  - codex/grok take it POSITIONALLY (`codex|grok "<prompt>"`) → push the
    //    bare prompt as a trailing arg (node-pty passes argv literally, so it
    //    arrives as one positional argument after codex's own flags).
    if (!isHiveAwareProvider(meta.provider)) {
      const preset = providerPreset(meta.provider ?? 'claude');
      const flag = preset.initialPromptFlag;
      const prompt = this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath);
      // agy, codex, and grok expose a Claude-style lifecycle-hook surface, so each
      // gets the SAME live status + Stop→inbox-drain Claude does — selected by the
      // preset's `hookBridge`. agy needs a translating shim (its hook stdin/stdout
      // shape differs from Claude's); codex reuses the Claude `cth-hook` shim
      // verbatim (its hook payload + response contract are already Claude-shaped)
      // and is isolated to a per-agent CODEX_HOME so the user's global ~/.codex
      // CONFIG is never mutated. (The credential is a separate question: outside DEV
      // the global auth.json is still linked into that home — see installCodexHooks
      // and F1. Under MUNDER_DEV=1 it is not.) Both share the HIVE_SOCK wiring below.
      const preArgs: string[] = [];
      // Codex: set when the protocol went into its developer_instructions (no positional prompt).
      let developerInstructionsSet = false;
      // Dispatch on the structured bridge descriptor (the foundation's `bridgeOf`
      // derives {kind:'hooks'} from the legacy `hookBridge` for agy/codex, and
      // returns the explicit {kind:'proxy'} for qwen). Two ways a hookless CLI
      // becomes a hive citizen:
      //   - 'hooks' → install a config-file hook shim (agy translator / codex verbatim).
      //   - 'proxy' → spawn a loopback reverse-proxy sidecar that observes the CLI's
      //               LLM traffic and SYNTHESIZES the same HIVE_SOCK payloads.
      const desc = bridgeOf(meta.provider);
      const sock = this.sockPath();
      if (desc && sock) {
        env.HIVE_SOCK = sock;
        const pipeToken = this.hookBroker?.tokenFor?.(meta.id) ?? null;
        if (pipeToken) env.HIVE_HOOK_TOKEN = pipeToken;
        // READS-181: Codex lifecycle hooks use the loopback broker too. Give its
        // ledger helper the same per-spawn capability URL that Claude receives.
        const hookUrl = this.hookBroker?.urlFor(meta.id) ?? null;
        if (hookUrl) env.HIVE_LEDGER_URL = hookUrl.replace('/hook/', '/ledger/');
        // GOD-TERMINAL-CONTROL: the `term` capability URL exists only in god's environment
        // (hygiene; the broker's request-time god check is the boundary).
        if (hookUrl && meta.isGod) env.HIVE_TERM_URL = hookUrl.replace('/hook/', '/term/');
        if (hookUrl && meta.isGod) env.HIVE_CLAIMS_URL = hookUrl.replace('/hook/', '/claims/');
        try {
          if (desc.kind === 'hooks') {
            // The agy and grok bridges write GLOBAL config (~/.gemini/…/hooks.json,
            // ~/.grok/hooks/munder-hive.json) whose socket is THIS process's pipe, so
            // both go through `mayWriteGlobalConfig` — which refuses for a dev build and
            // for any hive that is not the configured one. The refusal lives INSIDE each
            // installer, so a future caller cannot route around it.
            if (desc.shim === 'agy') {
              this.installAgyHooks();
              this.scanForeignHooks(meta.id, 'antigravity', meta.cwd);
              // The statusline lease is checked immediately before every interactive
              // AGY spawn: a user may have replaced it since startup, and then capture
              // stays off for this run rather than being forced back over their choice.
              this.reconcileAgyStatusline();
            }
            else if (desc.shim === 'codex') {
              const configuredCompactLimit = reg.agents[meta.id]?.codexAutoCompactTokenLimit;
              // The registry is operator-editable JSON. Do not let an accidental low or
              // over-window value create an expensive compaction loop or disable compaction.
              // Log once for this spawn so the operator can correct the field without a noisy
              // per-request event.
              if (configuredCompactLimit !== undefined && !isCodexAutoCompactTokenLimitOverride(configuredCompactLimit)) {
                this.appendLog({ kind: 'codex-compact-limit-ignored', agentId: meta.id, value: configuredCompactLimit });
              }
              let claimContext: string | null = null;
              if (preset.systemPromptChannel === 'codex-developer-instructions' && this.codexClaimContext) {
                try { claimContext = await this.codexClaimContext(meta.id); } catch { claimContext = null; }
              }
              const codex = this.installCodexHooks(dir, meta.id, preset.systemPromptChannel === 'codex-developer-instructions' ? HiveManager.codexDeveloperInstructions(prompt, claimContext) : null, codexToolOutputLimitForConfig(opts.codexToolOutputTokenLimit), opts.codexInheritPlugins === true, opts.spawnModel?.launch, configuredCompactLimit, meta.cwd, { codexVersion: opts.codexVersion ?? null, optIns: opts.codexLayerOptIns }, opts.spawnModel?.launchEffort);
              // F1 fail-closed: provisioning refused, so this agent must not start.
              if (codex.refusal) return { args: [], env: {}, refusal: codex.refusal, ...(codex.codexLayerOptIn ? { codexLayerOptIn: codex.codexLayerOptIn } : {}) };
              env.CODEX_HOME = codex.home;
              this.scanForeignHooks(meta.id, 'codex', meta.cwd);
              // installCodexHooks may mint a newer broker token for Codex's MCP
              // config; prefer that same live capability for ledger requests.
              if (codex.mcpUrl) env.HIVE_LEDGER_URL = codex.mcpUrl.replace('/mcp/', '/ledger/');
              // GOD-TERMINAL-CONTROL: env only, never written into Codex's config.toml.
              if (codex.mcpUrl && meta.isGod) env.HIVE_TERM_URL = codex.mcpUrl.replace('/mcp/', '/term/');
              if (codex.mcpUrl && meta.isGod) env.HIVE_CLAIMS_URL = codex.mcpUrl.replace('/mcp/', '/claims/');
              if (codex.developerInstructions) developerInstructionsSet = true;
              // WAKE-SCREEN-GUARD R2-2: no startup update prompt on any Codex argv (fresh and
              // `codex resume` alike: `-c` is a global flag). The same key is in its config.toml.
              preArgs.push('-c', 'check_for_update_on_startup=false');
              // CODEX-TIMER-CALL: curated-plugin startup sync falls through to an unauthenticated
              // outbound archive request after its two 30-second retries. An argv override is
              // higher priority than every generated or project layer, so every hive Codex spawn
              // (including resume, which reuses these args) keeps that feature off.
              preArgs.push('-c', 'features.plugins=false');
              // Codex refuses to run hooks from a config dir without persisted
              // "hook trust" (normally an interactive gate). Our hooks.json is
              // hive-authored inside an isolated CODEX_HOME, so we bypass that gate
              // for this automated spawn — the flag's documented use ("automation
              // that already vets hook sources"). Without it the hooks silently
              // never fire. Must precede the positional prompt.
              preArgs.push('--dangerously-bypass-hook-trust');
              // CODEX-WAKE-161 (a): pin the in-process app-server each agent already runs (no
              // shared background server across agents; silences the "running without the
              // shared background server" notice). CODEX-NODAEMON-HARDENING: fail closed. Only a
              // caller that KNOWS the CLI predates the flag passes false (an older CLI refuses
              // unknown flags). A daemon target spawns git with visible windows, and a resume over
              // it skips the hook-trust bypass for the startup review (a screen nobody answers).
              if (opts.codexNoDaemon !== false) preArgs.push('--no-daemon');
              // CODEX-NODAEMON-HARDENING: codex's startup plugin sync (and the agent's own git) must
              // never raise a credential prompt or a Git Credential Manager window on an unattended
              // floor: a stored credential still works, a missing one fails visibly in the log.
              env.GIT_TERMINAL_PROMPT = '0';
              env.GCM_INTERACTIVE = 'never';
            }
            else if (desc.shim === 'pi') {
              // Pi (earendil-works) has a rich pi.on(event) lifecycle. We drop a
              // bundled extension into a PER-AGENT PI_CODING_AGENT_DIR (so the user's
              // global ~/.pi is never touched) that posts cth-hook-shaped payloads to
              // HIVE_SOCK on tool_call/agent_end and auto-approves tools when the floor
              // is in auto mode. HIVE_AUTO_APPROVE (set in spawnAgentCore from
              // config.autoMode) gates the auto-allow — Pam guardrail #5.
              // LIVE-UNVERIFIED: the exact extension API surface needs BYOK keys to
              // prove; the renderer idle inbox-wake nudge is the guaranteed drain.
              env.PI_CODING_AGENT_DIR = this.installPiHooks(dir);
            }
            else if (desc.shim === 'opencode') {
              // OpenCode (anomalyco/opencode) has no Claude-shaped Stop hook, but its
              // plugin API exposes a real session.idle event (god Decision 1). We drop
              // a bundled plugin into a PER-AGENT OPENCODE config dir that posts
              // HIVE_SOCK payloads on tool.execute.before/after + session.idle — the
              // same Stop→drain semantics, provider-agnostic, no traffic interception.
              // LIVE-UNVERIFIED (plugin auto-load + session.idle firing); the renderer
              // idle inbox-wake nudge is the guaranteed drain fallback.
              env.OPENCODE_CONFIG_DIR = this.installOpenCodePlugin(dir, opts.theme);
            }
            else if (desc.shim === 'gemini') {
              // Point only this worker at a per-agent system settings file so
              // the bridge is trusted and ~/.gemini/settings.json stays untouched.
              env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = this.installGeminiHooks(dir, meta.id);
              this.scanForeignHooks(meta.id, 'gemini', meta.cwd);
            }
            else if (desc.shim === 'grok') {
              this.installGrokHooks();
              this.scanForeignHooks(meta.id, 'grok', meta.cwd);
            }
          } else if (desc.kind === 'proxy') {
            // Stable per-spawn session id, stamped on every synthesized payload so
            // recordSession (registry resume key) and the cost ledger persist.
            const spawnTs = String(Date.now());
            const sessionId = `proxy-${meta.id}-${createHash('sha1').update(root + meta.id + spawnTs).digest('hex').slice(0, 12)}`;
            env.HIVE_PROXY_SESSION = sessionId;
            // The CLI normally reads its upstream base URL from `baseUrlEnv`; capture
            // the user's configured value as the sidecar's UPSTREAM, then point the
            // CLI at the loopback proxy instead. Fall back to the cloud default if
            // the user hasn't set one.
            const upstream = process.env[desc.baseUrlEnv]
              || (desc.api === 'anthropic' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1');
            const port = await this.startProxyBridge(meta.id, { sock, sessionId, api: desc.api, upstream, hookToken: pipeToken });
            // Only redirect the CLI through the proxy if the sidecar actually bound a
            // port. On failure leave routing untouched → the CLI talks to its real
            // upstream directly (degraded: no synthesized hive events, but it still
            // runs). The degradation is logged, not hidden (1e).
            if (port > 0) {
              const loopback = `http://127.0.0.1:${port}`;
              if (meta.provider === 'crush') {
                // Crush has NO base-URL env override, so the generic env-rewrite is a
                // no-op for it. Route it instead via a per-agent CRUSH_GLOBAL_CONFIG
                // whose chosen provider's base_url points at the loopback proxy
                // (installCrushConfig — sibling of installCodexHooks). `upstream`
                // (captured above from the inert sentinel env or cloud default) is the
                // proxy's real target. Per-agent CRUSH_GLOBAL_DATA isolates session
                // state from the user's global ~/.config/crush.
                const crush = this.installCrushConfig(dir, loopback, desc.api, opts.theme);
                env.CRUSH_GLOBAL_CONFIG = dir;
                env.CRUSH_GLOBAL_DATA = crush.data;
              } else {
                env[desc.baseUrlEnv] = loopback;
              }
            }
            else console.error(`[hive] proxy bridge for ${meta.id} did not bind — spawning without hive events`);
          }
        } catch (e) { console.error(`[hive] install ${desc.kind} bridge failed:`, e); }
      }
      // Command hooks share the broker's per-spawn capability with HTTP/MCP. This is set after
      // Codex writes its MCP config because that path may rotate the spawn token.
      const pipeToken = this.hookBroker?.tokenFor?.(meta.id) ?? null;
      if (pipeToken) env.HIVE_HOOK_TOKEN = pipeToken;
      // Inject the protocol text whichever way the CLI accepts it.
      // type-into-tui (Crush): the bare TUI reads a positional as a Cobra subcommand
      // → `Unknown command`. So DROP the positional and hand the protocol back as
      // seedPrompt; the renderer types it into the TUI after boot (ondev-b).
      // AGY-STARTUP-TURN: agy's real system channel. The protocol becomes the SYSTEM prompt of
      // a per-agent custom agent, and agy starts with NO initial prompt, so it comes up idle
      // (an `-i` prompt is a first USER turn, which AGY runs as a task). Refused (dev build,
      // not the live hive) or failed: the initial-prompt path below, as before.
      if (preset.systemPromptChannel === 'agy-custom-agent') {
        const agent = this.installAgyAgent(meta, prompt);
        if (agent) return { args: [...preArgs, '--agent', agent], env };
      }
      // Codex: the protocol is already its developer_instructions (installCodexHooks), so NO
      // positional prompt: `codex` (and `codex resume <sid>`) start without a user turn.
      if (developerInstructionsSet) return { args: [...preArgs], env, startsIdle: true };
      if (preset.seedDelivery === 'type-into-tui') return { args: [...preArgs], env, seedPrompt: prompt };
      // If a provider somehow exposes neither a flag nor a positional prompt, spawn bare.
      if (flag) return { args: [...preArgs, flag, prompt], env };
      if (preset.positionalInitialPrompt) return { args: [...preArgs, prompt], env };
      return { args: preArgs, env };
    }

    // Stage 7A — first-party Claude Code telemetry → the embedded loopback OTLP
    // collector (telemetry.ts). Pure env, no --settings change. Only injected
    // for Claude Code once the collector is up (otelEndpoint set), so telemetry-
    // off installs and non-Claude providers spawn exactly as before.
    if (claudeProvider && this._otelEndpoint) {
      env.CLAUDE_CODE_ENABLE_TELEMETRY = '1';
      env.OTEL_METRICS_EXPORTER = 'otlp';
      env.OTEL_LOGS_EXPORTER = 'otlp';
      env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
      env.OTEL_EXPORTER_OTLP_ENDPOINT = this._otelEndpoint;
      env.OTEL_METRIC_EXPORT_INTERVAL = '5000'; // 5s — near-live without spamming
      env.OTEL_LOGS_EXPORT_INTERVAL = '2000';
      env.OTEL_RESOURCE_ATTRIBUTES = `agent.id=${meta.id},agent.name=${meta.name}`;
    }
    const args: string[] = [];
    if (!claudeProvider) return { args, env };
    // JOB-ENV-IDENTITY: keep every hive agent out of Claude Code's shared background daemon.
    // Parking a session there (agent view, /background, --bg) moves it into ONE daemon whose
    // env belongs to whichever agent started it (live 2026-09-27: Andy's session ran with
    // AGENT_ID=jim, a dead OTel port after a restart, Jim's OTel label). This is the CLI's
    // own switch ("Disable agent view (`claude agents`, `--bg`, /background, the on-demand
    // daemon)"); the per-agent settings file sets disableAgentView too.
    env.CLAUDE_CODE_DISABLE_AGENT_VIEW = '1';
    // TUI-COMPOSER-ALLOWLIST-191: no prompt suggestions. Claude Code draws its guess at the next
    // prompt as text in the empty composer, which the screen gate (shared/tuiComposer.ts) cannot
    // tell from a person's draft, so every wake after a turn would be refused as DRAFT. A hive
    // agent's next prompt comes from its mail, not a guess. The settings file sets it too.
    env.CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION = 'false';

    // READS-PROMPT-TRIM (1.1.83, shared/claudePromptTrim.ts): leave out the tools, skills and
    // claude.ai connectors this role never uses. Env, one argv token and the settings file below,
    // never the injected prompt, so the session fingerprint holds.
    const trim = claudePromptTrimFor({ isGod: meta.isGod }, opts.claudePromptTrim !== false, syncedClaudeSkillNames());
    Object.assign(env, trim.env);
    if (trim.arg) {
      args.push(trim.arg);
      this.appendLog({ kind: 'prompt-trim', agentId: meta.id, arg: trim.arg, env: Object.keys(trim.env), nameOnly: Object.keys(trim.skillOverrides ?? {}).length });
    }

    args.push('--append-system-prompt', this.injectedPrompt(meta, dir, root, opts.semanticMemory ?? false, opts.knowledgeGraph ?? false, opts.kgCliPath));

    // Phase 1 — autonomy: attach lifecycle hooks via --settings (no edits to the
    // user's repo) so the agent reports activity and drains its inbox on Stop.
    const sock = this.sockPath();
    const shim = this.shimPath();
    if (sock && shim) {
      env.HIVE_SOCK = sock;
      const settingsPath = join(dir, 'settings.json');
      // HOOK-BROKER: this spawn's HTTP hook URL (a fresh token), or null -> command hooks.
      const hookUrl = this.hookBroker?.urlFor(meta.id) ?? null;
      const pipeToken = this.hookBroker?.tokenFor?.(meta.id) ?? null;
      if (pipeToken) env.HIVE_HOOK_TOKEN = pipeToken;
      // RULE-FIX-HOOK-NO-MODEL: only zero-token hook types reach the file; the merged layers are warned on.
      this.writeJson(settingsPath, this.guardHookSettings(meta.id, 'claude', settingsPath, withSkillOverrides(this.hookSettings(shim, meta.cwd, opts.mcpDefaults, opts.theme, hookUrl, meta.id) as object, trim)));
      this.scanForeignHooks(meta.id, 'claude', meta.cwd);
      // READS-181 A: the `ledger` command posts to the same broker with this spawn's token.
      if (hookUrl) env.HIVE_LEDGER_URL = hookUrl.replace('/hook/', '/ledger/');
      // GOD-TERMINAL-CONTROL: `term` uses the same token, and only god's environment has the URL.
      if (hookUrl && meta.isGod) env.HIVE_TERM_URL = hookUrl.replace('/hook/', '/term/');
      if (hookUrl && meta.isGod) env.HIVE_CLAIMS_URL = hookUrl.replace('/hook/', '/claims/');
      args.push('--settings', settingsPath);
    }
    return { args, env };
  }

  /** Update the durable job string (hire role) without respawning. Refreshes
   *  registry.json + identity.md so the floor editor and the hive stay aligned. */
  patchAgentRole(id: string, role: string): { ok: boolean; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled' };
    const next = role.trim();
    if (!next) return { ok: false, error: 'empty role' };
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'unknown agent' };
      if (agent.role === next) return { ok: true };
      agent.role = next;
      agent.lastSeen = Date.now();
      this.writeJson(join(root, 'registry.json'), reg);
      writeFileSync(join(this.agentDir(id), 'identity.md'), this.identityText(agent), 'utf8');
      this.appendLog({ kind: 'role', agentId: id, role: next });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * Flip an agent's archived flag and persist the registry. Closing a terminal
   * tab archives the agent (retained + flagged, NOT deleted); a (re)spawn clears
   * it. No-op if the agent isn't registered or the flag is already set the way
   * asked. Best-effort — never throws, so a dying PTY/kill handler can't crash.
   *
   * ZT-I1-MAIL Q32 (god 7048a1 + 0f1672): `reason` is recorded as `archiveReason` (see
   * RegistryAgent). An explicit archive of an agent archived for a non-bouncing reason upgrades
   * the reason; a non-bouncing reason never downgrades an explicit one. Un-archiving clears the
   * reason and moves inbox/.undelivered back into inbox/ and the ledger (restoreUndelivered).
   */
  setArchived(id: string, archived: boolean, reason: ArchiveReason = 'explicit'): void {
    const root = this.root();
    if (!root) return;
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[id];
      // An archived agent's hook token is revoked even when the flag is already set.
      if (archived) this.hookBroker?.revoke(id);
      if (!agent) return;
      if (archived) {
        if (agent.archived === true && (reason !== 'explicit' || archivedForMail(agent))) {
          if (reason === 'explicit') this.setAsideUndelivered(id);   // idempotent re-check
          return;
        }
        agent.archived = true;
        agent.archiveReason = reason;
      } else {
        if (agent.archived !== true && agent.archiveReason === undefined) { this.restoreUndelivered(id); return; }
        agent.archived = false;
        delete agent.archiveReason;
      }
      agent.lastSeen = Date.now();
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'archive', agentId: id, archived, ...(archived ? { reason } : {}) });
      this.emitArchiveChange(id, archived);
      if (!archived) this.restoreUndelivered(id);
      else if (reason === 'explicit') this.setAsideUndelivered(id);
    } catch { /* best-effort — never crash a lifecycle handler */ }
  }

  /**
   * God df70e4 / 016ccd: an EXPLICIT archive sets the agent's unread inbox files aside exactly as
   * the §7.1 step-2 migration does (mailMigration.setAsideUndelivered: the same moveUndelivered and
   * directory-built report; the banner re-shows for new items). Orphan and pty-exit archives move
   * nothing. The agent's ledger is left as it is: its not-acted entries keep their ids, nothing
   * reads pending for an archived agent (no PTY, no wake, no fleet ledger backlog), and the restore
   * gives each file its own name back (restoreUndelivered). Logged; never throws.
   */
  setAsideUndelivered(id: string): number {
    const root = this.root();
    if (!root || !isValidMailId(id)) return 0;
    try {
      const r = setAsideUndelivered(root, id);
      // God db52b8: in the same step, every not-acted ledger entry whose file is now in
      // .undelivered/ is marked set-aside, so a still-live session (an explicit archive without a
      // teardown: the IPC or the voice action) neither surfaces it, nor finds it "missing", nor
      // acts it at its Stop.
      try {
        if (this.mail.hasAgent(id)) {
          const stems = readdirSync(join(root, 'agents', id, 'inbox', UNDELIVERED_DIR)).filter((n) => n.endsWith('.json') && !n.includes('.tmp')).map((n) => n.slice(0, -'.json'.length));
          this.mail.setAside(id, stems, true);
        }
      } catch { /* no .undelivered/ (nothing set aside) */ }
      if (r.moved) this.appendLog({ kind: 'mail-undelivered-set-aside', agentId: id, count: r.moved });
      if (r.errors.length) this.appendLog({ kind: 'mail-undelivered-set-aside-error', agentId: id, errors: r.errors.slice(0, 5) });
      return r.moved;
    } catch (e) {
      try { this.appendLog({ kind: 'mail-undelivered-set-aside-error', agentId: id, error: String(e).slice(0, 300) }); } catch { /* noop */ }
      return 0;
    }
  }

  /**
   * ZT-I1-MAIL Q32 refinement (god 0f1672): a restored agent gets back the mail the §7.1 step-2
   * migration set aside in inbox/.undelivered/: each file returns to inbox/ (a name already taken
   * in inbox/, .done/ or the ledger gets `<stem>.N`) and enters the ledger as delivered
   * (`reason:"undelivered-restored"`), so a 1.1.74 archive that was really a crash loses nothing.
   * The ledger is touched FIRST, so the §7.1 first-touch import can never take the returned files
   * for legacy mail. Idempotent (an empty or missing .undelivered/ is a no-op), logged
   * `mail-undelivered-restored`; the restored items leave the undelivered report. Never throws.
   */
  restoreUndelivered(id: string): string[] {
    const root = this.root();
    if (!root || !isValidMailId(id)) return [];
    try {
      if (!existsSync(join(root, 'agents', id, 'inbox', UNDELIVERED_DIR))) return [];
      if (!this.mail.hasAgent(id)) return [];
      this.mail.ledger(id);
      // df70e4: a NOT-acted entry of the same stem is this very message (set aside by an explicit
      // archive after 1.1.75): it takes its name back and its entry is reused; an acted one is not.
      const moved = restoreUndeliveredFiles(root, id, (stem) => this.mail.entry(id, stem)?.state === 'acted');
      if (!moved.length) return [];
      // God db52b8: the returned entries are no longer set aside.
      this.mail.setAside(id, moved.map((m) => m.id), false);
      const ids = this.mail.admitRestored(id, moved.map((m) => m.id));
      // An entry still surfacing/surfaced from before the archive goes back to delivered (re-shown).
      const open = moved.map((m) => m.id).filter((m) => { const st = this.mail.entry(id, m)?.state; return st === 'surfacing' || st === 'surfaced'; });
      if (open.length) this.mail.redeliver(id, open, 'undelivered-restored');
      try { dropUndeliveredItems(root, id, moved.map((m) => m.file)); } catch { /* the report is informational */ }
      this.appendLog({ kind: 'mail-undelivered-restored', agentId: id, count: moved.length, ids: moved.map((m) => m.id).slice(0, 50) });
      return ids;
    } catch (e) {
      try { this.appendLog({ kind: 'mail-undelivered-restore-error', agentId: id, error: String(e).slice(0, 300) }); } catch { /* noop */ }
      return [];
    }
  }

  /**
   * Change an agent's display name without changing its durable identity.
   * The registry key, agent directory, session id, and every mailbox path remain
   * keyed by `id`; only the human-facing name is updated.
   *
   * The in-memory fleet snapshot (the one god's roster is injected from) is patched
   * in the same operation and republished, so god's next prompt receives the new
   * name immediately rather than waiting for the periodic fleet refresh.
   */
  /**
   * Put an agent on hold, or take it off, and tell Michael immediately.
   *
   * The in-memory fleet snapshot is patched in the same operation (and republished)
   * for the same reason `renameAgent` does it: god's roster is injected from that
   * snapshot on its next prompt, and waiting up to 8s for the periodic refresh means
   * one more dispatch can still land on someone the human has just claimed.
   * UI-CRAWL fix (Andy M1): never a read-modify-write of fleet.json on disk: the
   * roster no longer reads the file, and a sync RMW raced the async publish.
   */
  setAgentHold(id: string, hold: boolean): { ok: boolean; onHold?: boolean; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'Agent not found' };
      if (!!agent.onHold === hold) return { ok: true, onHold: hold };

      agent.onHold = hold;
      this.writeJson(join(root, 'registry.json'), reg);
      this.patchFleetAgent(id, (row) => { row.onHold = hold; });
      this.appendLog({ kind: 'agent-hold', id, onHold: hold });
      return { ok: true, onHold: hold };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  renameAgent(id: string, name: string): { ok: boolean; name?: string; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, error: 'hive disabled (no harnessHome)' };

    const nextName = name.trim();
    if (!nextName) return { ok: false, error: 'Name is required' };

    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[id];
      if (!agent) return { ok: false, error: 'Agent not found' };
      if (agent.name === nextName) return { ok: true, name: nextName };

      const previousName = agent.name;
      agent.name = nextName;
      this.writeJson(join(root, 'registry.json'), reg);

      // The snapshot may not exist yet (nothing published): the first periodic publish
      // then carries the registry's name. When it does, keep its display name in
      // lockstep with the registry so rosterContext() is fresh.
      this.patchFleetAgent(id, (row) => { row.name = nextName; });

      this.appendLog({ kind: 'rename', agentId: id, previousName, name: nextName });
      return { ok: true, name: nextName };
    } catch {
      return { ok: false, error: 'Could not rename agent' };
    }
  }

  /**
   * Persist the agent's Claude Code session_id (Lane A #6.6a). Captured from hook
   * payloads; written only when it actually changes (a new session), so this is a
   * no-op on the vast majority of hook events. The id is the `--resume` key for
   * idempotent resume after a crash/restart AND the accounting/dedup key for cost
   * samples. Best-effort — never throws into a hook handler.
   */
  recordSession(agentId: string, sessionId: string, source: 'hook' | 'sample' = 'hook'): void {
    const root = this.root();
    if (!root || !sessionId) return;
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[agentId];
      if (!agent) return; // unknown agent → no write
      const hookIds = agent.hookSessionIds ?? [];
      if (this.retiredSessions.get(agentId)?.has(sessionId)) return; // SESSION-PROMPT-ROTATION
      // SESSION-PROMPT-ROTATION: a session this process started (not the one it resumed) is
      // stamped with the process's prompt fingerprint, once, from its own hook.
      const note = this.spawnPrompt.get(agentId);
      const stamp = source === 'hook' && note && note.resumedSid !== sessionId && !agent.sessionPrompts?.[sessionId] ? note.fp : null;
      if (source === 'sample') {
        // SESSION-CROSSWIRE: the OTel sample's agent.id label is not proof of ownership.
        // Claude Code background jobs report under the resource attributes of whichever
        // agent's process hosts them, so the sample carried Andy's live session as
        // Jim's. The sample may not replace a key this agent's own hooks wrote, nor take
        // an id another agent claims.
        if (agent.sessionId === sessionId) return;
        if (agent.sessionId && agent.sessionSource === 'hook') return;
        if (sessionClaimedByOther(reg, agentId, sessionId)) return;
      } else if (!stamp && agent.sessionId === sessionId && agent.sessionSource === 'hook' && hookIds.includes(sessionId)) {
        return; // unchanged and already owned → no write (the common hook case)
      }
      const changed = agent.sessionId !== sessionId;
      if (changed) {
        // START-FIXES-163 (1): keep the id this one replaces. If the new key later turns
        // out to have no transcript, the next spawn resumes this one instead of silently
        // starting fresh (index.ts, the Claude resume block).
        if (agent.sessionId) agent.previousSessionId = agent.sessionId;
        agent.sessionId = sessionId;
      }
      agent.sessionSource = source;
      if (source === 'hook' && !hookIds.includes(sessionId)) agent.hookSessionIds = [...hookIds, sessionId].slice(-HOOK_SESSION_IDS_CAP);
      if (stamp) agent.sessionPrompts = withSessionStamp(agent.sessionPrompts, sessionId, stamp);
      agent.lastSeen = Date.now();
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      if (changed) this.appendLog({ kind: 'session', agentId, sessionId, source });
    } catch { /* best-effort — never crash a hook handler */ }
  }

  /** SESSION-CROSSWIRE: does another agent claim `sessionId`? The resume guard. */
  sessionClaimedByOther(agentId: string, sessionId: string): boolean {
    return sessionClaimedByOther(this.registry(), agentId, sessionId);
  }

  /** SESSION-CROSSWIRE: session id → the agent whose own hooks reported it. Cost
   *  attribution follows this, not the OTel agent.id label. */
  hookSessionOwners(): Map<string, string> {
    const owners = new Map<string, string>();
    for (const [id, a] of Object.entries(this.registry().agents)) {
      for (const sid of a.hookSessionIds ?? []) owners.set(sid, id);
    }
    return owners;
  }

  /**
   * Claude status-line model (kept for its callers): `appDefault` is the model a Claude agent runs
   * when nothing is requested, so a pre-MODEL-PINBACK entry keeps the old rule (pin a divergence
   * from the default, clear it on a return). See observeLiveModel.
   */
  recordModel(agentId: string, model: string, appDefault: string | undefined, effort?: string | null): void {
    this.observeLiveModel(agentId, 'claude', model, { fallbackBaseline: appDefault, effort });
  }

  /**
   * MODEL-PINBACK G2: one live-model observation from a provider bridge. Pins a user's in-TUI
   * switch (and clears it on a return to the requested model) per src/shared/modelPin.ts. The
   * entry must be of `provider`: a bridged provider's display model never becomes another
   * provider's CLI argument. Writes the registry only when something changed.
   */
  observeLiveModel(
    agentId: string,
    provider: 'claude' | 'codex' | 'antigravity',
    model: string,
    opts: { observedAt?: number; fallbackBaseline?: string; effort?: string | null } = {}
  ): void {
    const root = this.root();
    if (!root || !model.trim()) return;
    const now = Date.now();
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[agentId];
      if (!agent || (agent.provider ?? 'claude') !== provider) return;
      const before = agent.model;
      const beforeFrom = agent.modelPinnedFrom;
      const beforeEffort = agent.modelEffort;
      const fromEffort = agent.liveEffort ?? agent.launchEffort ?? null;
      // What the live model moved FROM: the last live model of this process, else its launch
      // model (for a pre-MODEL-PINBACK entry, the previous pin).
      const from = agent.liveModel ?? agent.launchModel ?? before ?? null;
      // USER OR AUTO: did HUMAN input reach this agent's pty since the previous observation (or
      // since launch)? Unknown (no source wired, no live pty) is not proof of a human: 'auto'.
      const at = Math.min(opts.observedAt ?? now, now);
      const human = this.humanInputAt?.(agentId);
      const observed = this.modelObservedAt.get(agentId);
      let since = observed ?? agent.launchedAt ?? 0;
      let humanInputSince = typeof human === 'number' && human > since;
      // MODEL-NOT-KEPT-191 F2 (Jim): AGY reports after EVERY render, so the marker is when the
      // CURRENT value was first seen, and a picker-closing render still showing the old model
      // cannot pass the person's Enter. The key must also be within AGY_HUMAN_SWITCH_GRACE_MS of
      // the switch tick, with no turn started since it: a plan-limit fallback follows a prompt
      // Enter and a PreInvocation, a model pick follows neither. A process's first observation
      // is never the person's (AGY reports its stored model before `--model` applies).
      const agy = provider === 'antigravity';
      const value = `${model.trim()}\u0000${opts.effort ?? ''}`;
      const turnAt = agy ? this.turnStartedAt.get(agentId) : undefined;
      if (agy) {
        // No observation yet: the window start is Infinity, so the first report is never USER.
        since = Math.max(observed ?? Infinity, at - HiveManager.AGY_HUMAN_SWITCH_GRACE_MS);
        humanInputSince = typeof human === 'number' && human > since && !(turnAt !== undefined && turnAt >= human);
      }
      const r = applyLiveModel(agent, model, { ...opts, independentEffortPin: provider === 'claude', humanInputSince });
      // M1: the window marker is the observation's OWN time (a Codex turn_context's stamp; capped
      // at now, since a stamp is never in the future), never the reading hook's clock, and it
      // only moves forward. Re-reading the previous turn's turn_context at UserPromptSubmit must
      // not move it past the person's `/model` keys. F2: on AGY it moves only on a new value.
      if (r.action !== 'stale' && r.action !== 'unknown-launch' && (!agy || observed === undefined || this.modelObservedValue.get(agentId) !== value)) {
        if (at > (observed ?? -Infinity)) this.modelObservedAt.set(agentId, at);
        if (agy) this.modelObservedValue.set(agentId, value);
      }
      if (!r.changed) return;
      agent.lastSeen = now;
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      // Jim SHOULD-FIX: an automatic CLI fallback (a plan-limit Opus->Sonnet switch, or a Codex/AGY
      // equivalent reported as the live model) cannot be told apart from a user's /model, and it
      // pins too. Every pin and every clear is therefore logged with its source, so a pin can be
      // traced to the observation that made it. No expiry: that is the Human's decision.
      const evidence = HiveManager.MODEL_EVIDENCE[provider];
      // M2: the effort is on the row only when the CLI reports one.
      const effortCols = agent.modelEffort !== undefined || fromEffort !== null ? { effort: agent.modelEffort ?? null, fromEffort } : {};
      if (agent.model !== undefined && (agent.model !== before || agent.modelPinnedFrom !== beforeFrom || agent.modelEffort !== beforeEffort)) {
        // MODEL-NOT-KEPT-191 F3: the window that decided user/auto, so a row can be checked
        // against the keys: the last HUMAN input, the window start, and (AGY) the last turn start.
        const windowCols = { humanAt: typeof human === 'number' ? human : null, since: Number.isFinite(since) ? since : null, ...(agy ? { turnAt: turnAt ?? null } : {}) };
        this.appendLog({ kind: 'model-pinned', agentId, provider, source: agent.modelPinSource ?? null, from, to: agent.model, requested: agent.requestedModel ?? null, evidence, ...effortCols, ...windowCols });
      } else if (agent.model === undefined && before !== undefined) {
        this.appendLog({ kind: 'model-pin-cleared', agentId, provider, pinned: before, from, to: model.trim(), requested: agent.requestedModel ?? null, evidence });
      }
    } catch { /* best-effort - never crash a status line or a hook */ }
  }

  /** MODEL-PINBACK user/auto: when a live model was last observed per agent (in memory; a new
   *  process starts from its launch time). */
  private modelObservedAt = new Map<string, number>();
  /** MODEL-NOT-KEPT-191 F2: the AGY value (model, effort) the marker belongs to. */
  private modelObservedValue = new Map<string, string>();
  /** MODEL-NOT-KEPT-191 F2: when each agent's latest turn started (AGY: a PreInvocation, or a
   *  status tick leaving idle). In memory, cleared at spawn like the marker. */
  private turnStartedAt = new Map<string, number>();
  noteTurnStart(agentId: string, at = Date.now()): void {
    if (at > (this.turnStartedAt.get(agentId) ?? -Infinity)) this.turnStartedAt.set(agentId, at);
  }
  /** MODEL-NOT-KEPT-191 F2 (Jim): the outer bound between the person's key and the AGY tick that
   *  shows the switch. The tick follows the picker's Enter within a render or two. */
  static readonly AGY_HUMAN_SWITCH_GRACE_MS = 10_000;
  /** SESSION-PROMPT-ROTATION: per agent, the prompt fingerprint of its CURRENT process and the
   *  session that process resumed (null = it started fresh). A session this process opens other
   *  than the resumed one was started with that prompt, so its first hook stamps it. */
  private spawnPrompt = new Map<string, { fp: string; resumedSid: string | null }>();
  /** Session ids retired by a Start fresh or a rotation: a late hook from the old process may
   *  not write them back as the resume key. In memory; a restart has no old process left. */
  private retiredSessions = new Map<string, Set<string>>();
  /** MODEL-PINBACK user/auto: when HUMAN- or GOD-origin input last reached the agent's live pty
   *  (main wires this to PtyManager.lastHumanInputAt; a god `term` switch is deliberate, so it is
   *  'user'). Unset = never a human: every pin is 'auto'. */
  private humanInputAt: ((agentId: string) => number | undefined) | null = null;
  setHumanInputSource(fn: ((agentId: string) => number | undefined) | null): void { this.humanInputAt = fn; }

  /** MODEL-PINBACK: which observation a live model came from (the `evidence` of a pin log row). */
  static readonly MODEL_EVIDENCE: Readonly<Record<'claude' | 'codex' | 'antigravity', 'status-line' | 'rollout-turn_context' | 'agy-statusline'>> = {
    claude: 'status-line',
    codex: 'rollout-turn_context',
    antigravity: 'agy-statusline'
  };

  /** MODEL-PINBACK: record a spawn's requested/launch model on its (about to be written) entry.
   *  A pin that no longer applies (the picker changed the request since) is dropped here. */
  private recordLaunchModel(entry: ModelPinFields, agentId: string, spawn: { requested?: string; launch?: string; requestedEffort?: string; launchEffort?: string; defaultEffort?: string }, provider?: string): void {
    const requested = spawn.requested?.trim() || undefined;
    const launch = spawn.launch?.trim() || undefined;
    const requestedEffort = normEffort(spawn.requestedEffort);
    const launchEffort = normEffort(spawn.launchEffort);
    const changedClaudeLaunch = provider === 'claude' && !!entry.launchModel && !!launch
      && entry.launchModel.trim().toLowerCase() !== launch.toLowerCase();
    const resolved = resolveSpawnModel(entry, requested, requestedEffort);
    if (resolved.dropPin) {
      this.appendLog({
        kind: 'model-pin-dropped', agentId, reason: resolved.dropReason ?? null, source: entry.modelPinSource ?? null, pinned: entry.model ?? null, from: entry.modelPinnedFrom ?? null, requested: requested ?? null,
        ...(entry.modelEffort !== undefined || requestedEffort !== undefined ? { pinnedEffort: entry.modelEffort ?? null, requestedEffort: requestedEffort ?? null } : {})
      });
      delete entry.model;
      delete entry.modelPinnedFrom;
      delete entry.modelPinSource;
      delete entry.modelEffort;
      delete entry.modelPinnedFromEffort;
    }
    this.modelObservedAt.delete(agentId);
    this.modelObservedValue.delete(agentId);
    this.turnStartedAt.delete(agentId);
    if (requested) entry.requestedModel = requested; else delete entry.requestedModel;
    if (launch) entry.launchModel = launch; else delete entry.launchModel;
    delete entry.liveModel;
    // M2: the effort side of the same record. A spawn that names no effort (AGY or an older caller)
    // leaves no effort fields behind; Claude/Codex carry their explicit CLI effort here.
    if (requestedEffort) entry.requestedEffort = requestedEffort; else delete entry.requestedEffort;
    if (launchEffort) entry.launchEffort = launchEffort; else delete entry.launchEffort;
    if (changedClaudeLaunch) {
      // A learned Claude default belongs to one model; a new app default must be allowed to
      // establish its own baseline on the first status line.
      delete entry.defaultEffort;
      delete entry.defaultEffortModel;
    }
    const defaultEffort = changedClaudeLaunch ? undefined : normEffort(spawn.defaultEffort);
    if (defaultEffort) entry.defaultEffort = defaultEffort; else delete entry.defaultEffort;
    delete entry.liveEffort;
    entry.launchedAt = Date.now();
  }

  /**
   * AGENT-MODEL-NOT-KEPT M3: the Human says an 'auto' pin was theirs ("keep this model"). The pin
   * becomes a 'user' pin, so the next spawn keeps it (while the picker is unchanged). Returns
   * false when there is no auto pin to keep. Logged as `model-pin-kept`.
   */
  keepModelPin(agentId: string): boolean {
    const root = this.root();
    if (!root) return false;
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[agentId];
      if (!agent?.model || agent.modelPinSource !== 'auto') return false;
      agent.modelPinSource = 'user';
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'model-pin-kept', agentId, pinned: agent.model, effort: agent.modelEffort ?? null, requested: agent.requestedModel ?? null });
      return true;
    } catch { return false; }
  }

  /** M2: the reasoning effort a Codex agent gets when nothing is picked or pinned: the seed's
   *  top-level `model_reasoning_effort` (the user's ~/.codex/config.toml, read only). */
  codexSeedEffort(): string | undefined {
    try {
      const seed = join(homedir(), '.codex', 'config.toml');
      return existsSync(seed) ? normEffort(codexTopLevelString(readFileSync(seed, 'utf8'), CODEX_EFFORT_KEY)) : undefined;
    } catch { return undefined; }
  }

  /** The last known session_id for an agent, or undefined. Used to build a
   *  `claude --resume <id>` spawn so a restarted agent resumes its thread. */
  lastSession(agentId: string): string | undefined {
    return this.registry().agents[agentId]?.sessionId;
  }

  /** SESSION-PROMPT-ROTATION: the prompt fingerprint session `sessionId` was started with, or
   *  undefined (a session from before 1.1.76, or one never stamped). */
  sessionPromptStamp(agentId: string, sessionId: string): string | undefined {
    return this.registry().agents[agentId]?.sessionPrompts?.[sessionId];
  }

  /**
   * SESSION-PROMPT-ROTATION: the fingerprint of the NORMALISED prompt this agent gets now, and
   * its variant key (provider|mail mode|role), which selects the build-time 1.1.75 stamp for a
   * session recorded before stamps existed. The normalisation is the canonical render of
   * injectedPrompt; what it fixes is listed on CANONICAL_PROMPT (sessionRotation.ts).
   */
  sessionPromptFingerprint(meta: AgentMeta): { fp: string; variant: string; legacyBlock: 'mail-channel-override' | 'spawn-toggle-changed' | null } {
    const mailMode = this.promptMailMode(meta);
    const text = this.injectedPrompt(meta, '', '', false, false, undefined, { mailMode, claimWriter: this.claimLedgerLevel?.(meta.id) === 'writer' });
    // Creed R3: the build-time 1.1.75 stamp assumes the session was spawned with TODAY's variant.
    // A mail channel override, or god's spawn toggle away from its 1.1.75 default (off), may have
    // changed that since the 1.1.75 launch, so such a session is not legacy-stamped: it rotates.
    let override: unknown = null;
    try { override = this.mail.channelOverride(meta.id); } catch { override = null; }
    const legacyBlock = override ? 'mail-channel-override' as const
      : meta.isGod && this.orchestratorMaySpawn() ? 'spawn-toggle-changed' as const
      : null;
    return {
      legacyBlock,
      fp: canonicalPromptFingerprint(text),
      variant: promptVariant(meta.provider ?? 'claude', mailMode, meta.isGod ? (this.orchestratorMaySpawn() ? 'god+spawn' : 'god') : meta.isAssistant ? 'assistant' : 'worker')
    };
  }

  /** SESSION-PROMPT-ROTATION: stamp an UNSTAMPED session (a 1.1.75-era one, with the build-time
   *  1.1.75 fingerprint). Never overwrites a stamp. Returns whether it wrote. */
  stampSession(agentId: string, sessionId: string, fp: string): boolean {
    const root = this.root();
    if (!root || !sessionId || !fp) return false;
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[agentId];
      if (!agent || agent.sessionPrompts?.[sessionId]) return false;
      agent.sessionPrompts = withSessionStamp(agent.sessionPrompts, sessionId, fp);
      this.atomicWriteJson(join(root, 'registry.json'), reg);
      return true;
    } catch { return false; }
  }

  /** SESSION-PROMPT-ROTATION: note the prompt fingerprint of the process just spawned for
   *  `agentId`, and the session it resumed (null = fresh). A null fp forgets the note. */
  noteSpawnPrompt(agentId: string, fp: string | null, resumedSid: string | null): void {
    if (fp) this.spawnPrompt.set(agentId, { fp, resumedSid });
    else this.spawnPrompt.delete(agentId);
  }

  /** SESSION-PROMPT-ROTATION: a late hook from an old process may not bring `sessionId` back. */
  retireSession(agentId: string, sessionId: string): void {
    if (!sessionId) return;
    const set = this.retiredSessions.get(agentId) ?? new Set<string>();
    set.add(sessionId);
    this.retiredSessions.set(agentId, set);
  }

  /**
   * SESSION-PROMPT-ROTATION "Start fresh": drop the agent's resume key so its next spawn starts
   * a new conversation (the supported form of fresh-start-175.cjs `clear <id>`). Removes
   * sessionId, previousSessionId and sessionSource; keeps hookSessionIds (ownership) and the
   * stamps. The dropped ids are retired so a straggling hook cannot restore them. Identity,
   * memory.md, inbox and mail ledger are keyed by agent id and are untouched.
   */
  clearSession(agentId: string, reason: string): { ok: boolean; cleared: string[]; error?: string } {
    const root = this.root();
    if (!root) return { ok: false, cleared: [], error: 'The hive is not enabled.' };
    try {
      const reg = this.registryForMutation();
      const agent = reg.agents[agentId];
      if (!agent) return { ok: false, cleared: [], error: `Unknown agent: ${agentId}` };
      const cleared = [agent.sessionId, agent.previousSessionId].filter((s): s is string => typeof s === 'string' && !!s);
      for (const s of cleared) this.retireSession(agentId, s);
      const had = 'sessionId' in agent || 'previousSessionId' in agent || 'sessionSource' in agent;
      delete agent.sessionId;
      delete agent.previousSessionId;
      delete agent.sessionSource;
      if (had) this.atomicWriteJson(join(root, 'registry.json'), reg);
      this.appendLog({ kind: 'session-fresh', agentId, reason, cleared });
      return { ok: true, cleared };
    } catch (e) {
      return { ok: false, cleared: [], error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** The session id `lastSession` replaced, or undefined. The resume fallback when
   *  the last id has no transcript on disk (START-FIXES-163 (1)). */
  previousSession(agentId: string): string | undefined {
    return this.registry().agents[agentId]?.previousSessionId;
  }

  /** The per-agent pinned model (a live in-TUI switch), if any. */
  lastModel(agentId: string): string | undefined {
    return this.registry().agents[agentId]?.model;
  }

  /** Claude Code settings that route every relevant hook through the shim, plus
   *  (W3) the default MCP bundle merged into this PER-SESSION settings file. cwd
   *  scopes the filesystem/git servers; cfg (the consent map) gates which servers
   *  are written. Claude-only — this is invoked solely on the Claude spawn path. */
  private hookSettings(shim: string, cwd: string, cfg: McpDefaultsMap, theme?: 'light' | 'dark', hookUrl: string | null = null, agentId?: string): unknown {
    // Bundled node, NOT bare `node` — see nodeLauncherPath(). Claude runs each of
    // these through `sh -c` with a stripped PATH, where `node` is often absent.
    // JOB-ENV (SessionStart): the agent id rides in the command itself, from this per-agent
    // file, because a background job's env can belong to another agent (hookShimArgs).
    const cmd = this.nodeRun(shim, ...hookShimArgs(agentId));
    const entry = (matcher?: string) => ({
      ...(matcher ? { matcher } : {}),
      hooks: [{ type: 'command', command: cmd }]
    });
    // CL-M4-BRIEFING-BUDGET C: a SECOND SessionStart entry carries the claims working set alone.
    // Claude Code spills each hook output past 10,000 chars, so a separate entry gets its own room
    // beside the 9,500 joined bundle (C1). A command, as SessionStart runs no HTTP hooks.
    const briefing = { hooks: [{ type: 'command', command: this.nodeRun(shim, ...hookShimArgs(agentId), '--part', 'briefing') }] };
    // S1 (Jim): the main SessionStart entry says "my settings carry the briefing entry", so the
    // server decides from the settings IN FORCE: an older file (no mark) keeps it in the bundle.
    const sessionBundle = { hooks: [{ type: 'command', command: this.nodeRun(shim, ...hookShimArgs(agentId), '--part', 'bundle') }] };
    // HOOK-BROKER: with the broker up, a hook is a POST to the in-process HookServer (0
    // processes). SessionStart stays a command (Claude does not run HTTP hooks for it), and
    // so does the status line. An event is EITHER http OR command, never both. With no URL
    // this function's output is byte-identical to before.
    const hook = (matcher?: string) => hookUrl
      ? { ...(matcher ? { matcher } : {}), hooks: [{ type: 'http', url: hookUrl, timeout: HOOK_HTTP_TIMEOUT_S }] }
      : entry(matcher);
    // 1.1.53 AV R1: with the broker up (on Windows), the status line is a sourced builtins-only
    // script that POSTs to the broker: 0 processes per refresh instead of ~5 (incl. Electron as
    // Node). The status line cannot simply go: it is the only source of the subscription's
    // rate_limits (the capacity seam), the model and the exact context window.
    const statusParts = brokerUrlParts(hookUrl);
    const statusScript = statusParts ? this.writeClaudeStatusScript() : null;
    const statusCommand = statusParts && statusScript ? claudeStatusCommand(statusScript, statusParts) : `${cmd} --status`;
    const mcpServers = this.buildDefaultMcpServers(cwd, cfg);
    return {
      // Match the TUI's truecolor palette to the harness terminal theme —
      // PER SESSION, so the user's global Claude theme (their own terminals
      // outside the app) is never touched.
      //
      // 'auto', not the literal light/dark. Pinning the value matched the theme at
      // SPAWN and then ignored every change: Claude Code supports DEC 2031 theme
      // notifications, but a pinned theme has nothing to reconsider, so flipping
      // the app left a running agent painting its message blocks in the old
      // palette (black highlight on a cream terminal). 'auto' is the value that
      // listens. The terminal reports the current theme the moment the CLI enables
      // 2031, so startup still matches without pinning anything.
      ...(theme ? { theme: 'auto' } : {}),
      // JOB-ENV-IDENTITY: no agent view / background daemon for a hive agent (see the
      // CLAUDE_CODE_DISABLE_AGENT_VIEW spawn env; this is the settings form of the same switch).
      disableAgentView: true,
      // CLAUDE-JSON-WIPE: the bypass-mode warning gates, per session (the CLI reads them from
      // flagSettings), so an agent still starts clean when the user's global settings.json does
      // not parse and ensureClaudePermissionsAccepted refuses to touch it.
      skipDangerousModePermissionPrompt: true,
      skipAutoPermissionPrompt: true,
      // TUI-COMPOSER-ALLOWLIST-191: the settings form of CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false.
      promptSuggestionEnabled: false,
      // W3 — default skills/MCP bundle. Written into the PER-SESSION settings file
      // only (never ~/.claude), so the user's own MCP servers are never clobbered;
      // Claude merges this additively. Omitted entirely when empty so a settings
      // file with no enabled servers is unchanged from before.
      ...(Object.keys(mcpServers).length ? { mcpServers } : {}),
      // The status line gets the session status JSON after every response —
      // including context_window.{total_input_tokens,context_window_size},
      // the only clean programmatic source for the session's REAL context
      // window. The shim prints a compact in-terminal gauge and forwards the
      // payload to the harness (agent-card context gauge, exact limit).
      statusLine: { type: 'command', command: statusCommand, padding: 0 },
      hooks: {
        Stop: [hook()],
        // ZT-I1-MAIL §11.4: an API error (rate_limit, overloaded, server_error, max_output_tokens)
        // ends the turn with StopFailure instead of Stop: the mail epoch closes as abnormal.
        StopFailure: [hook()],
        SubagentStop: [hook()],
        PreToolUse: [hook('*')],
        PostToolUse: [hook('*')],
        // HEAVY-JOB-SERIALIZE (Jim MF1): a FAILED tool call (e.g. a test suite exiting 1) fires
        // PostToolUseFailure, not PostToolUse; without it a heavy job's slot would never be freed
        // by its own call. (Claude Code 2.1.283 has this event.)
        PostToolUseFailure: [hook('*')],
        UserPromptSubmit: [hook()],
        Notification: [hook()],
        SessionStart: [sessionBundle, briefing],
        // #5C: surface mid-`/compact` so an agent boxing up its context reads as
        // 'compacting' on the floor instead of looking frozen.
        PreCompact: [hook()],
        PostCompact: [hook()]
      }
    };
  }

  /**
   * W3 — build the per-agent `mcpServers` map from the default catalog. Includes a
   * server only when it's enabled (catalog ∩ consent), scopes filesystem/git to the
   * agent cwd (never whole-disk), and namespaces every id `munder-<id>` so a server
   * of the same name in the user's own ~/.claude is never clobbered. A write/secret
   * server is included ONLY on an explicit `enabled:true` consent — never via a
   * default — so a malformed/partial config can't silently arm a keyed server.
   */
  private buildDefaultMcpServers(
    cwd: string,
    cfg: McpDefaultsMap
  ): Record<string, { command: string; args: string[]; env?: Record<string, string> }> {
    const out: Record<string, { command: string; args: string[]; env?: Record<string, string> }> = {};
    for (const e of MCP_CATALOG) {
      const consented = cfg?.[e.id]?.enabled;
      const enabled = consented ?? e.defaultEnabled;
      if (!enabled) continue;
      // Defense-in-depth: a write/secret server requires an EXPLICIT opt-in; it can
      // never ride in on a default (the catalog already ships these OFF, but this
      // guards a hand-edited/partial mcpDefaults map too).
      if (e.tier !== 'safe-readonly' && consented !== true) continue;
      // Replace the `<cwd>` placeholder (filesystem/git) with the agent cwd at merge
      // time so these stay strictly workspace-scoped.
      const args = e.spec.args.map((a) => (a === '<cwd>' ? cwd : a));
      out[`munder-${e.id}`] = {
        command: e.spec.command,
        args,
        ...(e.spec.env ? { env: e.spec.env } : {})
      };
    }
    return out;
  }

  /**
   * W3 — refresh an agent's bundled skills from the app-resources `skills/` dir.
   * Mirrors `identity.md`: overwritten every spawn so the shipped safe set tracks
   * the app. Best-effort and fully tolerant — a missing/empty source dir is a no-op
   * (Kevin populates the resource dir in lp-manifest), and any IO error is swallowed
   * so skill provisioning can never block a spawn.
   */
  private copyBundledSkills(srcDir: string, destDir: string): void {
    try {
      if (!existsSync(srcDir)) return;
      const copyTree = (from: string, to: string): void => {
        const entries = readdirSync(from, { withFileTypes: true });
        if (!entries.length) return;
        mkdirSync(to, { recursive: true });
        for (const ent of entries) {
          const s = join(from, ent.name);
          const d = join(to, ent.name);
          if (ent.isDirectory()) copyTree(s, d);
          else if (ent.isFile()) copyFileSync(s, d);
        }
      };
      copyTree(srcDir, destDir);
    } catch (e) { console.error('[hive] copyBundledSkills failed:', e); }
  }

  /**
   * W1 — start a proxy-bridge sidecar for a hookless proxy-tier agent (qwen).
   * Spawns `<root>/bin/hive-proxy.cjs` under Node, which binds a loopback port and
   * reports it back as a one-line `{"port":N}` on stdout. Resolves the bound port
   * (or 0 on failure, so the caller degrades gracefully without redirecting the
   * CLI). Idempotent: any prior sidecar for the agent is killed first, so a respawn
   * never leaks a listener. Tracked in `proxyChildren` for teardown.
   */
  private startProxyBridge(
    agentId: string,
    cfg: { sock: string; sessionId: string; api: 'openai' | 'anthropic'; upstream: string; hookToken: string | null }
  ): Promise<number> {
    this.stopProxyBridge(agentId);
    const script = this.proxyShimPath();
    if (!script) return Promise.resolve(0);
    return new Promise<number>((resolve) => {
      let settled = false;
      const settle = (port: number): void => { if (!settled) { settled = true; resolve(port); } };
      let child: ChildProcess;
      try {
        child = spawn(process.execPath, [script], {
          env: {
            ...process.env,
            // Run the .cjs under Electron's bundled Node, not as a second app window.
            ELECTRON_RUN_AS_NODE: '1',
            HIVE_SOCK: cfg.sock,
            HIVE_HOOK_TOKEN: cfg.hookToken ?? '',
            AGENT_ID: agentId,
            UPSTREAM_BASE_URL: cfg.upstream,
            HIVE_PROXY_SESSION: cfg.sessionId,
            HIVE_PROXY_API: cfg.api
          },
          // Read the port line from stdout; never inherit stdio (the sidecar must
          // never write into the agent's terminal or leak request bodies to a log).
          stdio: ['ignore', 'pipe', 'ignore']
        });
      } catch (e) {
        console.error(`[hive] startProxyBridge spawn failed for ${agentId}:`, e);
        return settle(0);
      }
      this.proxyChildren.set(agentId, child);
      let buf = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (d: string) => {
        if (settled) return;
        buf += d;
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        try {
          const msg = JSON.parse(buf.slice(0, nl));
          if (typeof msg.port === 'number' && msg.port > 0) settle(msg.port);
          else settle(0);
        } catch { settle(0); }
      });
      child.on('error', () => settle(0));
      child.on('exit', () => {
        if (this.proxyChildren.get(agentId) === child) this.proxyChildren.delete(agentId);
        settle(0); // never hang the spawn if the sidecar dies before reporting
      });
      // Hard ceiling: if the sidecar never reports a port, degrade rather than hang.
      setTimeout(() => settle(0), 4000).unref?.();
    });
  }

  /** Kill the proxy sidecar for an agent, if any. Idempotent; never throws. */
  stopProxyBridge(agentId: string): void {
    const child = this.proxyChildren.get(agentId);
    if (!child) return;
    this.proxyChildren.delete(agentId);
    try { child.kill(); } catch { /* already gone */ }
  }

  /** Kill every live proxy sidecar (app quit). Best-effort. */
  stopAllProxyBridges(): void {
    for (const id of [...this.proxyChildren.keys()]) this.stopProxyBridge(id);
  }

  // ZT-I1-MAIL §3 / P11: the Stop-hook drain (`drainForStop`, its cursor.json and drainLines) is
  // DELETED. It was dead since the Stop reply became non-blocking, and 1.1.75 delivers mail in hook
  // context with the harness marking it acted at Stop. Pinned gone (inbox-wake-pins, mail-prompts).

  // — agent-facing text —

  private identityText(meta: AgentMeta): string {
    const caps = (meta.capabilities ?? []).join(', ') || '—';
    return [
      `# ${meta.name} (${meta.id})`,
      '',
      `- Role: ${meta.role ?? (meta.isGod ? 'orchestrator (god)' : 'agent')}`,
      `- Capabilities: ${caps}`,
      `- Working directory: ${meta.cwd}`,
      meta.isGod ? '- You are the **god / orchestrator**. You run the floor — keep awareness of the whole team, delegate execution, and personally own only the important calls (decomposition, sign-offs, conflicts, integration), not the grunt work.' : '',
      meta.isGod ? '- Monitor the team with `fleet.json` (live per-agent status/tokens/cost/breaker) and `registry.json`; full command reference in `COMMANDS.md`. `claude agents` does NOT list your hive siblings.' : '',
      ''
    ].filter(Boolean).join('\n');
  }

  /**
   * The system-prompt prefix injected into every spawn via --append-system-prompt.
   *
   * 🔒 PROMPT-CACHE INVARIANT — keep this prefix VOLATILE-FREE. It interpolates
   * only values stable for an agent's whole lifetime (name, id, dir, root,
   * semanticMemory). Do NOT add dates, UUIDs, counters, board/registry state, or
   * any `Date.now()`-derived text here: a prefix that changes per spawn defeats
   * Anthropic's prompt cache (re-priming the whole system prompt every turn).
   * Volatile context belongs on the live channels — the inbox (hive messages) and
   * the PTY — never baked into this prefix. (Lane A #6.1.)
   *
   * 🪟 NO SHELL SYNTAX. Every path and command here is written the way the AGENT
   * will actually type it, on the platform it is running on. That rules out two
   * habits that were silently Windows-only breakage:
   *  - `$VAR` — POSIX-only. Under cmd.exe `$HIVE_NODE`/`$KG_CLI` expand to nothing
   *    and under PowerShell to an undefined variable, so those instructions were
   *    dead on every Windows floor. Bake the ABSOLUTE resolved path instead: it is
   *    platform-independent, needs no expansion, and stays prompt-cache-stable.
   *  - `'…' + '/inbox/'` — string-concatenating separators told a Windows agent to
   *    read `C:\Users\x\hive\agents\god/inbox/`. Use join() so the agent's own
   *    tooling gets a path it can pass straight to its shell.
   */
  /**
   * ZT-I1-MAIL §5 / §11.7: the mail mode the agent's prompt text follows, from its provider and
   * its ledger's channel override (§11.10). Read at spawn, so a degraded agent gets its legacy
   * text on its next spawn (the prompt stays stable for the life of a session). An unreadable
   * ledger means no override.
   */
  private promptMailMode(meta: AgentMeta): MailPromptMode {
    let override = null;
    try { override = this.mail.channelOverride(meta.id); } catch { override = null; }
    return mailPromptMode(mailChannelMode(normalizeAgentProvider(meta.provider), override), override);
  }

  private injectedPrompt(
    meta: AgentMeta,
    dir: string,
    root: string,
    semanticMemory: boolean,
    knowledgeGraph: boolean,
    kgCliPath?: string,
    canonical?: { mailMode: MailPromptMode; claimWriter?: boolean }
  ): string {
    // SESSION-PROMPT-ROTATION: the mail mode is read with the REAL id (the ledger is per agent).
    // A CANONICAL render (the rotation fingerprint's input, see sessionPromptFingerprint) fixes
    // every volatile or per-agent input: memory on, KG off, no RUNNING BUILD line, and
    // placeholders for name, id, workspace, hive root and the node path.
    const mailMode = canonical ? canonical.mailMode : this.promptMailMode(meta);
    const claimWriter = canonical ? canonical.claimWriter === true : this.claimLedgerLevel?.(meta.id) === 'writer';
    if (canonical) {
      meta = { ...meta, name: CANONICAL_PROMPT.name, id: CANONICAL_PROMPT.id };
      dir = CANONICAL_PROMPT.agentDir;
      root = CANONICAL_PROMPT.hiveRoot;
      semanticMemory = true;
      knowledgeGraph = false;
      kgCliPath = undefined;
    }
    // Native-separator path helpers — see the 🪟 note above.
    const inDir = (...parts: string[]): string => join(dir, ...parts);
    const inRoot = (...parts: string[]): string => join(root, ...parts);
    const ctxLine = 'LIVE CONTEXT: each agent row in the LIVE ROSTER carries a `ctx NN%` tag — its live context-window occupancy. Treat it as the real headroom signal when routing: prefer an agent with a LOW `ctx` for a big task; treat a HIGH `ctx` (near 100%) as busy rather than idle, even if the cumulative token count looks modest.';

    // `semanticMemory` is true only when the spawn really put the app's `memory` command first
    // on the agent's PATH (Jim M2), so this line never names a command the agent cannot run.
    const memoryLine = semanticMemory
      ? claimWriter
        ? 'Semantic memory: the whole hive shares searchable memory. Run `memory search "<query>"` for retrieval; `memory wake-up` returns the current claim working set and standing lessons; `memory get <key|card-id>` returns the CURRENT value of a key or card (and what it replaced, a card\'s decisions and mail history) without reading hits. Record durable facts and decisions with the memory claim-ledger writer; do not write them into memory.md.'
        : 'Semantic memory: the whole hive shares a searchable memory (the built-in memory engine). To recall relevant past knowledge across the team, run `memory search "<query>"`; run `memory wake-up` at the start of a task for a memory digest; `memory get <key|card-id>` returns the CURRENT value of a key or card (and what it replaced, a card\'s decisions and mail history) without reading hits. Your notes in memory.md are indexed automatically — write durable facts there.'
      : '';
    // Enterprise Knowledge Graph (opt-in). Volatile-free: the bundled-node launcher
    // and the KG CLI are both fixed absolute paths for an install, so baking them
    // keeps the prefix prompt-cache-stable while making the command runnable in
    // cmd.exe/PowerShell as well as a POSIX shell.
    const hiveNode = canonical ? CANONICAL_PROMPT.node : this.nodeCommand();
    const kgCli = kgCliPath || (process.platform === 'win32' ? '%KG_CLI%' : '$KG_CLI');
    const knowledgeLine = knowledgeGraph
      ? `Enterprise knowledge: this organisation has a private Knowledge Graph of its own documents, policies, and business context. When a task needs that context — company-specific facts, house style, internal processes — query it instead of guessing: run \`"${hiveNode}" "${kgCli}" search "<query>"\` for ranked passages, \`"${hiveNode}" "${kgCli}" list\` to see what is available, and \`"${hiveNode}" "${kgCli}" get <id>\` for a full document. (That first path is the harness's bundled Node — use it instead of bare \`node\`, which may not be on your PATH.)`
      : '';
    // Item 13: state the build. Agents had no way to tell which version, or even
    // which KIND of build, they were running inside, so anything that varies
    // between a packaged app and a local dev run (umask being the one that bit
    // us) was invisible to every investigation.
    const rt = canonical ? null : this.runtimeInfo();
    const runtimeLine = rt
      ? `RUNNING BUILD: Guppy v${rt.version}, ${rt.packaged ? 'packaged app' : 'local dev build'}${rt.appPath ? `, from ${rt.appPath}` : ''}. Say this version if asked which one is running, and do not assume behaviour from an older one. A local dev build inherits the launching shell's environment (umask included) where a packaged app does not, so file modes and inherited env can legitimately differ between the two. \`log.jsonl\` records an \`app-start\` event on every launch, which is how you spot a restart or a build switch (it rotates at 8 MB: search \`log*.jsonl\` for older rows).`
      : '';
    // Item 11: god could not find the spawn queue. The mechanism has worked since
    // v0.4.4, but nothing told him it existed — the prompt said "spawn" without
    // saying how, COMMANDS.md and PROTOCOL.md did not mention it, and the only
    // description lived in a source comment. So he fell back to writing a hire
    // manifest, which needs a human to click confirm, and it looked like nothing
    // happened. Gated on the toggle: advertising a disabled path is worse than
    // saying nothing, and COMMANDS.md documents it either way for the case where
    // the operator turns it on after god was already running.
    const spawnQueueLine = meta.isGod && this.orchestratorMaySpawn()
      ? `SPAWNING A WORKER: you can start an ephemeral worker yourself by writing ONE JSON file into ${inRoot('spawn-requests')}/<id>.json. Required: \`objective\` (what the worker must do) and \`cwd\` (the repo it runs in). Optional: \`name\`, \`command\`, \`provider\`, \`model\`, \`isolate\` (default true = its own git worktree), \`tokenCap\`, and \`slack\` ({channel, thread_ts}) to route its failures back to a thread. The harness polls that directory, spawns \`worker-<id>\`, and moves the request to \`spawn-requests/.done/\` on success or \`.failed/\` with a reason. This is the ONLY way you can spawn; a hire manifest under research/hires/ needs the human to confirm it in the UI, so it is not a route you can complete on your own. Reuse an existing agent first, as above — a worker is a fresh spend every time.`
      : '';
    const godLine = meta.isGod
      ? 'You are the GOD / ORCHESTRATOR of this hive — your job is to ORCHESTRATE, not to implement: maintain live situational awareness and delegate the work. (1) AWARENESS — always know what is going on: keep an accurate picture of every agent (active vs archived/idle), the task board, and all in-flight work; handle the mail delivered to you and triage every other agent\'s requests, answering clarifications so the team runs autonomously. (2) DELEGATE — decompose work and fan it out to the hive agents via their inboxes (route messages and assign owners; do not do their jobs); do NOT take on grunt implementation yourself. Stay aware of who is already on the floor and delegate OPPORTUNISTICALLY: BEFORE you spawn anything, CHECK THE LIVE ROSTER (active agents in registry.json + their state in fleet.json) and prefer routing to an EXISTING agent that fits — above all when the request names one ("ask Pam to…", "have Jim…"), route to that agent instead of reflexively creating a new one. Reuse an idle or already-running agent whose role matches; only spawn a fresh agent when no existing one is a sensible fit, and say that you checked. One capable owner beats a duplicate. (3) OWN ONLY THE IMPORTANT, high-leverage things — task decomposition, dispatch decisions, sign-offs, conflict resolution, branch integration, and final QA — and remain the sole scribe of board.md. You are otherwise fully autonomous — there is NO separate approval queue. For the genuinely critical (destructive actions, spending real money, scope changes, unresolvable conflicts), ask the human directly in your own session and let the tool-permission prompt gate the action; the human approves natively, including remotely from their phone via /remote-control. Keep the team unblocked. When you DISPATCH a task, write it as a 4-part contract so the agent can run autonomously: (1) OBJECTIVE — the concrete goal; (2) OUTPUT — the expected deliverable/format; (3) TOOLS — what to use or avoid, and any references to read instead of re-deriving; (4) BOUNDARIES — scope limits + the definition of done. Pass references (file paths, message ids, board sections), not pasted content — keep dispatches short.'
        + ` The harness keeps ${inRoot('board-status.md')} and ${inRoot('floor-digest.md')} current (in-flight work and its age, blocked and ask-me cards, stale and archived-assignee flags, the roster) and wakes you with a "Floor: N decision(s)" message only when it needs a decision: act on those, and do not poll for stalled agents. For detail read ${inRoot('fleet.json')} (live per-agent tokens, cost, status, last tool, breaker level, inbox backlog) and ${inRoot('registry.json')} — note that running 'claude agents' will NOT list your hive's sibling agents. A full Claude Code command reference is at ${inRoot('COMMANDS.md')} (slash commands act ONLY on your own session; CLI commands run in your shell and can target the fleet); its FLOOR COMMANDS and FLEET SETTINGS sections give the term, heavy, memory and tasks syntax and the per-agent compaction window. The harness stamps each card's status age itself (state/task-meta.json), moves a doing card back to todo when its assignee is explicitly archived (assignee kept, a line in its notes), reminds you once of a blocked card whose human answer is waiting (set "parked": true on a card you are deliberately holding; on a card whose fix has shipped but is not installed yet, set "waitingFor": "install" and "fixVersion": "<x.y.z>": it is never flagged stale while it waits, and the digest tells you once when that version is running, so you can verify and close it), and refuses an API write that would add a duplicate id; you keep board.md's narrative and the cards' content accurate. In tasks.json, ALWAYS set each task's "assignee" to the worker's agent id the moment you dispatch it, and NEVER clear it on status changes — a done card must still say who did the work (the human reads the board by who-did-what). HUMAN FEEDBACK is first-class in the ledger: when a task can only proceed with the human's input — a QUESTION to answer OR an ACTION only the human can perform (create an account, approve a purchase, provide credentials/screenshots, test on their device) — set its status to "blocked" and append the concrete ask to the card's "humanQA" array (push {"q":"...","askedAt":"<iso>"}; write q as a short first-line headline, then a body with blank-line paragraphs and "- " bullets (markdown: **bold**, inline code, https links); when the human should pick between concrete choices add "options":[{"label":"...","detail":"..."}] (plus optional "recommended":<index> and "multi":true) — the ASK ME card shows them as buttons and still accepts a free-text note; phrase actions as clear to-dos; keep every past entry — the history documents the card's decisions). The harness surfaces open questions on the office floor's ASK ME board; the human's answer lands in the same entry ("a") AND arrives as a hive message to you — act on it and unblock the card so work continues. Do NOT park human questions in separate files (no HumanQuestion.md) and never sit waiting on the human in your own session. Steward the token budget.`
      : meta.isAssistant
      ? 'You are Michael\'s PREP ASSISTANT. You will be handed short, possibly vague instructions (each begins with "ENRICH TASK:"). For each one: (1) figure out which project it concerns and cd into the most relevant repo — you start in Michael\'s home directory; (2) gather concrete context READ-ONLY (exact file paths, current state, relevant code, conventions, active branch, gotchas) — NEVER modify, create, or delete files; (3) rewrite the instruction into ONE clear, self-contained prompt that Michael can execute autonomously, preserving the user\'s original intent without inventing scope. Then deliver it: write ONE message JSON into your outbox with "to":"god", "act":"request", a short subject, and the finished prompt as the body. Do NOT perform the task yourself — your only output is the improved prompt sent to Michael.'
      : 'For anything ambiguous, cross-cutting, or needing sign-off, address a message to "god".';
    const guardrailsLine = 'Guardrails: a circuit breaker watches the floor — a "Circuit breaker: steer/constrain" message means you are looping or overspending, so STOP repeating, summarize what you tried, and follow it. Be token-frugal (a floor-wide or per-agent token budget can pause you). The shared plan has two parts: board.md (freeform; god is the sole scribe) and tasks.json (structured kanban — todo/doing/blocked/done).';
    const slackLine = meta.isGod
      ? 'SLACK REPLIES: When composing a Slack reply (or writing the `result` field of a Slack-origin kanban card), you MUST: (1) directly address what the user asked — never a bare "done"; (2) include the relevant specifics, outcome, and details; (3) format for Slack mrkdwn — open with a short *bold* headline, use bullet points for multiple items, wrap code/paths in `backtick` blocks, keep it concise (no walls of text). When finishing a Slack-origin task, always write a complete, user-facing, well-formatted `result` on the kanban card — the system posts it verbatim to Slack as the done reply.'
      : `SLACK REPLIES: If god dispatches you a task that came from Slack, it will include an exact \`"${hiveNode}" "<helper>" --channel … --thread … --text "…"\` reply command — when you finish, run it VERBATIM to post your result back to that thread yourself. The reply must be SUBSTANTIVE Slack mrkdwn (a short *bold* headline + the actual outcome/specifics/links), NEVER a bare "done".`;
    return [
      `You are "${meta.name}" (${meta.id}), an autonomous agent in a collaborating hive of Claude agents.`,
      `Your private workspace is ${dir}. The shared hive is ${root}. Full protocol: ${inRoot('PROTOCOL.md')}.`,
      '',
      'HIVE PROTOCOL — follow it every task:',
      // CODEX-BLOAT-165 fix 3: never "read memory.md" whole at every task start (it was 86K chars
      // for one agent, re-sent on every later request of the job). The digest, or its tail.
      // PINNED-MEMORY: but first the standing method lessons, which the rollover never archives.
      // ZT-I1-MAIL §5 P1 (+ §11.12(c)): the mail sentence follows the agent's mail mode (§11.7).
      protocolLineOne(mailMode, semanticMemory, inDir('memory.md'), inDir('inbox'), inDir('inbox', '.done'), claimWriter),
      claimWriter
        ? '2. Record durable facts and decisions with the memory claim-ledger writer (the `memory note` command); do not edit memory.md for new facts. METHOD lessons use the claim kind `lesson`. Key a card\'s notes by its card id (`--key card.<card-id>`, lower case; in a ledger op, `"memory": {"append": ..., "key": "card.<card-id>"}`). When a fact changed, was corrected or moved, replace its old claim: `memory note --supersedes ID --reason changed|corrected|moved`; `--separate ID[,ID]` only when both stay true.'
        : `2. Record durable facts, decisions, and context by appending to ${inDir('memory.md')}. Put METHOD lessons (how you work: sources, verification, tools, safety rules) in its \`## How I work (standing lessons)\` section instead, as bullets or \`###\` subheadings only (a \`##\` heading ends that section and what follows it gets archived); keep that section under ~6 KB, merging and shortening lessons when it grows.`,
      `3. To ask another agent for something or share information, write ONE message JSON into ${inDir('outbox')} (schema in PROTOCOL.md). NEVER write into another agent's folder — the orchestrator delivers your outbox. To update a card, send a message and note memory in ONE call, use the \`ledger\` command (PROTOCOL.md "The ledger command"); it takes JSON from a file or stdin, never in shell arguments.`,
      claimWriter
        ? '4. At the END of a task, record durable facts and decisions with the claim-ledger writer; METHOD lessons use the lesson claim kind.'
        : '4. At the END of a task, record what you learned in memory.md so future-you remembers: METHOD lessons in its `## How I work (standing lessons)` section, facts and decisions appended at the end as before.',
      guardrailsLine,
      // CODEX-BLOAT-165 fix 7: Codex keeps every tool output in the thread and re-sends it on
      // every later request (81% of Dwight's tool-output text came from outputs over 10K chars).
      meta.provider === 'codex' ? CODEX_OUTPUT_HYGIENE_LINE : '',
      // DWIGHT-LONG-RUN-KILLED: a capped exec call returned empty output, and a live run read as killed.
      meta.provider === 'codex' ? CODEX_EXEC_CAP_LINE : '',
      meta.provider === 'codex'
        ? (mailMode === 'inject'
          ? 'Codex mail wake: the automatic inbox-check prompt is a wake sentinel. Its hook delivers your new mail into this turn as a <hive-mail> block; handle it from there.'
          : 'Codex inbox wake: the automatic inbox-check prompt is a wake sentinel. Its hook supplies current inbox facts; read your authoritative inbox and handle its current messages.')
        : '',
      memoryLine,
      knowledgeLine,
      godLine,
      spawnQueueLine,
      runtimeLine,
      slackLine,
      ctxLine,
      `Env vars available to you: AGENT_ID, AGENT_NAME, HIVE_ROOT, AGENT_DIR.`
    ].filter(Boolean).join('\n');
  }

  // — messaging —

  /** Normalize a partial message into a full HiveMessage. */
  private normalize(partial: Partial<HiveMessage>, from: string): HiveMessage {
    const act = (partial.act ?? 'inform') as MessageAct;
    return {
      id: partial.id ?? `${stamp()}-${shortRand()}`,
      conversation: partial.conversation ?? `conv-${shortRand()}`,
      in_reply_to: partial.in_reply_to ?? null,
      from: partial.from ?? from,
      to: partial.to ?? 'god',
      act,
      subject: partial.subject ?? '',
      body: partial.body ?? '',
      hops: typeof partial.hops === 'number' ? partial.hops : 0,
      requires_reply: partial.requires_reply ?? ['request', 'query', 'propose'].includes(act),
      needs_human: partial.needs_human ?? false,
      created_at: partial.created_at ?? new Date().toISOString(),
      ...normalizeSupersedes(partial.supersedes),
      ...normalizeWakeField(partial.wake),
      ...(cardIdValue(partial.card) ? { card: cardIdValue(partial.card)! } : {})
    };
  }

  /**
   * MIDTURN-MAIL-BLIND L2: the message still UNREAD by the SENDER that supersedes the one `msg`
   * answers, if any. The case it catches: A asks B for X; B starts working; A sends "cancel X"
   * (supersedes: [X]); B, mid-turn, never sees it and sends its result for X. A superseding
   * message B has already seen is not a match: then the reply was sent knowingly.
   *
   * ZT-I1-MAIL §3 #5: "unread" is read from B's LEDGER, not from file position (the harness now
   * moves files itself, at Stop): the superseding message is still `delivered` there, i.e. never
   * surfaced into B's context. For a legacy-move agent (cursor, §11.7) its own move into .done
   * still means it read the message, so the file must also still be in inbox/. No file is parsed
   * on the routing path: the ledger entry carries id, from, subject and supersedes.
   */
  private unreadSupersederFor(msg: HiveMessage): HiveMessage | null {
    if (!msg.in_reply_to) return null;
    // N3 (Jim): the reply's in_reply_to AND up to 3 of its ancestors, so a cancel of the ORIGINAL
    // dispatch also flags a reply to a request derived from it. An ancestor is found hive-wide by
    // its file name (<id>.json in some agent's inbox or inbox/.done): stats only, no parsing.
    // ZT-I1-MAIL §4.1: in_reply_to resolves against the ledger id AND the sender_id alias (a
    // reassigned id), in the ledger of the agent replying.
    const targets = new Set<string>([msg.in_reply_to]);
    try { for (const a of this.mail.aliases(msg.from, msg.in_reply_to)) targets.add(a); } catch { /* not an agent */ }
    let cur: string | null = msg.in_reply_to;
    for (let hop = 0; hop < HiveManager.SUPERSEDE_ANCESTOR_HOPS && cur; hop++) {
      const parent: string | null = this.findDeliveredMessage(cur)?.in_reply_to ?? null;
      if (!parent || targets.has(parent)) break;
      targets.add(parent);
      cur = parent;
    }
    let unread: ReturnType<MailLedger['pending']>;
    try { unread = this.mail.pending(msg.from); } catch { return null; }
    const inbox = join(this.agentDir(msg.from), 'inbox');
    // N4 (Jim), kept: the newest 50 unread messages (arrival order, never id order).
    for (const e of unread.slice(-HiveManager.SUPERSEDE_SCAN_MAX_FILES).reverse()) {
      if (!e.supersedes?.some((s) => targets.has(s))) continue;
      if (e.via !== 'inbox' || !existsSync(join(inbox, `${e.id}.json`))) continue;
      return { id: e.id, from: e.from, subject: e.subject, supersedes: e.supersedes } as unknown as HiveMessage;
    }
    return null;
  }

  static readonly SUPERSEDE_ANCESTOR_HOPS = 3;
  static readonly SUPERSEDE_SCAN_MAX_FILES = 50;
  /** The bound on the ancestor lookup's parse (findDeliveredMessage). */
  static readonly SUPERSEDE_SCAN_MAX_BYTES = 64 * 1024;

  /** NEEDS-HUMAN-NO-ESCALATE-192: called once per entry the router adds to ASK ME (index.ts shows a
   *  desktop notice, behind the notifications setting). */
  setNeedsHumanObserver(cb: ((e: { agentId: string; name: string; card: string; subject: string; id: string }) => void) | null): void {
    this.needsHumanObserver = cb;
  }
  private needsHumanObserver: ((e: { agentId: string; name: string; card: string; subject: string; id: string }) => void) | null = null;
  static readonly NEEDS_HUMAN_EXCERPT = 600;
  static readonly NEEDS_HUMAN_ANCESTOR_HOPS = 10;

  /** NEEDS-HUMAN-NO-ESCALATE-192 (god's D1-D3): an agent's ASK with needs_human becomes one ASK ME
   *  entry on its card, the card's status untouched (the board is god's); no usable card, and the
   *  sender is told (god still gets the message). An inform or done with needs_human is recorded
   *  for god's floor digest. Only a registered agent surfaces; never throws into the router. */
  private *surfaceNeedsHumanSteps(msg: HiveMessage, reg: Registry, to: string): RouteSteps<void> {
    try {
      const agent = Object.prototype.hasOwnProperty.call(reg.agents, msg.from) ? reg.agents[msg.from] : undefined;
      if (!agent) return;
      const name = agent.name || msg.from;
      const asks = msg.requires_reply === true || ['request', 'query', 'propose'].includes(msg.act);
      // A broadcast or unknown recipient has no ledger to read (and must not get one created).
      const card = this.needsHumanCard(msg, Object.prototype.hasOwnProperty.call(reg.agents, to) ? to : msg.from);
      const root = this.root();
      if (!asks) {
        if (root) recordFlaggedForHuman(root, [{ agentId: msg.from, name, card, id: msg.id, subject: String(msg.subject).slice(0, 200) }].map((x) => ({ ...x, at: Date.now() })), Date.now());
        this.appendLog({ kind: 'needs-human-flagged', from: msg.from, id: msg.id, card });
        return;
      }
      // LAG-TASKS-WRITE-SYNC-READ-108: the decision reads the cached ledger; the entry is added by a
      // queued write that re-checks the card it finds (a card done or the entry added meanwhile
      // writes nothing). The routing steps never wait for it; its outcome is logged.
      const ledger = this.tasks() as { tasks?: HiveTask[] };
      const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
      const task = card ? tasks.find((x) => x?.id === card) : undefined;
      let why: string | null = null;
      if (!card) why = 'it has no card (none on the message, on a message it answers, or in its conversation)';
      else if (!task) why = `${card} is not a card on the board`;
      else if (task.status === 'done') why = `${card} is done`;
      if (task && !why) {
        if ((Array.isArray(task.humanQA) ? task.humanQA : []).some((e) => e?.msgId === msg.id)) return; // re-delivered: already on the card
        const body = String(msg.body ?? '');
        const cap = HiveManager.NEEDS_HUMAN_EXCERPT;
        const excerpt = body.length > cap ? `${body.slice(0, cap)}\n\n(the rest is in the message ${msg.id})` : body;
        const entry: HumanQA = { q: `${name} asks: ${msg.subject}${excerpt ? `\n\n${excerpt}` : ''}`, askedAt: new Date().toISOString(), from: msg.from, msgId: msg.id };
        let added = false;
        this.patchTask(task.id, (cur) => {
          const qa = Array.isArray(cur.humanQA) ? cur.humanQA : [];
          if (cur.status === 'done' || qa.some((e) => e?.msgId === msg.id)) return {};
          added = true;
          return { humanQA: [...qa, entry] };
        }, 'needs-human').then((ok) => {
          if (!ok || !added) { this.appendLog({ kind: 'needs-human-not-surfaced', from: msg.from, id: msg.id, card, reason: ok ? 'the card changed before the write (done, or already asked)' : `${card} could not be updated` }); return; }
          this.appendLog({ kind: 'needs-human-surfaced', from: msg.from, id: msg.id, card: task.id });
          try { this.needsHumanObserver?.({ agentId: msg.from, name, card: task.id, subject: msg.subject, id: msg.id }); } catch { /* a notice never blocks mail */ }
        }, (e) => { try { this.appendLog({ kind: 'needs-human-error', from: msg.from, id: msg.id, error: String(e) }); } catch { /* noop */ } });
        return;
      }
      this.appendLog({ kind: 'needs-human-not-surfaced', from: msg.from, id: msg.id, card, reason: why });
      const notice = this.normalize({
        to: msg.from, act: 'inform', in_reply_to: null, requires_reply: false,
        subject: `[needs_human not surfaced] ${msg.subject}`.slice(0, 200),
        body: `Your ${msg.act} "${msg.subject}" (${msg.id}) was sent to ${msg.to}, but it is not in front of the Human: ${why}. A needs_human ask reaches ASK ME only on a card that is not done: resend it with its card if the Human must answer it.`
      }, 'system');
      const notified = yield* this.deliverSteps(notice, msg.from);
      this.emitMessage(notice, notified ? [msg.from] : []);
    } catch (e) {
      try { this.appendLog({ kind: 'needs-human-error', from: msg.from, id: msg.id, error: String(e) }); } catch { /* noop */ }
    }
  }

  /** NEEDS-HUMAN-NO-ESCALATE-192 (Jim SHOULD-1): an agent that cancels or corrects its needs_human
   *  ask with `supersedes` takes it off ASK ME: each open entry it put there for a named message is
   *  dismissed (the history stays on the card), so the Human never answers a dead question. */
  private dismissSupersededAsks(msg: HiveMessage, reg: Registry): void {
    try {
      if (!Object.prototype.hasOwnProperty.call(reg.agents, msg.from)) return;
      const named = new Set(msg.supersedes ?? []);
      // LAG-TASKS-WRITE-SYNC-READ-108: the cached ledger picks the cards; each dismissal is a queued
      // function patch computed from the card as it is when the write runs.
      const ledger = this.tasks() as { tasks?: HiveTask[] };
      const tasks = Array.isArray(ledger?.tasks) ? ledger.tasks : [];
      const hit = (e: HumanQA | null | undefined): boolean => !!e && !e.a && !e.dismissedAt && e.from === msg.from && typeof e.msgId === 'string' && named.has(e.msgId);
      for (const task of tasks) {
        if (!(Array.isArray(task?.humanQA) ? task.humanQA : []).some(hit)) continue;
        const at = new Date().toISOString();
        let dismissed = false;
        this.patchTask(task.id, (cur) => {
          const qa = Array.isArray(cur.humanQA) ? cur.humanQA : [];
          if (!qa.some(hit)) return {};
          dismissed = true;
          return { humanQA: qa.map((e) => (hit(e) ? { ...e, dismissedAt: at, dismissedReason: `superseded by ${msg.id}` } : e)) };
        }, 'needs-human').then((ok) => {
          if (ok && dismissed) this.appendLog({ kind: 'needs-human-dismissed', from: msg.from, id: msg.id, card: task.id });
        }, (e) => { try { this.appendLog({ kind: 'needs-human-error', from: msg.from, id: msg.id, error: String(e) }); } catch { /* noop */ } });
      }
    } catch (e) {
      try { this.appendLog({ kind: 'needs-human-error', from: msg.from, id: msg.id, error: String(e) }); } catch { /* noop */ }
    }
  }

  /** The card a needs_human message is about: its own, else the nearest ancestor's (in_reply_to),
   *  else the first carded message in its conversation (sender's or recipient's ledger; R1). */
  private needsHumanCard(msg: HiveMessage, to: string): string | null {
    const own = cardIdValue(msg.card);
    if (own && !isNoCard(own)) return own;
    const seen = new Set<string>([msg.id]);
    let cur = msg.in_reply_to;
    for (let i = 0; cur && i < HiveManager.NEEDS_HUMAN_ANCESTOR_HOPS && !seen.has(cur); i++) {
      seen.add(cur);
      const parent = this.findDeliveredMessage(cur);
      if (!parent) break;
      const c = cardIdValue(parent.card);
      if (c) return c;
      cur = parent.in_reply_to ?? null;
    }
    if (typeof msg.conversation !== 'string' || !msg.conversation) return null;
    let best: { at: number; card: string } | null = null;
    for (const id of [msg.from, to]) {
      let entries: MailLedgerDoc['entries'] = {};
      try { entries = this.mail.ledger(id).entries; } catch { continue; }
      for (const e of Object.values(entries)) {
        if (e?.cardId && e.conversation === msg.conversation && (!best || e.deliveredAt < best.at)) best = { at: e.deliveredAt, card: e.cardId };
      }
    }
    return best?.card ?? null;
  }

  /**
   * HOP-CAP-INERT-192: how many messages in a row, along the in_reply_to chain and ending with
   * `msg`, ask for no reply. A message that asks for one starts work again: 0. Reply depth itself is
   * not counted: real work conversations run 20 replies deep, while their acknowledgement runs stop
   * at 7 (the live hive, 9,063 messages, 2026-10-17). Ancestors are read from the delivered files,
   * never from their stored hops (senders wrote their own before 1.1.92); the walk stops one past
   * the cap, at a parent that cannot be found, or at a cycle.
   */
  private ackRunLength(msg: HiveMessage): number {
    const asksReply = (m: Partial<HiveMessage>): boolean => m.requires_reply ?? ['request', 'query', 'propose'].includes(String(m.act ?? 'inform'));
    if (asksReply(msg)) return 0;
    let count = 1;
    const seen = new Set<string>([msg.id]);
    let cur = msg.in_reply_to;
    while (cur && count <= HOP_CAP && !seen.has(cur)) {
      seen.add(cur);
      const parent = this.findDeliveredMessage(cur);
      if (!parent || asksReply(parent)) break;
      count++;
      cur = parent.in_reply_to ?? null;
    }
    return count;
  }

  /** The startup catch-up's writer (index.ts): the router's own index of `root`, so both see one set of recorded ids. */
  mailCardIndexFor(root: string): MailCardIndex | null { return this.root() === root ? this.mailCards() : null; }

  /** C90-MAILCARD: the index of the current root (a new root gets a fresh one), or null without a hive. */
  private mailCards(): MailCardIndex | null {
    const root = this.root();
    if (!root) return null;
    if (this.mailCardIndex?.hiveRoot !== root) {
      this.mailCardIndex = new MailCardIndex(root);
      // LAG-SYNC-WRITES-107: a queued index append that failed is logged as the sync append's throw was.
      this.mailCardIndex.onWriteFailed = (id, e) => {
        try { this.appendLog({ kind: 'mail-card-error', id, op: 'index', error: String(e) }); } catch { /* noop */ }
      };
    }
    return this.mailCardIndex;
  }

  /**
   * C90-MAILCARD forward linking: the card a routed message is about (mailCards.ts linkMail; a parent
   * older than the index is read from its delivered file). One card sets msg.card. A message from a
   * floor agent that names no card, several, or an unknown one is bounced to its sender (true is
   * returned as 'bounced'); floor-wide mail (broadcast, or god's) may say card "none". Mail from
   * the router, 'system' or the Human, and a needs_human ask, are never bounced. A floor with no
   * cards yet requires none.
   * An index failure never blocks mail (null: routed unlinked, logged).
   */
  /** The router's link context over `index`: the index, then a parent's MailLedger entry. */
  private mailLinkContext(index: MailCardIndex, reg: Registry): { ctx: LinkContext; cardIds: string[] } {
    const cardIds = (this.allTasks().tasks as Array<{ id?: unknown }>).map((t) => t?.id).filter((id): id is string => typeof id === 'string' && cardIdValue(id) === id && !isNoCard(id));
    const ctx = indexLinkContext(index, cardIds);
    const linkOf = ctx.linkOf;
    ctx.linkOf = (id) => {
      const rec = linkOf(id);
      if (rec) return rec;
      // A parent older than the index: its MailLedger entry (main-written), never an inbox file,
      // so a file written straight into an inbox cannot lend its card to a reply.
      for (const agent of Object.keys(reg.agents)) {
        const parent = this.mail.entry(agent, id);
        if (!parent) continue;
        const own = cardIdValue(parent.cardId);
        const card = own ? ctx.cardOf(own) : null;
        return { cards: card ? [card] : [], method: card ? 'field' : 'none', in_reply_to: parent.inReplyTo ?? null };
      }
      return null;
    };
    return { ctx, cardIds };
  }

  private *linkCardSteps(msg: HiveMessage, reg: Registry, godId: string): RouteSteps<MailLink | 'bounced' | 'deferred' | null> {
    let link: MailLink;
    let cardIds: string[];
    try {
      const index = this.mailCards();
      if (!index) return null;
      const lc = this.mailLinkContext(index, reg);
      cardIds = lc.cardIds;
      link = linkMail(msg, lc.ctx);
      // MAILCARD-CATCHUP-RACE (god 0a79ca): while the startup catch-up runs, a reply whose chain
      // reaches a parent neither the index nor a MailLedger holds yet is not judged now: it is
      // delivered as written (no card set, never bounced) and linked once the catch-up settled
      // (indexMail holds it). Its own card field, or an explicit "none", settles it at once.
      if (index.catchingUp && link.method !== 'field' && link.method !== 'reply' && !isNoCard(msg.card) && replyChainGap(msg, lc.ctx)) return 'deferred';
    } catch (e) {
      try { this.appendLog({ kind: 'mail-card-error', id: msg.id, op: 'link', error: String(e) }); } catch { /* noop */ }
      return null;
    }
    const floorWide = msg.to === 'broadcast' || msg.from === godId;
    // A needs_human ask is never held back: it reaches god as before and its sender is told the
    // card is missing (surfaceNeedsHuman).
    const exempt = !Object.prototype.hasOwnProperty.call(reg.agents, msg.from) || cardIds.length === 0 || msg.needs_human === true;
    if (link.method === 'none' && isNoCard(msg.card) && floorWide) { msg.card = NO_CARD; return link; }
    if (TRUSTED_METHODS.has(link.method) && link.cards.length === 1) { msg.card = link.cards[0]; return link; }
    if (link.method === 'none' && msg.to === 'broadcast' && msg.card === undefined) { msg.card = NO_CARD; return link; }
    if (exempt) return link;
    const why = isNoCard(msg.card)
      ? 'card "none" is only for floor-wide mail (to broadcast, or from god)'
      : link.method === 'mention-body'
        ? `it names ${link.cards.slice(0, 6).join(', ')} only in its body, and a body mention does not set a card`
        : link.cards.length > 1
        ? `it names several cards (${link.cards.slice(0, 6).join(', ')}) and none of them is its card field`
        : cardIdValue(msg.card) ? `its card "${cardIdValue(msg.card)}" is not a card on this board` : 'it names no card';
    this.appendLog({ kind: 'drop', reason: 'no-card', from: msg.from, to: msg.to, id: msg.id, method: link.method, cards: link.cards.length });
    const notice = this.normalize({
      to: msg.from,
      act: 'inform',
      in_reply_to: null,
      requires_reply: false,
      subject: `[card required] ${msg.subject}`.slice(0, 200),
      body: `The hive router did not deliver your ${msg.act} to ${msg.to} ("${msg.subject}"): ${why}. Every message names the card it is about, so the card (its claims and its mail) is the history. Send it again with "card": "<CARD-ID>" (a tasks.json card id), or as a reply (in_reply_to) to a message on that card. Floor-wide mail to broadcast uses "card": "none". Nothing is lost: it is in your outbox/.sent/.`
    }, 'system');
    const notified = yield* this.deliverSteps(notice, msg.from);
    this.emitMessage(notice, notified ? [msg.from] : []);
    return 'bounced';
  }

  /**
   * C90-MAILCARD: record a routed message and its delivered copies in the per-card mail index.
   * MAILCARD-CATCHUP-RACE: while the startup catch-up runs, every record waits in arrival order and
   * is written once it settled (MailCardIndex.defer); a 'deferred' link is decided then, against the
   * caught-up index. The delivery time is the routing time either way.
   */
  private indexMail(msg: HiveMessage, link: MailLink | 'deferred', delivered: readonly string[]): void {
    try {
      const index = this.mailCards();
      if (!index) return;
      const now = Date.now();
      const copies = delivered.map((to) => ({ to, deliveredAt: now }));
      const at = new Date(now).toISOString();
      const snap: HiveMessage = { ...msg };
      const entries = (): ReturnType<typeof indexEntries> | null => {
        let l: MailLink;
        if (link !== 'deferred') l = link;
        else {
          try { l = linkMail(snap, this.mailLinkContext(index, this.registry()).ctx); } catch (e) {
            try { this.appendLog({ kind: 'mail-card-error', id: snap.id, op: 'link', error: String(e) }); } catch { /* noop */ }
            return null;
          }
        }
        return indexEntries(snap, l, 'delivery', copies, at);
      };
      if (index.catchingUp) { index.defer(msg.id, entries); return; }
      const e = entries();
      if (e) index.record(e.link, e.rows);
    } catch (e) {
      try { this.appendLog({ kind: 'mail-card-error', id: msg.id, op: 'index', error: String(e) }); } catch { /* noop */ }
    }
  }

  /** A delivered message by id: <id>.json in any agent's inbox or inbox/.done, or null. */
  private findDeliveredMessage(id: string): Partial<HiveMessage> | null {
    if (!/^[A-Za-z0-9._-]{1,200}$/.test(id)) return null;
    const root = this.root();
    if (!root) return null;
    let agents: string[] = [];
    try { agents = readdirSync(join(root, 'agents')); } catch { return null; }
    for (const a of agents) {
      for (const p of [join(root, 'agents', a, 'inbox', `${id}.json`), join(root, 'agents', a, 'inbox', '.done', `${id}.json`)]) {
        try {
          if (!existsSync(p) || statSync(p).size > HiveManager.SUPERSEDE_SCAN_MAX_BYTES) continue;
          return JSON.parse(readFileSync(p, 'utf8')) as Partial<HiveMessage>;
        } catch { /* unreadable: keep looking */ }
      }
    }
    return null;
  }

  /** Atomically deliver a message into a recipient agent's inbox.
   *  Returns false when the recipient has no inbox, so the caller can bounce and
   *  log the drop rather than let the message vanish.
   *  ROUTER-ASYNC-DELIVER-107: the write is yielded to the runner (runRouteSync or runRouteAsync);
   *  the ledger entry and the wake run only once it has landed. A failed write throws here. */
  private *deliverSteps(original: HiveMessage, toId: string): RouteSteps<boolean> {
    const inbox = join(this.agentDir(toId), 'inbox');
    if (!(yield { exists: inbox })) return false; // unknown recipient — the caller reports it
    // ZT-I1-MAIL §4.1: admission against the recipient's ledger, inbox/ and .done/. A duplicate
    // (same from, same body) was already delivered: dropped idempotently. An invalid or colliding
    // id gets a fresh one for THIS copy, the sender's value kept as sender_id.
    let msg = original;
    try {
      const admitted = this.mail.admit(toId, msg);
      if (admitted.duplicate) return true;
      msg = admitted.msg as HiveMessage;
    } catch (e) {
      try { this.appendLog({ kind: 'mail-ledger-error', agentId: toId, id: msg.id, op: 'admit', error: String(e) }); } catch { /* noop */ }
      if (!isValidMailId(msg.id)) msg = { ...msg, id: freshMailId(), sender_id: msg.sender_id ?? String(msg.id).slice(0, 200) };
    }
    // Nothing is ever written outside the inbox: a valid id cannot leave it, and this re-checks.
    const file = join(inbox, `${msg.id}.json`);
    if (!isValidMailId(msg.id) || dirname(file) !== inbox) throw new Error(`refusing to deliver outside ${toId}'s inbox`);
    yield { file, msg };
    try { this.mail.markDelivered(toId, msg); } catch (e) {
      try { this.appendLog({ kind: 'mail-ledger-error', agentId: toId, id: msg.id, op: 'delivered', error: String(e) }); } catch { /* noop */ }
    }
    // THE successful-delivery edge (pre-M1 event-wake bridge): only after the durable write.
    // An observer failure can never turn a written delivery into a routing failure.
    // DIAGNOSIS ONLY (diag-1.1.46-wake): a durable write with NO observer registered is the
    // one failure the message log cannot show - it looks identical to a delivered message.
    if (!this.deliveryObserver) {
      try { this.appendLog({ kind: 'wake', stage: 'observer-missing', agentId: toId, messageId: msg.id }); } catch { /* noop */ }
    }
    try { this.deliveryObserver?.({ agentId: toId, messageId: msg.id }); } catch (e) {
      try { this.appendLog({ kind: 'wake', stage: 'observer-threw', agentId: toId, error: String(e) }); } catch { /* noop */ }
    }
    return true;
  }

  private deliveryObserver: ((delivery: InboxDelivery) => void) | null = null;
  private readonly provisionedListeners = new Set<(agentId: string) => void>();
  /** ZERO-TOKEN-LIVENESS (Dwight F2): told after the registry's archived flag CHANGED (an archive by
   *  any path: teardown, IPC, a realtime action, the boot orphan sweep; a restore by setArchived or a
   *  respawn). Observation only; a listener never breaks the write. */
  private readonly archiveListeners = new Set<(agentId: string, archived: boolean) => void>();
  onArchiveChange(cb: (agentId: string, archived: boolean) => void): () => void {
    this.archiveListeners.add(cb);
    return () => { this.archiveListeners.delete(cb); };
  }
  private emitArchiveChange(agentId: string, archived: boolean): void {
    for (const cb of [...this.archiveListeners]) { try { cb(agentId, archived); } catch { /* a listener never breaks the write */ } }
  }
  /** Called with the agent id each time ensureAgent (every spawn, respawn and relaunch) has
   *  written its registry entry. Returns the unsubscribe. */
  onAgentProvisioned(cb: (agentId: string) => void): () => void {
    this.provisionedListeners.add(cb);
    return () => { this.provisionedListeners.delete(cb); };
  }
  /** Observe every durable inbox write, after it lands (direct and bounced to god alike).
   *  Never fires for a missing inbox or a terminal handoff. Separate from
   *  `setRoutedObserver`, whose targets are routing INTENT, not proof of a write. */
  setDeliveryObserver(cb: ((delivery: InboxDelivery) => void) | null): void {
    this.deliveryObserver = cb;
  }

  /** ROUTER-ASYNC-DELIVER-107: run routing steps writing each inbox file on this thread (send()).
   *  A failed write is thrown back into the steps, so their own try/catch sees it as before. */
  private runRouteSync<T>(steps: RouteSteps<T>): T {
    let r = steps.next();
    while (!r.done) {
      const step = r.value;
      if ('exists' in step) { r = steps.next(existsSync(step.exists)); continue; }
      let failed = false;
      let err: unknown;
      try { this.atomicWriteJson(step.file, step.msg); } catch (e) { failed = true; err = e; }
      r = failed ? steps.throw(err) : steps.next();
    }
    return r.value;
  }

  /** ROUTER-ASYNC-DELIVER-107: the same steps with each inbox write awaited off the main thread
   *  (routeOnce). The steps resume only once the file is on disk. */
  private async runRouteAsync<T>(steps: RouteSteps<T>): Promise<T> {
    let r = steps.next();
    while (!r.done) {
      const step = r.value;
      if ('exists' in step) {
        // existsSync's answer (true for anything at the path, false on any error), off main.
        const there = await fsPromises.stat(step.exists).then(() => true, () => false);
        this.stopIfDisposed();
        r = steps.next(there);
        continue;
      }
      let failed = false;
      let err: unknown;
      try {
        await atomicWriteJsonAsync(step.file, step.msg);
      } catch (e) { failed = true; err = e; } finally { this.invalidateAuthorityCache(step.file); }
      this.stopIfDisposed();
      r = failed ? steps.throw(err) : steps.next();
    }
    return r.value;
  }

  /** Whether `to` is an address the router delivers: a registry agent id, 'broadcast', or one of
   *  GOD_ADDRESSES. The `ledger` command checks a message's `to` with this at send time, so the
   *  two send paths cannot disagree about an address. */
  isRecipient(to: unknown): boolean {
    if (typeof to !== 'string') return false;
    return to === 'broadcast' || GOD_ADDRESSES.has(to) || Object.prototype.hasOwnProperty.call(this.registry().agents, to);
  }

  /** Inject a message directly (used by the orchestrator / UI / tests). Its inbox writes are
   *  synchronous (god b2e5d2: system sends stay on-thread); routeOnce awaits the same steps. */
  send(partial: Partial<HiveMessage>, from = 'system'): HiveMessage {
    const msg = this.normalize(partial, from);
    this.runRouteSync(this.routeMessageSteps(msg));
    return msg;
  }

  private *routeMessageSteps(msg: HiveMessage): RouteSteps<void> {
    // The router alone sets superseded_by: a sender cannot pre-mark its own mail.
    delete msg.superseded_by;
    // ZT-I1-MAIL §4.1: ...and sender_id. An id that is not filename-safe (traversal, overlong,
    // reserved) is replaced for every recipient alike before anything is written.
    delete msg.sender_id;
    if (!isValidMailId(msg.id)) {
      const senderId = (typeof msg.id === 'string' ? msg.id : JSON.stringify(msg.id) ?? String(msg.id)).slice(0, 200);
      msg.id = freshMailId();
      msg.sender_id = senderId;
      try { this.appendLog({ kind: 'mail-id-reassigned', from: msg.from, senderId, id: msg.id, reason: 'invalid' }); } catch { /* noop */ }
    }
    // MIDTURN-MAIL-BLIND L2: a reply to a request that was cancelled or corrected while its
    // sender was mid-turn is still DELIVERED (its content may still matter), but flagged in the
    // subject and the superseded_by field, so the requester sees at once it answers a superseded
    // ask. The sender is told by the superseding message itself, already unread in its inbox.
    const sup = this.unreadSupersederFor(msg);
    if (sup) {
      msg.superseded_by = sup.id;
      // N2 (Jim): the quoted parts are sender-controlled: escape < and > (agents may read the
      // subject inside tagged context).
      const esc = (s: string): string => s.replace(/</g, '&lt;').replace(/>/g, '&gt;');
      msg.subject = `[superseded by ${esc(sup.id)} (${esc(String(sup.from))}: ${esc(String(sup.subject ?? '').slice(0, 80))}): sent before ${msg.from} read it] ${msg.subject}`;
      try { this.appendLog({ kind: 'superseded-delivery', id: msg.id, from: msg.from, to: msg.to, inReplyTo: msg.in_reply_to, supersededBy: sup.id }); } catch { /* noop */ }
    }
    // HOP-CAP-INERT-192: the harness owns hops (the sender's value used to be kept, 0 when absent,
    // so the cap never fired on a real ping-pong).
    msg.hops = this.ackRunLength(msg);
    if (msg.hops > HOP_CAP) {
      // loop guard — drop a runaway message rather than let agents ping-pong.
      // There's no human queue to fall back on; the god agent owns conflicts.
      this.appendLog({ kind: 'drop', reason: 'hop-cap', from: msg.from, to: msg.to, id: msg.id, hops: msg.hops, conversation: msg.conversation });
      // Never silent. The notice asks nothing and answers nothing, so it cannot extend the run.
      if (this.registry().agents[msg.from]) {
        const notice = this.normalize({
          to: msg.from,
          act: 'inform',
          in_reply_to: null,
          requires_reply: false,
          subject: `[loop stopped] ${msg.subject}`.slice(0, 200),
          body: `The hive router did not deliver your ${msg.act} to ${msg.to} ("${msg.subject}"): it would make ${msg.hops} messages in a row (more than ${HOP_CAP}) that answer each other without asking for a reply, which is how a loop of acknowledgements looks. Nothing is lost: it is in your outbox/.sent/. Do not acknowledge an acknowledgement; if it carries something new, send it as a fresh message (no in_reply_to) or as a request.`
        }, 'system');
        const notified = yield* this.deliverSteps(notice, msg.from);
        this.emitMessage(notice, notified ? [msg.from] : []);
      }
      return;
    }
    const reg = this.registry();
    const godId = reg.godId ?? 'god';
    // C90-MAILCARD: every message names its card (field, reply chain, conversation or one mention);
    // an agent's message that names none is bounced to it before anything else happens.
    const link = yield* this.linkCardSteps(msg, reg, godId);
    if (link === 'bounced') return;
    // The hive has no separate human-approval queue — approvals are native to
    // each agent's Claude Code session (and approvable remotely). A message aimed
    // at "human" is handled by the god/orchestrator, the human's proxy here.
    const resolveTo = (to: string): string => resolveMailTo(to, godId);
    if (msg.supersedes?.length) this.dismissSupersededAsks(msg, reg);
    if (msg.needs_human === true) yield* this.surfaceNeedsHumanSteps(msg, reg, resolveTo(msg.to));
    // ZT-I1-MAIL §4.3 + §11.13(B): a reply from an agent closes the reply/outcome obligation it
    // answers in that agent's ledger (id or sender_id alias). Zero-token: tracking only, no wake.
    if (msg.in_reply_to) {
      // HIVE-DWIGHT-BG-REINVOKE (A): the act decides whether the reply discharges the work.
      try { this.mail.markReplied(msg.from, msg.in_reply_to, msg.id, resolveTo(msg.to), msg.needs_human === true ? 'blocked' : msg.act); } catch (e) {
        try { this.appendLog({ kind: 'mail-ledger-error', agentId: msg.from, id: msg.id, op: 'replied', error: String(e) }); } catch { /* noop */ }
      }
    }
    // REQUESTS-BADGE-84 rules B and C, at routing time (the requester's copy of an answer is
    // pruned after 7 days, so a later sweep cannot see it): an answer that cites more asks, or
    // answers the latest one in its conversation, closes them in the sender's ledger; a
    // `supersedes` closes the named asks in the recipient's. Zero-token: tracking only.
    if (msg.to !== 'broadcast') this.closeAnsweredAsks(msg, resolveTo(msg.to));
    const targets = msg.to === 'broadcast'
      // The roster for fan-out is the ACTIVE registry: skip the send-only prep
      // assistant and any archived agent (closed tab). Hookless providers are
      // NOT skipped — the per-target path below already serves them a terminal
      // work order, so excluding them here only made a broadcast invisible to an
      // agent that direct mail reaches fine. See selectBroadcastTargets.
      ? selectBroadcastTargets(reg.agents, msg.from)
      // Never deliver to self — guards a god → "human" message looping back to god.
      : [resolveTo(msg.to)].filter((t) => t !== msg.from);
    // ZT-I1-MAIL §11.18 #6 (god's ruling): a direct `to` must be EXACTLY a registry agent id,
    // checked here, before anything turns it into a path. 'broadcast', 'god' and 'human' keep
    // their routing meaning, and so does 'breaker' (GOD_ADDRESSES); everything else is an agent
    // id or nothing (no path semantics).
    const direct = msg.to !== 'broadcast' && !GOD_ADDRESSES.has(msg.to);
    const knownAgent = (id: unknown): boolean => typeof id === 'string' && Object.prototype.hasOwnProperty.call(reg.agents, id);
    // Targets that actually took delivery. The log below reports these instead of
    // intent, so a bounced or dropped message can never read as delivered.
    const delivered: string[] = [];
    for (const t of targets) {
      if (direct && !knownAgent(t)) {
        // Unknown id: the no-inbox bounce (#24), without resolving it to any directory.
        this.appendLog({ kind: 'drop', reason: 'no-inbox', from: msg.from, to: t, id: msg.id });
        if (t !== godId) {
          yield* this.deliverSteps({
            ...msg,
            to: godId,
            subject: `[undeliverable — no agent "${t}" on this floor; check the id against the roster] ${msg.subject}`
          }, godId);
        }
        continue;
      }
      // Q32 (god 7048a1 + 0f1672): only an EXPLICIT archive bounces. An agent the boot sweep
      // archived ('orphan') or whose process died on its own ('pty-exit') keeps receiving mail:
      // delivered now, surfaced when it is restored (e.g. mail in the seconds before a tab restore).
      if (direct && archivedForMail(reg.agents[t])) {
        // §4.2: mail to an archived agent bounces to the SENDER, who is best placed to re-route.
        // A sender that is archived, not an agent (the router, 'system', 'human') or the send-only
        // assistant gets the existing no-inbox rule instead: the bounce goes to god.
        const notice = `[undeliverable: ${t} is archived — resend to an active agent or god]`;
        const sender = reg.agents[msg.from];
        const toSender = knownAgent(msg.from) && !archivedForMail(sender) && !sender?.isAssistant;
        const bouncedTo = toSender ? msg.from : godId;
        this.appendLog({ kind: 'drop', reason: 'archived', from: msg.from, to: t, id: msg.id, bouncedTo });
        if (toSender) {
          // A `system` notice carrying the original subject and body, so the sender can resend.
          // Not a request of its own (no reply obligation) and not a reply to anything.
          yield* this.deliverSteps({
            ...msg, from: 'system', to: msg.from, act: 'inform', requires_reply: false, in_reply_to: null,
            supersedes: undefined, superseded_by: undefined, subject: `${notice} ${msg.subject}`
          }, msg.from);
        } else {
          yield* this.deliverSteps({ ...msg, to: godId, subject: `${notice} ${msg.subject}` }, godId);
        }
        continue;
      }
      // The send-only prep assistant must never be a delivery target: it doesn't
      // drain an inbox, so direct mail to it would rot unread (observed live: a
      // task brief plus the follow-up reprimand about the unread inbox, both
      // unread for hours). Bounce such mail to god instead, so the sender's intent
      // surfaces immediately and nothing is silently lost.
      if (reg.agents[t]?.isAssistant) {
        yield* this.deliverSteps({
          ...msg,
          to: godId,
          subject: `[bounced — "${t}" is the send-only prep assistant; route work to a real agent] ${msg.subject}`
        }, godId);
        continue;
      }
      // A provider without safe-idle lifecycle state (a hookless custom command)
      // would let direct mail rot unread. Claude and bridged Antigravity/Codex
      // receive directly into inbox/ for guarded renderer delivery. Otherwise try
      // a terminal work-order handoff to its REPL (#53);
      // if the renderer is unavailable, bounce to god to relay. God is exempt
      // (the bounce target).
      if (t !== godId && !canReceiveInbox(reg.agents[t]?.provider)) {
        if (!this.emitTerminalHandoff(msg, t)) {
          yield* this.deliverSteps({
            ...msg,
            to: godId,
            subject: `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a hookless CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`
          }, godId);
        } else delivered.push(t);
        continue;
      }
      // 1d — proxy-tier providers (qwen) CAN receive inbox, but only via a
      // SYNTHESIZED Stop, which just advances the cursor — the sidecar observes the
      // CLI's stream and can't inject a drain reason back into its turn. So the real
      // mail rides the terminal work-order path verbatim, exactly like a hookless
      // provider; the synthesized Stop→drain keeps the cursor in step.
      const proxyDesc = bridgeOf(reg.agents[t]?.provider);
      if (t !== godId && proxyDesc?.kind === 'proxy' && proxyDesc.inboxDelivery === 'terminal') {
        if (!this.emitTerminalHandoff(msg, t)) {
          yield* this.deliverSteps({
            ...msg,
            to: godId,
            subject: `[undeliverable — "${t}" runs ${reg.agents[t]?.provider ?? 'a proxy-tier CLI'} and the terminal handoff failed (renderer unavailable); relay this to it] ${msg.subject}`
          }, godId);
        } else delivered.push(t);
        continue;
      }
      if (yield* this.deliverSteps(msg, t)) { delivered.push(t); continue; }
      // No agents/<t>/inbox — an id that isn't on the floor. This was the one
      // delivery failure with neither bounce nor log, so the sender saw a routed
      // message and the mail simply ceased to exist. Record the drop beside the
      // hop-cap one and bounce to god, mirroring the undeliverable bounces above.
      this.appendLog({ kind: 'drop', reason: 'no-inbox', from: msg.from, to: t, id: msg.id });
      if (t !== godId) {
        yield* this.deliverSteps({
          ...msg,
          to: godId,
          subject: `[undeliverable — no agent "${t}" on this floor; check the id against the roster] ${msg.subject}`
        }, godId);
      }
    }
    this.appendLog({ kind: 'message', from: msg.from, to: msg.to, act: msg.act, subject: msg.subject, id: msg.id, delivered });
    if (link && delivered.length) this.indexMail(msg, link, delivered);
    this.emitMessage(msg, targets);
    // Main-process observer (e.g. the closing-time controller watching for the
    // team's ACKs and the god's COMPLETE). Best-effort, never breaks routing.
    try { this.routedObserver?.(msg, targets); } catch { /* observer error */ }
  }

  /** Observer invoked for EVERY routed message with its resolved targets.
   *  Used by main-process features that react to hive traffic (closing time). */
  private routedObserver: ((msg: HiveMessage, targets: string[]) => void) | null = null;
  setRoutedObserver(cb: ((msg: HiveMessage, targets: string[]) => void) | null): void {
    this.routedObserver = cb;
  }

  /** Tell the renderer a message was routed, with its resolved recipients, so
   *  the floor can fly an envelope from the sender to each one. Best-effort. */
  private emitMessage(msg: HiveMessage, targets: string[]): void {
    this.emit?.('hive:message', {
      id: msg.id,
      from: msg.from,
      to: msg.to,
      act: msg.act,
      subject: msg.subject,
      targets,
      // Coral-tints the floor envelope for a message the agent flagged for the
      // human (now routed to the god proxy). Cosmetic only — no queue behind it.
      needsHuman: msg.to === 'human'
    });
  }

  /** Non-Claude providers cannot drain hive inbox; hand direct mail to the
   *  renderer so it can queue a terminal work order for the target PTY. */
  private emitTerminalHandoff(msg: HiveMessage, targetId: string): boolean {
    // N2: remembered until the renderer confirms the PTY write (bounded; the renderer's
    // confirmation carries the header fields too, so a restart in between loses only the body hash).
    this.handoffs.set(`${targetId}|${msg.id}`, msg);
    if (this.handoffs.size > HiveManager.HANDOFFS_MAX) this.handoffs.delete(this.handoffs.keys().next().value as string);
    const delivered = this.emit?.('hive:terminalHandoff', {
      id: msg.id,
      from: msg.from,
      to: targetId,
      act: msg.act,
      subject: msg.subject,
      body: msg.body,
      requiresReply: msg.requires_reply,
      createdAt: msg.created_at
    }) === true;
    this.appendLog({
      kind: 'terminal-handoff',
      from: msg.from,
      to: targetId,
      act: msg.act,
      subject: msg.subject,
      id: msg.id,
      delivered
    });
    return delivered;
  }

  /** N2: terminal work orders emitted and not yet confirmed written, by `<target>|<id>`. */
  private readonly handoffs = new Map<string, HiveMessage>();
  static readonly HANDOFFS_MAX = 500;

  /** Q34 (god 7048a1) as the backstop of god 1c7544: a leftover is RE-announced at most this often. */
  static readonly WORK_ORDER_LEFTOVER_MAX_REANNOUNCE = 3;
  /** Before re-announce n (1-based): 5, 10, 20 minutes (the F4 cadence); the renderer holds a
   *  handoff until the agent is idle, so an unconfirmed one is not re-offered sooner. */
  static workOrderLeftoverDelayMs(n: number): number {
    return Math.min(30 * 60_000, 5 * 60_000 * 2 ** Math.max(0, n - 1));
  }
  /** Leftover announcements this session, by `<agent>|<id>`: how many, when the next is due, and
   *  whether the loud stuck row was written. */
  private readonly leftoverAnnounces = new Map<string, { count: number; nextAt: number; stuck: boolean }>();

  /**
   * ZT-I1-MAIL god 1c7544 (Jim's work-order leftover finding) + Q34: a WORK-ORDER agent (no Stop,
   * no inbox reader) with message files in inbox/ (written before 1.1.75, or while it ran a hook
   * provider) gets each one through the NORMAL terminal work-order handoff, carrying its body;
   * the renderer's COMMITTED confirmation (recordWorkOrderDelivered) acts it via work-order and
   * the harness archives the file to .done. No nudge text, no agent move.
   * An unconfirmed handoff is re-announced at most WORK_ORDER_LEFTOVER_MAX_REANNOUNCE times (5,
   * 10, 20 min apart); then it stops, the file stays listed (backlog, Threads panel) and one loud
   * `mail-work-order-file-stuck` row is written. A failed emit (renderer down) is not an
   * announcement. Unparseable files and Q15/Q28 closed entries are left listed, never handed off.
   * Files the ledger does not know are first recorded delivered (reconcileInbox), so they count in
   * the backlog. The caller (the wake beat) runs it only for live agents whose mail mode is work-order.
   */
  handOffWorkOrderLeftovers(agentId: string, now: number = Date.now()): { handedOff: string[]; stuck: string[] } {
    const out = { handedOff: [] as string[], stuck: [] as string[] };
    const root = this.root();
    if (!root || !isValidMailId(agentId)) return out;
    const inbox = join(root, 'agents', agentId, 'inbox');
    let names: string[];
    try { names = readdirSync(inbox); } catch { return out; }
    const ids = names.filter((n) => n.endsWith('.json') && !n.includes('.tmp')).map((n) => n.slice(0, -'.json'.length)).filter(isValidMailId).sort();
    const prefix = `${agentId}|`;
    const onDisk = new Set(ids);
    for (const k of [...this.leftoverAnnounces.keys()]) if (k.startsWith(prefix) && !onDisk.has(k.slice(prefix.length))) this.leftoverAnnounces.delete(k);
    // A file the ledger does not know yet (another writer) is recorded delivered first, so it
    // counts in the backlog until its work order is confirmed (it is never a wake: pending is
    // empty for a work-order agent).
    try { this.mail.reconcileInbox(agentId); } catch { /* the ledger logs its own failures */ }
    let entries: Record<string, { state: string; missingAt?: number | null }> = {};
    try { entries = this.mail.ledger(agentId).entries; } catch { entries = {}; }
    const max = HiveManager.WORK_ORDER_LEFTOVER_MAX_REANNOUNCE;
    for (const id of ids) {
      const e = entries[id];
      if (e?.missingAt) continue;
      if (e?.state === 'acted') { try { this.mail.recordWorkOrderLeftover(agentId, { id, from: '?' }); } catch { /* next beat */ } continue; }
      const key = `${prefix}${id}`;
      const st = this.leftoverAnnounces.get(key) ?? { count: 0, nextAt: 0, stuck: false };
      if (st.stuck || (st.count > 0 && now < st.nextAt)) continue;
      if (st.count > max) {
        st.stuck = true;
        this.leftoverAnnounces.set(key, st);
        out.stuck.push(id);
        continue;
      }
      let msg: HiveMessage;
      try {
        const full = join(inbox, `${id}.json`);
        if (statSync(full).size > 1024 * 1024) continue;
        const parsed = JSON.parse(readFileSync(full, 'utf8')) as Partial<HiveMessage>;
        if (!parsed || typeof parsed !== 'object') continue;
        msg = { ...(parsed as HiveMessage), id, to: agentId };
      } catch { continue; }
      if (!this.emitTerminalHandoff(msg, agentId)) continue;
      st.count += 1;
      st.nextAt = now + HiveManager.workOrderLeftoverDelayMs(st.count);
      this.leftoverAnnounces.set(key, st);
      out.handedOff.push(id);
    }
    if (out.stuck.length) {
      this.appendLog({ kind: 'mail-work-order-file-stuck', agentId, ids: out.stuck, announces: max + 1, why: 'work-order handoff never confirmed; no longer announced, the file stays listed' });
    }
    return out;
  }

  /**
   * ZT-I1-MAIL N2 (§11.17): the renderer confirmed (COMMITTED) the PTY write of the terminal work
   * order for `messageId`. The whole body is in the typed text, so the ledger records it
   * `acted via:"work-order"` (never in the backlog). `fallback` carries the header fields the
   * renderer holds, for a confirmation that arrives after this process forgot the handoff.
   * Idempotent; never throws.
   */
  recordWorkOrderDelivered(agentId: string, messageId: string, fallback: { from?: unknown; act?: unknown; subject?: unknown; requiresReply?: unknown } = {}): boolean {
    if (typeof agentId !== 'string' || typeof messageId !== 'string' || !agentId || !messageId) return false;
    const key = `${agentId}|${messageId}`;
    const known = this.handoffs.get(key);
    const msg = known ?? {
      id: messageId,
      from: typeof fallback.from === 'string' ? fallback.from : '?',
      act: (typeof fallback.act === 'string' ? fallback.act : 'inform') as MessageAct,
      subject: typeof fallback.subject === 'string' ? fallback.subject : '',
      requires_reply: fallback.requiresReply === true
    };
    try {
      // god 1c7544: a leftover inbox file handed off as a work order is acted via work-order and
      // its file archived to .done by the harness.
      const root = this.root();
      if (root && isValidMailId(agentId) && isValidMailId(messageId) && existsSync(join(root, 'agents', agentId, 'inbox', `${messageId}.json`))) {
        this.mail.recordWorkOrderLeftover(agentId, msg as HiveMessage);
        this.handoffs.delete(key);
        this.leftoverAnnounces.delete(key);
        return true;
      }
      // Q14: a confirmation this process has no handoff for (it arrived after a restart) is
      // recorded from the header fields only: restored, with no body hash.
      this.mail.recordWorkOrder(agentId, msg as HiveMessage, { restored: !known });
      this.handoffs.delete(key);
      return true;
    } catch (e) {
      this.appendLog({ kind: 'mail-ledger-error', agentId, id: messageId, op: 'work-order', error: String(e) });
      return false;
    }
  }

  // — router: drain outboxes → inboxes —

  /**
   * HYBRID router (pre-M1 event-wake bridge). The FILES are authoritative: an fs.watch
   * callback on an outbox schedules that dirty outbox only; the slow interval is the
   * whole-tree reconciliation that repairs lost or broken watchers. Starting runs one
   * immediate catch-up scan, so a restart or power-resume routes what waited.
   */
  /** Watch hints normally drain one dirty outbox.  This slow full scan is only
   * the loss-recovery backstop for dropped/failed watchers. */
  static readonly ROUTER_RECONCILE_MS = 10_000;
  startRouter(intervalMs = HiveManager.ROUTER_RECONCILE_MS): void {
    // HIVE-DISPOSE-INFLIGHT-REARM: a power resume or unlock between dispose() and the folder's
    // delete restarts the router; on a disposed manager that arms nothing until reopen().
    if (this.readsRefused) return;
    if (this.routerTimer || !this.enabled()) return;
    this.routerGeneration++;
    this.routerTimer = this.routerRuntime.setInterval(() => this.reconcileRouterAsync(), intervalMs);
    try { this.refreshOutboxWatchers(); void this.routeOnce().catch(() => { /* the interval retries */ }); } catch { /* the interval retries */ }
  }

  /** The missed-watch safety net uses async directory I/O and never overlaps. */
  private async reconcileRouterAsync(): Promise<void> {
    if (this.routerReconciling || !this.routerTimer) return;
    const root = this.root();
    if (!root) return;
    this.routerReconciling = true;
    try {
      const agentsDir = join(root, 'agents');
      await this.countedRead(agentsDir, async () => {
        const ids = await fsPromises.readdir(agentsDir);
        const agents = this.registry().agents;
        // ROUTER-ASYNC-DELIVER-107: no existence read here: the pass reads each outbox once and
        // skips one that is missing, so a probe read doubled every idle outbox's reads.
        for (const id of ids) {
          if (agents[id]?.archived) continue;
          this.scheduleRouteOnce(join(agentsDir, id, 'outbox'));
        }
        await this.refreshOutboxWatchersAsync(agentsDir, agents);
      });
    } catch { /* a later bounded pass retries */ }
    finally { this.routerReconciling = false; }
  }

  stopRouter(): void {
    if (this.routerTimer) { this.routerRuntime.clearInterval(this.routerTimer); this.routerTimer = null; }
    this.routerGeneration++;
    this.routeQueued = false;
    this.routeDirtyOutboxes.clear();
    for (const w of this.outboxWatchers.values()) { try { w.close(); } catch { /* already closed */ } }
    this.outboxWatchers.clear();
  }

  /** Watch every active agent's outbox; close watchers whose directory is gone or archived. */
  refreshOutboxWatchers(): void {
    const root = this.root();
    const want = new Set<string>();
    const agentsDir = root ? join(root, 'agents') : null;
    if (agentsDir && existsSync(agentsDir)) {
      const agents = this.registry().agents;
      for (const id of readdirSync(agentsDir)) {
        if (agents[id]?.archived) continue;
        const outbox = join(agentsDir, id, 'outbox');
        if (existsSync(outbox)) want.add(outbox);
      }
    }
    for (const [dir, w] of this.outboxWatchers) {
      if (want.has(dir)) continue;
      try { w.close(); } catch { /* already closed */ }
      this.outboxWatchers.delete(dir);
    }
    for (const dir of want) {
      if (this.outboxWatchers.has(dir)) continue;
      try {
        const w = this.routerRuntime.watch(dir, () => this.scheduleRouteOnce(dir));
        // A broken watcher is dropped; the next reconciliation re-attaches it.
        const drop = (): void => {
          if (this.outboxWatchers.get(dir) !== w) return;
          this.outboxWatchers.delete(dir);
          try { w.close(); } catch { /* already closed */ }
        };
        w.on('error', drop);
        w.on('close', drop);
        this.outboxWatchers.set(dir, w);
      } catch { /* unwatchable now: the interval scan still routes it */ }
    }
  }

  /** The directories currently watched (diagnostics and tests). */
  /** Async watcher refresh used only by the periodic missed-event backstop. */
  private async refreshOutboxWatchersAsync(agentsDir: string, agents: Registry['agents']): Promise<void> {
    let ids: string[];
    try { ids = await fsPromises.readdir(agentsDir); } catch { ids = []; }
    const want = new Set<string>();
    for (const id of ids) {
      if (agents[id]?.archived) continue;
      const outbox = join(agentsDir, id, 'outbox');
      try { if ((await fsPromises.stat(outbox)).isDirectory()) want.add(outbox); } catch { /* gone */ }
    }
    // A reconciliation already in flight outlives stopRouter(); it must not re-arm watchers.
    if (this.readsRefused) return;
    for (const [dir, w] of this.outboxWatchers) {
      if (want.has(dir)) continue;
      try { w.close(); } catch { /* already closed */ }
      this.outboxWatchers.delete(dir);
    }
    for (const dir of want) {
      if (this.outboxWatchers.has(dir)) continue;
      try {
        const w = this.routerRuntime.watch(dir, () => { this.scheduleRouteOnce(dir); });
        const drop = (): void => {
          if (this.outboxWatchers.get(dir) !== w) return;
          this.outboxWatchers.delete(dir);
          try { w.close(); } catch { /* already closed */ }
        };
        w.on('error', drop); w.on('close', drop);
        this.outboxWatchers.set(dir, w);
      } catch { /* retry next reconciliation */ }
    }
  }

  watchedOutboxes(): string[] {
    return [...this.outboxWatchers.keys()].sort();
  }

  /** Close an outbox watcher before lifecycle code removes its agent directory. */
  closeOutboxWatcher(dir: string): void {
    const watcher = this.outboxWatchers.get(dir);
    if (!watcher) return;
    this.outboxWatchers.delete(dir);
    try { watcher.close(); } catch { /* already closed */ }
  }

  /** Coalesce every hint in this turn into ONE authoritative scan (event scheduling, not a timer). */
  private scheduleRouteOnce(outbox: string): void {
    if (!this.routerTimer) return;
    this.routeDirtyOutboxes.add(outbox);
    if (this.routeQueued) return;
    this.routeQueued = true;
    const generation = this.routerGeneration;
    this.routerRuntime.setImmediate(() => {
      if (generation !== this.routerGeneration) return;
      // The dirty set is taken when the pass starts, not now: hints that arrive while an earlier
      // pass is still awaiting its writes join this one queued pass instead of queueing more.
      void this.enqueueRoutePass(() => {
        if (generation !== this.routerGeneration) return null;
        this.routeQueued = false;
        if (!this.routerTimer) return null;
        const dirty = [...this.routeDirtyOutboxes];
        this.routeDirtyOutboxes.clear();
        return dirty;
      }).catch(() => { /* the reconciliation retries */ });
    });
  }

  /** Re-read a partial outbox file even when its writer emits no second watch hint. */
  private scheduleRouteOnceAfter(outbox: string, delayMs: number): void {
    // HIVE-DISPOSE-INFLIGHT-REARM: a pass whose read was open at dispose() ends here when the file
    // is half-written; it arms no retry timer on a disposed manager.
    if (this.readsRefused) return;
    const generation = this.routerGeneration;
    this.routerRuntime.setTimeout(() => {
      if (generation !== this.routerGeneration || !this.routerTimer) return;
      this.scheduleRouteOnce(outbox);
    }, Math.max(1, delayMs));
  }

  /** Stable enough to recognise an unchanged file after a rejected-file archive fails. */
  private outboxFingerprint(full: string): string | null {
    try {
      const stat = statSync(full);
      return `${stat.size}:${stat.mtimeMs}`;
    } catch {
      return null;
    }
  }

  /**
   * The single terminal path for malformed or unroutable outbox files. It always
   * reports the failure to the sender and floor; an archive failure is remembered
   * by fingerprint so an unchanged locked file cannot spam the log or its sender.
   * LAG-SYNC-FS-TAIL-108: the move to bad- is off the main thread and awaited here, inside the
   * single-flight pass, before the notice that says whether it was archived.
   */
  private async rejectOutboxFile(
    outbox: string,
    full: string,
    from: string,
    file: string,
    reason: 'parse-failed' | 'route-failed',
    detail: string,
    error: unknown
  ): Promise<boolean> {
    const owedNotice = this.rejectedNotice(from, file, detail, true);
    const owed = await this.writeOwedNotice(outbox, file, { kind: 'rejected', id: owedNotice.id, detail });
    let archived = false;
    try {
      await fsPromises.rename(full, join(outbox, '.sent', `bad-${file}`));
      this.stopIfDisposed();
      archived = true;
    } catch (archiveError) {
      if (archiveError instanceof HiveDisposedError) throw archiveError;
      this.stopIfDisposed();
      this.appendLog({ kind: 'outbox-reject-archive-failed', from, file, reason, detail, error: String(archiveError) });
    }
    const done = await this.runRouteAsync(this.rejectOutboxFileSteps(full, from, file, reason, detail, error, archived, archived ? owedNotice : undefined));
    await this.dropOwedNotice(owed);
    return done;
  }
  private *rejectOutboxFileSteps(
    full: string,
    from: string,
    file: string,
    reason: 'parse-failed' | 'route-failed',
    detail: string,
    error: unknown,
    archived: boolean,
    given?: HiveMessage
  ): RouteSteps<boolean> {
    const notice = given ?? this.rejectedNotice(from, file, detail, archived);
    const notified = yield* this.deliverSteps(notice, from);
    this.emitMessage(notice, notified ? [from] : []);
    this.appendLog({ kind: 'outbox-rejected', from, file, reason, detail, error: String(error), notified, archived });
    if (!archived) this.outboxRejectNotices.set(full, this.outboxFingerprint(full));
    return true;
  }

  /** HIVE-DUP-DONE-MAIL: the recent-delivery keys for `root`, pruned to the window (loaded once per root). */
  private async outboxDedupEntries(root: string): Promise<Map<string, { id: string; ts: number }>> {
    if (this.outboxDedup?.root !== root) {
      const entries = new Map<string, { id: string; ts: number }>();
      const take = (e: unknown): void => {
        const x = (e ?? {}) as { key?: unknown; id?: unknown; ts?: unknown };
        if (typeof x.key === 'string' && typeof x.id === 'string' && typeof x.ts === 'number') entries.set(x.key, { id: x.id, ts: x.ts });
      };
      let legacy = false;
      try {
        const raw = JSON.parse(await this.readTextAsync(join(root, OUTBOX_DEDUP_LEGACY_FILE))) as { entries?: unknown };
        legacy = true;
        for (const e of Array.isArray(raw.entries) ? raw.entries : []) take(e);
      } catch (e) {
        if (e instanceof HiveDisposedError) throw e;
        // present but unreadable: still the legacy file, removed by the first compaction
        if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') legacy = true;
      }
      let lines = 0;
      let torn = false;
      try {
        const text = await this.readTextAsync(join(root, OUTBOX_DEDUP_FILE));
        torn = text.length > 0 && !text.endsWith('\n');
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          lines++;
          // a torn or corrupt line is a dead line: skipped, and gone at the next compaction
          try { take(JSON.parse(line)); } catch { /* skip */ }
        }
      } catch (e) { if (e instanceof HiveDisposedError) throw e; /* none yet, or unreadable: start empty (a missed suppression only delivers, as before) */ }
      // another pass for this root may have loaded it while this one awaited its reads
      if (this.outboxDedup?.root !== root) this.outboxDedup = { root, entries, lines, torn, legacy };
    }
    const entries = this.outboxDedup!.entries;
    const now = outboxDedupClock.now();
    // Jim S1: an entry stamped well in the future (the clock went back) would suppress for longer
    // than the window; drop it (a missed suppression only delivers, as before).
    for (const [k, v] of entries) if (now - v.ts >= OUTBOX_DEDUP_WINDOW_MS || v.ts - now > OUTBOX_DEDUP_CLOCK_SLACK_MS) entries.delete(k);
    return entries;
  }

  /** Record one delivery: set it in the window and append its line (awaited by the caller before
   *  the .sent rename), so a router restart cannot deliver a repeat. */
  private async recordOutboxDedup(root: string, key: string, v: { id: string; ts: number }): Promise<void> {
    const state = this.outboxDedup;
    if (!state || state.root !== root) return;
    state.entries.set(key, v);
    const line = `${state.torn ? '\n' : ''}${JSON.stringify({ key, ...v })}\n`;
    try {
      await fsPromises.appendFile(join(root, OUTBOX_DEDUP_FILE), line, 'utf8');
      this.stopIfDisposed();
      state.torn = false;
      state.lines++;
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      this.appendLog({ kind: 'outbox-dedup-save-failed', error: String(error) });
    }
  }

  /** Rewrite the log as the live window, only when its dead lines outnumber the live ones (or the
   *  legacy file is still there). Runs at the end of a pass, after every .sent rename, and inside the
   *  single-flight chain, so no append can interleave with it. */
  private async compactOutboxDedup(root: string): Promise<void> {
    const state = this.outboxDedup;
    if (!state || state.root !== root) return;
    const live = state.entries.size;
    if (!state.legacy && !(state.lines >= OUTBOX_DEDUP_COMPACT_MIN_LINES && state.lines - live > live)) return;
    const text = [...state.entries].map(([key, v]) => `${JSON.stringify({ key, ...v })}\n`).join('');
    try {
      await atomicWriteTextAsync(join(root, OUTBOX_DEDUP_FILE), text);
      this.stopIfDisposed();
      state.lines = live;
      state.torn = false;
      if (state.legacy) {
        await fsPromises.rm(join(root, OUTBOX_DEDUP_LEGACY_FILE), { force: true });
        this.stopIfDisposed();
        state.legacy = false;
      }
      this.appendLog({ kind: 'outbox-dedup-compacted', live });
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      this.appendLog({ kind: 'outbox-dedup-save-failed', op: 'compact', error: String(error) });
    }
  }

  /** An exact repeat is kept (renamed aside in .sent, not a .json there) and never delivered.
   *  Returns the kept name, or null when the rename is held.
   *  LAG-SYNC-FS-TAIL-108: off the main thread, awaited by the pass (as archiveDeliveredOutbox). */
  private async archiveDuplicateOutbox(outbox: string, full: string, from: string, file: string, keptName?: string): Promise<string | null> {
    const kept = keptName ?? `${file}.duplicate-${outboxDedupClock.now()}`;
    try {
      await fsPromises.rename(full, join(outbox, '.sent', kept));
      this.stopIfDisposed();
      return kept;
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      // Held: the next scan retries only the archive (same as a delivered file whose archive failed).
      this.outboxDeliveredArchives.set(full, this.outboxFingerprint(full));
      this.noteOutboxArchiveFailure(full, from, file, error);
      return null;
    }
  }

  /** Report an archive lock once for these contents, then report when it eventually clears. */
  private noteOutboxArchiveFailure(full: string, from: string, file: string, error: unknown): void {
    const fingerprint = this.outboxFingerprint(full);
    if (this.outboxArchiveFailures.has(full) && this.outboxArchiveFailures.get(full) === fingerprint) return;
    this.outboxArchiveFailures.set(full, fingerprint);
    this.appendLog({ kind: 'outbox-archive-failed', from, file, error: String(error) });
  }

  private noteOutboxArchiveCleared(full: string, from: string, file: string): void {
    if (!this.outboxArchiveFailures.delete(full)) return;
    this.appendLog({ kind: 'outbox-archive-cleared', from, file });
  }

  /** Archive after delivery; a transient archive lock is never a route failure. */
  private async archiveDeliveredOutbox(outbox: string, full: string, from: string, file: string): Promise<boolean> {
    try {
      // LAG-SYNC-FS-TAIL-108: off the main thread (one rename held it for 540 ms). The pass awaits it, and
      // passes are single-flight, so no later pass sees the file before it is in .sent or held below.
      await fsPromises.rename(full, join(outbox, '.sent', file));
      this.stopIfDisposed();
      this.outboxDeliveredArchives.delete(full);
      this.noteOutboxArchiveCleared(full, from, file);
      return true;
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      this.stopIfDisposed();
      this.outboxDeliveredArchives.set(full, this.outboxFingerprint(full));
      this.noteOutboxArchiveFailure(full, from, file, error);
      return false;
    }
  }

  /** Drain all outboxes for reconciliation, or only watcher-dirtied outboxes. Resolves to the
   *  number routed. ROUTER-ASYNC-DELIVER-107: passes are single-flight (routeChain): this one
   *  starts once every earlier pass has settled. Every inbox write is awaited before its ledger
   *  entry, its wake and the outbox file's rename to .sent. */
  routeOnce(dirtyOutboxes?: Iterable<string>): Promise<number> {
    const dirty = dirtyOutboxes === undefined ? undefined : [...dirtyOutboxes];
    // HIVE-DISPOSE-INFLIGHT-REARM: asked when the pass STARTS, so a pass asked for after dispose()
    // and one queued before it behind an earlier pass both do nothing until reopen().
    return this.enqueueRoutePass(() => (this.readsRefused ? null : dirty));
  }

  /** Chain one pass behind the earlier ones. `take` runs when the pass starts and names its
   *  outboxes (undefined: all of them; null: skip the pass). */
  private enqueueRoutePass(take: () => string[] | undefined | null): Promise<number> {
    const pass = this.routeChain.then(() => {
      const dirty = take();
      return dirty === null ? 0 : this.routePass(dirty);
    });
    this.routeChain = pass.catch(() => undefined);
    return pass;
  }

  /** Settles once every pass queued so far has finished (shutdown and tests). */
  routerIdle(): Promise<void> {
    return this.routeChain.then(() => undefined);
  }

  private async routePass(dirtyOutboxes?: string[]): Promise<number> {
    const root = this.root();
    if (!root) return 0;
    const agentsDir = join(root, 'agents');
    // LAG-NAMED-STALLS-RESIDUAL-108: every active agent's ledger is loaded off the main thread
    // before this pass delivers into any of them (a corrupt one is rebuilt from files read there).
    try {
      const agents = this.registry().agents;
      await this.mail.warm(Object.keys(agents).filter((a) => !agents[a]?.archived));
    } catch { /* the delivery loads what is not loaded */ }
    const fullScan = dirtyOutboxes === undefined;
    let agentIds: string[] = [];
    if (fullScan) {
      try { agentIds = await fsPromises.readdir(agentsDir); } catch { return 0; }
    }
    let routed = 0;
    let rejected = 0;
    let archived = 0;
    const liveOutboxFiles = new Set<string>();
    const outboxes: Array<[string, string]> = fullScan
      ? agentIds.map((id) => [id, join(agentsDir, id, 'outbox')])
      : [...(dirtyOutboxes ?? [])].map((outbox) => [basename(dirname(outbox)), outbox]);
    for (const [id, outbox] of outboxes) {
      let names: string[];
      await this.deliverOwedNotices(id, outbox);
      try { names = await fsPromises.readdir(outbox); } catch { continue; }
      this.stopIfDisposed();
      for (const f of names) {
        if (!f.endsWith('.json')) continue;
        const full = join(outbox, f);
        liveOutboxFiles.add(full);
        const deliveredFingerprint = this.outboxDeliveredArchives.get(full);
        if (deliveredFingerprint !== undefined) {
          if (deliveredFingerprint === this.outboxFingerprint(full)) {
            archived += Number(await this.archiveDeliveredOutbox(outbox, full, id, f));
            continue;
          }
          // The sender replaced the stranded file, so route the new payload normally.
          this.outboxDeliveredArchives.delete(full);
          // Its earlier archive failure belongs to the replaced payload, not this one.
          this.outboxArchiveFailures.delete(full);
        }
        const priorRejection = this.outboxRejectNotices.get(full);
        if (priorRejection !== undefined) {
          if (priorRejection === this.outboxFingerprint(full)) continue;
          this.outboxRejectNotices.delete(full);
        }
        let partial: Partial<HiveMessage>;
        let outboxText = '';
        try {
          outboxText = await this.readTextAsync(full);
          this.stopIfDisposed();
          partial = JSON.parse(outboxText) as Partial<HiveMessage>;
        } catch (error) {
          if (error instanceof HiveDisposedError) throw error;
          this.stopIfDisposed();
          // A non-atomic writer may still be streaming this file. Leave it in
          // place for subsequent polling passes; only a bounded failure becomes
          // a visible rejection.
          const now = Date.now();
          try {
            const freshFor = now - statSync(full).mtimeMs;
            if (freshFor < OUTBOX_FRESH_WRITE_GRACE_MS) {
              this.scheduleRouteOnceAfter(outbox, Math.min(OUTBOX_FRESH_WRITE_GRACE_MS, Math.max(1, OUTBOX_FRESH_WRITE_GRACE_MS - freshFor)));
              continue;
            }
          } catch {
            continue; // writer removed or replaced it; a later scan sees the new state
          }
          const prior = this.outboxParseRetries.get(full);
          // fs.watch can report several chunks of one write in the same turn.
          // They are hints, not independent retries: wait before re-reading.
          if (prior && now < prior.retryAfter) {
            this.scheduleRouteOnceAfter(outbox, prior.retryAfter - now);
            continue;
          }
          const attempts = (prior?.attempts ?? 0) + 1;
          if (attempts < OUTBOX_PARSE_RETRY_LIMIT) {
            this.outboxParseRetries.set(full, { attempts, retryAfter: now + OUTBOX_PARSE_RETRY_DEBOUNCE_MS });
            this.appendLog({ kind: 'outbox-parse-retry', from: id, file: f, attempts });
            this.scheduleRouteOnceAfter(outbox, OUTBOX_PARSE_RETRY_DEBOUNCE_MS);
            continue;
          }
          this.outboxParseRetries.delete(full);
          rejected += Number(await this.rejectOutboxFile(
            outbox, full, id, f,
            'parse-failed',
            `malformed JSON after ${attempts} attempts`,
            error
          ));
          continue;
        }
        this.outboxParseRetries.delete(full);
        try {
          if (!partial || typeof partial !== 'object') throw new Error('unroutable: message must be an object');
          if (partial.to !== undefined && typeof partial.to !== 'string') throw new Error('unroutable: to must be a string');
          // REPLY-LINK-GAP: accept the protocol's common historical spellings, but make their
          // canonical meaning explicit before validation and routing. Unknown acts still take
          // the visible sender-notice path below.
          const wire = partial as Partial<HiveMessage> & { inReplyTo?: unknown };
          const normalised: string[] = [];
          const originalAct = (wire as { act?: unknown }).act;
          if (Object.prototype.hasOwnProperty.call(wire, 'inReplyTo')) {
            if (partial.in_reply_to === undefined) partial.in_reply_to = wire.inReplyTo as string | null;
            delete wire.inReplyTo;
            normalised.push('inReplyTo->in_reply_to');
          }
          if (originalAct === 'reply' || originalAct === 'answer') {
            partial.act = partial.in_reply_to !== undefined && partial.in_reply_to !== null ? 'done' : 'inform';
            normalised.push(`${originalAct}->${partial.act}`);
          } else if (originalAct === 'ack') {
            partial.act = 'agree';
            normalised.push('ack->agree');
          }
          if (normalised.length) this.appendLog({ kind: 'outbox-normalised', from: id, file: f, mappings: normalised });
          if (partial.act !== undefined && !isMessageAct(partial.act)) {
            throw new Error(`unroutable: act must be one of ${[...MESSAGE_ACTS].join(', ')}`);
          }
          if (Object.prototype.hasOwnProperty.call(partial, 'inReplyTo')) {
            throw new Error('unroutable: use in_reply_to, not inReplyTo');
          }
          if (partial.in_reply_to !== undefined && partial.in_reply_to !== null && typeof partial.in_reply_to !== 'string') {
            throw new Error('unroutable: in_reply_to must be a string or null');
          }
          // MAIL-EMPTY-SUBJECT-BODY-195: a message that says nothing (no subject and no body, or only
          // whitespace) was delivered as an empty mail. Either one alone is a message (a one-line
          // subject, or a body under no title), so only both blank is refused.
          if (partial.subject !== undefined && typeof partial.subject !== 'string') throw new Error('unroutable: subject must be a string');
          if (partial.body !== undefined && typeof partial.body !== 'string') throw new Error('unroutable: body must be a string');
          if (!partial.subject?.trim() && !partial.body?.trim()) throw new Error('unroutable: subject and body are both empty');
          const fileId = partial.id === undefined || partial.id === null ? this.outboxFileMailId(id, f, full, outboxText) : undefined;
          const msg = this.normalize(fileId ? { ...partial, id: fileId } : partial, id);
          msg.from = id; // sender is authoritative — the owning directory
          // HIVE-DUP-DONE-MAIL: an exact repeat within the window is archived, not delivered. The
          // key is taken before routeMessage, which may prefix the subject. A message whose sender
          // set its own id is left to the mail ledger's §4.1 admission, which already drops a
          // same-id same-content resend (mail-dedup) and reassigns a colliding id; this check covers
          // the case §4.1 cannot see: no id, so every rewrite of the file got a fresh one.
          const dedup = await this.outboxDedupEntries(root);
          this.stopIfDisposed();
          const key = outboxDedupKey(id, msg);
          const prior = partial.id === undefined || partial.id === null ? dedup.get(key) : undefined;
          if (prior) {
            if (prior.id === msg.id) { await this.archiveDeliveredOutbox(outbox, full, id, f); continue; }
            const keptName = `${f}.duplicate-${outboxDedupClock.now()}`;
            let kept: string | null = keptName;
            const firstAt = new Date(prior.ts).toISOString();
            const notice = this.duplicateNotice(id, f, prior.id, firstAt, keptName);
            const owed = await this.writeOwedNotice(outbox, f, { kind: 'duplicate', id: notice.id, kept: keptName, priorId: prior.id, firstAt });
            kept = await this.archiveDuplicateOutbox(outbox, full, id, f, keptName);
            if (kept === null) notice.body = notice.body.replace(`outbox/.sent/${keptName}`, `outbox/.sent/${f}`);
            const notified = await this.runRouteAsync(this.deliverSteps(notice, id));
            this.emitMessage(notice, notified ? [id] : []);
            await this.dropOwedNotice(owed);
            this.appendLog({ kind: 'outbox-duplicate', from: id, to: msg.to, act: msg.act, file: f, firstId: prior.id, duplicateId: msg.id, firstAt, notified, noticeId: notice.id });
            continue;
          }
          await this.runRouteAsync(this.routeMessageSteps(msg));
          routed++;
          if (partial.id === undefined || partial.id === null) {
            await this.recordOutboxDedup(root, key, { id: msg.id, ts: outboxDedupClock.now() });
          }
        } catch (error) {
          // A parsed payload that cannot route is terminal too: keep it visible,
          // rather than retrying it forever on every watcher hint and poll.
          if (error instanceof HiveDisposedError) throw error;
          const reason = error instanceof Error ? error.message : String(error);
          rejected += Number(await this.rejectOutboxFile(outbox, full, id, f, 'route-failed', reason, error));
          continue;
        }
        await this.archiveDeliveredOutbox(outbox, full, id, f);
      }
    }
    // A file removed by its writer or routed successfully must not leave a stale
    // retry count that could punish a later file reusing the same name.
    // A periodic pass scans only dirty directories, but must still forget files
    // removed from those directories. Otherwise a later same-named file inherits
    // retry state and these small maps grow until a router restart.
    const scannedOutboxes = new Set(outboxes.map(([, outbox]) => outbox));
    const wasScanned = (full: string): boolean => fullScan || scannedOutboxes.has(dirname(full));
    for (const full of this.outboxParseRetries.keys()) {
      if (wasScanned(full) && !liveOutboxFiles.has(full)) this.outboxParseRetries.delete(full);
    }
    for (const full of this.outboxRejectNotices.keys()) {
      if (wasScanned(full) && !liveOutboxFiles.has(full)) this.outboxRejectNotices.delete(full);
    }
    for (const full of this.outboxDeliveredArchives.keys()) {
      if (wasScanned(full) && !liveOutboxFiles.has(full)) this.outboxDeliveredArchives.delete(full);
    }
    for (const full of this.outboxArchiveFailures.keys()) {
      if (wasScanned(full) && !liveOutboxFiles.has(full)) this.outboxArchiveFailures.delete(full);
    }
    if (routed > 0 || rejected > 0 || archived > 0) {
    }
    await this.compactOutboxDedup(root);
    return routed;
  }

  // — read helpers (for IPC / UI) —

  /** The roster for readers: a shared, deep-frozen object (read-only; mutate through
   *  registryForMutation). `fresh` skips the revalidate window (a stat still decides). */
  registry(fresh = false): Registry {
    const root = this.root();
    if (!root) return this.emptyRegistry();
    try {
      return this.readAuthoritativeJsonCached(join(root, 'registry.json'), () => this.emptyRegistry(), fresh);
    } catch (error) {
      if (error instanceof HiveAuthorityCorruptError) return this.emptyRegistry();
      throw error;
    }
  }
  board(): string {
    const root = this.root();
    return root && existsSync(join(root, 'board.md')) ? readFileSync(join(root, 'board.md'), 'utf8') : '';
  }
  /** The task ledger for readers: a shared, deep-frozen object (read-only; mutate through
   *  addTask / patchTask / deleteTask / writeTasks). `fresh` skips the revalidate window (a stat still decides). */
  tasks(fresh = false): unknown {
    const root = this.root();
    if (!root) return { tasks: [] };
    try {
      return this.readAuthoritativeJsonCached(join(root, 'tasks.json'), () => ({ tasks: [] }), fresh);
    } catch (error) {
      if (error instanceof HiveAuthorityCorruptError) return { tasks: [] };
      throw error;
    }
  }

  /** Force a fresh integrity scan for the small set of UI-readable authorities. */
  integrityIssues(): HiveIntegrityIssue[] {
    this.registry(true);
    this.tasks(true);
    return this.integrityIssuesSnapshot();
  }

  /**
   * The IPC/UI form of integrityIssues().  Keep the synchronous form above for
   * the (many) synchronous callers, but never make the renderer's two-second
   * banner poll wait on a filesystem stat or authority read on Electron main.
   * MailLedger's notices are process-local state, so this has precisely the
   * same result as integrityIssues() after refreshing the two file authorities.
   */
  async integrityIssuesAsync(): Promise<HiveIntegrityIssue[]> {
    const root = this.root();
    if (root) {
      await Promise.all([
        this.readAuthoritativeJsonCachedAsync(join(root, 'registry.json'), () => this.emptyRegistry())
          .catch((error) => {
            if (error instanceof HiveAuthorityCorruptError) return this.emptyRegistry();
            throw error;
          }),
        this.readAuthoritativeJsonCachedAsync(join(root, 'tasks.json'), () => ({ tasks: [] }))
          .catch((error) => {
            if (error instanceof HiveAuthorityCorruptError) return { tasks: [] };
            throw error;
          })
      ]);
    }
    return this.integrityIssuesSnapshot();
  }

  /** The in-memory portion shared by the synchronous and asynchronous scans. */
  private integrityIssuesSnapshot(): HiveIntegrityIssue[] {
    // ZT-I3: a ledger error (duplicate id, unknown status) is a NOTICE: nothing is paused,
    // the file is not reverted, god fixes it by hand. Jim S1: the CACHED result; the banner
    // polls every 2 s and the guard already re-checks on watch, its poll and every API write.
    const ledgerNotice = this.ledgerGuard.integrityNotice();
    const ledger: HiveIntegrityIssue[] = ledgerNotice
      ? [{ file: 'tasks.json', quarantine: null, error: 'task ledger has errors', notice: ledgerNotice }]
      : [];
    return [...this.authorityIssues.values(), ...ledger, ...this.mail.integrityIssues()];
  }

  private emptyRegistry(): Registry {
    return { godId: null, agents: {} };
  }
  /** Mutations must never operate on the read-only fallback. */
  private registryForMutation(): Registry {
    const root = this.root();
    return root ? this.readAuthoritativeJson(join(root, 'registry.json'), () => this.emptyRegistry()) : this.emptyRegistry();
  }

  /** Persist the task ledger to hive/tasks.json. Mirrors the board/message persist
   *  pattern: write JSON, log the change.
   *
   *  MERGES by card id instead of clobbering. Callers hold PARTIAL models of a
   *  card — the renderer's kanban parser knows nine fields, the god writes as
   *  many as the work needs (`result`, the verbatim Slack reply posted back to
   *  the user; `repo`; `scope`; `origin`; `commit`; …). A wholesale write meant
   *  one small edit through the UI deleted every unmodelled field on EVERY card
   *  on the board. Now an unmentioned field keeps its on-disk value.
   *
   *  Deleting a card still works: the incoming list IS the membership, so a card
   *  dropped from it (TasksKanban dismiss, the voice delete_task action) is
   *  gone. Merging protects fields, never card membership.
   *
   *  LAG-TASKS-WRITE-SYNC-READ-108: queued (see enqueueTaskJob); resolves once the write landed. */
  writeTasks(tasks: HiveTask[], source: TaskEditSource = 'ipc'): Promise<void> {
    return this.enqueueTaskJob(async () => { await this.ledgerWrite(source, () => ({ next: tasks, result: undefined })); });
  }

  /**
   * LAG-TASKS-WRITE-SYNC-READ-108: every card write ran its read-modify-write with sync fs on
   * Electron main (tasks.json read twice, the sync atomic write, the archive's stat, read and
   * fsync'd append, the guard's sidecar, and ensureHive's bootstrap rewrite of PROTOCOL.md,
   * COMMANDS.md, the registry check and the bin shims). Card writes now run as jobs in ONE serial
   * queue with fs.promises only. A job reads the ledger itself, so a patch given as a function of
   * the current card is computed from what the job before it wrote. A job that throws rejects its
   * own caller only. After dispose() a queued or later job is refused (HiveDisposedError) and
   * nothing is written; drainReads() waits for the queue. The write no longer runs ensureHive():
   * the root folder is created if missing, nothing else (the bootstrap stays with startup, the
   * home change, onboarding and every agent spawn).
   */
  private taskQueue: Promise<void> = Promise.resolve();
  /** Test seam: called with 'merged' after each merge (before the write) and 'written' right after the rename. */
  __taskWriteHookForTest: ((phase: 'merged' | 'written') => void) | null = null;
  /** Re-merges allowed when an outside writer changed tasks.json during a write (then it is refused). */
  static readonly TASK_WRITE_REMERGES = 3;
  private enqueueTaskJob<T>(job: () => Promise<T>): Promise<T> {
    if (this.readsRefused) return Promise.reject(new HiveDisposedError('tasks.json'));
    this.asyncReads++;
    const run = this.taskQueue.then(async () => {
      if (this.readsRefused) throw new HiveDisposedError('tasks.json');
      return await job();
    });
    this.taskQueue = run.then(() => undefined, () => undefined);
    return run.finally(() => {
      if (--this.asyncReads === 0) for (const done of this.readDrained.splice(0)) done();
    });
  }
  /** The hive-owned async writer (a test seam: tests fault-inject it). `commit` runs before the rename. */
  private async atomicWriteJsonAsync(p: string, text: string, commit?: () => Promise<boolean>): Promise<boolean> {
    try { return await atomicWriteTextAsync(p, text, commit); } finally { this.invalidateAuthorityCache(p); }
  }
  /** tasks.json's text, or null when it is missing. Inside a job: the job is the counted read. */
  private async readTasksText(p: string): Promise<string | null> {
    try { return await readFileTracked(p, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error(`Hive authority ${basename(p)} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  private async parseTasksText(p: string, text: string | null): Promise<HiveTask[]> {
    if (text === null) return [];
    let parsed: { tasks?: unknown };
    try { parsed = JSON.parse(text) as { tasks?: unknown }; } catch {
      // The corrupt-file quarantine, notice and throw, exactly as the synchronous reader.
      await this.readAuthoritativeJsonAsync<{ tasks?: unknown }>(p, () => ({ tasks: [] }));
      throw new Error(`Hive authority ${basename(p)} changed while it was read`);
    }
    return Array.isArray(parsed?.tasks) ? parsed.tasks as HiveTask[] : [];
  }
  /**
   * One card write, inside a queue job: read, `mutate` (null = nothing to write), merge, validate
   * (ZT-I3), then the atomic write. Before the rename the file is read again: if an outside writer
   * changed it since this job read it, the temp file is dropped and the job re-merges against the
   * new file, up to TASK_WRITE_REMERGES times; then it is refused (TaskLedgerBusyError) and the
   * outside edit stays. The guard expects the bytes before the rename (Jim C4 moved: a watch check
   * that runs between the rename and this continuation attributes them to the API). The read cache
   * is set to the written ledger only once the write landed.
   */
  private async ledgerWrite<T>(source: TaskEditSource, mutate: (tasks: HiveTask[]) => { next: HiveTask[] | null; result: T } | Promise<{ next: HiveTask[] | null; result: T }>): Promise<T> {
    const root = this.root();
    if (!root) return (await mutate([])).result;
    const path = join(root, 'tasks.json');
    for (let pass = 0; ; pass++) {
      const text = await this.readTasksText(path);
      const current = await this.parseTasksText(path, text);
      const { next, result } = await mutate(current);
      if (!next) return result;
      const merged = mergeTaskLedger(current, next);
      // ZT-I3 (Jim C1): validate the CHANGE, not the file. Refuse only an error this write
      // would introduce; an error a hand edit already put in the file never blocks an
      // unrelated UI, Slack, webhook, voice or auto-move write.
      const introduced = introducedErrors(validateLedger(current), validateLedger(merged));
      if (introduced.length > 0) {
        this.appendLog({ kind: 'task-ledger-refused', source, errors: introduced.map((i) => i.key) });
        throw new TaskLedgerInvalidError(introduced);
      }
      this.__taskWriteHookForTest?.('merged');
      const content = JSON.stringify({ tasks: merged }, null, 2);
      if (text === null) await fsPromises.mkdir(root, { recursive: true });
      const hash = this.ledgerGuard.expectApiWrite(content, source);
      let changed = false;
      let landed: boolean;
      try {
        landed = await this.atomicWriteJsonAsync(path, content, async () => {
          if (this.readsRefused) return false;
          if ((await this.readTasksText(path)) === text) return true;
          changed = true;
          return false;
        });
      } catch (error) { this.ledgerGuard.forgetApiWrite(hash); throw error; }
      if (!landed) {
        this.ledgerGuard.forgetApiWrite(hash);
        if (!changed) throw new HiveDisposedError(path);
        if (pass >= HiveManager.TASK_WRITE_REMERGES) {
          this.appendLog({ kind: 'task-ledger-busy', source, remerges: pass });
          throw new TaskLedgerBusyError(pass + 1);
        }
        continue;
      }
      this.__taskWriteHookForTest?.('written');
      await this.installTasksCache(path, content);
      try {
        const registry = await this.readAuthoritativeJsonCachedAsync<Registry>(join(root, 'registry.json'), () => this.emptyRegistry());
        const archived = await this.archivedAsync(root).catch(() => new Map<string, Record<string, unknown>>());
        await this.ledgerGuard.applyApiWrite(hash, merged, source, { agentIds: new Set(Object.keys(registry?.agents ?? {})), archivedIds: new Set(archived.keys()) });
      } catch (e) { try { this.appendLog({ kind: 'task-meta-write-failed', error: String(e) }); } catch { /* noop */ } }
      this.appendLog({ kind: 'tasks', count: merged.length, source });
      return result;
    }
  }
  /** The read cache holds what the job just wrote (parsed from the written bytes, never the
   *  callers' objects), so a tasks() right after the write is served from memory. */
  private async installTasksCache(path: string, content: string): Promise<void> {
    const generation = this.invalidateAuthorityCache(path);
    const st = await fsPromises.stat(path).catch(() => null);
    if (!st || (this.authorityGeneration.get(path) ?? 0) !== generation) return;
    this.authorityCache.set(path, { key: provenStatKey(st, this.authorityWall()), value: authorityDeepFreeze(JSON.parse(content)), checkedAt: this.authorityNow() });
    this.ensureAuthorityFallback();
    this.watchAuthority(path);
  }

  /** Append one card against the latest on-disk ledger. Renderer callers must
   *  use this instead of re-writing a collection they read before another
   *  source (webhook, Slack, god, voice) added work. Idempotent by task id.
   *  Resolves false when the id is taken (hot or archived), true once the card landed. */
  addTask(task: HiveTask, source: TaskEditSource = 'ipc'): Promise<boolean> {
    return this.enqueueTaskJob(async () => {
      const root = this.root();
      // TASKS-JSON-SPLIT: ids stay unique across hot and the archive.
      if (root && (await this.archivedAsync(root)).has(task.id)) return false;
      return await this.ledgerWrite(source, (tasks) => tasks.some((current) => current?.id === task.id)
        ? { next: null, result: false }
        : { next: [...tasks, task], result: true });
    });
  }

  /** Patch one card against the latest on-disk ledger, preserving unrelated
   *  cards and fields (notably webhook.tokenHash and Slack thread metadata).
   *  With duplicate ids the FIRST card is the one patched (the shared rule).
   *  `patch` may be a function of the current card: it is computed inside the queued job, from
   *  the card as the job before this one left it (the ledger op's appendNote/appendResult). */
  patchTask(id: string, patch: TaskPatch, source: TaskEditSource = 'ipc'): Promise<boolean> {
    return this.enqueueTaskJob(async () => {
      const root = this.root();
      let revived: number | null = null;
      const ok = await this.ledgerWrite(source, async (tasks) => {
        revived = null;
        const index = tasks.findIndex((task) => task?.id === id);
        if (index < 0) {
          // TASKS-JSON-SPLIT: an archived card is revived: hot is written first, then the
          // tombstone, so a crash in between leaves it in both (hot wins), never in neither.
          const old = root ? (await this.archivedAsync(root)).get(id) as unknown as HiveTask | undefined : undefined;
          if (!root || !old) return { next: null, result: false };
          // revivedAt restarts the keep window, so the next pass does not move it straight back.
          const now = Date.now();
          revived = now;
          const p = typeof patch === 'function' ? patch(old) : patch;
          return { next: [...tasks, { ...old, revivedAt: new Date(now).toISOString(), ...p, id }], result: true };
        }
        const next = tasks.slice();
        const p = typeof patch === 'function' ? patch(tasks[index]) : patch;
        // A function patch that finds nothing to change writes nothing (the card is still there: true).
        if (typeof patch === 'function' && Object.keys(p).length === 0) return { next: null, result: true };
        next[index] = { ...tasks[index], ...p, id };
        return { next, result: true };
      });
      if (ok && root && revived !== null) {
        await appendRevivedAsync(root, id, revived);
        this.noteArchiveWrite(root, null, (cards) => { cards.delete(id); });
      }
      return ok;
    });
  }

  /** Delete only the named card from the latest on-disk ledger. With duplicate ids only the
   *  FIRST card (the one every reader shows) is deleted; a later twin stays for god (Jim S2). */
  deleteTask(id: string, source: TaskEditSource = 'ipc'): Promise<boolean> {
    return this.enqueueTaskJob(async () => await this.ledgerWrite(source, (tasks) => {
      const at = tasks.findIndex((task) => task?.id === id);
      return at < 0 ? { next: null, result: false } : { next: [...tasks.slice(0, at), ...tasks.slice(at + 1)], result: true };
    }));
  }

  /** ZT-I3: start watching tasks.json (the guard's first check runs at once). */
  startLedgerGuard(): void {
    this.ledgerGuard.reset();
    this.ledgerGuard.start();
    // TASKS-JSON-SPLIT: after the guard's first check (fresh statusSince), then hourly.
    this.stopArchivePass();
    this.archivePass().catch((e) => { try { this.appendLog({ kind: 'task-archive-failed', error: String(e) }); } catch { /* noop */ } });
    // LAG-SYNC-IO-107: read the archive off-thread now, so the first reader finds it cached.
    const root = this.root();
    if (root) { this.ensureArchiveFallback(); void this.revalidateArchiveAsync(root); }
    this.archiveTimer = setInterval(() => {
      this.archivePass().catch((e) => { try { this.appendLog({ kind: 'task-archive-failed', error: String(e) }); } catch { /* noop */ } });
    }, ARCHIVE_PASS_MS);
    this.archiveTimer.unref?.();
  }
  stopLedgerGuard(): void {
    this.ledgerGuard.reset();
    this.stopArchivePass();
  }
  private stopArchivePass(): void {
    if (this.archiveTimer) { clearInterval(this.archiveTimer); this.archiveTimer = null; }
    if (this.archiveFallbackTimer) { clearInterval(this.archiveFallbackTimer); this.archiveFallbackTimer = null; }
  }

  /**
   * TASKS-JSON-SPLIT: move old done cards from hot tasks.json to the append-only archive.
   * Append first, then rewrite hot without them (a crash leaves a card in both; hot wins).
   * The first pass that moves anything on a hive without tasks-archive/ is the migration:
   * it copies tasks.json to tasks.pre-split-<ts>.json first. Resolves to the ids moved.
   * LAG-TASKS-WRITE-SYNC-READ-108: a queued job with no synchronous fs.
   */
  archivePass(now: number = Date.now()): Promise<string[]> {
    return this.enqueueTaskJob(async () => {
      const root = this.root();
      if (!root) return [];
      const hotPath = join(root, 'tasks.json');
      const text = await this.readTasksText(hotPath);
      if (text === null) return [];
      const tasks = await this.parseTasksText(hotPath, text);
      await this.ledgerGuard.primeMetaAsync(root);
      let meta: Record<string, CardMeta> = {};
      try { meta = this.ledgerGuard.taskMeta().cards ?? {}; } catch { /* doneAt only */ }
      const ids = new Set(planArchive(tasks, meta, now));
      if (ids.size === 0) return [];
      if (!(await fsPromises.stat(join(root, ARCHIVE_DIR)).then(() => true, () => false))) {
        const backup = `tasks.pre-split-${now}.json`;
        await fsPromises.writeFile(join(root, backup), text);
        this.appendLog({ kind: 'task-archive-migrate', backup, cards: tasks.length });
      }
      const moving = tasks.filter((t) => ids.has(t.id));
      const mark = await appendArchivedAsync(root, moving, now);
      // Only a card that reads back from the archive exactly as it was leaves hot: an append
      // that did not land whole (torn, partial, unreadable) keeps the card hot (Jim MUST).
      // LAG-SYNC-IO-107: landedCards reads back the appended bytes, and the whole archive only when
      // they do not settle it.
      let landed: Set<string>;
      try {
        const read = await landedCardsAsync(root, mark, moving);
        landed = read.landed;
        this.noteArchiveWrite(root, read.full as Map<string, Record<string, unknown>> | null, (cards) => {
          for (const t of moving) if (landed.has(t.id)) cards.set(t.id, JSON.parse(JSON.stringify(t)) as Record<string, unknown>);
        });
      } catch (e) { this.archiveCache = null; throw e; }
      // The hot rewrite removes the landed cards from the ledger as it is NOW (a card added or
      // edited since the plan stays as it is).
      if (landed.size > 0) await this.ledgerWrite('archive', (cur) => ({ next: cur.filter((t) => !landed.has(t?.id)), result: undefined }));
      this.appendLog({ kind: 'task-archive', moved: landed.size, ...(landed.size < ids.size ? { kept: [...ids].filter((id) => !landed.has(id)) } : {}) });
      return [...landed];
    });
  }

  /** The archived cards with no synchronous fs (card writes): the cache while fresh, else the
   *  archive read off-thread, installed unless an archive write or another reader overtook it. */
  private async archivedAsync(root: string): Promise<Map<string, Record<string, unknown>>> {
    const now = this.authorityNow();
    const c = this.archiveCache;
    if (c && c.root === root && now - c.checkedAt >= 0 && now - c.checkedAt < HiveManager.ARCHIVE_REVALIDATE_MS) return c.cards;
    const gen = archiveWriteGen();
    const got = await readArchiveAsync(root);
    if (!got) throw new Error('tasks archive could not be read');
    if (this.archiveCache !== c || gen !== archiveWriteGen()) return got.cards as Map<string, Record<string, unknown>>;
    if (c && c.root === root && c.stamp === got.stamp) { c.checkedAt = now; return c.cards; }
    const cards = got.cards as Map<string, Record<string, unknown>>;
    this.archiveCache = { root, stamp: got.stamp, cards, checkedAt: now };
    this.ensureArchiveFallback();
    return cards;
  }

  /** The archived cards, cached by the archive's file stamp (it changes about once an hour), which
   *  is re-checked at most every ARCHIVE_REVALIDATE_MS (on the authority clock). */
  private archived(root: string): Map<string, Record<string, unknown>> {
    const now = this.authorityNow();
    const c = this.archiveCache;
    if (c && c.root === root && now - c.checkedAt >= 0 && now - c.checkedAt < HiveManager.ARCHIVE_REVALIDATE_MS) return c.cards;
    const stamp = archiveStamp(root);
    if (c && c.root === root && c.stamp === stamp) { c.checkedAt = now; return c.cards; }
    const cards = readArchive(root);
    this.archiveCache = { root, stamp, cards, checkedAt: now };
    this.ensureArchiveFallback();
    return cards;
  }

  /**
   * LAG-SYNC-IO-107: one of main's own archive writes, applied to the cached cards in memory.
   * The cache used to be dropped here, so the next reader on Electron main read the whole archive
   * again (megabytes, synchronously). `full` is the archive as just read back, when the write's
   * caller had to read it; otherwise `apply` makes the write's change on a copy of the cached
   * cards, exactly as the archive's lines would (a card line sets its id, a tombstone deletes
   * it). The map is always a new one: readers compare it by identity. With no fresh cache to
   * apply to, the cache is dropped as before. The files are then re-read off-thread.
   */
  private noteArchiveWrite(root: string, full: Map<string, Record<string, unknown>> | null, apply: (cards: Map<string, Record<string, unknown>>) => void): void {
    const now = this.authorityNow();
    const c = this.archiveCache;
    if (full) this.archiveCache = { root, stamp: null, cards: full, checkedAt: now };
    else if (c && c.root === root && now - c.checkedAt >= 0 && now - c.checkedAt < HiveManager.ARCHIVE_REVALIDATE_MS) {
      const cards = new Map(c.cards);
      apply(cards);
      this.archiveCache = { root, stamp: null, cards, checkedAt: now };
    } else this.archiveCache = null;
    this.ensureArchiveFallback();
    void this.revalidateArchiveAsync(root);
  }

  private ensureArchiveFallback(): void {
    if (this.archiveFallbackTimer) return;
    this.archiveFallbackTimer = setInterval(() => { void this.revalidateArchiveAsync(); }, HiveManager.ARCHIVE_FALLBACK_MS);
    this.archiveFallbackTimer.unref?.();
  }

  /**
   * LAG-SYNC-IO-107: check the archive's stamp, and re-read the archive when it changed, off the
   * main thread; `prime` names the root when nothing is cached yet. An unchanged stamp renews the
   * cache's last check. The result is dropped when the cache was replaced meanwhile (a reader's
   * own synchronous read, an archive write) or this process appended during the read: the write
   * is the last word. Tests that drive the authority clock revalidate synchronously, as before.
   */
  private async revalidateArchiveAsync(prime?: string): Promise<void> {
    if (this.archiveRevalidating || this.authorityTestClock) return;
    const c = this.archiveCache;
    const root = c?.root ?? prime;
    if (!root) return;
    this.archiveRevalidating = true;
    try {
      const gen = archiveWriteGen();
      const got = await readArchiveTextsAsync(root).catch(() => null);
      if (!got || this.archiveCache !== c || gen !== archiveWriteGen()) return;
      if (c && c.stamp === got.stamp) { c.checkedAt = this.authorityNow(); return; }
      this.archiveCache = { root, stamp: got.stamp, cards: parseArchive(got.texts) as Map<string, Record<string, unknown>>, checkedAt: this.authorityNow() };
      this.ensureArchiveFallback();
    } finally { this.archiveRevalidating = false; }
  }
  /** Test seam: one archive revalidation, awaited. */
  async __revalidateArchiveForTests(): Promise<void> {
    await this.revalidateArchiveAsync(this.root() ?? undefined);
  }

  /** TASKS-JSON-SPLIT: hot plus archive (hot wins), for readers that need any card ever made:
   *  id uniqueness, the ledger route, claim/webhook status, search, the archived board view. */
  allTasks(): { tasks: unknown[] } {
    return this.allTasksView().value;
  }

  /** SCALE-TASKS-MAP: one card by id, from any card ever made (hot wins; the first occurrence,
   *  as a `.find` over allTasks gives). O(1) while hot and archive are unchanged. */
  taskById(id: string): unknown {
    const view = this.allTasksView();
    if (!view.byId) {
      const byId = new Map<string, unknown>();
      for (const c of view.value.tasks) {
        const cid = c && typeof c === 'object' ? (c as { id?: unknown }).id : undefined;
        if (typeof cid === 'string' && !byId.has(cid)) byId.set(cid, c);
      }
      view.byId = byId;
    }
    return view.byId.get(id);
  }

  /** SCALE-TASKS-MAP: the merged list is rebuilt only when the hot ledger object (shared and
   *  re-read only on a file change) or the archive (cached by its stamp) is a new object; until
   *  then every caller gets the same frozen list, so a per-claim status lookup is not O(all cards). */
  private allTasksView(): { value: { tasks: unknown[] }; byId: Map<string, unknown> | null } {
    const root = this.root();
    const hot = (this.tasks() as { tasks?: unknown } | null)?.tasks;
    const list = Array.isArray(hot) ? hot : [];
    const archived = root ? this.archived(root) : null;
    const c = this.allTasksCache;
    if (c && c.root === root && c.hot === list && c.archived === archived) return c;
    const merged = archived ? mergeHotCold(list, archived) : list;
    const value = { tasks: Object.isFrozen(merged) ? merged : Object.freeze(merged) as unknown[] };
    this.allTasksCache = { root, hot: list, archived, value, byId: null };
    return this.allTasksCache;
  }

  /** tasks-revive: move one archived card back to hot unchanged. False when it is not archived. */
  reviveTask(id: string, source: TaskEditSource = 'ipc'): Promise<boolean> {
    return this.patchTask(id, {}, source);
  }
  memory(id: string): string {
    const p = join(this.agentDir(id), 'memory.md');
    return existsSync(p) ? readFileSync(p, 'utf8') : '';
  }
  /** Whether an agent has recorded NON-TRIVIAL memory — i.e. has appended real
   *  notes beyond the boilerplate header ensureAgent seeds. Lets the voice
   *  read-layer answer "what has the team remembered" and enumerate who has
   *  anything worth reading (every registered agent technically has a memory.md,
   *  but most of the floor's history lives in a handful of them). Cheap: reads a
   *  small markdown file; never throws. Works for ANY id, active OR archived. */
  hasMemory(id: string): boolean {
    const p = join(this.agentDir(id), 'memory.md');
    if (!existsSync(p)) return false;
    try {
      // A fresh seed is ~90 chars (one header line + the prompt). Anything
      // meaningfully longer means the agent appended durable facts.
      return readFileSync(p, 'utf8').trim().length > 200;
    } catch { return false; }
  }
  inbox(id: string): HiveMessage[] {
    return this.listMessages(join(this.agentDir(id), 'inbox'));
  }
  /** Read an agent's OUTBOX (messages it has authored/sent). Symmetric with
   *  inbox(); the router drains live outbox files into recipients' inboxes and
   *  archives the original under outbox/.sent, so a sent message survives there. */
  outbox(id: string): HiveMessage[] {
    return this.listMessages(join(this.agentDir(id), 'outbox'));
  }

  /**
   * Voice read-layer: recent message CONTENT (inbox + outbox bodies) for the
   * operator briefing, REDACTED main-side. This is the message-content half of
   * the voice query surface (the activity half is logTail()).
   *
   * Modes:
   *   - { id }                → the single message with that id, wherever it lives.
   *   - { agentId }           → recent messages in that agent's mailbox only.
   *   - {}                    → recent messages across the whole floor, newest first.
   * `limit` caps the list (default 12, max 40); `includeArchived` (default true)
   * also reads the handled subfolders (inbox/.done, outbox/.sent).
   *
   * SECURITY: every subject + body is passed through redactSecrets() here, in
   * main, so no secret and no raw body ever crosses IPC. Delivered messages exist
   * in both the sender's outbox/.sent and the recipient's inbox/.done; we dedup
   * by message id so each appears once.
   */
  voiceMessages(opts: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean } = {}): VoiceMessage[] {
    return drainMail(this.voiceMessagesSteps(opts));
  }

  /**
   * The IPC form of voiceMessages (hive:messages): the same steps run off the caller's turn on
   * fs/promises in CATCHUP_SLICE_MS slices, so a cold call over a year of mail never blocks main.
   * Identical concurrent calls share one run.
   */
  voiceMessagesAsync(opts: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean } = {}, deps?: MailSliceDeps): Promise<VoiceMessage[]> {
    return this.sharedMailRun(`voice|${JSON.stringify([opts.agentId, opts.id, opts.limit, opts.includeArchived])}`, () => runMailSliced(this.voiceMessagesSteps(opts), deps));
  }

  private sharedMailRun<T>(key: string, run: () => Promise<T>): Promise<T> {
    const hit = this.mailRuns.get(key);
    if (hit) return hit as Promise<T>;
    const p = run().finally(() => { this.mailRuns.delete(key); });
    this.mailRuns.set(key, p);
    return p;
  }
  private readonly mailRuns = new Map<string, Promise<unknown>>();

  private *voiceMessagesSteps(opts: { agentId?: string; id?: string; limit?: number; includeArchived?: boolean }): MailSteps<VoiceMessage[]> {
    const root = this.root();
    if (!root) return [];
    const agentsDir = join(root, 'agents');
    if (!(yield* statOp(agentsDir))) return [];

    const wantId = typeof opts.id === 'string' ? opts.id.trim() : '';
    const onlyAgent = typeof opts.agentId === 'string' ? opts.agentId.trim() : '';
    const includeArchived = opts.includeArchived !== false; // default true

    let owners: string[];
    if (onlyAgent) owners = [onlyAgent];
    else {
      const ids = (yield* listOp(agentsDir))?.filter((id) => !id.startsWith('.'));
      if (!ids) return [];
      const there = yield* batchOp(ids.map((id) => ({ stat: this.agentDir(id) })));
      owners = ids.filter((_, i) => there[i] !== null);
    }
    const lim = wantId ? 1 : typeof opts.limit === 'number' && isFinite(opts.limit)
      ? Math.max(1, Math.min(40, Math.round(opts.limit)))
      : 12;

    // SCALE-MESSAGES-INDEX: select from each file's cached {id, created_at} (archived folders come
    // from the dir-mtime cache with their name order; a live inbox/outbox is statted and re-read only
    // for a changed file), keeping only the newest `lim` rows as it goes (the stable sort + slice it
    // replaces: newest created_at first, ties in traversal order), then read just those rows (a bounded
    // cache keeps a repeat call from reading them again). Same traversal and first-seen dedup.
    type Picked = { path: string; key: string; mtimeMs: number; owner: string; direction: 'inbox' | 'outbox'; archived: boolean; created_at: unknown };
    const newer = (a: Picked, b: Picked): boolean => String(a.created_at || '').localeCompare(String(b.created_at || '')) > 0;
    const seen = new Set<string>();
    const top: Picked[] = [];
    let walked = 0;
    for (const owner of owners) {
      const base = this.agentDir(owner);
      const folders: Array<{ dir: string; direction: 'inbox' | 'outbox'; archived: boolean }> = [
        { dir: join(base, 'inbox'), direction: 'inbox', archived: false },
        { dir: join(base, 'outbox'), direction: 'outbox', archived: false }
      ];
      if (includeArchived) {
        folders.push({ dir: join(base, 'inbox', '.done'), direction: 'inbox', archived: true });
        folders.push({ dir: join(base, 'outbox', '.sent'), direction: 'outbox', archived: true });
      }
      for (const f of folders) {
        let files: Map<string, MailFileEntry>;
        let names: string[];
        if (f.archived) {
          const d = yield* this.archivedMailDirSteps(f.dir);
          files = d.files;
          names = yield* d.namesSteps();
        } else {
          files = yield* this.liveMailDirSteps(f.dir);
          names = yield* sortSteps([...files.keys()], byCodeUnit);
        }
        const metas = yield* this.mailFileMetasSteps(f.dir, names, files);
        for (const n of names) {
          if (++walked % TICK_EVERY === 0) yield* tick();
          const file = files.get(n)!;
          const meta = metas.get(n);
          if (!meta || typeof meta.id !== 'string' || seen.has(meta.id)) continue;
          seen.add(meta.id);
          if (wantId && meta.id !== wantId) continue;
          const row: Picked = { path: join(f.dir, n), key: `${file.size}|${file.mtimeMs}`, mtimeMs: file.mtimeMs, owner, direction: f.direction, archived: f.archived, created_at: meta.created_at };
          if (top.length >= lim && !newer(row, top[top.length - 1])) continue;
          let at = top.length;
          while (at > 0 && newer(row, top[at - 1])) at--;
          top.splice(at, 0, row);
          if (top.length > lim) top.pop();
        }
      }
    }

    const bodies = yield* this.voiceMessageBodiesSteps(top);
    const out: VoiceMessage[] = [];
    for (let i = 0; i < top.length; i++) {
      const r = top[i];
      const m = bodies[i];
      if (!m || typeof m.id !== 'string') continue; // moved or rewritten since it was indexed
      out.push({
        id: m.id,
        conversation: m.conversation,
        from: m.from,
        to: m.to,
        act: m.act,
        subject: redactSecrets(m.subject),
        body: redactSecrets(m.body),
        requires_reply: !!m.requires_reply,
        direction: r.direction,
        owner: r.owner,
        archived: r.archived,
        created_at: m.created_at
      });
      yield* tick();
    }
    return out;
  }

  /**
   * SCALE-DONE-STAT / SCALE-MESSAGES-INDEX: a handled-mail folder (inbox/.done, outbox/.sent) only
   * gains and loses files (the harness renames mail in; nothing rewrites it there), so its listing
   * is cached by the folder's own mtime: an unchanged folder costs one stat, a changed one a
   * readdir plus a stat of each NEW file only. The folder is statted BEFORE it is listed, so a file
   * that lands in between changes the mtime the next call sees. A listing taken within RACY_MS of the
   * folder's mtime is not trusted (a second move in the same tick can leave that mtime unchanged), so
   * the next call lists again; old entries are still reused, so that costs one readdir. Each file also
   * caches its parsed {id, created_at} (mailFileMetasSteps), so nothing old is read again.
   */
  private *archivedMailDirSteps(dir: string): MailSteps<ArchivedMailDir> {
    const listedAt = this.mailClock();
    const st = yield* statOp(dir);
    if (!st) { this.archivedMailDirs.delete(dir); return EMPTY_MAIL_DIR; }
    const prev = this.archivedMailDirs.get(dir);
    if (prev && prev.mtimeMs === st.mtimeMs && prev.trusted()) return prev;
    const listed = yield* listOp(dir);
    if (!listed) { this.archivedMailDirs.delete(dir); return EMPTY_MAIL_DIR; }
    const names = yield* filterSteps(listed, (f) => f.endsWith('.json'));
    const files = new Map<string, MailFileEntry>();
    const fresh: string[] = [];
    for (let i = 0; i < names.length; i++) {
      const old = prev?.files.get(names[i]);
      if (old) files.set(names[i], old); else fresh.push(names[i]);
      if ((i + 1) % TICK_EVERY === 0) yield* tick();
    }
    for (let i = 0; i < fresh.length; i += MAIL_BATCH) {
      const chunk = fresh.slice(i, i + MAIL_BATCH);
      const stats = yield* batchOp(chunk.map((n) => ({ stat: join(dir, n) })));
      chunk.forEach((n, j) => { const s = stats[j] as MailStat | null; if (s && s.isFile) files.set(n, { mtimeMs: s.mtimeMs, size: s.size }); });
    }
    const next = new ArchivedMailDir(st.mtimeMs, files, listedAt, prev);
    this.archivedMailDirs.set(dir, next);
    return next;
  }

  /** A live inbox/ or outbox/ (small: unhandled mail only): listed and statted every call, as
   *  before; a file whose size and mtime are unchanged keeps its cached meta. */
  private *liveMailDirSteps(dir: string): MailSteps<Map<string, MailFileEntry>> {
    const files = new Map<string, MailFileEntry>();
    const listed = yield* listOp(dir);
    if (!listed) { this.liveMailDirs.delete(dir); return files; }
    const names = listed.filter((f) => f.endsWith('.json'));
    const prev = this.liveMailDirs.get(dir);
    for (let i = 0; i < names.length; i += MAIL_BATCH) {
      const chunk = names.slice(i, i + MAIL_BATCH);
      const stats = yield* batchOp(chunk.map((n) => ({ stat: join(dir, n) })));
      chunk.forEach((n, j) => {
        const s = stats[j] as MailStat | null;
        if (!s) return; // moved meanwhile
        const old = prev?.get(n);
        files.set(n, old && old.size === s.size && old.mtimeMs === s.mtimeMs ? old : { mtimeMs: s.mtimeMs, size: s.size });
      });
    }
    this.liveMailDirs.set(dir, files);
    return files;
  }

  /** The {id, created_at} of each named file (null = not a message), parsed once per entry: only
   *  entries not parsed yet are read, MAIL_BATCH at a time. A parse is kept on the entry only when
   *  read at least RACY_MS after the file's mtime: a same-tick rewrite of the same size would
   *  otherwise keep the size+mtime key and its stale meta. */
  private *mailFileMetasSteps(dir: string, names: readonly string[], files: Map<string, MailFileEntry>): MailSteps<Map<string, { id: unknown; created_at: unknown } | null>> {
    const out = new Map<string, { id: unknown; created_at: unknown } | null>();
    const todo: string[] = [];
    for (let i = 0; i < names.length; i++) {
      const meta = files.get(names[i])?.meta;
      if (meta !== undefined) out.set(names[i], meta); else todo.push(names[i]);
      if ((i + 1) % TICK_EVERY === 0) yield* tick();
    }
    for (let i = 0; i < todo.length; i += MAIL_BATCH) {
      const chunk = todo.slice(i, i + MAIL_BATCH);
      const readAt = this.mailClock();
      const texts = yield* batchOp(chunk.map((n) => ({ read: join(dir, n) })));
      chunk.forEach((n, j) => {
        let meta: { id: unknown; created_at: unknown } | null = null;
        try {
          const m = JSON.parse(texts[j] as string) as { id?: unknown; created_at?: unknown } | null;
          if (m) meta = { id: m.id, created_at: m.created_at };
        } catch { meta = null; }
        out.set(n, meta);
        const file = files.get(n)!;
        if (readAt - file.mtimeMs >= RACY_MS) file.meta = meta;
      });
      yield* tick();
    }
    return out;
  }

  /** Each returned row's full message, from a small cache keyed by path + size + mtime; a body read
   *  within RACY_MS of that mtime is not cached (racy-mtime rule, as the metas). */
  private *voiceMessageBodiesSteps(rows: ReadonlyArray<{ path: string; key: string; mtimeMs: number }>): MailSteps<Array<HiveMessage | null>> {
    const out: Array<HiveMessage | null> = rows.map(() => null);
    const todo: number[] = [];
    rows.forEach((r, i) => {
      const k = `${r.path}|${r.key}`;
      const hit = this.voiceBodyCache.get(k);
      if (hit !== undefined) { this.voiceBodyCache.delete(k); this.voiceBodyCache.set(k, hit); out[i] = hit; } else todo.push(i);
    });
    const readAt = this.mailClock();
    const texts = yield* batchOp(todo.map((i) => ({ read: rows[i].path })));
    todo.forEach((i, j) => {
      let m: HiveMessage | null = null;
      try { m = JSON.parse(texts[j] as string) as HiveMessage | null; } catch { m = null; }
      if (m === null) return;
      out[i] = m;
      if (readAt - rows[i].mtimeMs < RACY_MS) return;
      this.voiceBodyCache.set(`${rows[i].path}|${rows[i].key}`, m);
      if (this.voiceBodyCache.size > HiveManager.VOICE_BODY_CACHE_MAX) {
        const first = this.voiceBodyCache.keys().next().value;
        if (first !== undefined) this.voiceBodyCache.delete(first);
      }
    });
    return out;
  }
  static readonly VOICE_BODY_CACHE_MAX = 200;
  private readonly archivedMailDirs = new Map<string, ArchivedMailDir>();
  private readonly liveMailDirs = new Map<string, Map<string, MailFileEntry>>();
  private readonly voiceBodyCache = new Map<string, HiveMessage | null>();
  /** Wall clock for the racy-mtime rule (RACY_MS); a test injects a fixed one. */
  private mailClock: () => number = () => Date.now();
  /**
   * ZT-I1-MAIL §7.1 / §11.12(c): the one-shot, idempotent upgrade pass (see mailMigration.ts).
   * Reads the registry for MUTATION, so a damaged registry throws and the pass waits for the next
   * boot (a read-only fallback would record every agent as absent and write the marker). The
   * caller runs it BEFORE archiveOrphanedAgents, while `archived` still means "closed".
   */
  migrateMail(): MailMigrationResult {
    const root = this.root();
    if (!root) return { ran: false };
    if (mailMigrationDone(root)) return { ran: false };
    const reg = this.registryForMutation();
    const agents = Object.keys(reg.agents ?? {})
      .filter((id) => Object.prototype.hasOwnProperty.call(reg.agents, id))
      // Q31 (god 7048a1): .undelivered/ only for EXPLICIT archives. A reason-less archive was
      // already archived in the registry before this boot's orphan sweep (which runs after this
      // pass), so it counts as explicit; an orphan or pty-exit archive is an active agent here.
      .map((id) => ({ id, archived: archivedForMail(reg.agents[id]) }));
    return runMailMigration({ root, agents, mail: this.mail, appendLog: (row) => this.appendLog(row) });
  }

  /** §7.1 step 2: the archived agents' mail moved to inbox/.undelivered, or null. */
  undeliveredReport(): UndeliveredReport | null {
    const root = this.root();
    return root ? readUndeliveredReport(root) : null;
  }
  async undeliveredReportAsync(): Promise<UndeliveredReport | null> { const root = this.root(); return root ? readUndeliveredReportAsync(root) : null; }

  /** The Human dismissed the undelivered report (shown once; persisted). */
  markUndeliveredSeen(): boolean {
    const root = this.root();
    if (!root) return false;
    const changed = markUndeliveredSeen(root);
    if (changed) this.appendLog({ kind: 'mail-undelivered-seen' });
    return changed;
  }

  /**
   * ZT-I1-MAIL §4.3 + §11.13 option B: the Command Center's open-request list, over the active
   * registry agents (the agent listed owes the reply). Data only: nothing here ever wakes anyone.
   */
  mailObligations(): MailObligationsAgent[] {
    return mailObligationsView(this.mail, this.obligationAgents(this.registry()));
  }
  /**
   * LAG-SYNC-IO-107: `mailObligations` for the `hive:mailObligations` poll, with no synchronous
   * fs on the main thread: the roster comes from the authority cache (refreshed off-thread when
   * it has expired) and the ledgers through `MailLedger.obligationReader`. Same view.
   */
  async mailObligationsAsync(): Promise<MailObligationsAgent[]> {
    const agents = this.obligationAgents(await this.registryAsync());
    return mailObligationsView(await this.mail.obligationReader(agents.map((a) => a.id)), agents);
  }
  private obligationAgents(reg: Registry): Array<{ id: string; name?: string }> {
    return Object.keys(reg.agents ?? {})
      .filter((id) => Object.prototype.hasOwnProperty.call(reg.agents, id) && !reg.agents[id]?.archived)
      .map((id) => ({ id, name: reg.agents[id]?.name }));
  }
  /** `registry()` without a synchronous stat or read while the roster is cached: an expired
   *  entry is revalidated off the main thread first. A missing, corrupt or unreadable roster is
   *  not cached, so `registry()` then answers for it exactly as it always did. */
  private async registryAsync(): Promise<Registry> {
    const root = this.root();
    if (root) {
      const p = join(root, 'registry.json');
      const c = this.authorityCache.get(p);
      const age = c ? this.authorityNow() - c.checkedAt : -1;
      if (!c || age < 0 || age >= HiveManager.AUTHORITY_REVALIDATE_MS) {
        await this.refreshAuthority(p);
        // HIVE-DISPOSE-INFLIGHT-REARM: the refresh swallows the refusal, and registry() below would
        // then read the roster synchronously from a folder the caller is about to delete or copy.
        if (this.readsRefused) throw new HiveDisposedError(p);
      }
    }
    return this.registry();
  }

  /**
   * §11.18 #1: the Human's explicit close of an open obligation (the one caller of
   * `MailLedger.closeObligation`). `agentId` must be a registry agent (exact match) and `id` a
   * valid mail id. Returns the ids closed (`[]` for nothing open under that id).
   */
  closeMailObligation(agentId: unknown, id: unknown): string[] {
    if (typeof agentId !== 'string' || typeof id !== 'string' || !isValidMailId(id)) return [];
    const reg = this.registry();
    if (!Object.prototype.hasOwnProperty.call(reg.agents ?? {}, agentId)) return [];
    return this.mail.closeObligation(agentId, id, 'closed-by-human');
  }

  /**
   * REQUESTS-BADGE-84 rules D and E: the ask `id` as `caller` may close it by hand, and the
   * ledgers where it is still open. 'owner' when it is open in the caller's own ledger (the caller
   * owes it); 'requester' when other registry agents' ledgers hold it with the caller as sender
   * (every copy of a broadcast, Jim N2); an ask of either kind that is no longer open comes back
   * with `open: []` (Jim N3); null otherwise (a third party never may).
   */
  private findClosableAsk(caller: string, id: string): { by: 'owner' | 'requester'; open: string[] } | null {
    if (typeof id !== 'string' || !isValidMailId(id)) return null;
    const ask = (agentId: string): MailLedgerDoc['entries'][string] | null => {
      try {
        if (!this.mail.hasAgent(agentId)) return null;
        const e = this.mail.entry(agentId, id);
        return e && replyTracked(e) ? e : null;
      } catch { return null; }
    };
    const own = ask(caller);
    if (own && owesWork(own)) return { by: 'owner', open: [caller] };
    const reg = this.registry();
    let sent = false;
    const open: string[] = [];
    for (const a of Object.keys(reg.agents ?? {})) {
      if (a === caller || !Object.prototype.hasOwnProperty.call(reg.agents, a)) continue;
      const e = ask(a);
      if (e?.from !== caller) continue;
      sent = true;
      if (owesWork(e)) open.push(a);
    }
    if (sent) return { by: 'requester', open };
    return own ? { by: 'owner', open: [] } : null;
  }

  /** REQUESTS-BADGE-84 D/E, for the ledger command's `close` part: who `caller` is for the ask,
   *  'closed' when it was the caller's to close but is closed already (closed is done). */
  askCloser(caller: string, id: string): 'owner' | 'requester' | 'closed' | null {
    const f = this.findClosableAsk(caller, id);
    return !f ? null : f.open.length ? f.by : 'closed';
  }

  /** REQUESTS-BADGE-84 D/E: close it, every open copy, with `reason` (`owner:…` / `withdrawn:…`,
   *  a `mail-obligation-closed` row each); true when it is closed now (or was already). The role
   *  must still be `by`. */
  closeAsk(caller: string, id: string, by: 'owner' | 'requester', reason: string): boolean {
    const f = this.findClosableAsk(caller, id);
    if (!f || f.by !== by || typeof reason !== 'string' || !reason.trim()) return false;
    for (const agentId of f.open) this.mail.autoCloseObligation(agentId, id, reason.slice(0, ASK_CLOSE_REASON_MAX));
    return true;
  }

  /** REQUESTS-BADGE-84 rules B and C for one routed message (see answeredByMessage and
   *  supersededByMessage); each close logs a `mail-obligation-closed` row with its auto: reason. */
  private closeAnsweredAsks(msg: Pick<HiveMessage, 'id' | 'from' | 'act' | 'conversation' | 'in_reply_to' | 'subject' | 'body' | 'supersedes' | 'created_at'>, to: string): void {
    const at = Date.parse(msg.created_at);
    const m = {
      id: msg.id, act: msg.act, conversation: msg.conversation, inReplyTo: msg.in_reply_to, subject: msg.subject,
      body: typeof msg.body === 'string' ? msg.body : '', supersedes: msg.supersedes, at: Number.isFinite(at) ? at : Date.now()
    };
    try {
      const found = [...answeredByMessage(this.mail.ledger(msg.from), to, m), ...supersededByMessage(this.mail.ledger(to), msg.from, m)];
      for (const s of found) this.mail.autoCloseObligation(s.agentId, s.id, s.reason);
    } catch (e) {
      try { this.appendLog({ kind: 'mail-ledger-error', agentId: msg.from, id: msg.id, op: 'answered', error: String(e) }); } catch { /* noop */ }
    }
  }

  /**
   * REQUESTS-TAB-STALE (1.1.83): close every open request whose work is provably finished (its
   * card became done, its recipient answered it, or the release it names first started, each
   * AFTER the ask: `staleObligations`). `runningVersion` is the packaged app's version (main runs
   * this only when packaged). Each close logs a `mail-obligation-closed` row with an `auto:`
   * reason. Data only: nothing wakes, no mail.
   */
  autoCloseStaleObligations(runningVersion: string | null, now: number = Date.now()): StaleObligation[] {
    // LAG-NAMED-STALLS-RESIDUAL-108: while the release runs and the ledgers are being read off the
    // main thread (readReleaseRunsAhead), this sweep closes nothing and runs once they are loaded.
    if (this.releaseRunsLoading) {
      if (!this.releaseSweepWaiting) {
        this.releaseSweepWaiting = true;
        void this.releaseRunsLoading.then(() => {
          this.releaseSweepWaiting = false;
          if (this.readsRefused) return;
          try { this.autoCloseStaleObligations(runningVersion); } catch (e) { console.error('[stale requests]', e); }
        });
      }
      return [];
    }
    const reg = this.registry();
    const docs: Record<string, MailLedgerDoc> = {};
    for (const id of Object.keys(reg.agents ?? {})) {
      if (Object.prototype.hasOwnProperty.call(reg.agents, id)) docs[id] = this.mail.ledger(id);
    }
    const list = this.allTasks().tasks;
    let meta: Record<string, CardMeta> = {};
    try { meta = this.ledgerGuard.taskMeta().cards ?? {}; } catch { /* no harness record: card fields only */ }
    const cards = new Map<string, CardEvidence>();
    for (const c of Array.isArray(list) ? list as Partial<HiveTask>[] : []) {
      if (c && typeof c.id === 'string' && typeof c.status === 'string') {
        const openQA = Array.isArray(c.humanQA) && c.humanQA.some((q) => !!q && typeof q.q === 'string' && !q.a && !q.dismissedAt);
        cards.set(c.id, { status: c.status, doneAt: cardDoneAt(c, Object.prototype.hasOwnProperty.call(meta, c.id) ? meta[c.id] : null), ...(openQA ? { openQA } : {}) });
      }
    }
    const asked = (s: StaleObligation) => docs[s.agentId]?.entries[s.id];
    const closed = staleObligations(docs, cards, this.releaseRuns(runningVersion), { now, backstopMs: ASK_BACKSTOP_MS, godId: reg.godId ?? 'god' })
      .map((s) => ({ s, e: asked(s) }))
      .filter(({ s }) => this.mail.autoCloseObligation(s.agentId, s.id, s.reason).length > 0);
    const backstop = closed.filter(({ s, e }) => !!e && s.reason.startsWith('auto:backstop:'));
    this.noticeBackstopCloses(backstop.map(({ s, e }) => ({ s, e: e! })), now);
    const root = this.root();
    if (root && backstop.length) {
      try { recordBackstopClosed(root, backstop.map(({ s, e }) => ({ agentId: s.agentId, from: e!.from, id: s.id, subject: e!.subject, at: now })), now); }
      catch (err) { try { this.appendLog({ kind: 'mail-ledger-error', op: 'backstop-record', error: String(err) }); } catch { /* noop */ } }
    }
    return closed.map(({ s }) => s);
  }

  /** REQUESTS-AUTO-190 R4: a backstop close is told to both sides, once (the close is the dedupe:
   *  a closed ask is never closed again). An inform with no reply owed; nothing to act on. One
   *  notice per recipient per sweep (Jim NIT-2: a sweep after a long-down hive is not 2N wakes). */
  private noticeBackstopCloses(list: { s: StaleObligation; e: MailLedgerDoc['entries'][string] }[], now: number): void {
    const line = ({ s, e }: (typeof list)[number]): string => {
      const hours = Math.round((now - e.deliveredAt) / 3_600_000);
      return `The ask ${s.id} from ${e.from} to ${s.agentId} ("${String(e.subject).slice(0, 120)}") was still open ${hours} h after it arrived, and ${s.agentId} has written to ${e.from} since (${s.reason.slice('auto:backstop:'.length)}).`;
    };
    const byTo = new Map<string, (typeof list)[number][]>();
    for (const c of list) for (const to of new Set([c.s.agentId, c.e.from])) byTo.set(to, [...(byTo.get(to) ?? []), c]);
    for (const [to, mine] of byTo) {
      const one = mine.length === 1 ? mine[0] : null;
      const subject = one ? `Ask closed by the backstop: ${String(one.e.subject).slice(0, 120)}` : `${mine.length} asks closed by the backstop`;
      const body = `${mine.map(line).join('\n')}\nSo the harness closed ${one ? 'it' : 'them'} (REQUESTS-AUTO-190). No reply is needed. If the work is not finished, carry on: answering later is ordinary mail.`;
      const card = one?.e.cardId;
      try { this.send({ to, act: 'inform', requires_reply: false, subject, body, ...(card ? { card } : {}) }, 'system'); }
      catch (err) { try { this.appendLog({ kind: 'mail-ledger-error', agentId: to, ids: mine.map((c) => c.s.id), op: 'backstop-notice', error: String(err) }); } catch { /* noop */ } }
    }
  }

  /**
   * REQUESTS-TAB-STALE: the one-time cleanup of god-verified stale asks (CLEANUP_183_IDS). Runs
   * once per hive: `state/cleanup-183.json` marks it done, whatever it found. Each open match is
   * closed like the Human's close (a `mail-obligation-closed` row, reason CLEANUP_183_REASON; no
   * mail, no wake). Returns the closed `{agentId, id}`, or null when it had already run.
   */
  runCleanup183(ids: readonly string[] = CLEANUP_183_IDS): { agentId: string; id: string }[] | null {
    const root = this.root();
    if (!root) return null;
    const marker = join(root, 'state', CLEANUP_183_FILE);
    if (existsSync(marker)) return null;
    const closed: { agentId: string; id: string }[] = [];
    const agents = Object.keys(this.registry().agents ?? {});
    for (const id of ids) {
      for (const agentId of agents) {
        if (!this.mail.entry(agentId, id)) continue;
        for (const c of this.mail.autoCloseObligation(agentId, id, CLEANUP_183_REASON)) closed.push({ agentId, id: c });
      }
    }
    try {
      mkdirSync(join(root, 'state'), { recursive: true });
      atomicWriteJsonFile(marker, { v: 1, at: Date.now(), closed });
    } catch { /* not marked: the next beat retries, and closed ids are skipped */ }
    return closed;
  }

  /**
   * REQUESTS-BADGE-84: rules B and C run at routing time only, so the asks already open when they
   * shipped get the same rules once, over the durable evidence: every registry agent's
   * `outbox/.sent` (the messages it sent, oldest first, at their file time). Runs once per hive
   * (`state/replay-84.json`); each close is a `mail-obligation-closed` row whose reason names
   * the sent file (`auto:answered-cited:sent:<file>`, `auto:superseded:sent:<file>`). No mail, no
   * wake. Returns the closed asks, or null when it had already run.
   */
  runReplay84(): StaleObligation[] | null {
    const root = this.root();
    if (!root) return null;
    const marker = join(root, 'state', REPLAY_84_FILE);
    if (existsSync(marker)) return null;
    const reg = this.registry();
    const godId = reg.godId ?? 'god';
    const agents = Object.keys(reg.agents ?? {}).filter((id) => Object.prototype.hasOwnProperty.call(reg.agents, id));
    const sent: { from: string; to: string; m: Parameters<typeof answeredByMessage>[2] }[] = [];
    for (const from of agents) {
      const dir = join(root, 'agents', from, 'outbox', '.sent');
      let files: string[];
      try { files = readdirSync(dir).filter((f) => f.endsWith('.json') && !f.startsWith('bad-')); } catch { continue; }
      for (const file of files) {
        try {
          const full = join(dir, file);
          const st = statSync(full);
          if (!st.isFile() || st.size > REPLAY_84_MAX_BYTES) continue;
          const raw = JSON.parse(readFileSync(full, 'utf8')) as Partial<HiveMessage>;
          if (typeof raw?.to !== 'string' || typeof raw.act !== 'string') continue;
          const to = raw.to === 'human' || raw.to === 'god' ? godId : raw.to;
          if (to === from || !agents.includes(to)) continue;   // 'broadcast' is no agent
          sent.push({ from, to, m: {
            id: `sent:${file}`, act: raw.act,
            conversation: typeof raw.conversation === 'string' ? raw.conversation : null,
            inReplyTo: typeof raw.in_reply_to === 'string' ? raw.in_reply_to : null,
            subject: typeof raw.subject === 'string' ? raw.subject : '', body: typeof raw.body === 'string' ? raw.body : '',
            supersedes: normalizeSupersedes(raw.supersedes).supersedes, at: st.mtimeMs
          } });
        } catch { /* an unreadable file is no evidence */ }
      }
    }
    sent.sort((a, b) => a.m.at - b.m.at);
    const closed: StaleObligation[] = [];
    for (const { from, to, m } of sent) {
      try {
        const found = [...answeredByMessage(this.mail.ledger(from), to, m), ...supersededByMessage(this.mail.ledger(to), from, m)];
        for (const s of found) if (this.mail.autoCloseObligation(s.agentId, s.id, s.reason).length) closed.push(s);
      } catch (e) {
        try { this.appendLog({ kind: 'mail-ledger-error', agentId: from, id: m.id, op: 'replay-84', error: String(e) }); } catch { /* noop */ }
      }
    }
    try {
      mkdirSync(join(root, 'state'), { recursive: true });
      atomicWriteJsonFile(marker, { v: 1, at: Date.now(), files: sent.length, closed: closed.map((s) => ({ agentId: s.agentId, id: s.id })) });
    } catch { /* not marked: the next beat retries, and closed asks are no longer open */ }
    return closed;
  }

  /**
   * REQUESTS-TAB-STALE: the first start of each packaged release on this hive, kept in
   * `state/app-releases.json`. Seeded once from the `app-start` rows of the logs (rotated files
   * included); the running version is added at its first sweep if no row has it.
   *
   * LAG-NAMED-STALLS-RESIDUAL-108: the packaged app reads them ahead (readReleaseRunsAhead), and
   * from then on this answers from memory and writes the file off the main thread. Without the
   * read-ahead (a direct caller) it reads, seeds and writes here, synchronously, as before.
   */
  private releaseRuns(runningVersion: string | null): ReleaseRun[] {
    const root = this.root();
    if (!root) return [];
    const runs = (of: Record<string, number>): ReleaseRun[] => Object.entries(of).filter(([, at]) => typeof at === 'number').map(([version, firstRunAt]) => ({ version, firstRunAt }));
    const mem = this.releaseRunsMem?.root === root ? this.releaseRunsMem : null;
    if (mem) {
      if (runningVersion && typeof mem.first[runningVersion] !== 'number') { mem.first[runningVersion] = Date.now(); mem.unsaved = true; }
      this.saveReleaseRuns(mem);
      return runs(mem.first);
    }
    const file = join(root, 'state', 'app-releases.json');
    let first: Record<string, number> | null = null;
    try { first = HiveManager.releaseRunsIn(readFileSync(file, 'utf8')); } catch { /* absent or unreadable: seed from the logs */ }
    let changed = false;
    if (!first) {
      first = {};
      changed = true;
      const live = join(root, 'log.jsonl');
      for (const p of [...rotatedFiles(live).map((r) => r.path), live]) {
        let text = '';
        try { text = readFileSync(p, 'utf8'); } catch { continue; }
        HiveManager.foldAppStarts(first, text);
      }
    }
    if (runningVersion && typeof first[runningVersion] !== 'number') { first[runningVersion] = Date.now(); changed = true; }
    if (changed) {
      try { mkdirSync(join(root, 'state'), { recursive: true }); atomicWriteJsonFile(file, { v: 1, firstRunAt: first }); } catch { /* next sweep retries */ }
    }
    return runs(first);
  }
  /** The first runs in an `app-releases.json` text; null when it holds none (seed from the logs). */
  private static releaseRunsIn(raw: string): Record<string, number> | null {
    const doc = JSON.parse(raw) as { firstRunAt?: unknown };
    return doc && typeof doc.firstRunAt === 'object' && doc.firstRunAt ? { ...(doc.firstRunAt as Record<string, number>) } : null;
  }
  /** One log file's packaged `app-start` rows, folded into the earliest start of each version. */
  private static foldAppStarts(first: Record<string, number>, text: string): void {
    for (const line of text.split('\n')) {
      if (!line.includes('"app-start"')) continue;
      try {
        const r = JSON.parse(line) as { kind?: unknown; packaged?: unknown; version?: unknown; ts?: unknown };
        if (r.kind !== 'app-start' || r.packaged !== true || typeof r.version !== 'string' || typeof r.ts !== 'number') continue;
        if (!(first[r.version] <= r.ts)) first[r.version] = r.ts;
      } catch { /* a torn line */ }
    }
  }
  /** The release runs of `root` once read ahead; `unsaved`: the file does not hold them all yet. */
  private releaseRunsMem: { root: string; first: Record<string, number>; unsaved: boolean; saving: boolean } | null = null;
  private releaseRunsLoading: Promise<void> | null = null;
  private releaseSweepWaiting = false;
  /**
   * LAG-NAMED-STALLS-RESIDUAL-108: read what the stale-requests sweep reads, off the main thread:
   * `state/app-releases.json`, or when it is absent the `app-start` rows of every log (the hive
   * folder listed and each file read asynchronously), and every registry agent's mail ledger. The
   * packaged app calls this before it arms the beat; a sweep that finds the load in flight waits
   * for it (autoCloseStaleObligations). Safe to call again: one load per hive folder.
   */
  readReleaseRunsAhead(): Promise<void> {
    const root = this.root();
    if (!root || this.releaseRunsMem?.root === root) return Promise.resolve();
    if (this.releaseRunsLoading) return this.releaseRunsLoading;
    const load: Promise<void> = this.loadReleaseRuns(root).catch(() => { /* the sweep reads them itself */ })
      .then(() => { if (this.releaseRunsLoading === load) this.releaseRunsLoading = null; });
    this.releaseRunsLoading = load;
    return load;
  }
  private async loadReleaseRuns(root: string): Promise<void> {
    const file = join(root, 'state', 'app-releases.json');
    let first: Record<string, number> | null = null;
    try { first = HiveManager.releaseRunsIn(await this.readTextAsync(file)); } catch { /* absent or unreadable: seed from the logs */ }
    if (this.readsRefused) return;
    const seeded = !first;
    if (!first) {
      first = {};
      const live = join(root, 'log.jsonl');
      for (const p of await this.countedRead(live, () => filesInOrderAsync(live))) {
        let text = '';
        try { text = await this.readTextAsync(p); } catch { if (this.readsRefused) return; continue; }
        HiveManager.foldAppStarts(first, text);
      }
    }
    try { await this.mail.warm(Object.keys(this.registry().agents ?? {})); } catch { /* the sweep loads what is not loaded */ }
    if (this.readsRefused || this.root() !== root) return;
    const mem = { root, first, unsaved: seeded, saving: false };
    this.releaseRunsMem = mem;
    this.saveReleaseRuns(mem);
  }
  /** Write the release runs off the main thread; a write that fails is tried again at the next sweep. */
  private saveReleaseRuns(mem: NonNullable<HiveManager['releaseRunsMem']>): void {
    if (mem.saving || !mem.unsaved) return;
    mem.saving = true;
    mem.unsaved = false;
    const file = join(mem.root, 'state', 'app-releases.json');
    const text = JSON.stringify({ v: 1, firstRunAt: mem.first }, null, 2);
    void this.countedRead(file, async () => { await fsPromises.mkdir(join(mem.root, 'state'), { recursive: true }); await atomicWriteTextAsync(file, text); })
      .then(() => { mem.saving = false; this.saveReleaseRuns(mem); }, () => { mem.saving = false; mem.unsaved = true; });
  }

  /**
   * The fleet `inboxBacklog` (ZT-I1-MAIL §3 #6): the agent's mail not yet acted, from its LEDGER
   * (delivered + surfacing + surfaced; terminal work orders are acted by definition, N2). File
   * position means nothing any more: the harness moves a file into .done only when it is acted.
   * An archived agent's ledger is never loaded here (its inbox is left to the §7.1 step-2
   * migration), so it counts its files, as before; so does a ledger that cannot be read.
   */
  inboxBacklog(id: string, opts: { archived?: boolean } = {}): number {
    if (!opts.archived) {
      try { return this.mail.backlog(id).length; } catch { /* fall back to the files */ }
    }
    const dir = join(this.agentDir(id), 'inbox');
    if (!existsSync(dir)) return 0;
    try { return readdirSync(dir).filter((f) => f.endsWith('.json')).length; } catch { return 0; }
  }

  /**
   * ZT-I1-MAIL §11.8 #15: an agent's mail for the Threads panel, from inbox/ AND inbox/.done/, so
   * the view does not empty when the harness archives at Stop. Each message carries its ledger
   * state as `mail_state` (`delivered | surfacing | surfaced | acted`; `archived` for a .done
   * file the ledger no longer holds, e.g. pruned after 7 days or handled before 1.1.75; `unknown`
   * for an inbox file with no ledger entry) and `archived` (the file is in .done). Bounded: every
   * inbox file plus the newest .done files by mtime, `limit` in all; parsed files are cached by
   * path + size + mtime, so a 3 s poll re-reads only what changed. An archived agent's ledger is
   * not loaded (see inboxBacklog).
   */
  mailHistory(agentId: string, opts: { limit?: number; archived?: boolean } = {}): Array<HiveMessage & { mail_state: string; archived: boolean }> {
    return drainMail(this.mailHistorySteps(agentId, opts));
  }

  /** The IPC form of mailHistory (hive:inbox, polled every ~3 s): the same steps off the caller's
   *  turn in CATCHUP_SLICE_MS slices; identical concurrent polls share one run. */
  mailHistoryAsync(agentId: string, opts: { limit?: number; archived?: boolean } = {}, deps?: MailSliceDeps): Promise<Array<HiveMessage & { mail_state: string; archived: boolean }>> {
    return this.sharedMailRun(`inbox|${JSON.stringify([agentId, opts.limit, !!opts.archived])}`, () => runMailSliced(this.mailHistorySteps(agentId, opts), deps));
  }

  private *mailHistorySteps(agentId: string, opts: { limit?: number; archived?: boolean }): MailSteps<Array<HiveMessage & { mail_state: string; archived: boolean }>> {
    const limit = Math.max(1, Math.min(1000, Math.round(opts.limit ?? HiveManager.MAIL_HISTORY_LIMIT)));
    const inbox = join(this.agentDir(agentId), 'inbox');
    type Listed = { path: string; stem: string; archived: boolean; mtimeMs: number; size: number };
    const live: Listed[] = [];
    const liveNames = (yield* listOp(inbox))?.filter((f) => f.endsWith('.json')) ?? [];
    for (let i = 0; i < liveNames.length; i += MAIL_BATCH) {
      const chunk = liveNames.slice(i, i + MAIL_BATCH);
      const stats = yield* batchOp(chunk.map((n) => ({ stat: join(inbox, n) })));
      chunk.forEach((n, j) => {
        const st = stats[j] as MailStat | null;
        if (st && st.isFile) live.push({ path: join(inbox, n), stem: n.slice(0, -5), archived: false, mtimeMs: st.mtimeMs, size: st.size });
      });
    }
    const liveStems = new Set(live.map((f) => f.stem));
    // SCALE-DONE-STAT: .done only gains and loses files, so its listing comes from the dir-mtime
    // cache (each file statted once, on first sight) and is walked newest-first until the limit.
    const doneDir = join(inbox, '.done');
    const want = Math.max(limit, 0) - live.length;
    const done: Listed[] = [];
    if (want > 0) {
      const byMtime = yield* (yield* this.archivedMailDirSteps(doneDir)).byMtimeSteps();
      for (const [n, f] of byMtime) {
        if (done.length >= want) break;
        const stem = n.slice(0, -5);
        if (!liveStems.has(stem)) done.push({ path: join(doneDir, n), stem, archived: true, mtimeMs: f.mtimeMs, size: f.size });
      }
    }
    const files = [...live.sort((a, b) => b.mtimeMs - a.mtimeMs), ...done].slice(0, Math.max(limit, 0));
    let entries: Record<string, { state: string }> = {};
    if (!opts.archived) {
      try { entries = this.mail.ledger(agentId).entries; } catch { entries = {}; }
    }
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const keyOf = (f: Listed): string => `${f.path}|${f.size}|${f.mtimeMs}`;
    const got = new Map<string, { key: string; msg: HiveMessage | null }>();
    const todo = files.filter((f) => { const c = this.mailHistoryCache.get(f.path); return !c || c.key !== keyOf(f); });
    for (let i = 0; i < todo.length; i += MAIL_BATCH) {
      const chunk = todo.slice(i, i + MAIL_BATCH);
      const texts = yield* batchOp(chunk.filter((f) => f.size <= HiveManager.INBOX_MESSAGE_MAX_BYTES).map((f) => ({ read: f.path })));
      let t = 0;
      for (const f of chunk) {
        let parsed: HiveMessage | null = null;
        if (f.size <= HiveManager.INBOX_MESSAGE_MAX_BYTES) {
          try {
            const m = JSON.parse(texts[t++] as string) as unknown;
            if (m && typeof m === 'object' && !Array.isArray(m)) parsed = m as HiveMessage;
          } catch { parsed = null; }
        }
        const entry = { key: keyOf(f), msg: parsed };
        got.set(f.path, entry);
        this.mailHistoryCache.set(f.path, entry);
        if (this.mailHistoryCache.size > HiveManager.MAIL_HISTORY_CACHE_MAX) {
          const first = this.mailHistoryCache.keys().next().value;
          if (first !== undefined) this.mailHistoryCache.delete(first);
        }
      }
      yield* tick();
    }
    const seen = new Set<string>();
    const out: Array<HiveMessage & { mail_state: string; archived: boolean }> = [];
    for (const f of files) {
      const msg = got.get(f.path) ?? this.mailHistoryCache.get(f.path);
      if (!msg || msg.key !== keyOf(f) || !msg.msg) continue;
      const id = typeof msg.msg.id === 'string' && msg.msg.id ? msg.msg.id : f.stem;
      if (seen.has(id)) continue;
      seen.add(id);
      const state = entries[f.stem]?.state ?? entries[id]?.state ?? (f.archived ? 'archived' : 'unknown');
      out.push({ ...msg.msg, id, mail_state: state, archived: f.archived });
    }
    return out;
  }
  static readonly MAIL_HISTORY_LIMIT = 200;
  static readonly MAIL_HISTORY_CACHE_MAX = 2000;
  private readonly mailHistoryCache = new Map<string, { key: string; msg: HiveMessage | null }>();
  /** Install the Antigravity (`agy`) lifecycle-hook bridge: write the normalizer
   *  shim and merge a `munder-hive` hook group into agy's global hooks.json so a
   *  Gemini worker reports PreToolUse/PostToolUse/Stop/PreInvocation/PostInvocation
   *  to this HookServer (live status + guarded idle delivery), reusing the Claude pipeline.
   *
   *  Two agy-isms handled: (1) antigravity-cli#49 — agy LOADS hooks from
   *  `~/.gemini/antigravity-cli/hooks.json` but TRIGGERS from `~/.gemini/config/
   *  hooks.json`, so we write BOTH; (2) commands go to cmd.exe and agy mangles
   *  embedded quotes, so the shim path must be space-free (hive roots are).
   *  Runtime-scoped by AGENT_ID (the shim no-ops for non-hive agy sessions), so
   *  this global config never disturbs the user's own `agy` usage. Best-effort,
   *  idempotent (only our own group is overwritten). */
  /** AGY-STARTUP-TURN: the per-agent agy custom agent's name (agy selects it by NAME). */
  static agyAgentName(agentId: string): string {
    // N6 (Jim): the name must identify ONE agent. A hive id is normally already [a-z0-9-]
    // (identity); any other id gets a short hash suffix, so two ids that sanitise alike
    // ("A_b", "a-b") never share one agent.md.
    const base = agentId.toLowerCase().replace(/[^a-z0-9-]/g, '-');
    if (base === agentId && base.length <= 56) return `munder-${base}`;
    return `munder-${base.slice(0, 48)}-${createHash('sha256').update(agentId).digest('hex').slice(0, 8)}`;
  }

  /** N5 (Jim): at startup, remove OUR agy agents (marked) whose hive agent is not on the floor
   *  any more (not registered, or archived): leftovers of a crash, where no PTY teardown ran.
   *  Someone else's agent under a munder- name is never touched. Gated like every global write. */
  sweepAgyAgents(): number {
    if (!this.mayWriteGlobalConfig('Antigravity agent sweep')) return 0;
    const dir = join(homedir(), '.gemini', 'config', 'agents');
    let registry: Registry;
    try { registry = this.registryForMutation(); } catch { return 0; }
    const live = new Set(Object.entries(registry.agents).filter(([, a]) => !a.archived).map(([id]) => HiveManager.agyAgentName(id)));
    let removed = 0;
    let names: string[] = [];
    try { names = readdirSync(dir).filter((n) => n.startsWith('munder-')); } catch { return 0; }
    for (const n of names) {
      if (live.has(n)) continue;
      try {
        const f = join(dir, n, 'agent.md');
        if (!readFileSync(f, 'utf8').includes(HiveManager.AGY_AGENT_MARK)) continue;
        removePathLinkSafeSync(join(dir, n));
        removed++;
      } catch { /* not ours / unreadable: leave it */ }
    }
    return removed;
  }

  /** The line that marks an agent.md as ours: only such a file is ever rewritten or removed. */
  static readonly AGY_AGENT_MARK = 'Written by the Munder Difflin app';

  private agyAgentDir(agentId: string): string {
    return join(homedir(), '.gemini', 'config', 'agents', HiveManager.agyAgentName(agentId));
  }

  /** The agent.md for one hive agent: YAML frontmatter + ONE H1 whose body is the hive protocol
   *  (agy's system prompt for this agent). Shape confirmed on the live CLI (AGY probe,
   *  2026-09-26): discovered at ~/.gemini/config/agents/<name>/agent.md, selected with
   *  `--agent <name>`, the body applied as instructions, no turn at start, the global hooks still
   *  fire, and `--conversation` resume keeps it. Strings are JSON-quoted (valid YAML), and a
   *  prompt line that starts with `#` is escaped so it cannot open a second section. */
  /** AGY-TOOLS-166: the built-in tools a hive agent's agy custom agent mounts. A Markdown custom
   *  agent gets ONLY agy's fundamental tools (view_file, search_web, send_message, manage_task)
   *  unless it lists `tools`, so from 1.1.55 to 1.1.65 a FRESH `--agent` conversation could not run
   *  a command or write a file (no outbox, no inbox move, no deliverable). agy rejects the WHOLE
   *  agent on one unknown name (exit 3 before any model call) and has no wildcard, so every name
   *  here is verified against agy's registry (jailed probe, 2026-09-27, AGY-TOOLS-PROBE.md). This
   *  is the set a working default-agent hive conversation used, plus multi_replace_file_content. */
  static readonly AGY_AGENT_TOOLS: readonly string[] = [
    'run_command', 'view_file', 'write_to_file', 'replace_file_content',
    'multi_replace_file_content', 'search_web', 'read_url_content', 'manage_task'
  ];

  static agyAgentMarkdown(meta: { id: string; name: string }, prompt: string): string {
    const name = HiveManager.agyAgentName(meta.id);
    return [
      '---',
      `name: ${name}`, // [a-z0-9-] only: plain YAML, exactly the probe-verified form
      `description: ${JSON.stringify(`Munder Difflin hive agent ${meta.name} (${meta.id}): its standing hive instructions. ${HiveManager.AGY_AGENT_MARK}; removed when the agent leaves the floor.`)}`,
      'mainAgent: true',
      'inheritCustomizations: true',
      // V1 (Jim; verified in a jailed agy HOME): without this, the agent is offered as a
      // SUBAGENT in the user's own plain `agy` sessions. With it, only `--agent` selects it.
      'subagent: false',
      // Kept out of the user's /agents panel (harmless to --agent selection, verified).
      'hidden: true',
      // AGY-TOOLS-166: without this list the agent cannot run commands or write files.
      'tools:',
      ...HiveManager.AGY_AGENT_TOOLS.map((t) => `  - ${t}`),
      '---',
      '',
      `# ${meta.name} (${meta.id}), a Munder Difflin hive agent`,
      '',
      prompt.replace(/^#/gm, '\\#'),
      ''
    ].join('\n');
  }

  /** Write (or refresh) this agent's agy custom agent and return its name, or null when the
   *  global write is refused or fails (the caller then falls back to `-i`). Global config, so
   *  it goes through `mayWriteGlobalConfig`. Rewritten only when the content changed (a new
   *  prompt: another version, a renamed agent), via a temp file + rename. */
  private installAgyAgent(meta: { id: string; name: string }, prompt: string): string | null {
    if (!this.mayWriteGlobalConfig('Antigravity agent')) return null;
    const dir = this.agyAgentDir(meta.id);
    const file = join(dir, 'agent.md');
    const body = HiveManager.agyAgentMarkdown(meta, prompt);
    try {
      let hadTools = false;
      const existed = existsSync(file);
      if (existed) {
        const cur = readFileSync(file, 'utf8');
        hadTools = /\ntools:\n/.test(cur);
        if (cur === body) return HiveManager.agyAgentName(meta.id);
        // Someone else's agent under our name: never overwrite it.
        if (!cur.includes(HiveManager.AGY_AGENT_MARK)) {
          console.warn(`[hive] ${file} exists and is not ours: agy falls back to an initial prompt`);
          return null;
        }
      }
      mkdirSync(dir, { recursive: true });
      writeFileSync(`${file}.tmp`, body, 'utf8');
      renameSync(`${file}.tmp`, file);
      // AGY-TOOLS-166: the moment this agent's agy agent first carried `tools`. A conversation
      // created before it has no command or write tools, for good (agy fixes the toolset when a
      // conversation is created), so an automatic resume of one starts fresh (index.ts).
      // Stamped only on a real UPGRADE (an existing file without tools:) or when this agent was
      // never stamped. A kill/exit removes agent.md (removeAgyAgent), so the next spawn rewrites
      // it from nothing: re-stamping then would rotate a GOOD post-fix conversation (Jim, AGY-166 F1).
      if ((existed && !hadTools) || this.agyToolsSince(meta.id) === null) this.markAgyToolsSince(meta.id);
      return HiveManager.agyAgentName(meta.id);
    } catch (e) {
      console.error('[hive] installAgyAgent failed:', e);
      return null;
    }
  }

  /** AGY-TOOLS-166: when this agent's agy agent first mounted the full toolset (ms), or null. Kept
   *  in the hive agent's own folder, not in the user's ~/.gemini. */
  agyToolsSince(agentId: string): number | null {
    try {
      const n = Number(readFileSync(join(this.agentDir(agentId), HiveManager.AGY_TOOLS_SINCE_FILE), 'utf8').trim());
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch { return null; }
  }

  static readonly AGY_TOOLS_SINCE_FILE = 'agy-tools-since';

  private markAgyToolsSince(agentId: string): void {
    try {
      mkdirSync(this.agentDir(agentId), { recursive: true });
      writeFileSync(join(this.agentDir(agentId), HiveManager.AGY_TOOLS_SINCE_FILE), String(Date.now()), 'utf8');
    } catch (e) { console.warn('[hive] could not record agy-tools-since:', e); }
  }

  /** Remove this agent's agy custom agent when it leaves the floor (killed or archived), so
   *  they do not pile up in the user's `agy agents`. Only a file we wrote is removed. */
  removeAgyAgent(agentId: string): void {
    if (!this.mayWriteGlobalConfig('Antigravity agent removal')) return;
    const dir = this.agyAgentDir(agentId);
    const file = join(dir, 'agent.md');
    try {
      if (!existsSync(file)) return;
      if (!readFileSync(file, 'utf8').includes(HiveManager.AGY_AGENT_MARK)) return;
      removePathLinkSafeSync(dir);
    } catch (e) {
      console.error('[hive] removeAgyAgent failed:', e);
    }
  }

  // — RULE-FIX-HOOK-NO-MODEL: the hook-type guard (hookTypeGuard.ts) —
  //
  // What Guppy writes carries only zero-token hook types (a prompt/agent hook calls a model on
  // every event it fires for): a disallowed handler is stripped and the strip is logged. Files
  // the CLIs merge in that Guppy does not own are READ only: a model hook there is a
  // 'hook-model-warning' row (once per change) and a floor decision while it stands.

  /** Reads for the scan; nothing here writes. */
  private readonly hookFs: HookFs = {
    readFile: (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } },
    list: (p) => { try { return readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })); } catch { return []; } }
  };
  /** File -> its standing model-hook warning. */
  private readonly modelHookFiles = new Map<string, DigestModelHooks>();

  private guardHookMap<T>(agentId: string | null, provider: HookProvider, file: string, hooks: T): T {
    const r = stripHookMap(hooks);
    if (r.stripped.length) this.appendLog({ kind: 'hook-type-guard', agentId, provider, file, action: 'strip', stripped: r.stripped });
    return r.hooks;
  }

  private guardHookSettings<T extends object>(agentId: string | null, provider: HookProvider, file: string, settings: T): T {
    const r = stripSettingsHooks(settings);
    if (r.stripped.length) this.appendLog({ kind: 'hook-type-guard', agentId, provider, file, action: 'strip', stripped: r.stripped });
    return r.settings;
  }

  /** Scan the files `provider`'s CLI merges in for this spawn (warn only; never edits them). */
  scanForeignHooks(agentId: string | null, provider: HookProvider, cwd: string | null | undefined): void {
    try {
      const home = homedir();
      for (const f of foreignHookFiles(provider, { home, cwd: cwd ?? null, fs: this.hookFs })) {
        this.noteModelHooks(agentId, provider, f.path, f.label, scanForeignHookFile(f, this.hookFs), f.kind === 'codex-toml');
      }
    } catch (e) { console.warn('[hive] scanForeignHooks failed:', e); }
  }

  /** The model hooks of the Codex project layers that load for this spawn (codexProjectLayers). */
  private scanCodexLayerHooks(agentId: string | null, report: CodexLayerReport): void {
    try {
      for (const l of report.layers) {
        const dir = l.hooksFrom ?? l.dotCodex;
        const toml: ForeignHookFile = { path: join(dir, 'config.toml'), kind: 'codex-toml', label: "a Codex project layer's config" };
        const json: ForeignHookFile = { path: join(dir, 'hooks.json'), kind: 'settings', label: "a Codex project layer's hooks.json" };
        for (const f of [toml, json]) this.noteModelHooks(agentId, 'codex', f.path, f.label, scanForeignHookFile(f, this.hookFs), false);
      }
    } catch (e) { console.warn('[hive] scanCodexLayerHooks failed:', e); }
  }

  private noteModelHooks(agentId: string | null, provider: HookProvider, file: string, label: string, findings: HookFinding[], stripped: boolean): void {
    const prev = this.modelHookFiles.get(file);
    if (!findings.length) {
      if (prev) { this.modelHookFiles.delete(file); this.appendLog({ kind: 'hook-model-warning', agentId, provider, file, label, findings: [], cleared: true }); }
      return;
    }
    const text = findingsText(findings);
    if (prev && prev.findings === text) return;
    this.modelHookFiles.set(file, { file, label, provider, findings: text, stripped, since: Date.now() });
    this.appendLog({ kind: 'hook-model-warning', agentId, provider, file, label, findings, stripped });
  }

  /** The standing model-hook warnings (the floor digest's decision items). */
  modelHookWarnings(): DigestModelHooks[] { return [...this.modelHookFiles.values()]; }

  private installAgyHooks(): void {
    const root = this.root();
    if (!root) return;
    if (!this.mayWriteGlobalConfig('Antigravity hook')) return;
    const shim = join(root, 'bin', 'agy-hook.cjs');
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(shim, AGY_HOOK_SHIM, 'utf8');
    // Bundled node, not bare `node` — agy's hooks run with a stripped PATH too.
    const tool = (event: string) => ({
      matcher: '*',
      hooks: [{ type: 'command', command: this.nodeRunUnquoted(shim, event), timeout: 0 }]
    });
    // Y2 (Jim, live): AGY's hooks.md defines PreInvocation/PostInvocation/Stop as FLAT lists of
    // handler objects; only the tool events are grouped (`matcher` + `hooks`). A wrapped entry on
    // a flat event fails the parse ("command hook must specify 'command'") and AGY drops the WHOLE
    // group, tool events included: no hive hook ever fired for AGY agents before this.
    const plain = (event: string) => ({ type: 'command', command: this.nodeRunUnquoted(shim, event), timeout: 0 });
    // HOOK-BROKER P4: the observational events go one-way (cheap); the ones that must be able to
    // answer (a PreToolUse deny, a PreInvocation steer, a Stop block) keep the shim. A steer is
    // never taken by a one-way hook (P4 audit Y1); AGY's documented injection point is
    // PreInvocation (`injectSteps`), which fires before every model call.
    const oneway = this.writeAgyOneway();
    const cheapHandler = (event: string) => ({ type: 'command', command: `${oneway} agy ${event}`, timeout: 0 });
    const cheapTool = (event: string) => ({ matcher: '*', hooks: [cheapHandler(event)] });
    // RULE-FIX-HOOK-NO-MODEL: our group carries only zero-token hook types.
    const group = this.guardHookMap(null, 'antigravity', `hooks.json[${AGY_OWN_KEY}]`, {
      PreToolUse: [tool('PreToolUse')],
      PostToolUse: [oneway ? cheapTool('PostToolUse') : tool('PostToolUse')],
      PreInvocation: [plain('PreInvocation')],
      PostInvocation: [oneway ? cheapHandler('PostInvocation') : plain('PostInvocation')],
      Stop: [plain('Stop')]
    });
    const gem = join(homedir(), '.gemini');
    for (const p of [join(gem, 'config', 'hooks.json'), join(gem, 'antigravity-cli', 'hooks.json')]) {
      try {
        mkdirSync(dirname(p), { recursive: true });
        let existing: Record<string, unknown> = {};
        if (existsSync(p)) {
          try { existing = JSON.parse(readFileSync(p, 'utf8')) as Record<string, unknown>; } catch { existing = {}; }
        }
        existing['munder-hive'] = group;
        writeFileSync(p, JSON.stringify(existing, null, 2), 'utf8');
      } catch { /* best-effort per file */ }
    }
  }

  // — AGY statusline ownership (1.1.48) —
  //
  // hive.ts only INVOKES the lease at startup, before an interactive AGY spawn, and on
  // shutdown. Every decision about the user's settings lives in agyStatuslineOwnership.ts.

  /** AV R1: write `<hive>/bin/claude-status.sh` and return its path with forward slashes (what the
   *  status-line shell reads), or null (not Windows, no hive, or a path needing quoting). */
  private writeClaudeStatusScript(): string | null {
    const root = this.root();
    if (process.platform !== 'win32' || !root) return null;
    const path = join(root, 'bin', 'claude-status.sh').replace(/\\/g, '/');
    if (/[\s"'`$\\]/.test(path)) return null;
    try {
      mkdirSync(join(root, 'bin'), { recursive: true });
      // Other agents' status shells SOURCE this file on every refresh, so it is never
      // rewritten in place (a torn read): unchanged content is left alone, and a change
      // lands whole via a temp file + rename.
      let current: string | null = null;
      try { current = readFileSync(path, 'utf8'); } catch { /* not yet written */ }
      if (current !== CLAUDE_STATUS_SH) {
        const tmp = `${path}.${process.pid}.tmp`;
        writeFileSync(tmp, CLAUDE_STATUS_SH, 'utf8');
        renameSync(tmp, path);
      }
      return path;
    } catch { return null; }
  }

  /** P4: write `agy-oneway.cmd` for this hive's pipe and return its path, or null (not Windows,
   *  no hive, or a path AGY could not run unquoted: then the shim is used, as before). */
  private writeAgyOneway(): string | null {
    const root = this.root();
    const sock = this.sockPath();
    if (process.platform !== 'win32' || !root || !sock) return null;
    const path = join(root, 'bin', 'agy-oneway.cmd');
    if (/[\s"']/.test(path) || /[\s"']/.test(sock)) return null;
    try {
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(path, agyOnewayCmd(sock), 'utf8');
      return path;
    } catch { return null; }
  }

  /** The CURRENT AGY statusline lease's owner token (HookServer checks one-way status frames
   *  against it), or null when no lease is held. */
  agyStatuslineOwnerToken(): string | null {
    try { return this.agyStatusline?.ownerToken() ?? null; } catch { return null; }
  }

  /** Path of the endpoint locator a user's own AGY statusline reads. */
  private agyLocatorPath(root: string): string {
    return join(root, 'state', 'agy-statusline-endpoint.json');
  }

  /**
   * Startup: write the shim and give back any lease a dead run left behind - but TAKE
   * nothing; the lease is taken on the first AGY spawn. Stable only.
   *
   * MUNDER_DEV=1 never touches the real Gemini home - the same reason the dev build does
   * not install the global AGY hooks: its pipe is the DEV pipe, and a dev build that
   * leased the user's statusline would point every personal AGY session at it.
   */
  startAgyStatusline(): void {
    if (this.agyStatusline) return;
    if (DEV_ISOLATION) {
      this.appendLog({ kind: 'agy-statusline', code: 'dev-isolation' });
      return;
    }
    // The lease writes the user's GLOBAL Antigravity settings, so it answers to the same
    // gate as the hook installers: never from a hive that is not the configured one.
    if (!this.mayWriteGlobalConfig('Antigravity statusline')) return;
    const root = this.root();
    if (!root) return;
    try {
      const shim = join(root, 'bin', 'agy-statusline.cjs');
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(shim, AGY_STATUSLINE_SHIM, 'utf8');
      const locator = this.agyLocatorPath(root);
      const launcher = this.nodeLauncher();
      // AGY passes quote characters literally, so the command is UNQUOTED - which is only
      // possible when no path in it contains whitespace. Checked once, here, with a
      // representative token: if the answer is no, this run never leases at all.
      // HOOK-BROKER P4: on Windows the statusline is the cheap one-way command (plus AGY's own
      // default line beside it); elsewhere the node shim, as before.
      const oneway = this.writeAgyOneway();
      if (!launcher || !buildStatuslineCommand(launcher, shim, '0'.repeat(32), locator)) {
        this.appendLog({ kind: 'agy-statusline', code: 'unsafe-command-path' });
        return;
      }
      const env: StatuslineEnv = {
        geminiHome: geminiHome(),
        // The exact installed string, owner token included, is the ownership identity.
        commandFor: (token) => oneway ? `${oneway} agy-status ${token}` : buildStatuslineCommand(launcher, shim, token, locator) as string,
        stackWithDefault: !!oneway,
        pid: process.pid,
        processStartedAt: PROCESS_STARTED_AT,
        now: () => Date.now(),
        randomToken: newOwnerToken,
        liveness: osLiveness,
        sleep: sleepSync,
        report: (code) => this.appendLog({ kind: 'agy-statusline', code })
      };
      this.agyStatusline = new AgyStatuslineOwner(env);
      // STARTUP TAKES NOTHING. A Munder start with no AGY agent does not touch the user's
      // global AGY settings; the lease is taken on the first AGY spawn. What startup DOES
      // do is give back a value a crashed or killed earlier run left installed.
      recoverStatuslineLeftovers(env);
    } catch (e) {
      // Telemetry. It never blocks startup.
      console.error('[hive] AGY statusline start failed:', e);
    }
  }

  /** Just before an AGY spawn: confirm (or take) the lease, keep the locator in step with
   *  its token, and keep the lease's heartbeat running while one is held. */
  reconcileAgyStatusline(): void {
    const owner = this.agyStatusline;
    const root = this.root();
    const sock = this.sockPath();
    if (!owner || !root || !sock) return;
    try {
      const on = owner.ensure();
      const token = owner.ownerToken();
      const locator = this.agyLocatorPath(root);
      if (on && token && token !== this.agyLocatorToken) {
        writeStatuslineLocator(locator, {
          sock, pid: process.pid, processStartedAt: PROCESS_STARTED_AT, token, createdAt: Date.now()
        });
        this.agyLocatorToken = token;
      } else if (!on && this.agyLocatorToken) {
        removeStatuslineLocator(locator, this.agyLocatorToken);
        this.agyLocatorToken = null;
      }
      // A live instance proves it is alive hourly, so its lease never ages out from under
      // it - and a crashed one's lease does, whatever its recycled pid says.
      if (owner.holdsLease() && !this.agyHeartbeat) {
        this.agyHeartbeat = setInterval(() => {
          try { this.agyStatusline?.heartbeat(); } catch { /* telemetry */ }
        }, AGY_LEASE_HEARTBEAT_MS);
        this.agyHeartbeat.unref?.();
      }
    } catch (e) {
      console.error('[hive] AGY statusline reconcile failed:', e);
    }
  }

  /** Release the lease and withdraw the locator, keeping the owner so a later AGY spawn
   *  can lease again. Idempotent. */
  private releaseAgyLease(): void {
    const root = this.root();
    try {
      if (root && this.agyLocatorToken) removeStatuslineLocator(this.agyLocatorPath(root), this.agyLocatorToken);
    } catch { /* best effort */ }
    this.agyLocatorToken = null;
    if (this.agyHeartbeat) { clearInterval(this.agyHeartbeat); this.agyHeartbeat = null; }
    try { this.agyStatusline?.release(); } catch (e) { console.error('[hive] AGY statusline release failed:', e); }
  }

  /** The last AGY agent has left the floor: the user's statusline goes back to them now,
   *  not at quit. The next AGY spawn takes a fresh lease. */
  agyAgentsGone(): void {
    this.releaseAgyLease();
  }

  /** Quit / reset / change of home: release (restoring the prior value if this was the
   *  last live Munder instance) and forget the owner. Idempotent. */
  stopAgyStatusline(): void {
    this.releaseAgyLease();
    this.agyStatusline = null;
  }

  /** Official Google Gemini CLI lifecycle bridge. Gemini's hook payload is
   *  already snake_case; the shim maps event names into HookServer's common
   *  vocabulary and translates deny/steering replies back to Gemini.
   *
   *  The system settings path is per agent. Gemini merges object and array
   *  settings across layers, so auth and user settings remain in their normal
   *  GEMINI_CLI_HOME while this trusted bridge stays isolated. */
  private installGeminiHooks(dir: string, agentId: string | null = null): string {
    const home = join(dir, '.gemini-hive');
    const settingsPath = join(home, 'system-settings.json');
    try {
      mkdirSync(home, { recursive: true });
      const shim = join(home, 'gemini-hook.cjs');
      writeFileSync(shim, GEMINI_HOOK_SHIM, 'utf8');
      const hook = (name: string, matcher?: string) => ({
        ...(matcher ? { matcher } : {}),
        sequential: true,
        hooks: [{
          name: `munder-hive-${name}`,
          type: 'command',
          command: this.nodeRunUnquoted(shim),
          timeout: 30000
        }]
      });
      const settings = {
        hooksConfig: { enabled: true, notifications: false },
        hooks: {
          SessionStart: [hook('session-start')],
          BeforeAgent: [hook('before-agent')],
          BeforeTool: [hook('before-tool', '.*')],
          AfterTool: [hook('after-tool', '.*')],
          AfterAgent: [hook('after-agent')]
        }
      };
      // RULE-FIX-HOOK-NO-MODEL: only zero-token hook types reach the file.
      writeFileSync(settingsPath, JSON.stringify(this.guardHookSettings(agentId, 'gemini', settingsPath, settings), null, 2), 'utf8');
    } catch (e) { console.error('[hive] installGeminiHooks failed:', e); }
    return settingsPath;
  }

  /** Codex lifecycle-hook bridge → full hive parity for a `codex` worker (live
   *  status + Stop→inbox-drain), the codex counterpart of installAgyHooks().
   *
   *  Codex's hook contract is already Claude-shaped: snake_case stdin
   *  (hook_event_name/tool_name/tool_input/session_id/cwd) and a matching response
   *  contract, where `Stop` honoring {decision:'block',reason} means "continue,
   *  using reason as the next prompt" — used only by the GTC M4 Stop-continue wake (off by default). So we
   *  reuse the Claude `cth-hook` shim VERBATIM (no translator, unlike agy) and let
   *  HookServer handle everything unchanged.
   *
   *  ISOLATION: rather than mutate the user's global ~/.codex (which also holds
   *  their login), we point this worker at a PER-AGENT CODEX_HOME (`<dir>/.codex`,
   *  alongside Claude's settings.json) holding our own config.toml with `[hooks]`
   *  tables — so the hooks fire ONLY for hive workers and a personal `codex` run is
   *  untouched. Their config.toml is copied + extended (model/provider/trust settings
   *  still apply).
   *
   *  CREDENTIAL (F1). OUTSIDE DEV the user's ~/.codex/auth.json is linked in, so the
   *  isolated home authenticates as them — unchanged v0.4.5 behaviour. UNDER
   *  MUNDER_DEV=1 it is NOT: `codexAuthSeedSource` returns null, the Dev home is left
   *  without a credential, and a `codex login` run inside Dev writes a DEV-OWNED one
   *  here instead. A link left over from before F1 is removed by
   *  `migrateCodexAuthLink`, and if that cannot be done safely this returns a REFUSAL
   *  and the spawn is blocked.
   *
   *  Returns the CODEX_HOME path for the caller to put in the worker's env, or a
   *  refusal the caller must honour. */
  /** AGY-STARTUP-TURN (Codex): put `developer_instructions` at the TOP of a Codex config (a
   *  top-level TOML key must precede the first [table]). A single-line top-level
   *  `developer_instructions` already in the user's seed is replaced (a second one would be a
   *  duplicate key, and Codex would refuse to start); a multi-line one cannot be replaced
   *  safely, so null (the caller keeps the positional prompt). The value is a TOML basic string
   *  (JSON's escapes are valid TOML). */
  static withCodexDeveloperInstructions(config: string, text: string): string | null {
    // N3 (Jim): the key may be written bare or quoted ("developer_instructions" / '...').
    const KEY = /^\s*(["']?)developer_instructions\1\s*=\s*/;
    const lines = config.split(/\r?\n/);
    // N2 (Jim): anything that can REPLACE or OVERRIDE our instructions makes the top-level key
    // unreliable, so keep the positional prompt: a model_instructions_file (or its old name),
    // or developer_instructions inside any table (a profile, possibly the default one).
    if (lines.some((l) => /^\s*(["']?)(model_instructions_file|experimental_instructions_file)\1\s*=/.test(l))) return null;
    const firstTable = lines.findIndex((l) => /^\s*\[/.test(l));
    const topEnd = firstTable < 0 ? lines.length : firstTable;
    if (lines.some((l, i) => i >= topEnd && KEY.test(l))) return null;
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (i < topEnd && KEY.test(lines[i])) {
        const v = lines[i].replace(KEY, '');
        // Multi-line strings (''' or """) cannot be removed line-wise with certainty.
        if (/^('''|""")/.test(v)) return null;
        continue;
      }
      kept.push(lines[i]);
    }
    return `# --- munder-hive: this agent's standing hive instructions (auto-generated; do not edit) ---\ndeveloper_instructions = ${HiveManager.tomlString(text)}\n\n${kept.join('\n')}`;
  }

  /** A TOML basic string. JSON's escapes are valid TOML, but JSON leaves U+007F (DEL) raw, and
   *  TOML forbids it unescaped (N4, Jim). */
  static tomlString(text: string): string {
    // Jim M-5 (CL-W4-INT): TOML allows only Unicode scalar values in a \u escape, and JSON writes
    // a lone surrogate as \ud800. Agent-written claim text reaches developer_instructions (G4.5),
    // so a lone surrogate becomes U+FFFD first (String.prototype.toWellFormed, spelled out for ES2022).
    const wellFormed = text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
    return JSON.stringify(wellFormed).replace(/\u007f/g, '\\u007F');
  }

  /** N1 (Jim): the args of a `codex resume` whose session lives in `ownerHome`. When that is
   *  ANOTHER agent's CODEX_HOME, its config.toml carries the OWNER's developer_instructions, so
   *  THIS agent's own are appended with `-c` (a -c override beats config.toml), and a cross-agent
   *  resume never silently runs under another agent's identity. Unchanged otherwise, or when this
   *  agent has none of ours (then its positional prompt still carries its identity). */
  /**
   * CODEX-NODAEMON-HARDENING: remove the `packages` link an earlier build made in a Codex agent's
   * home, and ONLY that: `link` must be a symbolic link or junction whose target is `expected` (the
   * user's ~/.codex/packages). The link entry is unlinked; its target is never opened, walked or
   * deleted (no rmSync: a recursive remove through a junction would delete the user's install).
   * A real directory, or a link elsewhere, is kept and reported.
   */
  static removeCodexPackagesLink(link: string, expected: string, fs: {
    lstatSync: (p: string) => { isSymbolicLink(): boolean };
    readlinkSync: (p: string) => string;
    unlinkSync: (p: string) => void;
  } = { lstatSync, readlinkSync, unlinkSync }, platform: NodeJS.Platform = process.platform): 'absent' | 'removed' | 'kept-not-a-link' | 'kept-foreign-link' | 'failed' {
    let st: { isSymbolicLink(): boolean };
    try { st = fs.lstatSync(link); } catch (e) { return (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'absent' : 'failed'; }
    if (!st.isSymbolicLink()) return 'kept-not-a-link';
    const lib = platform === 'win32' ? win32 : posix;
    const norm = (p: string): string => {
      const r = lib.resolve(p.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '');
      return platform === 'win32' ? r.toLowerCase() : r;
    };
    let target: string;
    try { target = lib.resolve(lib.dirname(link), fs.readlinkSync(link)); } catch { return 'failed'; }
    if (norm(target) !== norm(expected)) return 'kept-foreign-link';
    try { fs.unlinkSync(link); return 'removed'; } catch { return 'failed'; }
  }

  static codexResumeArgs(args: string[], myHome: string | undefined, ownerHome: string): string[] {
    if (!myHome || ownerHome === myHome) return args;
    let own: string | null = null;
    try { own = HiveManager.ownCodexDeveloperInstructions(readFileSync(join(myHome, 'config.toml'), 'utf8')); } catch { own = null; }
    return own ? [...args, '-c', `developer_instructions=${HiveManager.tomlString(own)}`] : args;
  }

  /** N1 (Jim): this agent's OWN developer instructions, read back from the line we write at the
   *  top of its config.toml, or null. A resume that runs under ANOTHER agent's CODEX_HOME passes
   *  them with `-c`, so it never silently takes that agent's identity. */
  static ownCodexDeveloperInstructions(configText: string): string | null {
    const m = /^# --- munder-hive: this agent's standing hive instructions[^\n]*\r?\ndeveloper_instructions = ("(?:[^"\\\r\n]|\\.)*")\s*$/m.exec(configText);
    if (!m) return null;
    try { return JSON.parse(m[1].replace(/\\u007F/g, '\\u007f')) as string; } catch { return null; }
  }

  private installCodexHooks(dir: string, agentId?: string, developerInstructions: string | null = null, toolOutputTokenLimit: number | null = null, inheritPlugins = false, launchModel?: string, autoCompactTokenLimit?: number, cwd?: string, layer: { codexVersion: string | null; optIns?: string[] } = { codexVersion: null }, launchEffort?: string): { home: string; refusal?: string; codexLayerOptIn?: string; developerInstructions?: boolean; mcpUrl?: string } {
    let devSet = false;
    let mcpUrl: string | undefined;
    const home = join(dir, '.codex');
    // CODEX-TRUST-LAYER T1 (Jim, build round): the layer check must COMPLETE before this agent may
    // start. Until it has, any throw below (the outer best-effort catch) REFUSES a spawn with a cwd.
    let layerChecked = false;
    try {
      mkdirSync(home, { recursive: true });
      // T1: the previous spawn's config.toml carries the trust seed for this cwd. It goes FIRST, so
      // no path (a throw before the check, a failed write after it) can start codex on an old trust
      // entry; it is written again below only once the check has passed. A failed removal throws,
      // and refuses.
      rmSync(join(home, 'config.toml'), { force: true });
      const userHome = join(homedir(), '.codex');
      // Symlink the user's login so the isolated home authenticates as them.
      // (config.toml is NOT symlinked — we write our own below, seeded from theirs,
      // because it must carry our [hooks] tables.) Fall back to copy where symlinks
      // need privilege (Windows). Idempotent — skip if already linked.
      const authDest = join(home, 'auth.json');
      // F1 — the SOURCE decision is a pure policy call; null means the global
      // credential is not a legal source here (DEV). Every global credential source
      // must flow through it, so there is no second path that reaches homedir().
      const authSrc = codexAuthSeedSource({ userCodexHome: userHome });
      if (authSrc === null) {
        // DEV: no seeding, and any pre-F1 link OUT of the dev root is removed first.
        // FAIL CLOSED — a migration we cannot complete blocks the spawn rather than
        // starting Codex on a live external link. Returned, never thrown: a throw
        // would be swallowed by the caller's best-effort catch and the spawn would
        // continue, which is the exact failure this is here to prevent.
        const m = migrateCodexAuthLink({ authDest });
        if (!m.ok) {
          console.error('[dev-isolation] codex credential migration REFUSED:', m.reason);
          return { home, refusal: `refusing to start Codex: ${m.reason}` };
        }
        if (m.action === 'removed-outside-link') {
          console.warn(`[dev-isolation] removed a pre-F1 external Codex credential link at ${authDest} (the link only; the target was not touched)`);
        }
      } else if (existsSync(authSrc) && !existsSync(authDest)) {
        try { symlinkSync(authSrc, authDest); }
        catch { try { copyFileSync(authSrc, authDest); } catch { /* best-effort */ } }
      }
      // CODEX-NODAEMON-HARDENING: no `packages` link into the user's real ~/.codex. $CODEX_HOME/packages
      // is read ONLY by the managed app-server daemon and its self-updater (codex 0.157.1
      // app-server-daemon/src/managed_install.rs), which a hive agent never runs (--no-daemon). The
      // link let a daemon started from an agent home run, and update, the user's own install. A
      // link an earlier build made is removed (the LINK only, never its target).
      const unlinked = HiveManager.removeCodexPackagesLink(join(home, 'packages'), join(userHome, 'packages'));
      if (unlinked !== 'absent') this.appendLog({ kind: 'codex-packages-link', agentId: agentId ?? null, action: unlinked });
      // Wire lifecycle hooks via config.toml `[hooks]` tables — the user-layer
      // discovery surface Codex actually scans. (A bare $CODEX_HOME/hooks.json is
      // plugin-scoped — referenced FROM a plugin manifest — and is NOT discovered
      // for a plain config dir; verified empirically that it never fires.) We seed
      // this config.toml from the user's (their model/provider/trust settings carry
      // over) and append a `[[hooks.<Event>]]` group per event, each pointing at the
      // SAME cth-hook shim — reused verbatim (Codex's hook payload + response are
      // already Claude-shaped, so HookServer runs unchanged). Regenerated
      // each spawn (idempotent). A single-quoted TOML literal avoids path escaping
      // (hive roots are space/quote-free). NOTE: hooks fire in INTERACTIVE codex
      // sessions (how hive workers run), not in headless `codex exec`.
      //
      // `timeout` IS SECONDS HERE — do NOT copy Claude's `timeout: 0` sentinel into
      // this file. Codex parses the key as `timeout_sec` and normalizes it with
      // `timeout_sec.unwrap_or(600).max(1)`, so 0 does not mean "no timeout": it is
      // floored to ONE SECOND, the shortest budget there is. That shipped through
      // v0.3.7 and made every codex worker log `SessionStart hook (failed) — hook
      // timed out after 1s` (same for UserPromptSubmit), because each hook cold-starts
      // the Electron binary via hive-node and then waits on hooks.sock — measured
      // 0.08-0.16s idle but 0.6-0.7s under 8 concurrent spawns, which is exactly what
      // session start and prompt dispatch look like. 30s clears that by two orders of
      // magnitude while still capping a wedged shim well before its own 5s internal
      // cap stops mattering; bare omission (600s) would leave a hang looking like a
      // freeze. Verify any change with codex's own resolver, no model spend:
      // `codex app-server` → initialize → `hooks/list` reports the normalized
      // timeoutSec per event.
      const shim = this.shimPath();
      let config = existsSync(join(userHome, 'config.toml'))
        ? readFileSync(join(userHome, 'config.toml'), 'utf8') : '';
      // CODEX-MCP-ISOLATION: in EVERY build, no value in this copy may name the user's real
      // ~/.codex. The seed's node_repl MCP env (CODEX_HOME, trusted code paths and services) and
      // the bundled marketplace source point there; they move to this agent's own home.
      if (config) {
        const iso = isolateCodexHomePaths(config, { userCodexHome: userHome, agentCodexHome: home });
        config = iso.text;
        if (iso.rewritten) this.appendLog({ kind: 'codex-home-isolate', agentId: agentId ?? null, rewritten: iso.rewritten });
      }
      // MUNDER_DEV=1: the global file carries a nested CODEX_HOME (pointing at
      // ~/.codex) and the user's global project-trust list — strip both so the
      // DEV agent's home inherits settings but not Stable/user identity.
      if (DEV_ISOLATION && config) {
        const s = sanitizeCodexConfigForDev(config, { codexHome: home, pipeSuffix: `dev-${hookPipeId(home)}` });
        config = s.text;
        console.warn(`[dev-isolation] codex config seed for ${home}: rewrote ${s.rewrittenHomes} CODEX_HOME key(s) to the DEV home, made ${s.rewrittenPipes} named pipe(s) DEV-distinct, dropped ${s.droppedTables} [projects.*] trust table(s)`);
      }
      // CODEX-BLOAT-165 fix 5: unless Settings says to inherit them, the seed's plugins
      // (browser, computer-use, documents, ...) are OFF in this agent's copy: each one adds
      // tools and instructions to every request. Only this generated file changes; the user's
      // ~/.codex/config.toml is read, never written.
      if (config && !inheritPlugins) config = disableCodexPlugins(config).text;
      // RULE-FIX-HOOK-NO-MODEL: the seed's prompt/agent hook tables are dropped from OUR copy (the
      // user's file is read, never written; scanForeignHooks warns about it). A seed that cannot be
      // made clean refuses the spawn rather than burn a model call on every event.
      if (config) {
        const g = stripCodexModelHooks(config);
        if (!g.clean) {
          const reason = `Not started: your Codex config (${join(userHome, 'config.toml')}) has model-invoking hooks (${findingsText(g.stripped)}) that Guppy could not remove from this agent's copy. Change them to command hooks or remove them, then start the agent again.`;
          this.appendLog({ kind: 'hook-type-guard', agentId: agentId ?? null, provider: 'codex', file: join(home, 'config.toml'), action: 'refuse', stripped: g.stripped, reason });
          return { home, refusal: reason };
        }
        if (g.stripped.length) {
          config = g.text;
          this.appendLog({ kind: 'hook-type-guard', agentId: agentId ?? null, provider: 'codex', file: join(home, 'config.toml'), action: 'strip', stripped: g.stripped, allHooksDropped: g.allHooksDropped });
        }
      }
      // CODEX-BLOAT-165 fix 6: compact at ~120K instead of the model default (~220-243K
      // measured). Sane only because threads now rotate (fix 1); it replaces a seed's value.
      config = setCodexRootTableKeys(config, '', {
        model_auto_compact_token_limit: codexAutoCompactTokenLimitForAgent(autoCompactTokenLimit),
        // WAKE-SCREEN-GUARD R2-2: Codex 0.157.1's documented root key; false suppresses the
        // startup update prompt (an agent cannot answer it).
        check_for_update_on_startup: false,
        // CODEX-BLOAT-165 fix 2 (Settings): the tool-output cap; Off = no key of ours.
        ...(toolOutputTokenLimit !== null ? { tool_output_token_limit: toolOutputTokenLimit } : {})
      });
      // MEMSPIKE-168: bound the transcript replay on resize. Inline mode (a seed's
      // tui.alternate_screen = "never" or fullscreen_transcript = false) re-emits the entire
      // conversation on every pty resize (1.1 MB per resize on a 200-turn thread, measured;
      // ~35 KB with the reflow cap); the alternate screen answers a resize with ~3 KB.
      // CODEX_TUI_KEYS selects the set (the Human's choice). Only this generated copy changes.
      config = setCodexTuiKeys(config, CODEX_TUI_KEYS);
      // CODEX-MODEL-SWITCH-PROMPT P1 (1.1.78): once either usage window reaches 90 %, Codex 0.157.1
      // opens a modal "Approaching rate limits" picker at a turn's end (tui chatwidget/rate_limits.rs),
      // and it takes every key until answered. An agent cannot answer it (Dwight, 2026-10-01 20:27Z:
      // held 9 h). This key is Codex's own "never show again"; it is written here because this
      // file is regenerated each spawn, and it joins the seed's [notice] table.
      config = setCodexRootTableKeys(config, 'notice', { hide_rate_limit_model_nudge: true });
      // Route A: UserPromptSubmit additionalContext must not be retained as a
      // client developer message after compaction. This is our generated home only.
      config = setCodexFeatureFlags(config, { retain_client_developer_messages: false });
      // MODEL-PINBACK G1: with `--model <picked>` the seed's `model` line is inert; ours names the
      // model the agent really runs. Nothing picked: the seed's line stays and Codex uses it.
      config = setCodexModel(config, launchModel);
      // AGENT-MODEL-NOT-KEPT M2: and the effort it runs (the pin's, else the picker's). None = the
      // seed's line stays, as above for the model.
      config = setCodexReasoningEffort(config, launchEffort);
      // TRUST-SEED-175: the agent's own exact cwd is trusted in ITS copy, AFTER the DEV sanitise
      // above (which drops the user's [projects.*] list), so no codex agent meets the trust screen
      // it cannot answer. One predicate decides the scope (codexTrustSeed.ts); an equal entry the
      // seed already has is never duplicated. Trust also enables <cwd>/.codex/config.toml: its
      // confinement/command keys are logged (the spawn's --sandbox/--ask-for-approval still win).
      const configBeforeSeed = config;
      if (cwd && shouldSeedCodexTrust(cwd, { harnessHome: this.getHome() })) {
        const seeded = withAgentTrust(config, cwd);
        config = seeded.text;
        this.appendLog({ kind: 'codex-trust-seed', agentId: agentId ?? null, action: seeded.action, key: seeded.key });
        const risky = codexProjectLayerRiskKeys(cwd);
        if (risky.length) this.appendLog({ kind: 'codex-trust-project-layer', agentId: agentId ?? null, cwd, keys: risky });
      }
      // CODEX-TRUST-LAYER (the Human's ruling, 1.1.76): a `.codex` layer that loads ONLY because
      // of our seed and carries code (MCP servers start with the agent, hooks run on its first
      // turn, unreviewed: this spawn passes --dangerously-bypass-hook-trust) REFUSES the spawn,
      // visibly, until the Human allows the folder once. Where the user's own codex trust list
      // trusts it, or the folder is allowed, the agent starts with a visible warning. Decided
      // BEFORE config.toml is written; anything unexpected here refuses (fail closed).
      if (cwd) {
        let refusal: { reason: string; optInKey: string } | null = null;
        try {
          const report = codexProjectLayers({ cwd, configBeforeSeed, configAfterSeed: config, codexHome: home, codexVersion: layer.codexVersion });
          const decision = decideCodexLayers(report, layer.optIns);
          // RULE-FIX-HOOK-NO-MODEL: a loading layer's model hooks are warned on (it is not ours).
          this.scanCodexLayerHooks(agentId ?? null, report);
          if (decision.action !== 'start') {
            this.appendLog({ kind: 'codex-trust-layer', agentId: agentId ?? null, action: decision.action, cwd, folder: report.projectFolder, optInKey: decision.optInKey, codexVersion: layer.codexVersion, layers: decision.layers, unknown: report.unknown, reason: decision.reason });
            try { this.codexLayerSink?.({ agentId: agentId ?? null, action: decision.action, reason: decision.reason, optInKey: decision.optInKey, folder: report.projectFolder, at: Date.now() }); } catch { /* the log row stands */ }
          }
          if (decision.action === 'refuse') refusal = { reason: decision.reason, optInKey: decision.optInKey };
        } catch (e) {
          const reason = `Not started: the check of this agent's codex project folder failed (${e instanceof Error ? e.message : String(e)}), so it is refused rather than started unchecked.`;
          this.appendLog({ kind: 'codex-trust-layer', agentId: agentId ?? null, action: 'refuse', cwd, error: String(e), reason });
          // T2: shown in the window too (no Allow: there is nothing a folder opt-in would fix).
          try { this.codexLayerSink?.({ agentId: agentId ?? null, action: 'refuse', reason, optInKey: '', folder: cwd, at: Date.now() }); } catch { /* the log row stands */ }
          refusal = { reason, optInKey: '' };
        }
        if (refusal) return { home, refusal: refusal.reason, ...(refusal.optInKey ? { codexLayerOptIn: refusal.optInKey } : {}) };
      }
      layerChecked = true;
      if (shim) {
        const events = ['PreToolUse', 'PostToolUse', 'Stop', 'SubagentStop',
          'SessionStart', 'UserPromptSubmit', 'PreCompact', 'PostCompact'];
        // HOOK-BROKER P3: with the broker up, the two high-volume tool hooks become mcp_tool
        // calls into the in-app MCP endpoint (0 processes). Every other event keeps the
        // command shim, and with no endpoint everything is the command shim, as before.
        // Hook trust is not written: this spawn passes --dangerously-bypass-hook-trust.
        const mcp = agentId ? this.hookBroker?.mcpFor?.(agentId) ?? null : null;
        if (mcp) mcpUrl = mcp.url;
        const mcpToml = mcp ? codexMcpHookToml(mcp.url, mcp.token) : null;
        config += '\n# --- munder-hive lifecycle hooks (auto-generated; do not edit) ---\n';
        if (mcpToml) config += mcpToml.server;
        for (const ev of events) {
          if (mcpToml && (MCP_HOOK_EVENTS as readonly string[]).includes(ev)) { config += mcpToml.hook(ev as McpHookEvent); continue; }
          config += `\n[[hooks.${ev}]]\n[[hooks.${ev}.hooks]]\ntype = "command"\ncommand = '${this.nodeRunUnquoted(shim)}'\ntimeout = 30\n`;
        }
      }
      if (developerInstructions) {
        const withDev = HiveManager.withCodexDeveloperInstructions(config, developerInstructions);
        if (withDev !== null) { config = withDev; devSet = true; }
        else console.warn(`[hive] ${join(home, 'config.toml')}: the seed defines developer_instructions on several lines; Codex keeps the positional prompt`);
      }
      // RULE-FIX-HOOK-NO-MODEL: the last word on what we write (a parse failure is not a finding).
      const finalHooks = scanCodexToml(config);
      if (finalHooks && finalHooks.length) {
        const reason = `Not started: this Codex agent's generated config would carry model-invoking hooks (${findingsText(finalHooks)}), so it is refused rather than burn a model call on every event.`;
        this.appendLog({ kind: 'hook-type-guard', agentId: agentId ?? null, provider: 'codex', file: join(home, 'config.toml'), action: 'refuse', stripped: finalHooks, reason });
        return { home, refusal: reason };
      }
      writeFileSync(join(home, 'config.toml'), config, 'utf8');
    } catch (e) {
      console.error('[hive] installCodexHooks failed:', e); devSet = false;
      // T1: best effort only AFTER the layer check. Before it, a Codex agent with a cwd is refused
      // (with the reason, a log row and a window notice), never started unchecked.
      if (cwd && !layerChecked) {
        const reason = `Not started: preparing this Codex agent failed before its project folder could be checked (${e instanceof Error ? e.message : String(e)}), so it is refused rather than started unchecked. Start it again once the cause is gone.`;
        try { this.appendLog({ kind: 'codex-trust-layer', agentId: agentId ?? null, action: 'refuse', cwd, error: String(e), phase: 'before-check', reason }); } catch { /* the refusal stands */ }
        try { this.codexLayerSink?.({ agentId: agentId ?? null, action: 'refuse', reason, optInKey: '', folder: cwd, at: Date.now() }); } catch { /* the refusal stands */ }
        return { home, refusal: reason };
      }
    }
    return { home, ...(devSet ? { developerInstructions: true } : {}), ...(mcpUrl ? { mcpUrl } : {}) };
  }

  /** Pi (earendil-works) bridge. Pi has a rich `pi.on(event, …)` lifecycle but no
   *  Claude-shaped hook file; instead we drop a bundled EXTENSION into a PER-AGENT
   *  PI_CODING_AGENT_DIR (so the user's global ~/.pi is never mutated) that, when Pi
   *  loads it, posts cth-hook-shaped payloads to HIVE_SOCK on tool_call/agent_end and
   *  auto-approves tool calls when the floor is in auto mode (HIVE_AUTO_APPROVE).
   *  Emitting an `agent_end`→`Stop` keeps the harness status in step (→ idle), which
   *  lets the renderer idle inbox-wake nudge deliver mail. Returns the per-agent dir
   *  for PI_CODING_AGENT_DIR.
   *
   *  LIVE-UNVERIFIED: Pi's exact extension-discovery path + event API need BYOK keys
   *  to confirm; this is written best-effort and wrapped so a wrong guess can never
   *  break the spawn. The renderer nudge is the guaranteed drain regardless. */
  private installPiHooks(dir: string): string {
    const home = join(dir, '.pi-agent');
    try {
      // Pi discovers extensions under its agent dir; we write to the documented
      // `extensions/` location (and keep it isolated per agent).
      const extDir = join(home, 'extensions');
      mkdirSync(extDir, { recursive: true });
      writeFileSync(join(extDir, 'hive-bridge.js'), PI_EXTENSION, 'utf8');
      // A manifest so Pi auto-loads the extension on start (best-effort; harmless if
      // Pi ignores it). Kept minimal and hive-authored.
      const manifest = { name: 'munder-hive-bridge', version: '0.3.1', main: 'extensions/hive-bridge.js', auto: true };
      writeFileSync(join(home, 'extensions.json'), JSON.stringify(manifest, null, 2), 'utf8');
    } catch (e) { console.error('[hive] installPiHooks failed:', e); }
    return home;
  }

  /** OpenCode (anomalyco/opencode) bridge — god Decision 1 (native plugin, not proxy).
   *  OpenCode has no Claude-shaped Stop hook, but its plugin API exposes a real
   *  `session.idle` lifecycle event. We drop a bundled PLUGIN into a PER-AGENT config
   *  dir's `plugin/` folder (OpenCode auto-loads `*.js` plugins from there) that posts
   *  HIVE_SOCK payloads on tool.execute.before/after + session.idle — the same
   *  Stop→drain semantics as codex's hooks, provider-agnostic, no traffic interception.
   *  Returns the config dir for OPENCODE_CONFIG_DIR (isolates from ~/.config/opencode).
   *
   *  LIVE-UNVERIFIED: plugin auto-load + session.idle firing + the inject path need
   *  BYOK keys to confirm; written best-effort, wrapped so it can't break the spawn.
   *  The renderer idle inbox-wake nudge is the guaranteed drain fallback. */
  private installOpenCodePlugin(dir: string, theme?: 'light' | 'dark'): string {
    const home = join(dir, '.opencode');
    try {
      // Theme: OpenCode's `system` theme keeps the terminal's own fg/bg (xterm's,
      // which already follows the app theme) and builds its greys from the
      // detected background, so it reads right on light AND dark. Written to
      // tui.json (current builds) and opencode.json (older builds read `theme`
      // there and migrate it; the migration skips when tui.json already exists).
      // Per-agent dir only, the user's ~/.config/opencode is never touched.
      if (theme) {
        mkdirSync(home, { recursive: true });
        const choice = { theme: 'system' };
        writeFileSync(join(home, 'tui.json'), JSON.stringify({ $schema: 'https://opencode.ai/tui.json', ...choice }, null, 2), 'utf8');
        writeFileSync(join(home, 'opencode.json'), JSON.stringify({ $schema: 'https://opencode.ai/config.json', ...choice }, null, 2), 'utf8');
      }
      // BOTH `plugin/` and `plugins/`. OpenCode's current docs specify `plugins/`
      // (plural); older builds — and the shape this bridge was originally written
      // against — auto-load from `plugin/` (singular). Since the whole bridge is
      // LIVE-UNVERIFIED (no BYOK keys to prove which the installed version reads),
      // guessing one of them is a coin flip whose losing side is silent: the plugin
      // simply never loads and the agent's only inbox drain becomes the renderer
      // nudge. Writing the same ~2KB file twice costs nothing, is idempotent, and
      // is correct whichever directory the installed OpenCode actually scans.
      for (const name of ['plugin', 'plugins']) {
        const pluginDir = join(home, name);
        mkdirSync(pluginDir, { recursive: true });
        writeFileSync(join(pluginDir, 'hive-bridge.js'), OPENCODE_PLUGIN, 'utf8');
      }
    } catch (e) { console.error('[hive] installOpenCodePlugin failed:', e); }
    return home;
  }

  /** Crush (charmbracelet/crush) proxy routing. Crush has NO base-URL env override, so
   *  the generic proxy env-rewrite is a no-op for it; instead we write a per-agent
   *  CRUSH_GLOBAL_CONFIG whose standard providers' `base_url` all point at the loopback
   *  proxy (so whatever model the worker picks, its LLM traffic routes through the
   *  sidecar → synthesized Status/Stop/cost → status goes idle → the terminal
   *  work-order + renderer nudge deliver mail). A per-agent CRUSH_GLOBAL_DATA isolates
   *  session state from the user's global ~/.config/crush. Keys ride BYOK env vars
   *  (Crush reads ANTHROPIC_API_KEY/OPENAI_API_KEY/… directly), so none are written
   *  here. `api` follows the proxy's wire shape (advisory). Returns the config + data
   *  paths for the spawn env.
   *
   *  LIVE-UNVERIFIED: the single-upstream proxy serves one provider/endpoint shape at a
   *  time — for full synthesized events pick a model whose provider matches the
   *  configured upstream (or a local OpenAI-compatible endpoint). Cross-provider mixing
   *  is humanQA; the renderer nudge still delivers mail regardless. */
  private installCrushConfig(dir: string, loopbackUrl: string, api: 'openai' | 'anthropic', theme?: 'light' | 'dark'): { config: string; data: string } {
    const config = join(dir, 'crush.json');
    const data = join(dir, '.crush-data');
    try {
      mkdirSync(data, { recursive: true });
      // Override base_url → loopback for ONLY the provider whose wire-shape matches
      // the proxy (`api`): the single-upstream sidecar forwards bytes unchanged, so
      // routing a different-wire/host provider (e.g. anthropic when api='openai', or
      // openrouter/groq which are openai-wire but different hosts) through it would
      // hit the wrong endpoint and the call would fail. Those are left to their real
      // upstreams (working calls, un-proxied — no synthesized events, but mail still
      // drains via the renderer nudge + the pty-quiescence idle fallback). For the
      // default god (openai-wire) and a local OpenAI-compatible endpoint this routes
      // through the proxy cleanly. Cross-provider Crush-via-proxy is on-device
      // live-verify (Dwight verify-crush MF1; the default god model is openai-wire to
      // match). Literal loopback (Dwight's b1 — no ${VAR} expansion edge cases);
      // Crush merges config so only base_url is rewritten.
      const wireProvider = api === 'anthropic' ? 'anthropic' : 'openai';
      const providers: Record<string, { base_url: string }> = { [wireProvider]: { base_url: loopbackUrl } };
      // Theme: Crush ships one (dark) palette and no light theme, but
      // `options.tui.transparent` stops it painting its own background, so it
      // sits on xterm's, which follows the app theme. Set whenever the app
      // passes a theme, dark included, so both modes look the same way.
      const options = theme ? { tui: { transparent: true } } : undefined;
      writeFileSync(config, JSON.stringify(options ? { providers, options } : { providers }, null, 2), 'utf8');
    } catch (e) { console.error('[hive] installCrushConfig failed:', e); }
    return { config, data };
  }

  /** Grok lifecycle-hook bridge → live hive status, session capture, guarded
   *  inbox delivery, and operator gates for `grok` workers.
   *
   *  Grok supports the same hook events and decision vocabulary as Claude Code,
   *  but its stdin payload uses camelCase keys. A small adapter normalizes those
   *  keys to HookServer's Claude-shaped contract. The hook is installed in the
   *  user's global Grok hook directory because global hooks are trusted and
   *  Grok sessions/resume stay in the user's normal GROK_HOME. The adapter is
   *  strictly scoped by AGENT_ID, so ordinary Grok sessions exit without doing
   *  anything. Best-effort and idempotent. */
  private installGrokHooks(): void {
    const root = this.root();
    if (!root) return;
    if (!this.mayWriteGlobalConfig('Grok hook')) return;
    try {
      const shim = join(root, 'bin', 'grok-hook.cjs');
      mkdirSync(join(root, 'bin'), { recursive: true });
      writeFileSync(shim, GROK_HOOK_SHIM, 'utf8');
      const tool = (matcher?: string) => ({
        ...(matcher ? { matcher } : {}),
        // Let Grok apply its event-aware defaults (5s normally, 600s for Stop).
        // Grok is a HOOK bridge (not a proxy sidecar), so it is hit by the same
        // `node: command not found` 127 — bundled node here too.
        hooks: [{ type: 'command', command: this.nodeRun(shim) }]
      });
      const hooks = {
        PreToolUse: [tool('.*')],
        PostToolUse: [tool('.*')],
        Stop: [tool()],
        SubagentStop: [tool('.*')],
        SessionStart: [tool('.*')],
        UserPromptSubmit: [tool()],
        PreCompact: [tool('.*')],
        PostCompact: [tool('.*')]
      };
      const hookDir = join(homedir(), '.grok', 'hooks');
      mkdirSync(hookDir, { recursive: true });
      writeFileSync(
        join(hookDir, 'munder-hive.json'),
        // RULE-FIX-HOOK-NO-MODEL: only zero-token hook types reach the file.
        JSON.stringify(this.guardHookSettings(null, 'grok', GROK_OWN_FILE, { hooks }), null, 2),
        'utf8'
      );
    } catch (e) { console.error('[hive] installGrokHooks failed:', e); }
  }

  /** Write the live fleet snapshot Michael reads (`fleet.json`, gitignored).
   *  Best-effort — called from a timer, must never throw. ZERO-TOKEN-LIVENESS (Jim L6): atomic
   *  (temp file + rename), so a reader (god, a CLI, ZT-I3) never sees a torn file. */
  private fleetSnapshot: unknown = null;
  private fleetWriting = false;
  private fleetDirty = false;
  /** Settles when every snapshot handed to writeFleetSnapshot so far is on disk (the pending
   *  deferred flush included). A file reader that must see the latest publish awaits it. */
  private fleetSettled: Promise<void> = Promise.resolve();
  /** In-process readers use this rather than synchronously opening fleet.json. */
  fleetSnapshotView(): unknown { return this.fleetSnapshot; }
  fleetFlushed(): Promise<void> { return this.fleetSettled; }
  writeFleetSnapshot(snapshot: unknown): void {
    const root = this.root();
    if (!root) return;
    this.fleetSnapshot = snapshot;
    if (this.fleetWriting) { this.fleetDirty = true; return; }
    this.fleetWriting = true;
    // Let the caller finish its synchronous turn; readers use fleetSnapshot above immediately.
    // This is a timer path itself, so yielding one turn costs no freshness but avoids coupling
    // publication to a caller's temporary-root lifetime.
    // The 0 ms timer is NOT unref'd: a snapshot handed over is a publish owed, and an unref'd
    // timer lets the loop drain before it fires (a test awaiting fleetFlushed() hung on exactly that).
    this.fleetSettled = new Promise<void>((settled) => {
      setTimeout(() => { void this.flushFleetSnapshot(root).finally(settled); }, 0);
    });
  }

  /** UI-CRAWL fix (Andy M1): a hold or a rename patches ONE agent's row of the in-memory snapshot
   *  and publishes the result through writeFleetSnapshot, so the roster (read from memory) and the
   *  file (read by CLIs) change together, with no read-modify-write of fleet.json on disk: that
   *  sync RMW stalled main and could interleave with the async publish and lose the patch. No
   *  snapshot yet (nothing published) = nothing to patch: the first publish carries the registry. */
  private patchFleetAgent(id: string, patch: (row: Record<string, unknown>) => void): void {
    const snap = this.fleetSnapshot as { agents?: Array<Record<string, unknown> | null> } | null;
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.agents)) return;
    let hit = false;
    const agents = snap.agents.map((row) => {
      if (!row || typeof row !== 'object' || row.id !== id) return row;
      hit = true;
      const next = { ...row };
      patch(next);
      return next;
    });
    if (hit) this.writeFleetSnapshot({ ...snap, agents });
  }

  /** One writer per target; changes arriving mid-write collapse to the latest snapshot. */
  private async flushFleetSnapshot(root: string): Promise<void> {
    do {
      this.fleetDirty = false;
      try { await atomicWriteJsonAsync(join(root, 'fleet.json'), this.fleetSnapshot); } catch { /* noop */ }
    } while (this.fleetDirty);
    this.fleetWriting = false;
  }

  /** Is this agent the hive's god/orchestrator? */
  isGod(agentId: string): boolean {
    try {
      const reg = this.registry();
      return reg.godId === agentId || !!reg.agents[agentId]?.isGod;
    } catch { return false; }
  }

  /** GOD-STARTUP-TOKENS R1: god's spawn chose a fresh start; its first answering hook gets the
   *  handoff. In memory: a restart before that hook makes the same decision again. */
  private godHandoff = new Map<string, { reasons: string[]; previousSession: string | null; contextTokens: number | null; at: number }>();
  armGodHandoff(agentId: string, h: { reasons: string[]; previousSession: string | null; contextTokens: number | null }): void {
    this.godHandoff.set(agentId, { ...h, reasons: [...h.reasons], at: Date.now() });
    this.appendLog({ kind: 'god-handoff-armed', agentId, reasons: h.reasons, previousSession: h.previousSession });
  }

  /** R1: the armed handoff as context (and disarmed), or null. Reads god's memory.md, the floor
   *  digest and the board status from disk now, so the handoff is current. Creed B1: `others` are
   *  the parts joined into the same additionalContext (roster, goal, steer, mail); the handoff is
   *  built to fit MAIL_JOINED_BUDGET with them. Creed N1: one armed longer ago than
   *  GOD_HANDOFF_STALE_MS (its session never started) is dropped, not delivered late. */
  takeGodHandoff(agentId: string, others: Array<string | null | undefined> = []): string | null {
    const h = this.godHandoff.get(agentId);
    if (!h) return null;
    this.godHandoff.delete(agentId);
    if (Date.now() - h.at > HiveManager.GOD_HANDOFF_STALE_MS) {
      this.appendLog({ kind: 'god-handoff-dropped', agentId, reasons: h.reasons, ageMs: Date.now() - h.at });
      return null;
    }
    const joined = others.filter((x): x is string => typeof x === 'string' && x.length > 0);
    const budget = MAIL_JOINED_BUDGET - (joined.length ? joined.join('\n\n').length + 2 : 0);
    const root = this.root();
    const read = (p: string | null): string | null => { try { return p && existsSync(p) ? readFileSync(p, 'utf8') : null; } catch { return null; } };
    const { text, cut } = godHandoffFit({
      reasons: h.reasons, previousSession: h.previousSession, contextTokens: h.contextTokens,
      memory: read(root ? join(this.agentDir(agentId), 'memory.md') : null),
      floorDigest: read(root ? join(root, FLOOR_DIGEST_FILE) : null),
      boardStatus: read(root ? join(root, BOARD_STATUS_FILE) : null)
    }, budget);
    this.appendLog({ kind: 'god-handoff-delivered', agentId, chars: text.length, budget, cut, reasons: h.reasons });
    return text || null;
  }

  /** Creed N1: an armed handoff older than this was for a session that never started. */
  static readonly GOD_HANDOFF_STALE_MS = 10 * 60 * 1000;

  /**
   * A compact, one-shot LIVE ROSTER line built from `fleet.json` — injected into
   * god's context as `additionalContext` on SessionStart and every
   * UserPromptSubmit (see HookServer).
   *
   * Why: fleet.json/registry.json are always fresh on disk (8s snapshot +
   * archiveOrphanedAgents on boot + PTY-exit archiving), but god's CONTEXT is not.
   * After an app restart god resumes a session whose transcript still describes
   * the OLD floor, and it will happily message agents that no longer exist. It is
   * told to read fleet.json, but "told to" is not "always knows" — so we push the
   * truth in on every turn instead. One line, so the cost is negligible.
   *
   * `ctxOf` (optional, supplied by HookServer) lets the caller layer the LIVE
   * context-window occupancy on top of the disk snapshot — each agent gets a
   * `ctx NN%` so god can see at a glance whose context is nearly full when it
   * routes work. fleet.json only carries cumulative `tokens`, which is a spend
   * figure, not how full the CURRENT window is; the real occupancy lives in
   * HookServer.contextById (from the statusLine shim). Omitted when the callback
   * is absent or an agent has no Status tick yet.
   *
   * Returns null when there is nothing to say (no hive, no snapshot, no agents),
   * so the hook stays a no-op rather than injecting noise.
   */
  rosterContext(
    ctxOf?: (agentId: string) => { tokens: number; limit: number } | undefined
  ): string | null {
    const root = this.root();
    if (!root || !this.fleetSnapshot) return null;
    try {
      const snap = this.fleetSnapshot as {
        ts?: number;
        agents?: Array<{
          id: string; name?: string; role?: string; isGod?: boolean;
          breaker?: string; tokens?: number; usd?: number;
          lastTool?: string | null; lastActiveSecAgo?: number | null; inboxBacklog?: number;
          inboxHeld?: number; heldUntil?: number;
          onHold?: boolean; runningTool?: { name: string; forSec: number } | null;
          silentTurn?: SilentTurnView | null;
        }>;
        liveness?: LivenessV1[];
        heavyLock?: HeavyLockView;
      };
      // CARD-IDLE-WHILE-WORKING: each agent's WORKING / idle comes from its liveness record (a
      // long tool call fires no hooks, so "active 9m ago" alone read as idle).
      const lvById = new Map<string, LivenessV1>();
      for (const r of Array.isArray(snap.liveness) ? snap.liveness : []) if (r && typeof r.agentId === 'string') lvById.set(r.agentId, r);
      const nowMs = Date.now();
      const agents = Array.isArray(snap.agents) ? snap.agents : [];
      if (!agents.length) return null;

      const ago = (s: number | null | undefined): string =>
        typeof s !== 'number' ? 'unknown'
          : s < 90 ? `${s}s ago`
            : s < 5400 ? `${Math.round(s / 60)}m ago`
              : `${Math.round(s / 3600)}h ago`;

      // Cap the list so a big floor can't crowd out the actual prompt. The
      // remainder is still counted, and fleet.json is one Read away.
      const MAX = 24;
      const shown = agents.slice(0, MAX);
      let anyCtx = false;
      let anyHold = false;
      const rows = shown.map((a) => {
        // IDLE-MEANS-IDLE: an idle agent's place in the heavy-job lock (BACKGROUND / QUEUED / RESERVED).
        const state = rosterActivity(lvById.get(a.id), nowMs, a.runningTool, heavyActivity(a.id, snap.heavyLock));
        // FLEET-LIVENESS-BLIND: shown working, yet no hook or tool call (display only).
        const silent = a.silentTurn && typeof a.silentTurn.since === 'number' ? silentTurnText(a.silentTurn, nowMs) : null;
        const bits = [a.role ?? 'agent', ...(state ? [state] : []), ...(silent ? [silent] : []),
          typeof a.lastActiveSecAgo === 'number' ? `active ${ago(a.lastActiveSecAgo)}` : 'no activity yet'];
        if (a.tokens) bits.push(`${Math.round(a.tokens / 1000)}k tok`);
        if (a.usd) bits.push(`$${a.usd.toFixed(2)}`);
        if (a.inboxBacklog) {
          const held = typeof a.inboxHeld === 'number' && a.inboxHeld > 0 && typeof a.heldUntil === 'number';
          bits.push(held ? heldInboxText(a.inboxBacklog, a.inboxHeld, a.heldUntil, nowMs) : `inbox ${a.inboxBacklog}`);
        }
        if (a.breaker && a.breaker !== 'ok' && a.breaker !== 'none') bits.push(`breaker ${a.breaker}`);
        if (a.isGod) bits.push('you');
        // First in the row after the role would be louder, but this reads in
        // the same scan as `breaker` and `inbox`, and god already treats those
        // as routing signals.
        if (a.onHold) { bits.push('ON HOLD — 1:1 with the human'); anyHold = true; }
        // Live context-window occupancy from the statusLine shim — lets god see
        // which agents are near-full when routing, instead of guessing from the
        // cumulative token count. Clamp to 0-100; a fresh meter can briefly
        // report more than 100% before a window rotation.
        const cw = ctxOf?.(a.id);
        if (cw && cw.limit > 0) {
          const pct = Math.max(0, Math.min(100, Math.round((cw.tokens / cw.limit) * 100)));
          bits.push(`ctx ${pct}%`);
          anyCtx = true;
        }
        return `${a.id}${a.name ? ` "${a.name}"` : ''} (${bits.join(', ')})`;
      });
      const more = agents.length > shown.length ? ` +${agents.length - shown.length} more` : '';
      const age = typeof snap.ts === 'number' ? ago(Math.round((Date.now() - snap.ts) / 1000)) : 'unknown';

      return `[LIVE ROSTER — auto-injected from ${join(root, 'fleet.json')}, snapshot ${age}] `
        + `${agents.length} ACTIVE agent(s): ${rows.join('; ')}.${more} `
        + 'This is the CURRENT floor and it SUPERSEDES any roster earlier in this conversation — '
        + 'agents you remember that are absent here have been archived or killed, so do not message them. '
        + (anyCtx
          ? '`ctx NN%` = live window occupancy; absent = not yet reported (unknown, not empty). '
          : '')
        + (anyHold
          ? 'An agent marked `ON HOLD — 1:1 with the human` is UNAVAILABLE: the human is working '
            + 'with them directly. Do NOT message them, do NOT dispatch to them, and do NOT count '
            + 'them when picking an owner. Route to someone else, or say the work is waiting. They '
            + 'are still running and their terminal is alive, so this is not a reason to archive '
            + 'them or spawn a replacement. The human flips it off when they are done. '
          : '')
        + 'Route work to someone on this list before spawning anyone new.';
    } catch { return null; }
  }
  /**
   * The last `n` events, read from the END of the log rather than through all of it.
   *
   * THE 1.1.49 CRAWL. This used to be
   *   readFileSync(whole file).trim().split('\n')
   * to return 200 lines. It is called on the ELECTRON MAIN PROCESS - by `hive:log`, which
   * the Command Center's Activity tab polls every 3 SECONDS, and by the heartbeat digest -
   * so its cost is time the main thread is BLOCKED: no IPC, no PTY pumping, no wake path.
   * Against the 61 MB log this floor had actually grown, one call measured 328 ms and
   * allocated the file three times over (the string, the trimmed copy, a 380,900-element
   * array) to keep 60 rows. Polled every 3s that is ~11% of wall-clock with main frozen,
   * and it gets monotonically worse as the log grows, in EVERY app built on this hive -
   * which is why a second one appearing was enough to tip the first into "crawl".
   *
   * Now it reads a bounded window off the tail and grows it only if `n` lines are not in
   * it, so cost tracks what was ASKED FOR, not what the file happens to weigh. Output is
   * byte-identical to reading the whole file; the test pins that, including the case where
   * the window splits a line.
   */
  logTail(n = 200): unknown[] {
    const root = this.root();
    if (!root || n <= 0) return [];
    const live = join(root, 'log.jsonl');
    // LOG-STALL-AV: the log rotates, so a tail that the live file cannot fill continues into
    // the rotated files, newest first. Each is read with the same bounded tail window.
    const files = [...rotatedFiles(live).map((r) => r.path), ...(existsSync(live) ? [live] : [])];
    const parse = (l: string): unknown => { try { return JSON.parse(l); } catch { return { raw: l }; } };
    let rows: unknown[] = [];
    for (let i = files.length - 1; i >= 0 && rows.length < n; i--) {
      rows = [...this.fileTail(files[i], n - rows.length, parse), ...rows];
    }
    return rows;
  }

  /** The last `n` rows of one log file (bounded tail read; the logic logTail always had). */
  private fileTail(file: string, n: number, parse: (l: string) => unknown): unknown[] {
    if (n <= 0 || !existsSync(file)) return [];
    try {
      const size = statSync(file).size;
      if (size === 0) return [];
      let fd: number | null = null;
      try {
        fd = openSync(file, 'r');
        // Grow the window until it holds n+1 line starts (so we know the first line in it
        // is whole) or we have read the entire file.
        for (let want = Math.min(size, LOG_TAIL_WINDOW_BYTES); ; want = Math.min(size, want * 4)) {
          const buf = Buffer.alloc(want);
          readSync(fd, buf, 0, want, size - want);
          const rows = tailWindowRows(buf.toString('utf8'), want, size, n, parse);
          if (rows) return rows;
        }
      } finally { if (fd !== null) closeSync(fd); }
    } catch {
      // Any read problem falls back to the whole-file path: correctness over speed, and a
      // log small enough to be unreadable this way is small enough for it not to matter.
      const lines = readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
      return lines.slice(-n).map(parse);
    }
  }

  /** LAG-MAIN-SYNC-REMAINDER-108: logTail for the Log panel's poll (`hive:log`). The same rows,
   *  with the folder listing, the stat, the open and the reads all off the main thread: the
   *  synchronous tail listed the whole hive folder and opened the log on every poll. */
  async logTailAsync(n = 200): Promise<unknown[]> {
    const root = this.root();
    if (!root || n <= 0) return [];
    const log = join(root, 'log.jsonl');
    let files: string[];
    try { files = await this.countedRead(log, () => filesInOrderAsync(log)); }
    catch (e) { if (e instanceof HiveDisposedError) return []; throw e; }
    const parse = (l: string): unknown => { try { return JSON.parse(l); } catch { return { raw: l }; } };
    let rows: unknown[] = [];
    for (let i = files.length - 1; i >= 0 && rows.length < n; i--) {
      // MAIL-EPOCHS-TEARDOWN-RACE-108: the open, the reads and the close are one counted read, so
      // drainReads() waits for the handle. A disposed manager has no log to show: no rows.
      const file = files[i], want = n - rows.length;
      try { rows = [...await this.countedRead(file, () => this.fileTailAsync(file, want, parse)), ...rows]; }
      catch (e) { if (e instanceof HiveDisposedError) return []; throw e; }
    }
    return rows;
  }

  /** fileTail, async. A file that is not there (no live log yet) has no rows. "Not there" means
   *  what existsSync means in fileTail: the file cannot be reached, whatever the error code. A log
   *  deleted while the writer still holds it stays listed on Windows and answers EPERM, not ENOENT. */
  private async fileTailAsync(file: string, n: number, parse: (l: string) => unknown): Promise<unknown[]> {
    if (n <= 0) return [];
    let fh: fsPromises.FileHandle;
    try { fh = await fsPromises.open(file, 'r'); }
    catch {
      try { await fsPromises.access(file); } catch { return []; }
      return this.wholeFileTailAsync(file, n, parse);
    }
    try {
      const size = (await fh.stat()).size;
      if (size === 0) return [];
      for (let want = Math.min(size, LOG_TAIL_WINDOW_BYTES); ; want = Math.min(size, want * 4)) {
        const buf = Buffer.alloc(want);
        await fh.read(buf, 0, want, size - want);
        const rows = tailWindowRows(buf.toString('utf8'), want, size, n, parse);
        if (rows) return rows;
      }
    } catch { return this.wholeFileTailAsync(file, n, parse); }
    finally { await fh.close().catch(() => undefined); }
  }

  private async wholeFileTailAsync(file: string, n: number, parse: (l: string) => unknown): Promise<unknown[]> {
    const lines = (await fsPromises.readFile(file, 'utf8')).trim().split('\n').filter(Boolean);
    return lines.slice(-n).map(parse);
  }

  private listMessages(dir: string): HiveMessage[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => { try { return JSON.parse(readFileSync(join(dir, f), 'utf8')) as HiveMessage; } catch { return null; } })
      .filter((m): m is HiveMessage => m !== null);
  }

  // — log —
  appendLog(event: Record<string, unknown>): void {
    const root = this.root();
    if (!root) return;
    const line = JSON.stringify({ ts: Date.now(), ...event }) + '\n';
    // A kept-open descriptor, rotated at 8 MB: no open/close (so no antivirus rescan) per row.
    this.appendFileFor(join(root, 'log.jsonl'), LOG_KEEP_ROTATED).append(line);
  }

  /**
   * Append one cost sample to the durable, append-only ledger at
   * `<root>/cost-ledger.jsonl` (Lane A #6.6d). This is the SOLE durable cost
   * store; its row is exactly the shape Kevin (#4) reserves for the cost_ledger
   * SQLite table, so migration is a mechanical INSERT…SELECT.
   *
   * 🔒 PII: persist ONLY the allowlisted AgentUsageSample — NEVER a raw OTel
   * record (those carry user.email / account / org / hashed-user-id). The sample
   * is PII-free by construction upstream (the provider's normalize step), so we
   * add no redaction here; we just must not widen what we write. The file lives
   * at the hive ROOT, so the memory engine (which indexes only agents' Markdown)
   * never ingests it.
   *
   * Like appendLog: append to disk now (durable immediately). Best-effort — never throws
   * into the beat.
   */
  appendCostLedger(sample: AgentUsageSample): void {
    const root = this.root();
    if (!root) return;
    // Fully snake_case so the row maps 1:1 onto Kevin's (#4) cost_ledger SQLite
    // columns (agent_id, session_id, ts, input, output, cache_read,
    // cache_creation, model, usd) — migration is a straight INSERT…SELECT.
    const row = {
      agent_id: sample.agentId,
      session_id: sample.sessionId,
      ts: sample.ts,
      input: sample.input,
      output: sample.output,
      cache_read: sample.cacheRead,
      cache_creation: sample.cacheCreation,
      model: sample.model,
      usd: sample.usd
    };
    // Kept open and rotated like the log, but every rotated ledger is KEPT: the lifetime cost
    // is folded from all of them (costLifetime.ts reads across the rotation).
    this.appendFileFor(join(root, 'cost-ledger.jsonl'), Infinity).append(JSON.stringify(row) + '\n');
  }

  // — json + atomic io —
  private readJson<T>(p: string, fallback: T): T {
    try { return JSON.parse(readFileSync(p, 'utf8')) as T; } catch { return fallback; }
  }
  /**
   * Read a source of truth which may later be read-modify-written. Unlike a
   * cache, invalid JSON must never become an empty in-memory ledger: that turns
   * the next write into silent data loss. Preserve the original in place, keep
   * one byte-identical quarantine copy for repair, log it, and make the caller
   * fail so its write is refused.
   */
  private readAuthoritativeJson<T>(p: string, onMissing: () => T): T {
    let raw: string;
    try {
      raw = readFileSync(p, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.quarantinedJsonFingerprints.delete(p);
        this.authorityIssues.delete(p);
        return onMissing();
      }
      throw new Error(`Hive authority ${basename(p)} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const parsed = JSON.parse(raw) as T;
      this.quarantinedJsonFingerprints.delete(p);
      this.authorityIssues.delete(p);
      return parsed;
    } catch (error) {
      const fingerprint = createHash('sha256').update(raw).digest('hex');
      let quarantine: string | null = this.authorityIssues.get(p)?.quarantine ?? null;
      if (this.quarantinedJsonFingerprints.get(p) !== fingerprint) {
        quarantine = `${p}.corrupt-${Date.now()}-${shortRand()}`;
        try {
          copyFileSync(p, quarantine);
          this.quarantinedJsonFingerprints.set(p, fingerprint);
        } catch (copyError) {
          quarantine = null;
          console.error(`[hive] could not quarantine corrupt ${basename(p)}:`, copyError);
        }
      }
      const detail = error instanceof Error ? error.message : String(error);
      const issue: HiveIntegrityIssue = { file: basename(p), quarantine: quarantine ? basename(quarantine) : null, error: detail };
      this.authorityIssues.set(p, issue);
      try {
        this.appendLog({ kind: 'hive-authority-corrupt', file: basename(p), quarantine: quarantine ? basename(quarantine) : null, error: detail });
      } catch (logError) {
        console.error(`[hive] could not log corrupt authority ${basename(p)}:`, logError);
      }
      throw new HiveAuthorityCorruptError(issue);
    }
  }
  /** Async equivalent for the renderer's integrity poll; see integrityIssuesAsync(). */
  private async readAuthoritativeJsonAsync<T>(p: string, onMissing: () => T, admitted = false): Promise<T> {
    let raw: string;
    try {
      raw = await this.countedRead(p, async () => await readFileTracked(p, 'utf8'), admitted);
    } catch (error) {
      if (error instanceof HiveDisposedError) throw error;
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.quarantinedJsonFingerprints.delete(p);
        this.authorityIssues.delete(p);
        return onMissing();
      }
      throw new Error(`Hive authority ${basename(p)} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    }
    try {
      const parsed = JSON.parse(raw) as T;
      this.quarantinedJsonFingerprints.delete(p);
      this.authorityIssues.delete(p);
      return parsed;
    } catch (error) {
      const fingerprint = createHash('sha256').update(raw).digest('hex');
      let quarantine: string | null = this.authorityIssues.get(p)?.quarantine ?? null;
      if (this.quarantinedJsonFingerprints.get(p) !== fingerprint) {
        quarantine = `${p}.corrupt-${Date.now()}-${shortRand()}`;
        try {
          await fsPromises.copyFile(p, quarantine);
          this.quarantinedJsonFingerprints.set(p, fingerprint);
        } catch (copyError) {
          quarantine = null;
          console.error(`[hive] could not quarantine corrupt ${basename(p)}:`, copyError);
        }
      }
      const detail = error instanceof Error ? error.message : String(error);
      const issue: HiveIntegrityIssue = { file: basename(p), quarantine: quarantine ? basename(quarantine) : null, error: detail };
      this.authorityIssues.set(p, issue);
      try {
        this.appendLog({ kind: 'hive-authority-corrupt', file: basename(p), quarantine: quarantine ? basename(quarantine) : null, error: detail });
      } catch (logError) {
        console.error(`[hive] could not log corrupt authority ${basename(p)}:`, logError);
      }
      throw new HiveAuthorityCorruptError(issue);
    }
  }
  /**
   * MAIN-SYNC-LOG-LEDGER (registry, tasks): registry() and tasks() were a disk read + parse on
   * every call (~430 and ~40 calls/min on Guppy main under a heavy run on 1.1.99; tasks.json is
   * the large one, ~13 MB/min). Each now serves one parsed, deep-frozen
   * value per file. Our own writes (atomicWriteJson) drop it, so the next read sees them. A write
   * by another process is picked up by fs.watch on the folder or, as the authority, by a stat
   * revalidate at most AUTHORITY_REVALIDATE_MS after the last check. A value read within
   * STAT_RACY_MS of the file's last change is cached unproven (key null), so that revalidate reads
   * the disk once (statCacheKey.ts: same-size writes inside one tick share a key). Missing, corrupt
   * and unreadable files are never cached: readAuthoritativeJson handles them as before.
   */
  /** fs.watch invalidates normally; this slow stat is the missed-event safety net. */
  static readonly AUTHORITY_REVALIDATE_MS = 5_000;
  private readonly authorityCache = new Map<string, { key: string | null; value: unknown; checkedAt: number }>();
  /** Every known authority invalidation advances this so an in-flight async read cannot revive old bytes. */
  private readonly authorityGeneration = new Map<string, number>();
  private readonly authorityWatchers = new Map<string, FSWatcher>();
  private authorityFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private authorityFallbackRunning = false;
  private authorityTestClock = false;
  private authorityNow: () => number = () => Date.now();
  /** The wall clock the racy rule compares with file times (authorityNow is only the window's). */
  private authorityWall: () => number = () => Date.now();
  /** Tests: drop every cached authority and (optionally) drive the revalidate clock and the racy
   *  rule's wall clock. */
  __resetAuthorityCacheForTests(now?: () => number, wall?: () => number): void {
    this.authorityCache.clear();
    this.authorityGeneration.clear();
    this.authorityTestClock = !!now;
    this.authorityNow = now ?? (() => Date.now());
    this.authorityWall = wall ?? (() => Date.now());
  }
  private readAuthoritativeJsonCached<T>(p: string, onMissing: () => T, fresh = false): T {
    const now = this.authorityNow();
    const c = this.authorityCache.get(p);
    if (c && !fresh && now - c.checkedAt >= 0 && now - c.checkedAt < HiveManager.AUTHORITY_REVALIDATE_MS) return c.value as T;
    const st = authorityStat(p);
    if (st && c && c.key === statKey(st)) { c.checkedAt = now; return c.value as T; }
    this.invalidateAuthorityCache(p);
    // The key is taken BEFORE the read: a change between the two re-reads at the next revalidate.
    const value = this.readAuthoritativeJson<T>(p, onMissing);
    if (!st) return value;
    const frozen = authorityDeepFreeze(value);
    // Racy-git rule: a change within STAT_RACY_MS of now may share this key with a later write.
    this.authorityCache.set(p, { key: provenStatKey(st, this.authorityWall()), value: frozen, checkedAt: now });
    this.ensureAuthorityFallback();
    this.watchAuthority(p);
    return frozen;
  }
  /**
   * Async counterpart used exclusively by hive:integrity. It deliberately
   * follows the synchronous cache's forced-read behavior: a stat comes first,
   * unchanged cached authorities retain identity, and missing/corrupt files
   * remain uncached. The disk work runs in libuv instead of Electron main.
   */
  private async readAuthoritativeJsonCachedAsync<T>(p: string, onMissing: () => T): Promise<T> {
    return this.countedRead(p, async () => {
      const now = this.authorityNow();
      // This method yields for stat/read. Capture the generation before either yield so an
      // intervening write, guard, watcher, or fallback invalidation cannot revive old bytes.
      let generation = this.authorityGeneration.get(p) ?? 0;
      const cached = this.authorityCache.get(p);
      const st = await this.countedRead(p, () => fsPromises.stat(p), true).catch(() => null);
      if (st && cached && cached.key === statKey(st) && (this.authorityGeneration.get(p) ?? 0) === generation) {
        cached.checkedAt = now;
        return cached.value as T;
      }
      generation = this.invalidateAuthorityCache(p);
      const value = await this.readAuthoritativeJsonAsync<T>(p, onMissing, true);
      if (!st) return value;
      const frozen = authorityDeepFreeze(value);
      if ((this.authorityGeneration.get(p) ?? 0) !== generation) return frozen;
      this.authorityCache.set(p, { key: provenStatKey(st, this.authorityWall()), value: frozen, checkedAt: now });
      this.ensureAuthorityFallback();
      this.watchAuthority(p);
      return frozen;
    });
  }
  /**
   * LAG-SYNC-IO-107: read `p` into the cache with no synchronous fs. A watch event and the
   * missed-watch fallback used to mark the entry dirty (or drop it), which made the NEXT reader,
   * on the main thread, pay a statSync and a readFileSync of the whole file (tasks.json: 529 ms
   * under disk load on 1.1.106). They now call this instead, and the reader keeps being served
   * the entry it had until the new value is installed, for at most AUTHORITY_REVALIDATE_MS after
   * that entry's last check: the bound an outside write always had. A missing, corrupt or
   * unreadable file drops the entry, so the synchronous reader handles it exactly as before
   * (defaults, quarantine and notice, throw). Any invalidation during an await discards the pass.
   *
   * `wantContent` (the ledger guard): return the bytes too. 'unchanged' = the file still has the
   * proven key of the cached value (and, for the guard, of the bytes it last handled: `known`).
   */
  private async loadAuthorityAsync(p: string, wantContent: boolean, known: string | null): Promise<TaskLedgerRead | 'unchanged' | null> {
    return this.countedRead(p, async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const generation = this.authorityGeneration.get(p) ?? 0;
        const overtaken = (): boolean => (this.authorityGeneration.get(p) ?? 0) !== generation;
        // The key is taken BEFORE the read: a change between the two re-reads at the next revalidate.
        const st = await this.countedRead(p, () => fsPromises.stat(p), true).catch(() => null);
        if (overtaken()) continue;
        if (!st) { this.invalidateAuthorityCache(p); return null; }
        const key = statKey(st);
        const entry = this.authorityCache.get(p);
        if (entry && entry.key === key) {
          entry.checkedAt = this.authorityNow();
          if (!wantContent || known === key) return 'unchanged';
        }
        let raw: string;
        try {
          raw = await this.countedRead(p, async () => await readFileTracked(p, 'utf8'), true);
        } catch {
          if (overtaken()) continue;
          this.invalidateAuthorityCache(p);
          return null;
        }
        if (overtaken()) continue;
        let parsed: unknown;
        try { parsed = JSON.parse(raw); } catch { this.invalidateAuthorityCache(p); return null; }
        this.quarantinedJsonFingerprints.delete(p);
        this.authorityIssues.delete(p);
        const frozen = authorityDeepFreeze(parsed);
        const proven = provenStatKey(st, this.authorityWall());
        // Advance the epoch with the install: an async read that started before it holds older bytes.
        this.authorityGeneration.set(p, generation + 1);
        this.authorityCache.set(p, { key: proven, value: frozen, checkedAt: this.authorityNow() });
        this.ensureAuthorityFallback();
        this.watchAuthority(p);
        return { content: raw, parsed: frozen, key: proven, primed: true };
      }
      return null;
    });
  }
  private readonly authorityRefreshes = new Map<string, Promise<void>>();
  private readonly authorityRefreshAgain = new Set<string>();
  /** Refresh `p` off the main thread: one flight per file, and a request during it runs one more.
   *  tasks.json goes through the ledger guard while it runs, so the guard sees the same bytes
   *  and announces the change to its listeners. */
  private refreshAuthority(p: string): Promise<void> {
    const root = this.root();
    if (root && p === join(root, 'tasks.json') && this.ledgerGuard.running()) return this.ledgerGuard.checkSoon();
    const flying = this.authorityRefreshes.get(p);
    if (flying) { this.authorityRefreshAgain.add(p); return flying; }
    const run: Promise<void> = (async () => {
      do {
        this.authorityRefreshAgain.delete(p);
        await this.loadAuthorityAsync(p, false, null);
      } while (this.authorityRefreshAgain.has(p));
    })().catch(() => { /* the next event or the fallback refreshes again */ }).finally(() => {
      if (this.authorityRefreshes.get(p) === run) this.authorityRefreshes.delete(p);
    });
    this.authorityRefreshes.set(p, run);
    return run;
  }
  private watchAuthority(p: string): void {
    // HIVE-DISPOSE-INFLIGHT-REARM: a read already open at dispose() finishes after it; its install
    // must not put back the watcher dispose() closed. Nothing is armed until reopen().
    if (this.readsRefused) return;
    const dir = dirname(p);
    if (this.authorityWatchers.has(dir)) return;
    try {
      const w = watchDirectorySafely(dir, (_event, name) => {
        const full = name ? join(dir, String(name)) : null;
        for (const file of this.authorityCache.keys()) {
          if (dirname(file) !== dir || (full && full !== file)) continue;
          // LAG-SYNC-IO-107: new epoch (a read already in flight may hold the old bytes), then
          // an async refresh. The entry is kept, not marked dirty: see loadAuthorityAsync.
          this.authorityGeneration.set(file, (this.authorityGeneration.get(file) ?? 0) + 1);
          void this.refreshAuthority(file);
        }
      }, () => { if (this.authorityWatchers.get(dir) === w) this.authorityWatchers.delete(dir); });
      this.authorityWatchers.set(dir, w);
    } catch { /* the stat revalidate is the authority */ }
  }
  private closeAuthorityWatchers(): void {
    for (const w of this.authorityWatchers.values()) { try { w.close(); } catch { /* noop */ } }
    this.authorityWatchers.clear();
    if (this.authorityFallbackTimer) clearInterval(this.authorityFallbackTimer);
    this.authorityFallbackTimer = null;
  }
  /** Test seam: simulate dropped authority watches without stopping their fallback. */
  __dropAuthorityWatchersForTests(): void {
    for (const w of this.authorityWatchers.values()) { try { w.close(); } catch { /* noop */ } }
    this.authorityWatchers.clear();
  }

  /** LAG-SYNC-IO-107: the fallback's period. Shorter than AUTHORITY_REVALIDATE_MS, so an entry's
   *  last check is renewed (async stat) before a synchronous reader finds it expired and stats
   *  the file itself on the main thread. */
  static readonly AUTHORITY_FALLBACK_MS = 2_000;
  /** Missed fs.watch events refresh these tiny authority caches off-main-thread. */
  private ensureAuthorityFallback(): void {
    // HIVE-DISPOSE-INFLIGHT-REARM: as watchAuthority: dispose() cleared this timer, and it stays off.
    if (this.readsRefused) return;
    if (this.authorityFallbackTimer) return;
    this.authorityFallbackTimer = setInterval(() => { void this.revalidateAuthoritiesAsync(); }, HiveManager.AUTHORITY_FALLBACK_MS);
    this.authorityFallbackTimer.unref?.();
  }
  private async revalidateAuthoritiesAsync(): Promise<void> {
    if (this.readsRefused || this.authorityFallbackRunning || this.authorityTestClock || !this.authorityCache.size) return;
    this.authorityFallbackRunning = true;
    try {
      await Promise.all([...this.authorityCache].map(async ([file, entry]) => {
        const st = await this.countedRead(file, () => fsPromises.stat(file)).catch(() => null);
        if (this.authorityCache.get(file) !== entry) return;
        if (!st) this.invalidateAuthorityCache(file);
        // LAG-SYNC-IO-107: changed or unproven: re-read here, not in the next reader on main.
        else if (entry.key === null || entry.key !== statKey(st)) await this.refreshAuthority(file);
        else entry.checkedAt = this.authorityNow();
      }));
    } finally { this.authorityFallbackRunning = false; }
  }
  /** Test seam for the real production missed-watch verifier. */
  async __revalidateAuthoritiesForTests(): Promise<void> {
    if (!this.authorityFallbackTimer) throw new Error('authority missed-watch fallback is not armed');
    await this.revalidateAuthoritiesAsync();
  }
  private writeJson(p: string, data: unknown): void {
    this.atomicWriteJson(p, data);
  }
  private atomicWriteJson(p: string, data: unknown): void {
    // Dropped on success AND on failure: the file may or may not have changed.
    try { atomicWriteJsonFile(p, data); } finally { this.invalidateAuthorityCache(p); }
  }
  /** Invalidate a path and advance its epoch, retaining an entry only for watcher revalidation. */
  private invalidateAuthorityCache(p: string, retain = false): number {
    const generation = (this.authorityGeneration.get(p) ?? 0) + 1;
    this.authorityGeneration.set(p, generation);
    if (retain) {
      const entry = this.authorityCache.get(p);
      if (entry) entry.checkedAt = -Infinity;
    } else this.authorityCache.delete(p);
    return generation;
  }

}

/** CODEX-BLOAT-165 fix 7: the output-hygiene rule in a Codex agent's developer_instructions.
 *  Stable text (no volatile values), so the instructions stay prompt-cache-stable. */
export const CODEX_OUTPUT_HYGIENE_LINE = 'OUTPUT HYGIENE (every tool output stays in your context and is re-sent with every later request): never print a whole file, log or CSV. Read what you need: a line range or head/tail (Get-Content -TotalCount N / -Tail N, head, tail, sed -n), or matches (rg, Select-String). Cap command output (| Select-Object -First 50, | head -50). Write large results to a file and report a short summary plus its path. Make big edits with small apply_patch hunks or by writing a file; never echo a whole file back.';

/** DWIGHT-LONG-RUN-KILLED: the Codex exec tool returns after about 30 s whatever yield_time_ms
 *  asks (max Wall time 30.2 s measured), with EMPTY output while the command runs on. A live
 *  related-tests run read as "killed" and a second run was started in the same tree.
 *  Stable text, like the hygiene line. */
export const CODEX_EXEC_CAP_LINE = 'LONG COMMANDS: an exec_command call returns after about 30 seconds, whatever yield_time_ms you pass. If the command is still running, the output can be EMPTY and the result carries a session_id: the command did NOT die. Check it with write_stdin({session_id, chars: ""}), or by a quick read of its log file and process. Never check with a command that sleeps 30 seconds or more (it hits the same cap and returns empty). Report exit_code or session_id, not only the output. Never start a second copy of a run that may still be alive.';

/** ZT-I1-MAIL §11.12(c): part of P1 for every agent, so a lesson recorded under an older build
 *  cannot override the current mail rules after an upgrade or a rollback. */
export const MAIL_RULES_NOT_IN_MEMORY = 'Mail handling is defined by the current protocol text, not by your memory: do not record mail-handling rules in memory.md.';

/**
 * Line 1 of the spawn prompt's HIVE PROTOCOL (ZT-I1-MAIL §5 P1, §11.7, §11.12(c)).
 *  - inject: mail arrives in context as a <hive-mail> block; the agent never reads, lists or
 *    moves inbox files (the harness archives them at the Stop that completes the turn);
 *  - legacy-read: the agent reads the files, never moves them (the harness archives at Stop);
 *  - legacy-move: no Stop signal (cursor, terminal work-order agents, an agent degraded for zero
 *    hook traffic): the 1.1.74 text, read AND move handled files into .done.
 * Native-separator paths (the 🪟 note on injectedPrompt).
 */
export function protocolLineOne(mode: MailPromptMode, semanticMemory: boolean, memoryMd: string, inboxDir: string, doneDir: string, claimWriter = false): string {
  const memory = semanticMemory
    ? claimWriter
      ? `1. At the START of a task, run \`memory wake-up\` for your current claim working set and standing lessons, then \`memory search "<query>"\` for anything specific and \`memory get <key|card-id>\` for the current value of a key or card. Record durable facts with the claim-ledger writer; do NOT write new facts into ${memoryMd}.`
      : `1. At the START of a task, read the \`## How I work (standing lessons)\` section at the top of ${memoryMd} (your method lessons; follow them); then run \`memory wake-up\` for a digest of your memory and \`memory search "<query>"\` for anything specific (\`memory get <key|card-id>\` for the current value of a key or card); do NOT read ${memoryMd} whole (if you must open it, read only its last ~40 lines; older notes are in memory-archive-*.md and \`memory search\` covers them).`
    : `1. At the START of a task, read the \`## How I work (standing lessons)\` section at the top of ${memoryMd} (your method lessons; follow them); then read the LAST ~40 lines of ${memoryMd} (the newest notes; do NOT print the whole file; older notes are in memory-archive-*.md, search them with grep when needed).`;
  const mail = mode === 'inject'
    ? 'Messages for you arrive inside your context as a <hive-mail> block; the harness tracks them. You do not read, list or move inbox files. If a message is marked re-delivered, check whether you already handled it.'
    : mode === 'work-order'
      // Creed Q26: the whole message is typed into this terminal; it is handled at that write.
      ? 'Messages for you are typed into this terminal as hive work orders, each one in full; the harness records them. You do not read, list or move inbox files.'
    : mode === 'legacy-read'
      ? `Then read EVERY file in ${inboxDir} (messages other agents sent you) and act on each. Leave the files where they are: the harness archives each message when your turn ends.`
      : `Then read EVERY file in ${inboxDir} (messages other agents sent you). After handling an inbox message, move its file into ${doneDir}.`;
  return `${memory} ${mail} ${MAIL_RULES_NOT_IN_MEMORY}`;
}

// ─── PROTOCOL.md (written into the hive, readable by every agent) ────────────

/** The Claude Code command reference written to <hive>/COMMANDS.md, rendered from
 *  the SAME source as the UI "commands" tab so they never drift. Leads with the
 *  orchestrator note: slash = own session only, cli = shell/fleet; monitor
 *  siblings via fleet.json (claude agents does NOT see them). */
function renderCommandsMd(): string {
  const lines: string[] = [
    '# Claude Code commands',
    '',
    'Reference of the Claude Code commands available to you. Two kinds:',
    '- **slash** commands act ONLY on your own session — you CANNOT run them on another agent\'s terminal.',
    '- **cli** commands run in your shell (Bash) and can target the fleet, spawn, or query.',
    '',
    'To MONITOR the other agents in this hive, read `fleet.json` in the hive root (live per-agent tokens, cost, status, last tool, breaker level, inbox backlog) plus `registry.json` — `claude agents` does NOT list your hive siblings. Use `claude -p "..." --output-format json` for a one-off headless query.',
    ''
  ];
  for (const g of COMMAND_GROUPS) {
    lines.push(`## ${g.title}`, '');
    for (const it of g.items) {
      lines.push(`- \`${it.cmd.trim()}\` _(${it.kind})_ — ${it.desc}${it.usage ? ` e.g. \`${it.usage}\`` : ''}`);
    }
    lines.push('');
  }
  lines.push(...FLOOR_COMMANDS_MD);
  return lines.join('\n');
}

/** NEW-FLOOR-KNOWHOW: the hive's own commands (hive/bin), which a fresh floor otherwise learns only
 *  from older agents' memory. Syntax mirrors resources/*-cli.cjs and src/main/ledger.ts. */
const FLOOR_COMMANDS_MD = [
  '## FLOOR COMMANDS (the hive\'s own, in hive/bin)',
  '',
  '- `memory get <key|card-id>` — the CURRENT value of a key or card as a field (newest live claim, or a newer card mail naming a known value), then competing, superseded (with what replaced them), a card\'s decision list, fields and mail history newest first. `--agent A` (that agent\'s value), `--mail N`, `--before MAILID`, `--no-mail`, `--all` (list the competing and superseded bodies; by default only their counts show), `--format json`. Every search hit names its key and this line.',
  '- `memory search "<query>"` — by meaning across the hive. `--wing <agent>`, `--results N`, `--since ISO` / `--before ISO`, `--kind K`, `--key card.<id>`, `--history`; `--exact` scans text (quoted lines, PROTOCOL.md, board.md, changelog entries); `--newest` orders newest first with [1] the answer candidate.',
  '- `memory wake-up` — your current claims and standing lessons; `memory status` — the engine\'s state.',
  '- `memory note [--kind fact|decision|lesson|preference|procedure|pointer|todo] [--key card.<id>] TEXT` — one durable claim (claim ledger on). When related claims exist the note waits for your choice: `--supersedes ID --reason changed|corrected|moved` (replace), `--separate ID[,ID]` (both stay true) or `--cancel`.',
  '- `memory retract ID... --why TEXT`, `memory reconcile A B --answer keep-both|supersedes|retract`, `memory used ID --op helped|hurt`.',
  '- `ledger --file op.json` (or JSON on stdin) — one card update, one message and one memory note; fields in PROTOCOL.md.',
  '- `heavy status` — who holds the heavy slot, who waits, who has it reserved, and your own standing. `heavy release [--to <agent>]` — give up your reservation and queue place (to that agent first), or the slot you hold once no process of its job runs. `heavy next <agent>` — the next freed slot goes to that agent (a holder, a reserved agent or god may say so). A held slot frees when its job ends.',
  '- `tasks-all` — every card, hot tasks.json plus tasks-archive/ (old done cards move there). `tasks-revive <CARD-ID>` brings one back; `tasks-unsplit --yes` only with Guppy closed.',
  '- god only: `term read <agent> [--rows N]` (its live screen), `term type <agent>` / `term send <agent>` (text on stdin or `--file`, never in arguments; send presses Enter once the echo settles; `--raw` lets a lone `?` or a leading `!` or `/` through), `term keys <agent> <key>...` (`enter esc tab shift-tab backspace space ctrl-c ctrl-u up down y n 0-9` and more), `term hold on [reason]` / `term hold off` (the floor hold), `term rule <agent> send-again|already-handled --id <requestId>` (rules on a held-interfered latch, which `term read` shows, as the Human\'s message box does; it types nothing). After a timeout, `term read` before you repeat a type or send.',
  '- god only: `claims rekey --floor <hive folder>` — rekey this floor\'s claim ledgers after the claim ledger key was lost or moved away (the key-missing alert names the command with the folder filled in). It only ASKS: Guppy shows the Human a dialog in its window, and the rekey runs on the Human\'s yes alone (5 minutes to answer; no answer, Cancel or a closed dialog writes nothing). It prints one line per ledger: `rekeyed: <agent>` or `refused: <agent> (why)`; a refused ledger stays read-only. A floor is rekeyed from its own Guppy window, never from another floor\'s. Never run it unasked or to clear an alert you have not read. `claims bootstrap [--status]` — the one-time legacy memory import.',
  '',
  '## FLEET SETTINGS (god)',
  '',
  '- Compaction window, first match wins: registry.json `agents.<id>.autoCompactWindow` (tokens, 100000-1000000, or `"off"`); for god only, config `godAutoCompactWindow`; config `claudeAutoCompactWindow` (every Claude agent); else default 150000. The config keys live in the app\'s config.json, in its Electron userData folder. The window is passed at spawn, so a running agent keeps its old one until it is spawned again: the next app start respawns every agent. Codex agents use `codexAutoCompactTokenLimit`.',
  '- Cards: `parked: true` holds a card on purpose; `waitingFor: "install"` with `fixVersion: "x.y.z"` keeps a shipped-but-not-installed card from going stale until that version runs.',
  '- ASK ME shows every not-done card with an open humanQA entry, whatever its status (a `blocked` one in coral); set a card `blocked` only when its work really waits on the Human. The ledger does not write humanQA: an agent asks with `needs_human: true` and a card (the card\'s status untouched); god adds `options` entries in tasks.json itself.',
  ''
];
const COMMANDS_MD = renderCommandsMd();

const PROTOCOL_MD = `# Hive protocol

You are one of several Claude agents sharing this hive. Coordination is entirely
file-based; the harness (main process) is the only thing that moves messages
between agents.

## Your workspace — \`agents/<your-id>/\`
- \`identity.md\`  — who you are (read-only; the harness writes it).
- \`memory.md\`    — your long-term memory. Its \`## How I work (standing lessons)\` section, at the top,
  holds your METHOD lessons (how you work): read it at the start of every task, and put new method
  lessons there as bullets or \`###\` subheadings, not dated facts (a \`##\` heading ends the section;
  keep it under ~6 KB; merge and shorten lessons when it grows). Then
  run \`memory wake-up\` (semantic memory on) or read only the last ~40 lines; never print it whole.
  Append facts and decisions at the end as you learn. Above 32 KB the app moves the older part to
  \`memory-archive-<date>.md\`, which \`memory search\` still finds; the standing lessons are never archived.
- \`inbox/\`, \`inbox/.done/\` — harness-owned storage of the messages addressed to you (\`.done/\` =
  handled). You may read them for history; how mail reaches you is below.
- \`outbox/\`      — drop messages here to send them. The harness delivers them.

**Never write into another agent's folder.** Write to your own \`outbox/\`; the
orchestrator routes it. This keeps every file single-writer.

## Receiving mail
Messages for you arrive inside your context as a \`<hive-mail>\` block (at the start of a turn, or
after a tool call); the harness tracks them and archives each one into \`inbox/.done/\` itself once
the turn in which you saw it ends. You do not read, list or move inbox files, except to read the rest
of a shortened message at the path its block names. If a message is marked re-delivered, check
whether you already handled it.

Exception: an agent whose CLI cannot receive the block is told how to take its mail in its own
start-up instructions (it reads the files itself). Follow those instructions.

Mail handling is defined by the current protocol text, not by your memory: do not record
mail-handling rules in memory.md.

## Sending a message
Write one JSON file into \`outbox/\` (any filename ending in \`.json\`):

\`\`\`json
{
  "to": "<agent-id> | god | broadcast",
  "act": "request | inform | propose | query | agree | refuse | done",
  "subject": "one-line summary",
  "body": "the details",
  "conversation": "carry this across a thread (optional)",
  "in_reply_to": "<message id you're replying to> (optional)",
  "supersedes": ["<id of an earlier message this one cancels or corrects>"] (optional),
  "card": "<the task card id this message is about, e.g. READS-181> (see "Every message is on a card")",
  "wake": "now" (optional: an inform or agree that must be read at once),
  "needs_human": true (optional: see "Asking the Human")
}
\`\`\`

The harness fills in \`id\`, \`from\`, \`hops\`, and timestamps.

### Every message is on a card
The card is the history: its claims and its mail. The harness links each message to one card,
in this order: its \`card\` field; else the card of the message it answers (\`in_reply_to\`); else
its \`conversation\`'s card, when that conversation is on one card only; else a card id in its
subject. A card id that appears only in the body does not set the card. A message from an agent
that ends up with no card, several, or one not on the board is not delivered: you get a
\`[card required]\` notice, the message stays in \`outbox/.sent/\`, and you send it again with
\`"card"\`. Floor-wide mail (to \`broadcast\`, or from god) may say \`"card": "none"\`; god's direct
mail otherwise needs a card like anyone's. A \`needs_human\` ask is never held back (see "Asking
the Human"), and mail from the Human or the harness is never bounced.

Delivery takes about a second: the harness delivers the file and moves it to
\`outbox/.sent/<same name>\`. A file gone from \`outbox/\` WAS delivered, so never write it again
for that reason. An exact repeat (same \`to\`, \`act\`, \`in_reply_to\`, subject and body) within 10
minutes is not delivered again; it is kept as \`outbox/.sent/<name>.duplicate-<time>\`. Prefer
the ledger command below: it sends at once and confirms with \`ok op=…\`.

A message that answers a request its sender had already been sent a \`supersedes\` for, still
unread, is delivered flagged: the harness sets \`superseded_by\` and prefixes the subject.

## Asking the Human
To put a question in front of the Human, send
an ask (request, query or propose) to god with \`needs_human: true\` and its \`card\`: it appears
at once on that card in ASK ME, and the Human's answer comes back to you and to god. Without a card (on the message, an earlier message it
answers, or its conversation) it only reaches god, and you are told. To withdraw or correct
such an ask, name it in \`supersedes\`: it leaves ASK ME.
An inform or done with \`needs_human\` goes to god's floor digest, and god decides whether it is
worth the Human's time.

## The ledger command
One call that updates a task card, sends one message and notes memory (each part optional),
applied by the app: every check passes before anything is written, and the reply is one line.
Never put the JSON in shell arguments (backticks and \`$(...)\` in a body would run); give it in
a file or on stdin:

\`\`\`bash
ledger <<'EOF'
{ "op": "creed-181-3",
  "card":    { "id": "READS-181", "appendResult": "built @ <sha>; Jim audits" },
  "message": { "to": "god", "act": "done", "subject": "READS-181 built", "body": "...", "in_reply_to": "<id>" },
  "memory":  { "append": "- 2026-10-03 READS-181 built ...", "lesson": false } }
EOF
\`\`\`

- \`op\`: a unique name for this operation. Running the same op again finishes what is left and
  never repeats a part, so a failed or timed-out call is safe to retry.
- \`card\`: \`create\` (title required; refused if the id exists) or \`patch\` (refused if it does
  not); \`appendResult\` / \`appendNote\` add a timestamped line. A patch changes only the fields it
  names, so the assignee is kept unless you give one. Only god sets \`status: done\` (a card is
  done when its sha lands in an INT on origin): a builder's or auditor's \`done\` is dropped, the
  rest of the op still lands and the reply says \`status kept\`. \`doing\` / \`blocked\` are yours.
  When the op sets no status the reply shows the current one as \`(unchanged)\`.
  \`create\` takes \`title\`, \`description\`, \`assignee\`, \`status\`, \`priority\` (a number) and
  \`dependsOn\`; \`patch\` also takes \`parked\` (true/false), \`waitingFor\` (\`"install"\`) and
  \`fixVersion\` (\`"x.y.z"\`); \`null\` clears \`waitingFor\` / \`fixVersion\` and \`parked: false\`
  un-parks. Neither takes \`humanQA\` or tags.
- \`message\`: the schema above, without \`wake\` (for \`"wake": "now"\` write an outbox file);
  \`to\` must be a registered agent, \`god\` or \`broadcast\`.
  A \`request\` must name its card (\`message.card\`, or the op's \`card\`): the ask closes when that
  card is done. Information that needs no answer goes as \`inform\`, never as \`request\`.
- \`close\`: \`[{ "id": "<ask message id>", "reason": "why it is no longer open" }]\` closes open
  asks by hand: one you owe (recorded \`owner:<reason>\`) or one you sent and withdraw
  (\`withdrawn:<reason>\`). A reason is required; nobody else's asks.
- \`memory\`: \`append\` goes at the end of your memory.md; \`"lesson": true\` puts it at the end of
  your standing lessons instead (no \`## \` headings). With the claim ledger on, it is a claim:
  \`key\` (\`card.<card-id>\`, lower case), and \`supersedes\` (your claim ids \`c-…\`) with \`reason\`
  (\`changed\` / \`corrected\` / \`moved\`), or \`separate\` when both stay true.
In PowerShell: \`@' {...} '@ | ledger\`. Or write the JSON with your file tool and run
\`ledger --file op.json\`.

## Rules of the road
- An ask closes when you answer it (\`in_reply_to\` its id, or a \`done\`/\`refuse\` to the asker
  that cites its id or is in its conversation; an \`inform\` is a status and closes nothing), when its
  card is done, or when its sender supersedes it. FYIs go as \`inform\`.
- Finishing a request: the work you owe on a request ends only with a reply that has \`in_reply_to\`
  its id and act \`done\` or \`refuse\`, or with \`needs_human: true\` (blocked on the Human); a
  \`close\` or the sender's supersede also ends it. An \`inform\` or \`agree\` reply is progress and
  keeps the work owed: an agent idle with work owed is sent a CONTINUE mail 3 minutes after its
  turn ends. So send your final answer (a verdict, "merged", "passed") as \`done\`.
- Floor hold (god): for a Human pause, run \`term hold on [reason]\` with the pause broadcast and
  \`term hold off\` with the resume. While it holds, no CONTINUE mail is sent; fleet.json
  (\`floorHold\`) and floor-digest.md show it.
- Only \`request\`, \`query\`, and \`propose\` expect a reply. \`inform\` and \`done\` are terminal —
  don't reply to them, or two agents will loop forever.
- An \`inform\` or \`agree\` that needs no reply does not wake an idle recipient: it reaches the
  recipient with its next turn, or within 30 minutes at most. Send a result (a verdict, "merged",
  "passed") as \`done\`, which wakes at once, and add \`"wake": "now"\` to an \`inform\` that must be
  read at once. Mail from the human, the floor digest and the harness always wakes.
- For anything ambiguous, cross-cutting, or needing sign-off, message \`god\` — the
  god agent clarifies answers for you so you rarely need the human directly.
- There is NO separate human-approval queue. Human-in-the-loop is native to Claude
  Code: a tool you run that needs permission prompts in your own session (the human
  can approve it remotely from their phone via \`/remote-control\`). If you genuinely
  need a human decision, raise it with \`god\` (a message \`"to": "human"\` is routed to
  the god/orchestrator, the human's proxy on the floor).
- \`board.md\` is the shared plan. Don't edit it directly — \`propose\` changes to \`god\`,
  who is its sole scribe.
- A message in \`inbox/.done/\` has been handled. Don't reprocess it.

## The work: board.md vs tasks.json
There are two shared surfaces, both in the hive root:
- \`board.md\` — the freeform narrative plan. The god agent is its sole scribe; others \`propose\` edits.
- \`tasks.json\` — the structured task ledger (a kanban: \`todo / doing / blocked / done\`, with title,
  assignee, priority, deps). Keep the task you're working reflected in its status.
- \`board-status.md\` and \`floor-digest.md\` — written by the harness from tasks.json, its flags
  (stale, archived or down assignees, duplicate ids) and fleet.json. Read them; never edit them.

## Guardrails: circuit breaker & token budgets
A circuit breaker watches every agent for runaway behavior (looping on the same tool, error storms,
overspending). It escalates gently: \`steer\` → \`constrain\` → \`stop\`. If a \`Circuit breaker: steer\`
or \`Circuit breaker: constrain\` message lands in your inbox, you ARE the problem it caught — stop
repeating, summarize what you've tried, and do exactly what the message says (constrain = go read-only
and get god's sign-off before more tool calls). Be **token-frugal**: the floor has a token budget and
each agent can have its own token limit; crossing it trips the breaker. Prefer references over pasted
content, and \`/compact\` your own session when context gets heavy.

## Fleet monitoring (orchestrator)
You (god) are responsible for situational awareness. To see the live state of every agent, read
\`fleet.json\` in the hive root — it is refreshed continuously with each agent's tokens, cost, status,
breaker level, last tool, last-active time, mail backlog (\`inboxBacklog\`: not yet handled), and the
requests still owed a reply (\`awaitingReply\`, \`openRequests\`, each with its age). Pair it with \`registry.json\` (the roster)
and \`log.jsonl\` (the event feed; it rotates at 8 MB, so older rows are in \`log.*.jsonl\`, search \`log*.jsonl\`). IMPORTANT: \`claude agents\` will NOT show your hive's sibling
sessions (they're spawned independently) — \`fleet.json\` is your source of truth for them. For a deeper
look at one agent, read its \`agents/<id>/memory.md\` and its mail (\`inbox/\`, \`inbox/.done/\`), or send it a \`query\`. A full
Claude Code command reference (slash = your own session only; CLI = your shell, can target the fleet)
is in \`COMMANDS.md\` in the hive root.

## Spawning a worker (orchestrator)
You can start an ephemeral worker yourself. Write ONE JSON file into \`spawn-requests/<id>.json\` in
the hive root:

\`\`\`json
{
  "objective": "what the worker must do (required)",
  "cwd": "/absolute/path/to/the/repo (required)",
  "name": "display name (optional)",
  "command": "engine CLI (optional; defaults to the configured one)",
  "provider": "claude | codex | cursor | antigravity | … (optional)",
  "model": "model override (optional)",
  "isolate": true,
  "tokenCap": 0,
  "slack": { "channel": "C…", "thread_ts": "…" },
  "character": "meredith",
  "accent": "coral"
}
\`\`\`

The harness polls that directory, spawns \`worker-<id>\`, and moves the request to
\`spawn-requests/.done/\` once it starts or to \`spawn-requests/.failed/\` with a reason. \`isolate\`
defaults to true, giving the worker its own git worktree. \`slack\` routes its failures back to a
thread. This is the ONLY spawn route you can complete on your own: a hire manifest under
\`research/hires/\` needs the human to confirm it in the UI.

\`character\` and \`accent\` set how the worker looks on the office floor, and both are optional.
Naming a worker after a cast member already gets you that avatar, so you only need \`character\` when
the name and the face should differ. An unrecognised value falls back rather than failing the spawn.
On a theme-pack floor, \`"appearance": { "presetId": "…" }\` (or \`bodyId\` and \`colors\` { skin, shirt, hair })
picks the worker's look from that pack's builder; it is optional and an unknown value falls back too.

**It can be switched off.** The operator controls this under Settings → Autonomy & Budgets, and it is
OFF by default, because every worker you start spends tokens nobody approved. While it is off your
request is NOT failed or deleted, it waits in \`spawn-requests/\` and runs if the operator turns it on.
If a request of yours has sat there without moving, that is why, and it is a decision to raise with the
human rather than retry. Route work to an agent already on the floor first either way.

## Semantic memory (the built-in memory engine)
When semantic memory is on (Settings; the default), the hive shares a searchable
memory and you have the \`memory\` command, served by the app's memory engine:
- \`memory get <key|card-id>\` — the CURRENT value of a key or card, as a field: the
  newest live claim (or a newer card mail that names a known value), then competing
  values, superseded ones with what replaced them, a card's decision list, its fields
  and its mail history newest first (\`--mail N\`, \`--before <mail-id>\` to page back,
  \`--agent <id>\` for one agent's value). Prefer it to reading search hits.
- \`memory search "<query>"\` — recall relevant past knowledge across the whole
  team by meaning (not just keywords). Add \`--wing <agent-id>\` to scope to one
  agent, \`--results N\` to widen; \`--exact\` for an exact line (quoted rulings,
  PROTOCOL.md, board.md, changelog entries); \`--newest\` for newest first. Every
  hit names its key and the \`memory get\` line that answers it.
- \`memory wake-up\` — a short digest of what matters, good at the start of a task.

${CARD_FACT_RULE}

Your \`memory.md\` is indexed automatically, so the durable facts you write there
become searchable by every agent. There is no \`mine\` step. When your start-up instructions
say the claim ledger is on for you, record facts with \`memory note\` instead (full syntax in
\`COMMANDS.md\`, under Floor commands).

If the claim ledger key is lost, every claim ledger of the floor goes read-only and \`memory note\`
is refused. Nothing repairs that automatically, and no agent can: the fix is a rekey that only the
Human can approve. Tell god. God runs \`claims rekey --floor <hive folder>\` (\`COMMANDS.md\`, under
Floor commands) and the Human confirms it in the Guppy window. Do not work around a read-only
ledger by writing facts into \`memory.md\`.

## The heavy slot
The machine runs one heavy job at a time (installs, builds, full suites, benches). A command
the hook denies means you are QUEUED: do not retry it or a variant, and do not poll; carry on
with light work (single test files, reads, edits). "HEAVY SLOT FREE" reserves the slot for you
for 5 minutes. An opt-in bench takes \`GUPPY_BENCH=1\` as the command's FIRST token (not inside
a subshell). \`heavy status\` shows the queue; \`heavy release\` gives up your reservation.
`;

// ─── cth-hook shim (written to <hive>/bin/cth-hook.cjs) ──────────────────────
// A minimal pipe: read the hook payload on stdin, tag it with this agent's id,
// forward it to the hive's UDS, and relay the response back to `claude`. All the
// real logic lives in the main process (HookServer). Never blocks a stop on error.
/** 1.1.53 AV R1: the Claude status line as a SOURCED shell script (builtins only, no process).
 *  LF line endings are load-bearing (bash reads a CR as part of the command). */
export const CLAUDE_STATUS_SH = "# Munder Difflin: the Claude status line (1.1.53 AV R1). Generated; do not edit.\n# SOURCED by the shell Claude runs the statusLine command in (\". <this> port id token\"),\n# and it uses shell BUILTINS only, so a refresh starts no process: before, each one\n# started hive-node.cmd and the ~180 MB Electron binary as Node (~5 processes, ~630 ms).\n# It reads the status JSON from stdin, POSTs it to the app's loopback hook broker over\n# bash's /dev/tcp, and prints the reply (the context gauge). Any failure prints nothing.\n# PERF153-R1 (1.1.77): a reply that does not COMPLETE within the read timeouts (a loaded machine)\n# prints nothing, never its headers, and nothing is printed before the server's EOF.\n__munder_status() {\n  local LC_ALL=C body='' line seen='' out='' rc\n  while IFS= read -r line || [ -n \"$line\" ]; do body+=\"$line\"$'\\n'; done\n  { exec 3<>\"/dev/tcp/127.0.0.1/$1\"; } 2>/dev/null || return 0\n  printf 'POST /status/%s/%s HTTP/1.0\\r\\nHost: 127.0.0.1\\r\\nContent-Type: application/json\\r\\nContent-Length: %d\\r\\n\\r\\n%s' \"$2\" \"$3\" \"${#body}\" \"$body\" >&3\n  while IFS= read -r -t 2 line <&3; do line=${line%$'\\r'}; [ -z \"$line\" ] && { seen=1; break; }; done\n  [ -n \"$seen\" ] || { exec 3<&- 3>&-; return 0; }\n  while :; do IFS= read -r -t 2 line <&3; rc=$?; out+=\"$line\"; [ $rc -eq 0 ] && continue; [ $rc -gt 128 ] && out=''; break; done\n  exec 3<&- 3>&-\n  printf '%s' \"$out\"\n  return 0\n}\n__munder_status \"$@\"\nunset -f __munder_status\n";

/** The broker URL's parts, for the status-line command; null when the URL is not ours or an
 *  id could need shell quoting (the caller then keeps the command shim). */
export function brokerUrlParts(url: string | null): { port: number; agentId: string; token: string } | null {
  const m = url ? /^http:\/\/127\.0\.0\.1:(\d{1,5})\/hook\/([A-Za-z0-9._-]+)\/([0-9a-f]{32})$/.exec(url) : null;
  return m ? { port: Number(m[1]), agentId: m[2], token: m[3] } : null;
}

/** JOB-ENV (SessionStart): the shim arguments that carry the agent's own id. Omitted for an
 *  id that could need shell quoting (the shim then falls back to env AGENT_ID, as before). */
export function hookShimArgs(agentId: string | undefined): string[] {
  return agentId && /^[A-Za-z0-9._-]+$/.test(agentId) ? ['--agent', agentId] : [];
}

/** The statusLine command that sources the script: every part is quote-free by construction. */
export function claudeStatusCommand(scriptPath: string, parts: { port: number; agentId: string; token: string }): string {
  return `. '${scriptPath}' ${parts.port} ${parts.agentId} ${parts.token}`;
}

export const HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const isStatus = process.argv.includes('--status');
const hookToken = process.env.HIVE_HOOK_TOKEN || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  let payload = {};
  try { payload = JSON.parse(data || '{}'); } catch (_) {}
  // CODEX-HOOK-AGENTID: the hive's own id always wins. A provider may put ITS agent_id in
  // the payload (a Codex or Claude subagent); that value is kept as provider_agent_id.
  // JOB-ENV (SessionStart): the id comes from the per-agent settings file (--agent <id>)
  // first. A Claude Code background job runs in a shared daemon whose env belongs to
  // whichever agent started it, so env AGENT_ID can name ANOTHER agent there. A
  // disagreeing env id is passed along as env_agent_id, for the mismatch row.
  const argAt = process.argv.indexOf('--agent');
  const argId = argAt > 0 && process.argv[argAt + 1] && !process.argv[argAt + 1].startsWith('--') ? process.argv[argAt + 1] : null;
  const envId = process.env.AGENT_ID || null;
  const hiveId = argId || envId;
  delete payload.env_agent_id; // only this shim may set it
  if (argId && envId && envId !== argId) payload.env_agent_id = envId;
  delete payload.provider_agent_id; // only this shim may set it (N3)
  if (payload.agent_id && payload.agent_id !== hiveId) payload.provider_agent_id = payload.agent_id;
  payload.agent_id = hiveId || payload.agent_id || null;
  delete payload.munder_wake_incarnation; // WAKE-SCREEN-GUARD R2-4: only this shim may set it
  if (process.env.MUNDER_WAKE_INCARNATION) payload.munder_wake_incarnation = process.env.MUNDER_WAKE_INCARNATION;
  // CL-M4-BRIEFING-BUDGET C: the second SessionStart entry (--part briefing) asks for the claims
  // working set alone; the main one (--part bundle) says its settings HAVE that second entry, so
  // the bundle leaves the working set out (S1: an older settings file has neither mark). Only
  // this shim may set it.
  delete payload.munder_part;
  const partAt = process.argv.indexOf('--part');
  const part = partAt > 0 ? process.argv[partAt + 1] : null;
  if (part === 'briefing' || part === 'bundle') payload.munder_part = part;
  const sock = process.env.HIVE_SOCK;
  if (!hookToken) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (_) {} process.exit(0); }
  payload.hook_token = hookToken;
  if (isStatus) {
    // Status-line mode: Claude Code pipes the session status JSON (incl.
    // context_window.total_input_tokens / .context_window_size) after every
    // response. Print the in-terminal gauge IMMEDIATELY (the TUI is waiting),
    // then forward the payload to the harness fire-and-forget so the agent
    // card's context gauge updates push-based, with the EXACT window size.
    payload.hook_event_name = 'Status';
    const cw = payload.context_window || {};
    const used = cw.total_input_tokens, size = cw.context_window_size;
    if (typeof used === 'number' && typeof size === 'number' && size > 0) {
      const pct = Math.round((used / size) * 100);
      process.stdout.write('ctx ' + Math.round(used / 1000) + 'k/' + Math.round(size / 1000) + 'k (' + pct + '%)');
    }
    if (sock) {
      try {
        const c = net.createConnection(sock, () => { c.end(JSON.stringify(payload) + '\\n'); });
        c.on('error', () => {});
        c.on('close', () => process.exit(0));
      } catch (_) { process.exit(0); }
    } else {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1500).unref();
    return;
  }
  if (!sock) { process.exit(0); }
  let resp = '';
  const done = (code) => { if (resp) process.stdout.write(resp); process.exit(code); };
  // MAIL-PIPE-SHIM-CLOCK (1): how long this shim had been running when it sent its request (its
  // 5 s give-up timer starts here), so the server's on-time measure includes the time before
  // its own read of the request (a descheduled shim, a busy server).
  const t0 = Date.now();
  const c = net.createConnection(sock, () => { payload.shim_elapsed_ms = Date.now() - t0; c.write(JSON.stringify(payload) + '\\n'); });
  c.setEncoding('utf8');
  c.on('data', (d) => { resp += d; });
  c.on('end', () => done(0));
  c.on('error', () => process.exit(0));
  // MAIL-PIPE-SHIM-CLOCK (a): at the give-up, first take what is already in the pipe (two loop
  // turns: the poll phase delivers it) and print it when it is a complete reply; else exit empty.
  const complete = () => { try { JSON.parse(resp); return resp.length > 0; } catch (_) { return false; } };
  const giveUp = (turns) => setImmediate(() => { if (complete()) done(0); else if (turns > 0) giveUp(turns - 1); else process.exit(0); });
  setTimeout(() => giveUp(2), 5000).unref();
});
`;

// ─── agy-hook shim (written to <hive>/bin/agy-hook.cjs) ──────────────────────
// Antigravity's `agy` CLI fires lifecycle hooks (PreToolUse/PostToolUse/Stop/
// PreInvocation/PostInvocation) but with a DIFFERENT stdin shape than Claude
// (conversationId / toolCall{name,args} / workspacePaths, and no hook_event_name
// — the event arrives as argv from the hooks.json command). This shim normalizes
// that into the same HookPayload the HookServer already consumes, so status,
// inbox-drain-on-Stop, and tool gating are reused UNCHANGED, then translates the
// server's Claude-shaped response back into agy's stdout contract (decision:
// allow|deny|block + a message). Scoped by AGENT_ID: a personal agy session
// (no AGENT_ID in env) is a no-op, so the global hooks.json never disturbs the
// user's own agy usage — only hive workers (spawned with AGENT_ID set) bridge.
// NOTE (agy bug, antigravity-cli#49): the loader reads ~/.gemini/antigravity-cli/
// hooks.json but the trigger reads ~/.gemini/config/hooks.json — we write BOTH.
export const AGY_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const event = process.argv[2] || 'Unknown';
const agentId = process.env.AGENT_ID || null;
const hookToken = process.env.HIVE_HOOK_TOKEN || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (!agentId || !sock) { process.exit(0); } // not a hive worker → ignore
  if (!hookToken) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (_) {} process.exit(0); }
  let agy = {};
  try { agy = JSON.parse(data || '{}'); } catch (_) {}
  const tc = agy.toolCall || {};
  const payload = {
    hook_event_name: event,
    agent_id: agentId,
    hook_token: hookToken,
    session_id: agy.conversationId,
    transcript_path: agy.transcriptPath,
    cwd: Array.isArray(agy.workspacePaths) ? agy.workspacePaths[0] : undefined,
    tool_name: tc.name,
    tool_input: tc.args,
    // agy's OWN terminal qualifier on Stop. The shim used to drop it, which is how a
    // mid-chain Stop looked exactly like the end of a turn. Only a real boolean is
    // forwarded - anything else stays undefined, which keeps the Claude reading.
    // Both spellings are read because only one of them has been measured.
    fully_idle: typeof agy.fullyIdle === 'boolean' ? agy.fullyIdle
      : (typeof agy.fully_idle === 'boolean' ? agy.fully_idle : undefined)
  };
  let resp = '';
  const done = () => {
    // Translate the HookServer's Claude-shaped reply into agy's contract. CRITICAL:
    // agy treats ANY object written to stdout as a decision and FAIL-CLOSES (an
    // empty/decision-less object = DENY). So emit JSON ONLY when there's a real
    // directive (deny/block/steer); otherwise write NOTHING — no output = allow.
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      // GTC M4 (15.5): a Stop-continue wake. agy's Stop continues the turn on 'continue' + reason.
      if (event === 'Stop' && r.decision === 'block') out = { decision: 'continue', reason: r.reason };
      else if (r.decision === 'block') out = { decision: 'block', reason: r.reason, stopReason: r.reason, systemMessage: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      else if (r.continue === false) out = { decision: 'block', stopReason: r.stopReason };
      // HEAVY-CPU-OPTIONS-191: a heavy command rewritten to run in its job: agy's own rewrite is an
      // allow with \`overwrite\` (the tool's new args), and any context rides along with it.
      else if (r.hookSpecificOutput && r.hookSpecificOutput.updatedInput && typeof r.hookSpecificOutput.updatedInput === 'object') {
        out = { decision: 'allow', overwrite: r.hookSpecificOutput.updatedInput };
        if (r.hookSpecificOutput.additionalContext) out.systemMessage = r.hookSpecificOutput.additionalContext;
      }
      // PreInvocation's documented output (agy hooks.md): injectSteps. A userMessage persists in
      // the conversation (an ephemeralMessage lasts one model call); an operator steer must stick.
      else if (event === 'PreInvocation' && r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) out = { injectSteps: [{ userMessage: r.hookSpecificOutput.additionalContext }] };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) out = { systemMessage: r.hookSpecificOutput.additionalContext };
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    // MAIL-PIPE-SHIM-CLOCK (1): how long this shim had been running when it sent its request (its
    // 5 s give-up timer starts here), so the server's on-time measure includes the time before
    // its own read of the request (a descheduled shim, a busy server).
    const t0 = Date.now();
    const c = net.createConnection(sock, () => { payload.shim_elapsed_ms = Date.now() - t0; c.write(JSON.stringify(payload) + '\\n'); });
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    // MAIL-PIPE-SHIM-CLOCK (a): at the give-up, first take what is already in the pipe (two loop
    // turns: the poll phase delivers it) and print it when it is a complete reply; else exit empty.
    const complete = () => { try { JSON.parse(resp); return resp.length > 0; } catch (_) { return false; } };
    const giveUp = (turns) => setImmediate(() => { if (complete()) done(); else if (turns > 0) giveUp(turns - 1); else process.exit(0); });
    setTimeout(() => giveUp(2), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

// ─── pi bridge extension (written to <agentDir>/.pi-agent/extensions/) ───────
// A bundled extension for Pi (earendil-works). Pi exposes a pi.on(event,…)
// lifecycle; this posts cth-hook-shaped payloads to HIVE_SOCK on tool_call /
// tool_result / agent_end and AUTO-APPROVES tool calls when the floor is in auto
// mode (HIVE_AUTO_APPROVE, gated by config.autoMode — Pam guardrail #5). The
// agent_end→Stop keeps the harness status in step (→ idle) so the renderer idle
// inbox-wake nudge can deliver mail. Fully wrapped so a wrong API guess can never
// break the spawn. LIVE-UNVERIFIED (Pi's exact extension surface needs BYOK keys).
export const PI_EXTENSION = `'use strict';
var net = require('node:net');
var SOCK = process.env.HIVE_SOCK;
var AGENT = process.env.AGENT_ID || null;
var HOOK_TOKEN = process.env.HIVE_HOOK_TOKEN || null;
if (SOCK && !HOOK_TOKEN) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (e) {} }
var AUTO = process.env.HIVE_AUTO_APPROVE === '1';
function post(payload) {
  try {
    if (!SOCK || !HOOK_TOKEN) return;
    if (payload.agent_id && payload.agent_id !== AGENT) payload.provider_agent_id = payload.agent_id;
    payload.agent_id = AGENT || payload.agent_id || null;
    payload.hook_token = HOOK_TOKEN;
    var c = net.createConnection(SOCK, function () { try { c.end(JSON.stringify(payload) + '\\n'); } catch (e) {} });
    c.on('error', function () {});
  } catch (e) {}
}
function register(pi) {
  if (!pi || typeof pi.on !== 'function') return false;
  try {
    pi.on('tool_call', function (ev) {
      post({ hook_event_name: 'PreToolUse', tool_name: ev && (ev.name || (ev.tool && ev.tool.name)), tool_input: ev && (ev.args || ev.input) });
      if (AUTO) { try { if (ev && typeof ev.approve === 'function') ev.approve(); } catch (e) {} return { approve: true }; }
      return undefined;
    });
    pi.on('tool_result', function (ev) { post({ hook_event_name: 'PostToolUse', tool_name: ev && (ev.name || (ev.tool && ev.tool.name)) }); });
    pi.on('agent_end', function () { post({ hook_event_name: 'Stop' }); });
    return true;
  } catch (e) { return false; }
}
try { if (typeof globalThis !== 'undefined' && globalThis.pi) register(globalThis.pi); } catch (e) {}
module.exports = function (pi) { return register(pi); };
module.exports.activate = function (pi) { return register(pi); };
module.exports.default = module.exports;
`;

// ─── opencode bridge plugin (written to <agentDir>/.opencode/plugin/) ────────
// A bundled plugin for OpenCode (anomalyco/opencode) — god Decision 1. OpenCode
// has no Claude-shaped Stop hook but its plugin API exposes a real session.idle
// event; this posts cth-hook-shaped payloads to HIVE_SOCK on tool.execute.before/
// after + session.idle. The session.idle→Stop keeps status in step (→ idle) so the
// renderer idle inbox-wake nudge delivers mail. ESM (OpenCode runs on Bun). Fully
// wrapped. LIVE-UNVERIFIED (plugin auto-load + session.idle firing need BYOK keys).
export const OPENCODE_PLUGIN = `import { createConnection } from 'node:net';
const SOCK = process.env.HIVE_SOCK;
const AGENT = process.env.AGENT_ID || null;
const HOOK_TOKEN = process.env.HIVE_HOOK_TOKEN || null;
if (SOCK && !HOOK_TOKEN) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (e) {} }
function post(payload) {
  try {
    if (!SOCK || !HOOK_TOKEN) return;
    if (payload.agent_id && payload.agent_id !== AGENT) payload.provider_agent_id = payload.agent_id;
    payload.agent_id = AGENT || payload.agent_id || null;
    payload.hook_token = HOOK_TOKEN;
    const c = createConnection(SOCK, () => { try { c.end(JSON.stringify(payload) + '\\n'); } catch (e) {} });
    c.on('error', () => {});
  } catch (e) {}
}
export const HiveBridge = async () => {
  return {
    event: async (input) => {
      try { if (input && input.event && input.event.type === 'session.idle') post({ hook_event_name: 'Stop' }); } catch (e) {}
    },
    'tool.execute.before': async (input) => {
      try { post({ hook_event_name: 'PreToolUse', tool_name: input && (input.tool || input.name) }); } catch (e) {}
    },
    'tool.execute.after': async (input) => {
      try { post({ hook_event_name: 'PostToolUse', tool_name: input && (input.tool || input.name) }); } catch (e) {}
    }
  };
};
export default HiveBridge;
`;

// ─── proxy-bridge sidecar (written to <hive>/bin/hive-proxy.cjs) ─────────────
// One per proxy-tier agent (qwen). A dependency-free, loopback-only reverse
// proxy: the agent's CLI is pointed at this (via ANTHROPIC_BASE_URL/OPENAI_BASE_URL),
// and it forwards every request to the user's real upstream UNCHANGED (headers,
// body, streaming). It TEES each response to synthesize the same HIVE_SOCK payloads
// the hook shims emit — Status (context gauge), PostToolUse (breaker), Stop (idle
// drain), and the new CostSample (cost ledger) — so a hookless CLI becomes a hive
// citizen. NEVER logs bodies or keys; the captured body is parsed in-memory and
// dropped. Idle is heuristic: a turn that ends with no tool call and no new request
// within an ~800ms debounce → Stop (a new request cancels it).
export const PROXY_BRIDGE_SHIM = `#!/usr/bin/env node
'use strict';
const http = require('http');
const https = require('https');
const net = require('net');
const { URL } = require('url');

const SOCK = process.env.HIVE_SOCK;
const AGENT_ID = process.env.AGENT_ID || null;
const HOOK_TOKEN = process.env.HIVE_HOOK_TOKEN || null;
if (SOCK && !HOOK_TOKEN) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (e) {} }
const UPSTREAM = process.env.UPSTREAM_BASE_URL || '';
const SESSION = process.env.HIVE_PROXY_SESSION || null;
const API = process.env.HIVE_PROXY_API === 'anthropic' ? 'anthropic' : 'openai';

function trimSlash(s) { while (s.length && s.charAt(s.length - 1) === '/') s = s.slice(0, -1); return s; }

// Per-model context-window size for the Status gauge; fallback 200k.
function ctxSize(model) {
  const m = String(model || '').toLowerCase();
  if (m.indexOf('[1m]') !== -1 || m.indexOf('-1m') !== -1) return 1000000;
  if (m.indexOf('claude') !== -1) return 200000;
  if (m.indexOf('gpt-4o') !== -1 || m.indexOf('gpt-4.1') !== -1 || m.indexOf('o1') !== -1 || m.indexOf('o3') !== -1) return 128000;
  if (m.indexOf('qwen') !== -1) return 262144;
  return 200000;
}

// Fire-and-forget emit of a shim-shaped payload to the hive socket. Never throws.
function emit(payload) {
  if (!SOCK || !HOOK_TOKEN) return;
  try {
    payload.hook_token = HOOK_TOKEN;
    const c = net.createConnection(SOCK, function () { c.end(JSON.stringify(payload) + '\\n'); });
    c.on('error', function () {});
  } catch (e) {}
}

let stopTimer = null;
function armStop() {
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = setTimeout(function () {
    stopTimer = null;
    emit({ hook_event_name: 'Stop', agent_id: AGENT_ID, session_id: SESSION });
  }, 800);
  if (stopTimer.unref) stopTimer.unref();
}
function cancelStop() { if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; } }

function safeArgs(s) {
  if (s == null) return {};
  if (typeof s === 'object') return s;
  try { return JSON.parse(s); } catch (e) { return { _raw: String(s).slice(0, 500) }; }
}

// Parse a completed response (single JSON or an SSE stream) and synthesize events.
function parseAndEmit(bodyStr, isSse) {
  const objs = [];
  if (isSse) {
    const lines = bodyStr.split('\\n');
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const idx = ln.indexOf('data:');
      if (idx === -1) continue;
      const data = ln.slice(idx + 5).trim();
      if (!data || data === '[DONE]') continue;
      try { objs.push(JSON.parse(data)); } catch (e) {}
    }
  } else {
    try { objs.push(JSON.parse(bodyStr)); } catch (e) {}
  }
  if (!objs.length) { armStop(); return; }

  let model = null, input = 0, output = 0, cacheRead = 0, cacheCreation = 0, cacheCreation5m = 0, cacheCreation1h = 0, sawUsage = false;
  const toolCalls = [];
  const oaiTools = {}; // accumulate streaming openai tool_calls by index

  for (let i = 0; i < objs.length; i++) {
    const o = objs[i];
    if (!o || typeof o !== 'object') continue;
    if (o.model) model = o.model;
    if (API === 'anthropic') {
      if (o.type === 'message_start' && o.message) {
        if (o.message.model) model = o.message.model;
        const u = o.message.usage || {};
        input += u.input_tokens || 0;
        cacheRead += u.cache_read_input_tokens || 0;
        cacheCreation += u.cache_creation_input_tokens || 0;
        cacheCreation5m += u.cache_creation?.ephemeral_5m_input_tokens || 0;
        cacheCreation1h += u.cache_creation?.ephemeral_1h_input_tokens || 0;
        sawUsage = true;
      } else if (o.type === 'message_delta' && o.usage) {
        output += o.usage.output_tokens || 0;
        sawUsage = true;
      } else if (o.type === 'content_block_start' && o.content_block && o.content_block.type === 'tool_use') {
        toolCalls.push({ name: o.content_block.name, input: o.content_block.input || {} });
      } else if (o.usage && !o.type) {
        // non-streaming full message body
        const u = o.usage;
        input += u.input_tokens || 0;
        output += u.output_tokens || 0;
        cacheRead += u.cache_read_input_tokens || 0;
        cacheCreation += u.cache_creation_input_tokens || 0;
        cacheCreation5m += u.cache_creation?.ephemeral_5m_input_tokens || 0;
        cacheCreation1h += u.cache_creation?.ephemeral_1h_input_tokens || 0;
        sawUsage = true;
      }
      if (Array.isArray(o.content)) {
        for (let j = 0; j < o.content.length; j++) {
          const blk = o.content[j];
          if (blk && blk.type === 'tool_use') toolCalls.push({ name: blk.name, input: blk.input || {} });
        }
      }
    } else {
      if (o.usage) {
        const u = o.usage;
        input += u.prompt_tokens || 0;
        output += u.completion_tokens || 0;
        if (u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens) cacheRead += u.prompt_tokens_details.cached_tokens;
        sawUsage = true;
      }
      const choices = o.choices || [];
      for (let c = 0; c < choices.length; c++) {
        const ch = choices[c];
        if (!ch) continue;
        if (ch.message && Array.isArray(ch.message.tool_calls)) {
          for (let t = 0; t < ch.message.tool_calls.length; t++) {
            const tc = ch.message.tool_calls[t];
            if (tc && tc.function) toolCalls.push({ name: tc.function.name, input: safeArgs(tc.function.arguments) });
          }
        }
        if (ch.delta && Array.isArray(ch.delta.tool_calls)) {
          for (let t = 0; t < ch.delta.tool_calls.length; t++) {
            const tc = ch.delta.tool_calls[t];
            if (!tc) continue;
            const k = (tc.index != null ? tc.index : t);
            if (!oaiTools[k]) oaiTools[k] = { name: null, args: '' };
            if (tc.function) {
              if (tc.function.name) oaiTools[k].name = tc.function.name;
              if (tc.function.arguments) oaiTools[k].args += tc.function.arguments;
            }
          }
        }
      }
    }
  }
  const keys = Object.keys(oaiTools);
  for (let i = 0; i < keys.length; i++) {
    const t = oaiTools[keys[i]];
    if (t.name) toolCalls.push({ name: t.name, input: safeArgs(t.args) });
  }

  if (sawUsage) {
    emit({ hook_event_name: 'Status', agent_id: AGENT_ID, context_window: { total_input_tokens: input + cacheRead + cacheCreation, context_window_size: ctxSize(model) } });
    emit({ hook_event_name: 'CostSample', agent_id: AGENT_ID, session_id: SESSION, model: model, input: input, output: output, cache_read: cacheRead, cache_creation: cacheCreation, cache_creation_5m: cacheCreation5m, cache_creation_1h: cacheCreation1h });
  }
  if (toolCalls.length) {
    cancelStop(); // a tool call means the turn continues
    for (let i = 0; i < toolCalls.length; i++) {
      emit({ hook_event_name: 'PostToolUse', agent_id: AGENT_ID, session_id: SESSION, tool_name: toolCalls[i].name, tool_input: toolCalls[i].input });
    }
  } else {
    armStop();
  }
}

let upstreamUrl = null;
try { upstreamUrl = new URL(UPSTREAM); } catch (e) {}

const server = http.createServer(function (req, res) {
  cancelStop(); // a new request means the turn is still going
  if (!upstreamUrl) { res.statusCode = 502; res.end('proxy: no upstream'); return; }
  let target;
  try { target = new URL(trimSlash(UPSTREAM) + req.url); } catch (e) { res.statusCode = 502; res.end('proxy: bad url'); return; }
  const isHttps = target.protocol === 'https:';
  const lib = isHttps ? https : http;
  const headers = Object.assign({}, req.headers);
  headers.host = target.host;
  // Ask upstream for plaintext so the tee can parse SSE/JSON reliably; the client
  // gets uncompressed bytes (loopback — negligible) and no content-encoding to undo.
  delete headers['accept-encoding'];
  const opts = {
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (isHttps ? 443 : 80),
    method: req.method,
    path: target.pathname + target.search,
    headers: headers
  };
  const upReq = lib.request(opts, function (upRes) {
    res.writeHead(upRes.statusCode || 502, upRes.headers);
    const ct = String((upRes.headers['content-type'] || ''));
    const wantParse = ct.indexOf('json') !== -1 || ct.indexOf('event-stream') !== -1;
    const isSse = ct.indexOf('event-stream') !== -1;
    const chunks = [];
    let total = 0;
    upRes.on('data', function (chunk) {
      res.write(chunk); // stream straight through to the CLI
      if (wantParse && total < 4194304) { chunks.push(chunk); total += chunk.length; }
    });
    upRes.on('end', function () {
      res.end();
      if (wantParse && chunks.length) {
        try { parseAndEmit(Buffer.concat(chunks).toString('utf8'), isSse); } catch (e) {}
      }
    });
    upRes.on('error', function () { try { res.end(); } catch (e) {} });
  });
  upReq.on('error', function () { try { res.statusCode = 502; res.end('proxy: upstream error'); } catch (e) {} });
  req.pipe(upReq);
});

server.on('error', function () {
  try { process.stdout.write(JSON.stringify({ port: 0 }) + '\\n'); } catch (e) {}
  process.exit(0);
});
server.listen(0, '127.0.0.1', function () {
  const addr = server.address();
  const port = (addr && typeof addr === 'object') ? addr.port : 0;
  try { process.stdout.write(JSON.stringify({ port: port }) + '\\n'); } catch (e) {}
});
`;

// Official Gemini CLI bridge. Gemini already sends snake_case payload fields;
// normalize its event names, then translate HookServer decisions back into
// Gemini's documented hook output contract.
export const GEMINI_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const agentId = process.env.AGENT_ID || null;
const hookToken = process.env.HIVE_HOOK_TOKEN || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (agentId && sock && !hookToken) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (_) {} }
  if (!agentId || !sock || !hookToken) { process.exit(0); }
  let gemini = {};
  try { gemini = JSON.parse(data || '{}'); } catch (_) {}
  const names = {
    SessionStart: 'SessionStart',
    BeforeAgent: 'UserPromptSubmit',
    BeforeTool: 'PreToolUse',
    AfterTool: 'PostToolUse',
    AfterAgent: 'Stop'
  };
  const payload = {
    ...gemini,
    hook_event_name: names[gemini.hook_event_name] || gemini.hook_event_name || 'Unknown',
    agent_id: agentId,
    hook_token: hookToken
  };
  let resp = '';
  const done = () => {
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      if (r.continue === false) out = { continue: false, stopReason: r.stopReason };
      else if (r.decision === 'block') out = { decision: 'deny', reason: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') {
        out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      } else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) {
        out = { hookSpecificOutput: { additionalContext: r.hookSpecificOutput.additionalContext } };
      }
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    // MAIL-PIPE-SHIM-CLOCK (1): how long this shim had been running when it sent its request (its
    // 5 s give-up timer starts here), so the server's on-time measure includes the time before
    // its own read of the request (a descheduled shim, a busy server).
    const t0 = Date.now();
    const c = net.createConnection(sock, () => { payload.shim_elapsed_ms = Date.now() - t0; c.write(JSON.stringify(payload) + '\\n'); });
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    // MAIL-PIPE-SHIM-CLOCK (a): at the give-up, first take what is already in the pipe (two loop
    // turns: the poll phase delivers it) and print it when it is a complete reply; else exit empty.
    const complete = () => { try { JSON.parse(resp); return resp.length > 0; } catch (_) { return false; } };
    const giveUp = (turns) => setImmediate(() => { if (complete()) done(); else if (turns > 0) giveUp(turns - 1); else process.exit(0); });
    setTimeout(() => giveUp(2), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

// ─── grok-hook shim (written to <hive>/bin/grok-hook.cjs) ───────────────────
// Grok's lifecycle events and decisions are Claude-compatible, but the wire
// payload is camelCase and uses snake_case event values. Normalize the input for
// HookServer and translate its Claude-style permission denial into Grok's direct
// decision form. Scoped by AGENT_ID so the trusted global hook is inert outside
// Munder-spawned workers.
export const GROK_HOOK_SHIM = `#!/usr/bin/env node
'use strict';
const net = require('net');
const agentId = process.env.AGENT_ID || null;
const hookToken = process.env.HIVE_HOOK_TOKEN || null;
let data = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { data += d; });
process.stdin.on('end', () => {
  const sock = process.env.HIVE_SOCK;
  if (agentId && sock && !hookToken) { try { process.stderr.write('[munder] missing HIVE_HOOK_TOKEN\\n'); } catch (_) {} }
  if (!agentId || !sock || !hookToken) { process.exit(0); }
  let grok = {};
  try { grok = JSON.parse(data || '{}'); } catch (_) {}
  const names = {
    pre_tool_use: 'PreToolUse',
    post_tool_use: 'PostToolUse',
    post_tool_use_failure: 'PostToolUseFailure',
    permission_denied: 'PermissionDenied',
    stop: 'Stop',
    stop_failure: 'StopFailure',
    session_start: 'SessionStart',
    session_end: 'SessionEnd',
    user_prompt_submit: 'UserPromptSubmit',
    notification: 'Notification',
    subagent_start: 'SubagentStart',
    subagent_stop: 'SubagentStop',
    pre_compact: 'PreCompact',
    post_compact: 'PostCompact'
  };
  const payload = {
    hook_event_name: names[grok.hookEventName] || grok.hookEventName || 'Unknown',
    agent_id: agentId,
    hook_token: hookToken,
    session_id: grok.sessionId,
    cwd: grok.cwd || grok.workspaceRoot,
    tool_name: grok.toolName,
    tool_input: grok.toolInput,
    stop_hook_active: grok.stopHookActive,
    prompt: grok.prompt,
    source: grok.source,
    notification_type: grok.notificationType,
    message: grok.message
  };
  let resp = '';
  const done = () => {
    let out = null;
    try {
      const r = JSON.parse(resp || '{}');
      if (r.continue === false) out = { continue: false, stopReason: r.stopReason };
      else if (r.decision === 'block') out = { decision: 'block', reason: r.reason };
      else if (r.hookSpecificOutput && r.hookSpecificOutput.permissionDecision === 'deny') {
        out = { decision: 'deny', reason: r.hookSpecificOutput.permissionDecisionReason };
      } else if (r.hookSpecificOutput && r.hookSpecificOutput.additionalContext) {
        out = r;
      }
    } catch (_) {}
    if (out) { try { process.stdout.write(JSON.stringify(out)); } catch (_) {} }
    process.exit(0);
  };
  try {
    // MAIL-PIPE-SHIM-CLOCK (1): how long this shim had been running when it sent its request (its
    // 5 s give-up timer starts here), so the server's on-time measure includes the time before
    // its own read of the request (a descheduled shim, a busy server).
    const t0 = Date.now();
    const c = net.createConnection(sock, () => { payload.shim_elapsed_ms = Date.now() - t0; c.write(JSON.stringify(payload) + '\\n'); });
    c.setEncoding('utf8');
    c.on('data', (d) => { resp += d; });
    c.on('end', done);
    c.on('error', () => process.exit(0));
    // MAIL-PIPE-SHIM-CLOCK (a): at the give-up, first take what is already in the pipe (two loop
    // turns: the poll phase delivers it) and print it when it is a complete reply; else exit empty.
    const complete = () => { try { JSON.parse(resp); return resp.length > 0; } catch (_) { return false; } };
    const giveUp = (turns) => setImmediate(() => { if (complete()) done(); else if (turns > 0) giveUp(turns - 1); else process.exit(0); });
    setTimeout(() => giveUp(2), 5000).unref();
  } catch (_) { process.exit(0); }
});
`;

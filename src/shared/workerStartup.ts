/**
 * NEWFLOOR-STARTUP-MAIL-109: a freshly hired worker gets one start-up prompt, the way god gets
 * its orientation (shared/godOrientation.ts).
 *
 * Until 1.1.108 only a fresh Claude god got a first turn. A Claude worker's protocol is its
 * system prompt and a Codex worker's is its developer_instructions, so both came up idle and
 * nothing asked them to act: the hire briefing (`<goal>`, with its first-turn instructions) is
 * hook context only, and context starts no turn. On floor C:/Brain (2026-12-01) five workers sat
 * idle until god typed a text of its own into each terminal.
 *
 * So main appends this prompt as the CLI's initial prompt (`claude [options] [prompt]`,
 * `codex [OPTIONS] [PROMPT]`), after a `--` end-of-options marker, ONLY when this spawn's own
 * resume decision is fresh. Nothing persists it: a resumed worker is never prompted again.
 *
 * Pure: the text and the args transform.
 */

const STARTUP_HEAD = "You're online as ";
const STARTUP_LEAD = ', a worker on the Guppy hive. Start now:';

const STARTUP_STEPS = [
  '1. Follow your start-up instructions: run `memory wake-up`, then handle any hive mail delivered to you.',
  '2. If your context has a <goal> block, that is your briefing: read it and do what it says to do first (for example its FIRST TURN).',
  '3. With no mail and no briefing task, say in one line that you are ready and wait for hive mail. Do not invent work.'
].join('\n');

/** The providers whose worker starts with no user turn and takes an initial prompt on argv. */
export type WorkerStartupProvider = 'claude' | 'codex';

/** A worker's start-up prompt under its display name. */
export function workerStartupPrompt(name: string): string {
  const n = name.replace(/[\r\n]+/g, ' ').trim() || 'a new agent';
  return `${STARTUP_HEAD}${n}${STARTUP_LEAD}\n${STARTUP_STEPS}`;
}

/** True for a start-up prompt under any name (what an earlier pass may have put on argv). */
function isWorkerStartup(text: string | undefined): boolean {
  if (typeof text !== 'string' || !text.startsWith(STARTUP_HEAD)) return false;
  const nl = text.indexOf('\n');
  return nl > 0 && text.slice(0, nl).endsWith(STARTUP_LEAD) && text.slice(nl + 1) === STARTUP_STEPS;
}

// A command line the Human wrote to continue a conversation, or to run without a chat box.
const CLAUDE_OWN_SESSION_FLAGS: ReadonlySet<string> = new Set(['--resume', '-r', '--continue', '-c', '--print', '-p']);

/** True when the command line itself already decides the first turn: a resume or a
 *  non-interactive run (Claude flags), a subcommand or a prompt of the Human's own (a leading
 *  positional for Codex), or a `--` positional that is not ours. */
function ownsFirstTurn(args: readonly string[], provider: WorkerStartupProvider): boolean {
  if (args.includes('--')) return true;
  if (provider === 'claude') return args.some((a) => CLAUDE_OWN_SESSION_FLAGS.has(a));
  return args.length > 0 && !args[0].startsWith('-');
}

/**
 * A worker's args for this spawn: any start-up prompt an earlier pass put there is removed (the
 * install relaunch re-runs the spawn with the args it already built), then, when `fresh` and the
 * command line does not already decide the first turn, `--` and the prompt go LAST. Never mutates
 * `args`.
 */
export function withWorkerStartupArg(
  args: readonly string[],
  o: { fresh: boolean; name: string; provider: WorkerStartupProvider }
): { args: string[]; onArgv: boolean } {
  const out = [...args];
  for (let i = out.indexOf('--'); i >= 0; i = out.indexOf('--', i)) {
    if (isWorkerStartup(out[i + 1])) out.splice(i, 2);
    else i += 1;
  }
  if (!o.fresh || ownsFirstTurn(out, o.provider)) return { args: out, onArgv: false };
  out.push('--', workerStartupPrompt(o.name));
  return { args: out, onArgv: true };
}

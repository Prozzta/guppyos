/**
 * NEWFLOOR-STARTUP-MAIL-109 (B): the standing goal (hire Briefing) a hook reads.
 *
 * The roster on disk (roster.json) was the only source, and the renderer writes it on a 500 ms
 * debounce after it adds the agent. Claude fires SessionStart about as long after the spawn, so
 * the hook raced the write: on floor C:/Brain (2026-12-01) the roster first held each new worker
 * within 15 ms of its SessionStart, before or after. A lost race is a session that starts with
 * no briefing.
 *
 * Now the goal also travels in the spawn options and main keeps it here. The roster stays the
 * authority once it lists the agent (an Edit Agent save, or a cleared goal, lands there); until
 * then the goal the spawn carried answers.
 */

/** Same cap as a hire file's goal (shared/hire.ts). */
export const STANDING_GOAL_MAX = 4000;

/** The goal a spawn carried, cleaned; null for none. */
export function spawnGoalOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.trim();
  return t ? t.slice(0, STANDING_GOAL_MAX) : null;
}

export class StandingGoals {
  private readonly held = new Map<string, string>();

  /** `readRosterAgents` returns the roster's `agents` array as read from disk, or null. */
  constructor(private readonly readRosterAgents: () => unknown) {}

  /** Called at every spawn, before the process starts: the goal that spawn carried (or none). */
  noteSpawn(agentId: string, raw: unknown): void {
    const goal = spawnGoalOf(raw);
    if (goal) this.held.set(agentId, goal);
    else this.held.delete(agentId);
  }

  get(agentId: string): string | null {
    const agents = this.readRosterAgents();
    if (Array.isArray(agents)) {
      for (const entry of agents) {
        if (!entry || typeof entry !== 'object') continue;
        const a = entry as { id?: unknown; goal?: unknown };
        if (a.id !== agentId) continue;
        return typeof a.goal === 'string' && a.goal.trim() ? a.goal.trim() : null;
      }
    }
    return this.held.get(agentId) ?? null;
  }
}

/** BoardActions: the board's writes, each ending by dropping the kept snapshot (ADR-11). */
import { agentId } from '@once-upon-a-diff/terms/ids';
import path from 'node:path';
import { readSettings } from '@once-upon-a-diff/foundation/settings';
import { REPO_RE, canonicalCasing, typedRepoNote } from '@once-upon-a-diff/foundation/repos';
import { lastActivity } from '@once-upon-a-diff/state/records/agents/ledger';
import { dropRunsProblem } from '@once-upon-a-diff/state/queues/backlog/phase';
import { readAgents } from '@once-upon-a-diff/state/records/agents/read';
import { finishRun } from '@once-upon-a-diff/core/features/runs/service';
import { markFinished } from '@once-upon-a-diff/adapters/stores/finished-agents';
import { SubagentLiveness } from '@once-upon-a-diff/adapters/claude-sessions/subagent-liveness';
import { BacklogStore } from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import type {
  AddInput,
  EditInput,
  MoveTo,
} from '@once-upon-a-diff/state/queues/backlog/backlog/index';
import type { BoardVoiceLine } from '@once-upon-a-diff/contracts/types';
import type { BacklogItem } from '@once-upon-a-diff/state/queues/backlog/types';
import { WorktreeScanner, workingIn } from '../worktrees/worktrees.ts';
import { cleanWorktree } from '../worktrees/worktree-clean.ts';
import type { CleanResult } from '../worktrees/worktree-clean.ts';
import {
  forgetProbes,
  phoneReady,
  rememberVoiceState,
  runVoiceCtl,
  type CtlResult,
  type PhoneCommand,
  type VoiceCommand,
  VoiceCtlError,
  voiceLinesNow,
  isVoiceSession,
} from '@once-upon-a-diff/adapters/larmor';
import { Listening } from '@once-upon-a-diff/core/features/listeners/service';
import { BoardError } from '@once-upon-a-diff/foundation/errors';
import { isFinished } from '../stages/agents.ts';
import { prOfFacts } from '../stages/worktrees.ts';
import { endDeadRuns } from '../stages/dead-runs.ts';
import { liveSessions } from '@once-upon-a-diff/adapters/claude-sessions/live-sessions';
import { type PrWatcher } from '../stages/pr-watcher.ts';
import { isListed } from '@once-upon-a-diff/state/queues/backlog/card-state';

/**
 * Why Finish was refused, for the alert the page shows (it has no CLI beside it). A waiting critic of a card has no
 * findings count to record, and the board will not invent one: a null count reads as a pass.
 */
function finishRefusal(agent: { name: string }, err: Error): string {
  return /findings count/.test(err.message)
    ? `${agent.name} is a critic on a card and has no findings count, so finishing it would read as a pass: run \`once-upon agent finish ${agent.name} --findings N\` (N is 0 if it found none)`
    : err.message;
}

/** What the board's actions need of the Board: its stores, its clock and the way to drop the kept snapshot. */
export interface ActionContext {
  home: string;
  backlog: BacklogStore;
  scanner: WorktreeScanner;
  review: PrWatcher;
  liveness: SubagentLiveness;
  now(): Date;
  invalidate(): void;
}

/** The board's actions: what a click on the page writes (backlog cards, voice and phone, worktree cleanup, Finish, Stop listening). */
export class BoardActions {
  private ctx: ActionContext;

  /** a voice_ctl call (phone, start or stop) is running */
  private phoneBusy = false;

  /** a voice_ctl pause or resume is running */
  private pauseBusy = false;

  constructor(ctx: ActionContext) {
    this.ctx = ctx;
  }

  /** Adds a backlog item (a page's Add), and drops the kept snapshot so the card shows on the next poll. */
  addBacklog(input: AddInput): BacklogItem {
    const item = this.ctx.backlog.add({ ...input, repo: this.cardRepoOf(input.repo) });
    this.ctx.invalidate();
    return item;
  }

  /** A typed repo in the casing the other cards use (a form's `everfi/x` is stored as `EverFi/x`), as the CLI does. */
  private cardRepoOf<T extends string | null | undefined>(repo: T): T | string | null {
    return repo
      ? canonicalCasing(repo, { cardRepos: this.ctx.backlog.listed().map((item) => item.repo) })
      : repo;
  }

  /** Moves a backlog item (a card dragged, or its up and down buttons). */
  moveBacklog(id: string, where: MoveTo, who: string): BacklogItem {
    const item = this.ctx.backlog.move(id, where, who);
    this.ctx.invalidate();
    return item;
  }

  /** Edits an open backlog item's title, note or repo (a card's Edit). */
  editBacklog(id: string, input: EditInput, who: string): BacklogItem {
    const item = this.ctx.backlog.edit(id, { ...input, repo: this.cardRepoOf(input.repo) }, who);
    this.ctx.invalidate();
    return item;
  }

  /** Why a repo typed in a card's Edit looks wrong, or null. It only warns: the edit is saved either way (ADR-25's flip refuses). */
  typedRepoNote(repo: string): string | null {
    return typedRepoNote(this.ctx.home, repo, {
      cardRepos: this.ctx.backlog.listed().map((item) => item.repo),
    });
  }

  /** Puts an open backlog item in the Someday section, or back (a card's Someday button). The registry says whether its run is open. */
  somedayBacklog(id: string, aside: boolean, who: string): BacklogItem {
    const { agents } = readAgents(this.ctx.home);
    const item = this.ctx.backlog.someday(id, aside, who, agents);
    this.ctx.invalidate();
    return item;
  }

  /** Puts an open or started backlog item on hold with an optional reason, or releases it (a card's Hold / Release). The store refuses a closed card. */
  holdBacklog(id: string, held: boolean, reason: string | null, who: string): BacklogItem {
    const item = this.ctx.backlog.hold(id, held, who, reason);
    this.ctx.invalidate();
    return item;
  }

  /** Drops a backlog item (a card's Drop). A card with an open run is refused: it would be left on no card (`backlog drop --into`). */
  dropBacklog(id: string, who: string): BacklogItem {
    const problem = dropRunsProblem({ id }, readAgents(this.ctx.home).agents);
    if (problem) {
      throw new Error(problem);
    }
    const item = this.ctx.backlog.drop(id, who);
    this.ctx.invalidate();
    return item;
  }

  /**
   * Pause or resume voice from the board, through Larmor's voice_ctl (the menu bar's Pause and Resume). Larmor refuses to
   * pause when voice is not on (a 409 with its reason); resuming is always fine.
   */
  async setVoicePaused(paused: boolean): Promise<void> {
    await this.askLarmor(paused ? 'pause' : 'resume');
  }

  /** The voice session's lines as of now, for the voice panel's own short poll (no board build). [] when Larmor is not set; 400 for a bad id, 404 when it is not the pinned session. */
  async voiceLinesNow(session: string): Promise<BoardVoiceLine[]> {
    if (!isVoiceSession(session)) {
      throw new BoardError(400, 'session must be a session id');
    }
    const { larmorDir } = readSettings(this.ctx.home).board;
    if (!larmorDir) {
      return [];
    }
    const lines = await voiceLinesNow(larmorDir, session).catch(() => []);
    if (!lines) {
      throw new BoardError(404, 'not the pinned voice session');
    }
    return lines;
  }

  /**
   * Turn phone mode on or off from the board, and stop the phone bridge, by asking Larmor's voice_ctl (it makes the checks
   * the menu bar makes, writes or removes the `away` file and starts or stops larmor_phone.py). Phone mode can turn on with voice off too. Larmor may refuse (not paired, firewall, another network): that is a 409 carrying its reason.
   * After bridge-stop voice_ctl waits up to 3 s for the bridge to be gone, so the bridge it reports is the real one.
   */
  async setPhone(command: PhoneCommand): Promise<{ on: boolean; bridge: boolean }> {
    const { result } = await this.askLarmor(command);
    return { on: result.away, bridge: result.bridge };
  }

  /**
   * Start voice from the board: Larmor's voice_ctl `start` types /larmor into the session's tab (the last voice session when
   * none is given) and waits for voice to come on in it. Larmor makes every check (voice already on, engine not ready, the
   * session busy or gone, no iTerm) and its reason comes back as a 409. Takes up to about 30 s.
   */
  async startVoice(session?: string): Promise<{ voice: boolean }> {
    if (session !== undefined && !/^[A-Za-z0-9._]/.test(session)) {
      throw new BoardError(400, 'session must be a session id');
    }
    const { result } = await this.askLarmor('start', session);
    return { voice: result.voiceOn };
  }

  /** Stop voice from the board: Larmor's voice_ctl `stop`, the menu bar's Stop voice. Takes up to about 3 s. */
  async stopVoice(): Promise<{ voice: boolean }> {
    const { result } = await this.askLarmor('stop');
    return { voice: result.voiceOn };
  }

  /**
   * One voice_ctl call at a time (a second while phone-on waits for the bridge would undo it). Pause and Resume are quick and
   * independent of the slow commands, so they have a guard of their own and work while a Start or a phone action runs.
   */
  private async askLarmor(command: VoiceCommand, session?: string): Promise<{ result: CtlResult }> {
    const board = readSettings(this.ctx.home).board;
    if (!board.larmorDir) {
      throw new BoardError(400, 'board_larmor_dir is needed for the voice and phone buttons');
    }
    if (!phoneReady(board.larmorDir)) {
      throw new BoardError(
        400,
        `${board.larmorDir} has no .venv-app/bin/python and app/voice_ctl.py to run`,
      );
    }
    const pausing = command === 'pause' || command === 'resume';
    if (pausing ? this.pauseBusy : this.phoneBusy) {
      throw new BoardError(409, 'Larmor is still working on the last voice or phone request');
    }
    if (pausing) {
      this.pauseBusy = true;
    } else {
      this.phoneBusy = true;
    }
    try {
      const result = await runVoiceCtl(board.larmorDir, command, session).catch((err: unknown) => {
        forgetProbes(); // no result to keep: the next build asks voice_ctl itself
        throw err instanceof VoiceCtlError ? new BoardError(502, err.message) : err;
      });
      // its state is read after the command ran, a refusal included: the next build uses it
      rememberVoiceState(board.larmorDir, result);
      if (!result.ok) {
        throw new BoardError(409, result.why || `Larmor would not do ${command}`);
      }
      return { result };
    } finally {
      if (pausing) {
        this.pauseBusy = false;
      } else {
        this.phoneBusy = false;
      }
      this.ctx.invalidate();
    }
  }

  /**
   * Clean up a worktree on the page's click (worktree-clean.ts has the checks). Who works in it is looked at now, from the
   * session registry and the agent registry, not from the last snapshot.
   */
  async cleanWorktree(dir: string, ack: string[], seen: string[] = []): Promise<CleanResult> {
    const settings = readSettings(this.ctx.home).board;
    if (!settings.worktrees) {
      throw new BoardError(404, 'the board does not show worktrees');
    }
    const clock = () => this.ctx.now().getTime();
    const result = await cleanWorktree({
      scanner: this.ctx.scanner,
      dir,
      ack,
      seen,
      home: this.ctx.home,
      keepBranches: settings.keepBranches,
      now: clock,
      contextOf: async (facts) => {
        const sessions = (await liveSessions(settings.sessionsDir)).map((session) => ({
          id: session.session,
          title: session.name ?? path.basename(session.cwd),
          cwd: session.cwd,
        }));
        const { agents } = readAgents(this.ctx.home);
        return {
          inUse: workingIn(facts.path, sessions, agents, facts),
          pr: prOfFacts(this.ctx.review, facts, clock()),
        };
      },
    });
    this.ctx.invalidate();
    return result;
  }

  /**
   * A finished agent's card's Finish: the card leaves the board now, and comes back only if the agent does something more
   * (a later event or beat). The agent is looked up in the registry again, never taken from the page. One still waiting
   * on a question is finished through the registry (which writes its `[done]` ledger line when the settings name a
   * ledger); one that is done, failed or stopped needs nothing. A working agent, or one parked on your story review, is
   * refused.
   */
  finishAgent(sid: string, name: string): { ledger: boolean } {
    const now = this.ctx.now();
    // the agents as the board shows them: a run the liveness rule shows dead is finished here too (the last build's answer)
    const agents = endDeadRuns(
      readAgents(this.ctx.home).agents,
      this.ctx.liveness.lastAnswer(),
      now.getTime(),
    );
    const agent = agents.find((one) => one.sid === sid && one.name === name);
    if (!agent) {
      throw new BoardError(404, 'no registered agent with that sid and name');
    }
    if (agent.review) {
      throw new BoardError(409, 'that agent is parked on your story review: approve the story');
    }
    const open = agent.state === 'waiting';
    if (!open && !isFinished(agent)) {
      throw new BoardError(409, 'that agent is still working');
    }
    // closed by an event, which writes its own ledger line when the settings name a ledger
    if (open) {
      try {
        // the ledger line only: the board has never written a progress line. A carded critic still needs its findings count
        finishRun(
          this.ctx.home,
          name,
          { sid, outcome: 'finished from the board', by: 'board', at: now },
          { mirror: 'ledger' },
        );
      } catch (err) {
        throw new BoardError(409, finishRefusal(agent, err as Error));
      }
    }
    // the click counts as at least the agent's latest line, which may be ahead of this clock (a wrong zone, a typo), so the card goes either way
    const latest = lastActivity(agent)?.getTime() ?? 0;
    markFinished(this.ctx.home, agentId(sid, name), Math.max(now.getTime(), latest));
    // an agent's card's other finished runs (a critic of the work) are on this card: Finish clears the piece of work, not one run of it
    const own = agent.card
      ? this.ctx.backlog.items().find((one) => one.id === agent.card)
      : undefined;
    if (own && !isListed(own)) {
      for (const other of agents) {
        if (other !== agent && other.card === agent.card && isFinished(other)) {
          const seen = lastActivity(other)?.getTime() ?? 0;
          markFinished(
            this.ctx.home,
            agentId(other.sid, other.name),
            Math.max(now.getTime(), seen),
          );
        }
      }
    }
    this.ctx.invalidate();
    return { ledger: open };
  }

  /** The board's Stop listening: every `wait --repo` for the repo ends on its next look, within a couple of seconds. */
  stopListening(repo: string): void {
    if (!REPO_RE.test(repo)) {
      throw new BoardError(400, 'a repo (owner/name) is needed');
    }
    new Listening(this.ctx.home).stop(repo);
    this.ctx.invalidate();
  }
}

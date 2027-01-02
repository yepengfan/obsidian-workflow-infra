import type { DeepDiveResult } from './deep-dives.js';
import type { ConceptObservation } from './design-profile.js';
import type { CoverageTable, ExaminedAnswer, ExaminedResult } from './examined-results.js';
import type { CriterionResult, PassCriterion } from './srs/criteria.js';
import type { PracticeDomain } from './practice-domains.js';
import type { SubmittedPoint } from './sd-blocks.js';
import type { HistoryEntry, PracticeRecord } from './srs/history.js';
import type { MistakeNote, OpenPoint } from './srs/mistakes.js';
import type { PullForwardResult } from './srs/review-items.js';

/**
 * The extension contract between the generic practice service and a practice
 * module with rules of its own. The service calls a hook only for the
 * module's domain and runs the module's configuration guard first; a module
 * without a hook keeps the generic behavior. Modules are wired in
 * `practice-modules.ts`, so adding one never edits the service.
 */
export interface PracticeModule {
  /** Checks the module's own data, beyond its configuration, before it is offered. */
  check?(): Promise<void>;
  /** Extra fields for the module's ready workflow. It reports its own unavailable data in them rather than failing. */
  workflow?(): Promise<Record<string, unknown>>;
  /** Extra fields for one of its selected reviews, given the item's history and, while the module has redos, its open targets. */
  review?(itemId: string, records: readonly PracticeRecord[], open?: readonly OpenPoint[]): Promise<Record<string, unknown>>;
  /** Refuses an item id the module cannot review, before the item is created. */
  add?(itemId: string): Promise<void>;
  /**
   * Works out the results the module decides itself, before the attempt is
   * judged. Everything that is judged, shown and recorded comes from what it
   * returns. `rules` reads how the module judges now. A module without this hook takes no `points`.
   */
  score?(itemId: string, attempt: SubmittedAttempt, rules: () => Promise<JudgingRules>): Promise<ScoredAttempt>;
  /** Whether a recorded round holds the results `score` works out now, so that nothing else is shown as recorded. */
  records?(entry: HistoryEntry, scored: ScoredAttempt): boolean;
  /**
   * Checks a new attempt's module fields, such as SD Blocks `points` or the
   * System Design `problem` and `deep_dives`, before any write. Returns a history section
   * recorded after the criteria. Modules without this hook refuse those
   * fields, and a hook refuses the ones it does not use.
   */
  attempt?(itemId: string, attempt: ModuleAttempt): Promise<string | undefined>;
  /** Every target of an item that exists now; none for an item whose subject is gone. Only a module with this hook can have redos. */
  targets?(itemId: string): Promise<readonly string[]>;
  /**
   * Runs after a finished round is recorded and verified, including on a
   * retry, so it must be idempotent. Its `concept_observations` are the ones
   * stored for the recorded round, not a retry's payload. Returns extra fields
   * for the result.
   */
  finish?(itemId: string, attempt: ModuleAttempt & { completed_on: string }): Promise<Record<string, unknown>>;
  /**
   * Every target the item's saved rounds can examine, with its counts, for the
   * result of a successful save only: it names targets no round has examined.
   */
  coverage?(itemId: string, saved: SavedRounds): Promise<CoverageTable[]>;
  /** Notes outside the module's own root that it may read while their own domain is unavailable. */
  reads?(): Promise<ReadonlySet<string>>;
  /** Whether a canvas path under the module's root is one of its drawings. */
  canvas?(path: string): boolean;
}

/** A review item's schedule state. */
export interface ItemState { id: string; status: string; stage: number; next_review: string | null }

/** An item's recorded rounds, oldest first, as its note holds them after a save. */
export interface SavedRounds {
  readonly history: readonly HistoryEntry[];
  /** The same rounds with the redos between them. */
  readonly records: readonly PracticeRecord[];
  /** For each round, its attempt and the session note it was finished from, when the item names them. */
  readonly attempts: readonly { readonly attempt_id?: string; readonly session?: string }[];
  /** The index of the round this save recorded, or already had. */
  readonly current: number;
  /** The problem of the block map the attempt named when it was recorded. */
  readonly problem?: string;
}

/** How a module judges an attempt now. */
export interface JudgingRules {
  readonly criteria: readonly PassCriterion[];
  /** Single wrong answers come back as redos, so they no longer fail a round. */
  readonly redo: boolean;
}

/** The attempt fields a `score` hook may decide, as the coach sent them. */
export interface SubmittedAttempt {
  readonly attempt_id: string;
  readonly criteria: readonly CriterionResult[];
  readonly points?: readonly SubmittedPoint[];
  /** The round ended a first lesson. */
  readonly primer?: boolean;
}

/** One judged target. `checks` are the fixed checks that decided it, if any did. */
export interface ScoredTarget {
  readonly id: string;
  readonly result: ExaminedResult;
  readonly checks?: readonly { readonly id: string; readonly text: string; readonly met: boolean; readonly evidence: string }[];
}

/** What a module worked out itself about an attempt. It is shown before saving and never recorded. */
export interface Scoring {
  /** Every judged target of a round that fixed checks score, or whose module has redos; empty for any other round. */
  readonly targets: readonly ScoredTarget[];
  /** The criteria the module decided, with their text for the closing message. */
  readonly criteria: Readonly<Record<string, string>>;
  /** Why some targets were judged without their fixed checks. It repeats no check. */
  readonly notice?: string;
}

/** An attempt's fields as they are judged and recorded. */
export interface ScoredAttempt {
  readonly criteria: readonly CriterionResult[];
  readonly points: readonly ExaminedAnswer[] | undefined;
  readonly scoring?: Scoring;
}

/** The attempt fields a module hook judges, after its `score` hook. */
export interface ModuleAttempt extends ScoredAttempt {
  /** The problem of the block map the attempt solved. */
  readonly problem?: string;
  /** The problem's own deep dives the attempt asked. */
  readonly deep_dives?: readonly DeepDiveResult[];
  /** The notes on missed targets; absent while the module has no redos. */
  readonly mistakes?: readonly MistakeNote[];
  /** The item's concepts as they will be stored once the attempt is recorded. */
  readonly concept_ids?: readonly string[];
  /**
   * The round's observations as its session stores them, merged with the ones
   * saved earlier. Absent when the attempt carries no evidence, as in a
   * standalone review.
   */
  readonly concept_observations?: readonly ConceptObservation[];
}

/** Narrow read access a module may use, built by the service for one request. */
export interface PracticeModulePorts {
  read(path: string): Promise<{ text: string }>;
  /** A note's text, or undefined when it certainly does not exist. A failed read throws. */
  optional(path: string): Promise<string | undefined>;
  /** Vault paths of the notes directly inside a folder, or starting with a name prefix. */
  notesIn(prefix: string): Promise<readonly string[]>;
  /** The domain's rows in the active review index. */
  activeReviews(domain: PracticeDomain): Promise<readonly ItemState[]>;
  /** One review item's state, read from its note even when the item is archived, with whether its latest attempt passed. */
  item(id: string): Promise<ItemState & { domain: string; last_passed: boolean | null }>;
  /** Today in the configured vault calendar. */
  today(): string;
  readonly signal: AbortSignal;
}

/** Cross-module signals through the SRS core. Only a module that sends them receives this write capability. */
export interface ReviewSignals {
  /** Whether a domain is usable now: its configuration guard passes. */
  available(domain: PracticeDomain): Promise<boolean>;
  /** See `ReviewItems.pullForward`. */
  pullForward(id: string, domain: PracticeDomain, day: string, signalDate: string): Promise<PullForwardResult>;
}

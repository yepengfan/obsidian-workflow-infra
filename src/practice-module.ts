import type { DeepDiveResult } from './deep-dives.js';
import type { ConceptObservation } from './design-profile.js';
import type { CoverageTable } from './examined-results.js';
import type { CriterionResult } from './srs/criteria.js';
import type { PracticeDomain } from './practice-domains.js';
import type { BlockPointResult } from './sd-blocks.js';
import type { HistoryEntry } from './srs/history.js';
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
  /** Extra fields for one of its selected reviews, given the item's note body. */
  review?(itemId: string, body: string): Promise<Record<string, unknown>>;
  /** Refuses an item id the module cannot review, before the item is created. */
  add?(itemId: string): Promise<void>;
  /**
   * Checks a new attempt's module fields, such as SD Blocks `points` or the
   * System Design `problem` and `deep_dives`, before any write. Returns a history section
   * recorded after the criteria. Modules without this hook refuse those
   * fields, and a hook refuses the ones it does not use.
   */
  attempt?(itemId: string, attempt: ModuleAttempt): Promise<string | undefined>;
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
  /** For each round, its attempt and the session note it was finished from, when the item names them. */
  readonly attempts: readonly { readonly attempt_id?: string; readonly session?: string }[];
  /** The index of the round this save recorded, or already had. */
  readonly current: number;
  /** The problem of the block map the attempt named when it was recorded. */
  readonly problem?: string;
}

/** The attempt fields a module hook judges. */
export interface ModuleAttempt {
  readonly criteria: readonly CriterionResult[];
  readonly points?: readonly BlockPointResult[];
  /** The problem of the block map the attempt solved. */
  readonly problem?: string;
  /** The problem's own deep dives the attempt asked. */
  readonly deep_dives?: readonly DeepDiveResult[];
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

/** Expected operation failures whose public codes may be returned to an MCP client. */
export class OperationError extends Error {
  /**
   * `details` lists each problem behind the code, for reports that show them, such as module availability.
   * `guidance` tells the MCP client what happened and what to do next. It is returned after the code, so keep private text out.
   */
  constructor(readonly code: string, readonly details?: readonly string[], readonly guidance?: string) { super(code); }
}

export class PracticeError extends OperationError {}

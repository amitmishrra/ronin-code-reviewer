export interface LLM {
  readonly model: string;
  /** Return the model's text reply. */
  complete(system: string, user: string): Promise<string>;
}

export class LLMError extends Error {}

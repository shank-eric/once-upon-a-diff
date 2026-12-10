/** What a shot engine of `once-upon story shoot` is asked and answers; `browser.ts` picks the engine and re-exports these. */

export interface ShotRequest {
  /** `<chapter key>/<screen id>`, for messages */
  key: string;
  /** the file stem a batch engine's shot carries: the chapter key and screen id as lower-case letters, digits and hyphens */
  name: string;
  url: string;
  viewport: { width: number; height: number };
  /** the whole page, no taller than `maxHeight`; else the viewport's crop */
  fullPage: boolean;
  maxHeight: number;
}

export interface ShotResult {
  /** the PNG, in a file the shooter removes on close */
  file: string;
  /** the HTTP status of the page's response (0 when there was none) */
  status: number;
  /** the text of the page's alert elements (role=alert, [data-error]); empty when it shows none */
  alerts: string;
}

export interface Shooter {
  /** a batch engine's one run, over every screen that may be shot, before the first `shoot`; absent for an engine that shoots as it is asked */
  prepare?(requests: ShotRequest[]): Promise<void>;
  shoot(request: ShotRequest): Promise<ShotResult>;
  /** stops the browser, the engine's command and the app and removes the shots' folder; safe to call twice */
  close(): Promise<void>;
}

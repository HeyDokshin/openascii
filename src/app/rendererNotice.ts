/** Where the renderer's notices are shown. Pure, so the choice is testable without a page. */

import type { AppText } from './strings';

/** What the renderer reports: its latest notice, and why it stopped drawing for good (a failed recovery). */
export interface RendererStatus {
  readonly notice: string | undefined;
  readonly failure: string | undefined;
}

export type NoticeRoute = { to: 'grid' | 'page'; text: string } | null;

/**
 * A notice that changed since `shown`: on the grid's notice line while the renderer draws; on the page
 * itself once it has stopped (the grid is no longer drawn), in the player's language when `text` is given.
 */
export function rendererNoticeRoute(status: RendererStatus, shown: string | undefined, text: AppText | null): NoticeRoute {
  if (status.notice === shown || status.notice === undefined) return null;
  if (status.failure === undefined) return { to: 'grid', text: status.notice };
  return { to: 'page', text: text === null ? status.notice : text('renderer_failed', { why: status.failure }) };
}

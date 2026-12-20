import { describe, expect, it } from 'vitest';
import { rendererNoticeRoute } from '../../src/app/rendererNotice';

const text = (key: string, vars?: Record<string, unknown>): string => `${key}:${JSON.stringify(vars ?? {})}`;

describe('rendererNoticeRoute', () => {
  it('nothing new: nothing to show', () => {
    expect(rendererNoticeRoute({ notice: undefined, failure: undefined }, undefined, text)).toBeNull();
    expect(rendererNoticeRoute({ notice: 'same', failure: undefined }, 'same', text)).toBeNull();
  });

  it('a new notice while the renderer draws goes to the notice line on the grid', () => {
    expect(rendererNoticeRoute({ notice: 'restarted on WebGL2', failure: undefined }, undefined, text)).toEqual({ to: 'grid', text: 'restarted on WebGL2' });
  });

  it('a failed recovery goes to the page itself (the grid is no longer drawn), in the player\'s language', () => {
    expect(rendererNoticeRoute({ notice: 'lost: boom', failure: 'boom' }, undefined, text)).toEqual({ to: 'page', text: 'renderer_failed:{"why":"boom"}' });
    expect(rendererNoticeRoute({ notice: 'lost: boom', failure: 'boom' }, undefined, null)).toEqual({ to: 'page', text: 'lost: boom' });
  });
});

import { describe, expect, it } from 'vitest';
import { createFocusBack } from './focus-back';

/** A sheet whose text had the focus, gone to the page as its typing ended. */
function sheet() {
  const put: (() => void)[] = [];
  const at = { focus: 'page' };
  const back = createFocusBack({ take: () => void (at.focus = 'sheet'), isLost: () => at.focus === 'page', later: (act) => void put.push(act) });
  return { at, back, over: () => put.splice(0).forEach((act) => act()) };
}

describe('the focus given back to a whiteboard', () => {
  it.each(['Escape', 'Enter'])('is its at once when %s ended the typing', (key) => {
    const { at, back } = sheet();
    back.pressed({ type: 'keydown', key });
    back.give('lost');
    expect(at.focus).toBe('sheet');
  });

  it.each([{ type: 'pointerdown' }, { type: 'keydown', key: 'Tab' }])('waits for a press that moves the focus to be over: $type $key', (press) => {
    const { at, back, over } = sheet();
    // The Enter of a new line typed before it.
    back.pressed({ type: 'keydown', key: 'Enter' });
    back.pressed(press);
    back.give('lost');
    expect(at.focus).toBe('page');
    over();
    expect(at.focus).toBe('sheet');
  });

  it('leaves the focus with what took it, at once or by the end of the press', () => {
    const { at, back, over } = sheet();
    back.pressed({ type: 'keydown', key: 'Escape' });
    at.focus = 'field';
    back.give('lost');
    expect(at.focus).toBe('field');
    over();
    expect(at.focus).toBe('field');
  });

  it('is its whatever has the focus, when it is not only asked for what was lost', () => {
    const { at, back } = sheet();
    at.focus = 'button';
    back.give();
    expect(at.focus).toBe('sheet');
  });
});

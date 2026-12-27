import { describe, expect, it, vi } from 'vitest';
import { lineEditEnds } from './OneLineEdit';

const press = (key: string, isComposing = false) => ({ key, nativeEvent: { isComposing } as KeyboardEvent, preventDefault: vi.fn() });

describe('lineEditEnds', () => {
  it('saves on ↵, but not the ↵ that ends a composed character, and as the field is left', () => {
    const onSave = vi.fn();
    const ends = lineEditEnds({ current: false }, { onSave, onCancel: vi.fn() });
    ends.onKeyDown(press('Enter', true));
    expect(onSave).not.toHaveBeenCalled();
    ends.onKeyDown(press('Enter'));
    ends.onBlur();
    expect(onSave.mock.calls).toEqual([[true], [false]]);
  });

  it('saves nothing after Esc, though giving the focus to the card blurs the field', () => {
    const onSave = vi.fn();
    const ends = lineEditEnds({ current: false }, { onSave, onCancel: () => ends.onBlur() });
    ends.onKeyDown(press('Escape'));
    expect(onSave).not.toHaveBeenCalled();
  });
});

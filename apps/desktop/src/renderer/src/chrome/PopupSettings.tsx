import { Fieldset, Hint, Slider, Switch } from '../ui';
import { setPopupFill, usePopupFill } from '../board/popup-fill';
import { POPUP_FROST_MAX, POPUP_FROST_STEP, popupFrostText, setPopupFrost, usePopupFrost } from '../board/popup-frost';
import { POPUP_CAP, POPUP_LAPTOP } from '../board/popup-size';

/** Settings › General › Appearance: how heavy the frost on the board behind an agent's pop-up is, and whether it fills a wide screen. */
export function PopupSettings() {
  const frost = usePopupFrost();
  const fill = usePopupFill();
  return (
    <Fieldset legend="Pop-ups">
      <Slider
        label="Frost behind a pop-up"
        start="Clear"
        end="Frosted"
        min={0}
        max={POPUP_FROST_MAX}
        step={POPUP_FROST_STEP}
        value={frost}
        aria-valuetext={popupFrostText(frost)}
        onChange={(event) => setPopupFrost(event.currentTarget.valueAsNumber)}
      />
      <Hint>
        How much the board behind a pop-up is blurred and dimmed, so the pop-up stands out. At Clear it is only dimmed, lightly; towards Frosted the blur grows stronger and the dim deeper. With reduced transparency turned on in your system's settings, a frosted board is only dimmed, a little deeper.
      </Hint>
      <Switch label="Pop-up fills a wide screen" checked={fill} onChange={(event) => setPopupFill(event.currentTarget.checked)} />
      <Hint>
        Off, a pop-up opens {POPUP_CAP} px wide, centred, on a board wider than a laptop's (more than {POPUP_LAPTOP} px less its margins), and a session window maximised on the board stops at {POPUP_CAP} px on a screen wider than that. On, both fill the board. The button beside its Chat | Terminal switch flips this too.
      </Hint>
    </Fieldset>
  );
}

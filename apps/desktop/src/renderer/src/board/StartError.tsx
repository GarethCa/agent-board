import { ErrorText } from '../ui';

const intoView = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

/** Why a start failed, last in its pop-up: it is scrolled to as it appears where the window is too short for it all. */
export const StartError = ({ error }: { error: string | undefined }) =>
  error ? (
    <div key={error} ref={intoView}>
      <ErrorText>{error}</ErrorText>
    </div>
  ) : null;

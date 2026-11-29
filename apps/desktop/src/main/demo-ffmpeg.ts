// Which of an ffmpeg's encoders a demo recording runs. Only the recording specs use it, so it never reaches a build.
import { DEMO_ENCODERS, type DemoEncoder } from './demo-capture';

/** The encoders a recording tries when none is asked for, best first: ProRes on the media engine, then in software, then H.264. */
const ENCODER_PREFERENCE: readonly DemoEncoder[] = ['prores', 'prores-sw', 'h264', 'x264'];

/** Whether ffmpeg's `-encoders` list `listing` has `encoder`'s codec. */
const has = (listing: string, encoder: DemoEncoder) => new RegExp(`\\s${DEMO_ENCODERS[encoder][1]}\\s`).test(listing);

/**
 * The encoder to record with, from ffmpeg's `-encoders` list: `requested` if it has it, else (with none requested) the
 * best of `ENCODER_PREFERENCE` it has. Otherwise why not, for the failure to say.
 */
export function pickEncoder(listing: string, requested?: DemoEncoder): { encoder: DemoEncoder } | { why: string } {
  if (requested !== undefined) return has(listing, requested) ? { encoder: requested } : { why: `it has no ${DEMO_ENCODERS[requested][1]} encoder` };
  const encoder = ENCODER_PREFERENCE.find((each) => has(listing, each));
  return encoder === undefined ? { why: `it has none of ${ENCODER_PREFERENCE.map((each) => DEMO_ENCODERS[each][1]).join(', ')}` } : { encoder };
}

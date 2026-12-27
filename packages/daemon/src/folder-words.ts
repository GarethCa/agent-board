// What the daemon says of a path with no folder at it, and how the app knows it said that. Pure, so both share it.

const NOT_A_FOLDER = 'is not a folder';

/** The refusal of a path with no folder at it. */
export const notAFolder = (path: string): string => `${path} ${NOT_A_FOLDER}`;

/** Whether a refusal says there is no folder at the path. */
export const saysNotAFolder = (message: string): boolean => message.endsWith(` ${NOT_A_FOLDER}`);

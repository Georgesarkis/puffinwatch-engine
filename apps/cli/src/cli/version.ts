// Release builds set this with `bun build --define PUFFINWATCH_VERSION='"x.y.z"'`.
declare const PUFFINWATCH_VERSION: string | undefined;

export const VERSION: string = typeof PUFFINWATCH_VERSION === "string" ? PUFFINWATCH_VERSION : "dev";

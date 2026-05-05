// Structured JSON logger. Cloud Logging picks up the `severity` field
// automatically when stdout is JSON, so debug/info/warn/error become
// filterable severities in the GCP console.
//
// Controlled by LOG_LEVEL env var: "debug" | "info" | "warn" | "error".
// Defaults to "info". Set LOG_LEVEL=debug on Cloud Run to trace requests.

type Level = "debug" | "info" | "warn" | "error";

const LEVELS: Record<Level, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const configured = (process.env["LOG_LEVEL"]?.toLowerCase() as Level) || "info";
const threshold = LEVELS[configured] ?? LEVELS.info;

function emit(level: Level, msg: string, fields?: Record<string, unknown>): void {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({
    severity: level.toUpperCase(),
    message: msg,
    ...(fields ?? {}),
    ts: new Date().toISOString(),
  });
  if (level === "error" || level === "warn") {
    console.error(line);
  } else {
    // eslint-disable-next-line no-console -- this is the structured logger
    console.log(line);
  }
}

export const log = {
  debug: (msg: string, fields?: Record<string, unknown>) => emit("debug", msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => emit("info", msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => emit("warn", msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => emit("error", msg, fields),
};

export const logLevel = configured;

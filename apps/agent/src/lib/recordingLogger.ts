// Test support: a Logger that keeps its lines instead of printing them, for a
// module that takes its logger through deps.
import type { LogFields, Logger, LogLevel } from './log.js';

export interface LoggedLine {
  level: LogLevel;
  message: string;
  fields?: LogFields;
}

export function recordingLogger(): { log: Logger; lines: LoggedLine[] } {
  const lines: LoggedLine[] = [];
  const record = (level: LogLevel) => (message: string, fields?: LogFields) => {
    lines.push({ level, message, fields });
  };
  return {
    lines,
    log: { debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') },
  };
}

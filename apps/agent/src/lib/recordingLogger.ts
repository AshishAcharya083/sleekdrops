// Test support: a Logger that keeps its lines instead of printing them, for a
// module that takes its logger through deps.
import { formatLogLine, type LogFields, type Logger, type LogLevel } from './log.js';

export interface LoggedLine {
  level: LogLevel;
  message: string;
  fields: LogFields;
}

/**
 * Each line's fields are kept as formatLogLine prints them (an Error as its
 * message, undefined dropped), so an assertion sees what an operator would read.
 */
export function recordingLogger(): { log: Logger; lines: LoggedLine[] } {
  const lines: LoggedLine[] = [];
  const record = (level: LogLevel) => (message: string, fields?: LogFields) => {
    lines.push({ level, message, fields: printedFields(level, message, fields) });
  };
  return {
    lines,
    log: { debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') },
  };
}

function printedFields(level: LogLevel, message: string, fields?: LogFields): LogFields {
  const printed: LogFields = JSON.parse(formatLogLine(level, '', message, fields, undefined, ''));
  for (const key of ['level', 'time', 'scope', 'message']) delete printed[key];
  return printed;
}

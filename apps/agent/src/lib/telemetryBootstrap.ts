// Loaded with `node --import` before src/index.ts, so telemetry is started -
// and http and pg are instrumented - before any application module is imported.
import { startTelemetry } from './telemetry.js';

startTelemetry();

/**
 * Keeps the panel's app_source label on its analytics client. The SDK's
 * reset() clears every global property along with the distinct id, so the
 * label is put back straight after a reset rather than lost until a reload.
 */

/** The two SDK client calls the label depends on. */
export interface SourceLabelledClient {
  setGlobalProperties(properties: Record<string, unknown>): void;
  reset(): void;
}

/** Stamp `appSource` on every later event, log line and caught error. */
export function labelWithSource(client: SourceLabelledClient, appSource: string): void {
  client.setGlobalProperties({ app_source: appSource });
}

/** Forget the identity, keeping the app_source label for everything sent after. */
export function resetKeepingSource(client: SourceLabelledClient, appSource: string): void {
  client.reset();
  labelWithSource(client, appSource);
}

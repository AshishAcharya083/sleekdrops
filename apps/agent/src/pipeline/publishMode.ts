// How a finished article reaches the site: after an editor approves it, on its
// own, or parked as a draft. Stored per platform as the `publish_mode` setting.

export type PublishMode = 'approval' | 'auto' | 'draft';

export const PUBLISH_MODES: readonly PublishMode[] = ['approval', 'auto', 'draft'];

export function isPublishMode(value: unknown): value is PublishMode {
  return typeof value === 'string' && (PUBLISH_MODES as readonly string[]).includes(value);
}

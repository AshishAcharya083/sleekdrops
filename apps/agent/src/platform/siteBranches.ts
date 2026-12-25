// The git branches each Pages site deploys from: a push to develop publishes
// its development copy and a push to main its production copy. The
// [ci.site-deploys] check in architecture.test.ts holds the workflows to these
// names, and GET /api/platforms reports them beside each copy's address.

export const PRODUCTION_BRANCH = 'main';
export const DEVELOPMENT_BRANCH = 'develop';

export type SiteBranch = typeof PRODUCTION_BRANCH | typeof DEVELOPMENT_BRANCH;

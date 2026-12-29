// A platform as the registry would resolve it, for agent tests that build an
// app with createApp({ loadPlatform }) instead of reading the platforms table.
import type { Platform } from './types.js';

export function fixturePlatform(id: string, overrides: Partial<Platform> = {}): Platform {
  return {
    id,
    name: id,
    bylineName: `${id} Editorial Team`,
    brandText: `${id} brand`,
    audience: `${id} readers`,
    categories: ['Tech', 'Home'],
    postTypes: ['article', 'guide'],
    articleShapes: [],
    editorialRules: 'Be accurate.',
    monetisation: 'amazon',
    blockedLinkDomains: [],
    blockedTopics: [],
    scoutQueries: [],
    agentGoals: {},
    publishTarget: {
      githubRepoEnv: 'GITHUB_REPO',
      siteUrlEnv: 'SITE_URL',
      rebuildHookEnv: null,
      dispatchEventType: 'content-updated',
    },
    profileVersion: 1,
    editions: [
      {
        id: 'au',
        platformId: id,
        name: 'Australia',
        timeZone: 'Australia/Sydney',
        currency: 'AUD',
        locale: 'en-AU',
        scoutQueries: [],
        complianceFooter: '',
      },
    ],
    ...overrides,
  };
}

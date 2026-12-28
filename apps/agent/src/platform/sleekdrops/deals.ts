// The Australian retailers SleekDrops' deals may come from, and the categories
// a deal is filed under. The list is closed: a retailer is added here, by a
// person, once its terms allow its product pages to be read automatically.
import type { DealSources } from '../dealSources.js';

// Mirrors apps/sleekdrops/src/data/categories.ts (the slug of each category);
// both sides' tests pin the same literal list.
/** The slugs of SleekDrops' categories. */
export const SLEEKDROPS_CATEGORY_SLUGS = ['tech', 'home', 'fashion', 'health', 'finance', 'travel'] as const;

export const SLEEKDROPS_DEAL_SOURCES: DealSources = {
  retailers: [
    { id: 'jb-hi-fi', name: 'JB Hi-Fi', domains: ['jbhifi.com.au'], productPath: /^\/products\/[^/]+\/?$/ },
    { id: 'bing-lee', name: 'Bing Lee', domains: ['binglee.com.au'], productPath: /^\/products\/[^/]+\/?$/ },
    {
      id: 'officeworks',
      name: 'Officeworks',
      domains: ['officeworks.com.au'],
      productPath: /^\/shop\/officeworks\/p\/[^/]+\/?$/,
    },
    // Kogan's Australian store lives under /au/ on its .com domain.
    { id: 'kogan', name: 'Kogan', domains: ['kogan.com'], productPath: /^\/au\/buy\/[^/]+\/?$/ },
    { id: 'myer', name: 'Myer', domains: ['myer.com.au'], productPath: /^\/p\/[^/]+\/?$/ },
    { id: 'david-jones', name: 'David Jones', domains: ['davidjones.com'], productPath: /^\/[^/]+\/[^/]+-\d+\/?$/ },
  ],
  refused: [
    {
      name: 'Amazon',
      domains: ['amazon.com.au', 'amazon.com', 'amzn.to', 'a.co'],
      why: 'its Associates rules allow only prices pulled from its own API',
    },
    { name: 'Harvey Norman', domains: ['harveynorman.com.au'], why: 'it blocks automated reading of its pages' },
    { name: 'The Good Guys', domains: ['thegoodguys.com.au'], why: 'its terms forbid reading its product pages' },
  ],
  categorySlugs: SLEEKDROPS_CATEGORY_SLUGS,
  searchTerms: ['on sale', 'clearance deal'],
};

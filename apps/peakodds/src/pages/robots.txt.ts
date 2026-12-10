import type { APIRoute } from 'astro';
import { robotsTxt } from '@lib/robots';
import { isIndexable } from '@lib/site-env';

export const GET: APIRoute = ({ site }) =>
  new Response(robotsTxt(isIndexable(import.meta.env), site), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });

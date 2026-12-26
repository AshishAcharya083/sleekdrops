// Gemini engine — generation through Google ADK. Each call builds a throwaway
// LlmAgent and runs it on an ephemeral in-memory session; the pipeline's own
// state lives in Postgres, so nothing here persists.
//
// `search: true` attaches Google Search grounding, which is Gemini's own
// built-in tool: the model runs the searches inside the API call, so there is
// nothing to execute locally. It costs the response-schema constraint though —
// grounding and a forced JSON mime type are mutually exclusive — so a JSON
// stage that searches asks for JSON in the prompt instead and leans on
// extractJson(), which already handles a fenced or prose-wrapped reply.
import {
  GOOGLE_SEARCH,
  Gemini,
  InMemoryRunner,
  LlmAgent,
  isFinalResponse,
  stringifyContent,
} from '@google/adk';
import type { Part } from '@google/genai';
import { config } from '../config.js';
import { withDeadline } from '../lib/deadline.js';
import type { ChatOptions, LlmResult, LlmSettings } from './index.js';

/**
 * Wall-clock allowance for one Gemini call, matching the Claude engine's.
 * `runEphemeral` takes no abort signal (only `runAsync` does), so the bound
 * has to be on consuming the stream: without it a grounded call that never
 * yields another event is indistinguishable from one still thinking, and the
 * stage waiting on it has no way to end.
 */
const REQUEST_TIMEOUT_MS = 10 * 60 * 1000;

export const GEMINI_NOT_CONFIGURED =
  'Gemini engine not configured — paste an AI Studio key in admin Settings, set ' +
  'GEMINI_API_KEY in apps/agent/.env, or run with GOOGLE_GENAI_USE_VERTEXAI=true on GCP';

function geminiModel(model: string, settings: LlmSettings): Gemini {
  const normalized = model.replace(/^google\//, '');
  // The admin-set key every platform shares wins; then Vertex ADC (keyless);
  // then GEMINI_API_KEY from .env for local dev.
  const apiKey = settings.gemini_api_key || undefined;
  if (apiKey) return new Gemini({ model: normalized, apiKey });
  if (config.vertex.enabled) {
    return new Gemini({
      model: normalized,
      vertexai: true,
      project: config.vertex.project,
      location: config.vertex.location,
    });
  }
  if (config.geminiApiKey) return new Gemini({ model: normalized, apiKey: config.geminiApiKey });
  throw new Error(GEMINI_NOT_CONFIGURED);
}

/** What a call is asked: each picture after its label, then the prompt. */
export function geminiParts({ prompt, images = [] }: Pick<ChatOptions, 'prompt' | 'images'>): Part[] {
  return [
    ...images.flatMap(({ label, jpeg }) => [
      { text: label },
      { inlineData: { mimeType: 'image/jpeg', data: jpeg.toString('base64') } },
    ]),
    { text: prompt },
  ];
}

export async function geminiChat(opts: ChatOptions, settings: LlmSettings): Promise<LlmResult> {
  const agent = new LlmAgent({
    name: 'sleekdrops_stage',
    model: geminiModel(opts.model, settings),
    instruction: opts.system ?? '',
    ...(opts.search ? { tools: [GOOGLE_SEARCH] } : {}),
    generateContentConfig: {
      temperature: opts.temperature ?? 0.7,
      maxOutputTokens: opts.maxTokens ?? 8192,
      ...(opts.jsonMode && !opts.search ? { responseMimeType: 'application/json' } : {}),
    },
  });
  const runner = new InMemoryRunner({ agent, appName: 'sleekdrops' });

  let text = '';
  let tokensInput = 0;
  let tokensOutput = 0;
  const events = runner.runEphemeral({
    userId: 'pipeline',
    newMessage: { role: 'user', parts: geminiParts(opts) },
  });
  await withDeadline(
    REQUEST_TIMEOUT_MS,
    async () => {
      for await (const event of events) {
        if (event.usageMetadata) {
          tokensInput = event.usageMetadata.promptTokenCount ?? tokensInput;
          tokensOutput = event.usageMetadata.candidatesTokenCount ?? tokensOutput;
        }
        if (isFinalResponse(event)) text = stringifyContent(event);
      }
    },
    () => {
      // Closing the generator releases the call; it is best effort because a
      // stream that is not yielding may not accept a return either.
      void events.return(undefined).catch(() => {});
      return new Error(
        `Gemini engine did not answer within ${REQUEST_TIMEOUT_MS / 60_000} minutes`,
      );
    },
  );
  if (!text) throw new Error('Gemini engine returned an empty completion');
  return {
    text,
    model: opts.model.replace(/^google\//, ''),
    // Gemini bills the GCP project (AI Studio key or Vertex) — no per-call USD
    // figure comes back, so cost stays 0 and tokens carry the signal.
    usage: { tokensInput, tokensOutput, costUsd: 0 },
  };
}

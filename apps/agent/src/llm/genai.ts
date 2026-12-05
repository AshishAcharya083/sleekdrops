// Direct @google/genai client for the multimodal work the ADK text wrapper
// doesn't cover: vision checks on candidate hero images and image generation.
// Credential resolution mirrors llm/gemini.ts — the admin-set AI Studio key
// every platform shares, else Vertex ADC, else GEMINI_API_KEY from .env.
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type GoogleGenAIOptions,
} from '@google/genai';
import { config } from '../config.js';
import { settingsCache } from '../lib/settingsCache.js';
import { extractJson, llmCredentials } from './index.js';
import { activeModelStub } from './modelStub.js';

/** The slice of a GoogleGenAI client the image work calls. */
export interface GenaiClient {
  models: {
    generateContent(
      params: GenerateContentParameters,
    ): Promise<Partial<Pick<GenerateContentResponse, 'text' | 'candidates'>>>;
  };
}

export interface GenaiDeps {
  createClient?: (options: GoogleGenAIOptions) => GenaiClient;
}

// One client for the platform-wide credential. A settings save clears it with
// every other settings cache, so a changed key reaches image work at once.
const clientCache = settingsCache<'shared', GenaiClient>();

async function client(deps: GenaiDeps): Promise<GenaiClient> {
  const createClient = deps.createClient ?? ((options) => new GoogleGenAI(options));
  return clientCache.get('shared', async () => {
    const apiKey = (await llmCredentials()).gemini_api_key || config.geminiApiKey || undefined;
    if (apiKey) return createClient({ apiKey });
    if (config.vertex.enabled) {
      return createClient({
        vertexai: true,
        project: config.vertex.project,
        location: config.vertex.location,
      });
    }
    throw new Error(
      'Gemini not configured — paste an AI Studio key in admin Settings, set ' +
        'GEMINI_API_KEY in apps/agent/.env, or run with GOOGLE_GENAI_USE_VERTEXAI=true on GCP',
    );
  });
}

/**
 * Ask a vision-capable Gemini model a question about one image and parse the
 * JSON reply. `mimeType` must be a real image mime (image/jpeg, image/png, …).
 */
export async function visionJson<T>(
  model: string,
  image: { data: Buffer; mimeType: string },
  prompt: string,
  deps: GenaiDeps = {},
): Promise<T> {
  const stub = activeModelStub();
  if (stub) return extractJson<T>(await stub({ kind: 'vision', model, prompt }));
  const ai = await client(deps);
  const res = await ai.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts: [
          { inlineData: { mimeType: image.mimeType, data: image.data.toString('base64') } },
          { text: prompt },
        ],
      },
    ],
    config: { temperature: 0.1, responseMimeType: 'application/json' },
  });
  const text = res.text ?? '';
  if (!text) throw new Error('vision model returned an empty response');
  return extractJson<T>(text);
}

/**
 * Generate one image and return its bytes. Uses the Gemini image model
 * (gemini-2.5-flash-image); retries once without imageConfig for older
 * API surfaces that reject it.
 */
export async function generateImage(
  prompt: string,
  model = 'gemini-2.5-flash-image',
  deps: GenaiDeps = {},
): Promise<{ data: Buffer; mimeType: string }> {
  const stub = activeModelStub();
  if (stub) {
    return { data: Buffer.from(await stub({ kind: 'image', model, prompt }), 'base64'), mimeType: 'image/png' };
  }
  const ai = await client(deps);
  const attempt = async (withAspect: boolean) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseModalities: ['IMAGE'],
        ...(withAspect ? { imageConfig: { aspectRatio: '16:9' } } : {}),
      },
    });

  let res;
  try {
    res = await attempt(true);
  } catch {
    res = await attempt(false);
  }
  for (const part of res.candidates?.[0]?.content?.parts ?? []) {
    if (part.inlineData?.data) {
      return {
        data: Buffer.from(part.inlineData.data, 'base64'),
        mimeType: part.inlineData.mimeType ?? 'image/png',
      };
    }
  }
  throw new Error('image model returned no image data');
}

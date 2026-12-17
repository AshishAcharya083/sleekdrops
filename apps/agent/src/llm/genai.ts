// Direct @google/genai client for the multimodal work the ADK text wrapper
// doesn't cover: vision checks on candidate hero images and image generation.
// Credential resolution mirrors llm/gemini.ts — the admin-set AI Studio key
// every platform shares, else Vertex ADC, else GEMINI_API_KEY from .env.
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type GenerateImagesParameters,
  type GenerateImagesResponse,
  type GoogleGenAIOptions,
} from '@google/genai';
import { config } from '../config.js';
import { errorText } from '../lib/errorText.js';
import { settingsCache } from '../lib/settingsCache.js';
import { extractJson, llmCredentials, NANO_BANANA, type ImageModel } from './index.js';
import { activeModelStub } from './modelStub.js';

/** The slice of a GoogleGenAI client the image work calls. */
export interface GenaiClient {
  models: {
    generateContent(
      params: GenerateContentParameters,
    ): Promise<Partial<Pick<GenerateContentResponse, 'text' | 'candidates'>>>;
    generateImages(params: GenerateImagesParameters): Promise<Pick<GenerateImagesResponse, 'generatedImages'>>;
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

export interface GeneratedImage {
  data: Buffer;
  mimeType: string;
}

/**
 * Which Gemini API call makes each image model's pictures: the Gemini image
 * models answer generateContent with an image part, Imagen has a call of its own.
 */
const IMAGE_CALL: Record<ImageModel, 'generateContent' | 'generateImages'> = {
  'gemini-2.5-flash-image': 'generateContent',
  'gemini-3-pro-image-preview': 'generateContent',
  'imagen-4.0-generate-001': 'generateImages',
};

/** Generate one 16:9 image with `model` and return its bytes. */
export async function generateImage(
  prompt: string,
  model: ImageModel,
  deps: GenaiDeps = {},
): Promise<GeneratedImage> {
  const stub = activeModelStub();
  if (stub) {
    return { data: Buffer.from(await stub({ kind: 'image', model, prompt }), 'base64'), mimeType: 'image/png' };
  }
  const ai = await client(deps);
  return IMAGE_CALL[model] === 'generateImages'
    ? imagenImage(ai, prompt, model)
    : geminiImage(ai, prompt, model);
}

/** Retries once without imageConfig for older API surfaces that reject it. */
async function geminiImage(ai: GenaiClient, prompt: string, model: ImageModel): Promise<GeneratedImage> {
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

async function imagenImage(ai: GenaiClient, prompt: string, model: ImageModel): Promise<GeneratedImage> {
  const res = await ai.models.generateImages({
    model,
    prompt,
    config: { numberOfImages: 1, aspectRatio: '16:9' },
  });
  const [generated] = res.generatedImages ?? [];
  const bytes = generated?.image?.imageBytes;
  if (!bytes) {
    const filtered = generated?.raiFilteredReason;
    throw new Error(`image model returned no image data${filtered ? ` (filtered: ${filtered})` : ''}`);
  }
  return { data: Buffer.from(bytes, 'base64'), mimeType: generated.image?.mimeType ?? 'image/png' };
}

/** One image generator: generateImage itself, or a test's stand-in. */
export type ImageGenerator = (prompt: string, model: ImageModel) => Promise<GeneratedImage>;

/** An image, and which model actually made it. */
export interface MadeImage extends GeneratedImage {
  model: ImageModel;
  /** The model that was asked first and failed, when Nano Banana stood in for it. */
  fallback: { from: ImageModel; error: string } | null;
}

export interface ImageFallbackDeps {
  generateImage?: ImageGenerator;
}

/**
 * Generate with the platform's chosen model, and when that is not Nano Banana
 * and it fails, try the same prompt once with Nano Banana: a pricier or
 * stricter model refusing never costs the article its image. Throws only when
 * every model asked failed, naming each one.
 */
export async function generateImageWithFallback(
  prompt: string,
  model: ImageModel,
  deps: ImageFallbackDeps = {},
): Promise<MadeImage> {
  const generate = deps.generateImage ?? ((p: string, m: ImageModel) => generateImage(p, m));
  let chosenError: string;
  try {
    return { ...(await generate(prompt, model)), model, fallback: null };
  } catch (err) {
    if (model === NANO_BANANA) throw err;
    chosenError = errorText(err);
  }
  try {
    const image = await generate(prompt, NANO_BANANA);
    return { ...image, model: NANO_BANANA, fallback: { from: model, error: chosenError } };
  } catch (err) {
    throw new Error(`${model} failed (${chosenError}), then ${NANO_BANANA} failed (${errorText(err)})`, {
      cause: err,
    });
  }
}

/** Which model made an image, as a stage summary or a log reader reads it. */
export function imageMadeBy(image: Pick<MadeImage, 'model' | 'fallback'>): string {
  return image.fallback
    ? `${image.model} (fallback after ${image.fallback.from} failed: ${image.fallback.error})`
    : image.model;
}

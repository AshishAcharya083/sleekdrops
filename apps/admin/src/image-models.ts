/**
 * The Gemini models that may generate a site's heroes and social cards, as the
 * Settings tab offers them. Nano Banana is the default: a site that never picks
 * one generates with it.
 *
 * Mirrors apps/agent/src/llm/index.ts (IMAGE_MODELS), pinned on both sides by a
 * test of the same literal list.
 */
export const IMAGE_MODELS = ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview', 'imagen-4.0-generate-001'] as const;
export type ImageModel = (typeof IMAGE_MODELS)[number];

export const DEFAULT_IMAGE_MODEL: ImageModel = 'gemini-2.5-flash-image';

export const IMAGE_MODEL_LABELS: Record<ImageModel, string> = {
  'gemini-2.5-flash-image': 'Nano Banana (default)',
  'gemini-3-pro-image-preview': 'Nano Banana Pro',
  'imagen-4.0-generate-001': 'Imagen 4',
};

export function isImageModel(value: unknown): value is ImageModel {
  return typeof value === 'string' && (IMAGE_MODELS as readonly string[]).includes(value);
}

/** The model the picker shows: the site's saved one, else the default, as the agent reads it. */
export function shownImageModel(saved: string | undefined): ImageModel {
  return isImageModel(saved) ? saved : DEFAULT_IMAGE_MODEL;
}

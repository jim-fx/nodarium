const FIELD = 'resolution.field';
/** The cells of a preview along the longest side of a mushroom, the templates have 128 to 256 */
const PREVIEW_FIELD = 64;

/**
 * The settings of a build that is only seen for a moment, while a value is dragged or the time
 * moves. The surface of a mushroom takes most of its build and gets coarser. Undefined when the
 * graph has nothing to save on, a plant builds fast enough as it is.
 */
export function previewSettings(settings: Record<string, unknown> = {}) {
  const field = settings[FIELD];
  if (typeof field !== 'number' || field <= PREVIEW_FIELD) return;
  return { ...settings, [FIELD]: PREVIEW_FIELD };
}

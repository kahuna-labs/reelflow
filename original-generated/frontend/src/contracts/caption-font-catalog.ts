export const CAPTION_FONT_FAMILY_OPTIONS = [
  { id: "system-ui", label: "System sans-serif", family: "system-ui, sans-serif" },
  { id: "serif", label: "Serif", family: "serif" },
  { id: "cursive", label: "Decorative", family: "cursive" },
] as const;

const captionFontFamilyById = new Map<string, string>(
  CAPTION_FONT_FAMILY_OPTIONS.map(({ id, family }) => [id, family]),
);

export function resolveCaptionFontFamily(fontFamilyId: string): string | null {
  return captionFontFamilyById.get(fontFamilyId) ?? null;
}

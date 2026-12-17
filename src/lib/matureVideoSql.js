// For queries using "videos v". Keep aliases and whitespace handling aligned
// with isMatureVideo(), including imported ratings with tabs or line breaks.
export const matureVideoPredicate = `(
  lower(regexp_replace(coalesce(v.content_rating, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'))
    IN ('mature', 'restricted', 'nsfw')
  OR lower(regexp_replace(coalesce(v.category, ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'))
    IN ('adult', '18+', 'mature')
)`;

// SQL NULL permits both groups. A locked session only sees general content.
export function matureFilterValue(preference) {
  if (!preference?.showInFeed) return false;
  return preference.onlyMature ? true : null;
}

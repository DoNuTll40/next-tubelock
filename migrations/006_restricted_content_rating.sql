UPDATE videos
SET content_rating = CASE
      WHEN lower(trim(content_rating)) IN ('mature', 'nsfw')
        OR vision_analysis->'contentWarnings' ?| ARRAY['nudity', 'explicit_sexual_content']
      THEN 'restricted'
      ELSE content_rating
    END,
    user_selected_rating = CASE
      WHEN lower(trim(user_selected_rating)) IN ('mature', 'nsfw') THEN 'restricted'
      ELSE user_selected_rating
    END,
    ai_suggested_rating = CASE
      WHEN lower(trim(ai_suggested_rating)) IN ('mature', 'nsfw')
        OR vision_analysis->'contentWarnings' ?| ARRAY['nudity', 'explicit_sexual_content']
      THEN 'restricted'
      ELSE ai_suggested_rating
    END
WHERE lower(trim(content_rating)) IN ('mature', 'nsfw')
   OR lower(trim(user_selected_rating)) IN ('mature', 'nsfw')
   OR lower(trim(ai_suggested_rating)) IN ('mature', 'nsfw')
   OR vision_analysis->'contentWarnings' ?| ARRAY['nudity', 'explicit_sexual_content'];

UPDATE videos
SET vision_analysis = vision_analysis || (
  SELECT jsonb_object_agg(field, 'restricted'::text)
  FROM jsonb_each_text(vision_analysis) AS rating(field, value)
  WHERE field IN ('suggestedRating', 'userSelectedRating', 'finalAppliedRating')
    AND lower(trim(value)) IN ('mature', 'nsfw')
)
WHERE jsonb_typeof(vision_analysis) = 'object'
  AND (
    lower(trim(vision_analysis->>'suggestedRating')) IN ('mature', 'nsfw')
    OR lower(trim(vision_analysis->>'userSelectedRating')) IN ('mature', 'nsfw')
    OR lower(trim(vision_analysis->>'finalAppliedRating')) IN ('mature', 'nsfw')
  );

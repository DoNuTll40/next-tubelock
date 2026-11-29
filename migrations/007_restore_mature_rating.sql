UPDATE videos
SET content_rating = CASE WHEN content_rating = 'restricted' THEN 'mature' ELSE content_rating END,
    user_selected_rating = CASE WHEN user_selected_rating = 'restricted' THEN 'mature' ELSE user_selected_rating END,
    ai_suggested_rating = CASE WHEN ai_suggested_rating = 'restricted' THEN 'mature' ELSE ai_suggested_rating END
WHERE 'restricted' IN (content_rating, user_selected_rating, ai_suggested_rating);

UPDATE videos
SET vision_analysis = vision_analysis || (
  SELECT jsonb_object_agg(field, 'mature'::text)
  FROM jsonb_each_text(vision_analysis) AS rating(field, value)
  WHERE field IN ('suggestedRating', 'userSelectedRating', 'finalAppliedRating')
    AND value = 'restricted'
) || CASE WHEN vision_analysis->>'suggestedRatingLabel' = 'เนื้อหาจำกัดเฉพาะ (Restricted)'
  THEN jsonb_build_object('suggestedRatingLabel', 'เนื้อหาสำหรับผู้ใหญ่ (Mature)')
  ELSE '{}'::jsonb END
WHERE 'restricted' IN (
  vision_analysis->>'suggestedRating',
  vision_analysis->>'userSelectedRating',
  vision_analysis->>'finalAppliedRating'
);

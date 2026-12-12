-- Raise the specifically replaced 6/6 configuration, or the untouched V36 seed (6/4).
-- Do not overwrite other selections, ranked IDs, or unrelated home configuration.
UPDATE home_page_settings
SET config_json = jsonb_set(
        jsonb_set(config_json::jsonb, '{activities,maxCount}', '10'::jsonb),
        '{shop,maxCount}', '12'::jsonb
    )::text,
    version = version + 1,
    updated_at = CURRENT_TIMESTAMP
WHERE id = 1
  AND config_json::jsonb #> '{activities,maxCount}' = '6'::jsonb
  AND (
    config_json::jsonb #> '{shop,maxCount}' = '6'::jsonb
    OR (version = 0 AND config_json::jsonb #> '{shop,maxCount}' = '4'::jsonb)
  );

ALTER TABLE product ADD COLUMN color_images JSONB NOT NULL DEFAULT '{}'::jsonb
    CHECK (jsonb_typeof(color_images) = 'object');

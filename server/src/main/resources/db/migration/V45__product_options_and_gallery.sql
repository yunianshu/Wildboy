ALTER TABLE product
  ADD COLUMN sizes text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sizes) <= 5 AND sizes <@ ARRAY['S','M','L','XL','XXL']::text[]),
  ADD COLUMN colors text[] NOT NULL DEFAULT '{}' CHECK (cardinality(colors) <= 20),
  ADD COLUMN gallery_urls text[] NOT NULL DEFAULT '{}' CHECK (cardinality(gallery_urls) <= 8);

ALTER TABLE shop_order_item
  ADD COLUMN product_size varchar(3) CHECK (product_size IN ('S','M','L','XL','XXL')),
  ADD COLUMN product_color varchar(32);

-- Multiple selections of the same product are separate order lines. Null/blank
-- legacy dimensions still identify one line per product, as before.
ALTER TABLE shop_order_item DROP CONSTRAINT shop_order_item_order_id_product_id_key;
CREATE UNIQUE INDEX shop_order_item_selection_key
  ON shop_order_item (order_id, product_id, COALESCE(product_size, ''), COALESCE(product_color, ''));

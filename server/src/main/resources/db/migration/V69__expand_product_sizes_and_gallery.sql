-- Retain the historical size strings; extend product and order constraints together.
ALTER TABLE product
  DROP CONSTRAINT product_sizes_check,
  DROP CONSTRAINT product_gallery_urls_check,
  ADD CONSTRAINT product_sizes_check
    CHECK (cardinality(sizes) <= 31 AND sizes <@ ARRAY['S', 'M', 'L', 'XL', 'XXL', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50']::text[]),
  ADD CONSTRAINT product_gallery_urls_check
    CHECK (cardinality(gallery_urls) <= 12);

ALTER TABLE shop_order_item
  DROP CONSTRAINT shop_order_item_product_size_check,
  ADD CONSTRAINT shop_order_item_product_size_check
    CHECK (product_size = ANY (ARRAY['S', 'M', 'L', 'XL', 'XXL', '25', '26', '27', '28', '29', '30', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47', '48', '49', '50']::text[]));

-- Independent product style prices; existing sizes, colors and orders stay intact.
ALTER TABLE product ADD COLUMN variants JSONB NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(variants) = 'array' AND jsonb_array_length(variants) <= 20);
ALTER TABLE shop_order_item ADD COLUMN product_variant VARCHAR(40);
-- Keep legacy (empty style) uniqueness and split two styles of the same size and color.
DROP INDEX shop_order_item_selection_key;
CREATE UNIQUE INDEX shop_order_item_selection_key ON shop_order_item
  (order_id, product_id, COALESCE(product_size, ''), COALESCE(product_color, ''), COALESCE(product_variant, ''));

-- Do not let a previous API binary silently sell a priced style at the catalog minimum.
CREATE FUNCTION verify_shop_item_variant() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  available JSONB;
  selected_cents INTEGER;
BEGIN
  SELECT variants INTO available FROM product WHERE id = NEW.product_id;
  IF jsonb_array_length(available) > 0 THEN
    SELECT (option ->> 'priceCents')::INTEGER INTO selected_cents
      FROM jsonb_array_elements(available) AS option WHERE option ->> 'name' = NEW.product_variant;
    IF selected_cents IS NULL OR NEW.original_price_cents IS DISTINCT FROM selected_cents THEN
      RAISE check_violation USING MESSAGE = 'Product variant must match the current original price';
    END IF;
  ELSIF NEW.product_variant IS NOT NULL THEN
    RAISE check_violation USING MESSAGE = 'Product variant is not configured';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER shop_order_item_requires_valid_variant
  BEFORE INSERT ON shop_order_item FOR EACH ROW EXECUTE FUNCTION verify_shop_item_variant();

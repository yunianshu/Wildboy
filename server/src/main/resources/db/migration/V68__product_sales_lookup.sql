-- Keep the public product detail aggregate scoped to the selected product.
CREATE INDEX shop_order_item_product_sales_idx
  ON shop_order_item (product_id, order_id) INCLUDE (quantity);

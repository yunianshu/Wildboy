CREATE TABLE shop_pickup_settings (
 id INTEGER PRIMARY KEY CHECK (id = 1), enabled BOOLEAN NOT NULL DEFAULT FALSE,
 instructions VARCHAR(240) NOT NULL DEFAULT '', CHECK (NOT enabled OR length(trim(instructions)) > 0)
);
INSERT INTO shop_pickup_settings (id) VALUES (1);
ALTER TABLE shop_order ADD COLUMN fulfillment VARCHAR(10) NOT NULL DEFAULT 'COURIER',
 ADD COLUMN pickup_instructions VARCHAR(240) NOT NULL DEFAULT '',
 ADD CONSTRAINT shop_order_fulfillment_check CHECK (
  (fulfillment='COURIER' AND pickup_instructions='') OR
  (fulfillment='PICKUP' AND length(trim(pickup_instructions))>0 AND address=''
   AND shipping_company='' AND shipping_tracking_no='')
 );
ALTER TABLE shipping_report DROP CONSTRAINT shipping_report_logistics_type_check;
ALTER TABLE shipping_report ADD CONSTRAINT shipping_report_logistics_type_check CHECK (logistics_type IN (1,2,3,4));

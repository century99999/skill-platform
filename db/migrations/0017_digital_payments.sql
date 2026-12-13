CREATE SEQUENCE digital_purchase_id;
ALTER TABLE payments DROP CONSTRAINT payments_biz_type_check,
  ADD CHECK (biz_type IN ('order','demand','vip','digital')),
  ADD COLUMN digital_product text,
  ADD COLUMN digital_coins bigint,
  ADD COLUMN digital_days integer,
  ADD COLUMN digital_level smallint,
  ADD CHECK (biz_type <> 'digital' OR (digital_product IS NOT NULL AND
    channel <> 'balance' AND NOT profit_sharing AND amount > 0 AND
    ((coalesce(digital_coins,0)>0 AND digital_days IS NULL AND digital_level IS NULL)
     OR (digital_coins IS NULL AND coalesce(digital_days,0)>0 AND coalesce(digital_level,0)>0))));
INSERT INTO coin_products (iap_product_id,name,coin_amount,bonus_coin,price_cny,platform,sort)
VALUES ('android.coin.60','60 虚拟币',60,0,600,'android',1),
       ('android.coin.300','300 虚拟币',300,20,3000,'android',2);

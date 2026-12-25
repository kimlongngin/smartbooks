-- Short code: an extra, easy-to-type product number (0001, 0002 …) for sellers.
-- It sits next to the SKU and barcode — neither of those is changed.
ALTER TABLE "app"."products" ADD COLUMN "short_code" TEXT;

-- Next free short code for a company: continues the numeric series, 4 digits minimum,
-- and skips any number already used as a short code, SKU or barcode in that company.
CREATE OR REPLACE FUNCTION "app"."next_product_short_code"(p_company uuid) RETURNS text AS $$
DECLARE
  mx bigint;
  w int;
  candidate text;
BEGIN
  SELECT COALESCE(MAX(short_code::bigint), 0), COALESCE(MAX(length(short_code)), 4)
    INTO mx, w
    FROM "app"."products"
   WHERE company_id = p_company AND short_code ~ '^[0-9]{1,9}$';
  LOOP
    mx := mx + 1;
    candidate := lpad(mx::text, greatest(4, w, length(mx::text)), '0');
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM "app"."products"
       WHERE company_id = p_company
         AND (upper(btrim(short_code)) = candidate OR upper(btrim(sku)) = candidate OR btrim(barcode) = candidate)
    );
  END LOOP;
  RETURN candidate;
END $$ LANGUAGE plpgsql;

-- Every new product gets a short code, whichever screen or service creates it.
CREATE OR REPLACE FUNCTION "app"."assign_product_short_code"() RETURNS trigger AS $$
BEGIN
  IF NEW.short_code IS NULL OR btrim(NEW.short_code) = '' THEN
    PERFORM pg_advisory_xact_lock(hashtext('product_short_code:' || NEW.company_id::text));
    NEW.short_code := "app"."next_product_short_code"(NEW.company_id);
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- Existing products: a numeric SKU (0001 …) becomes the short code as-is…
UPDATE "app"."products" SET short_code = sku WHERE sku ~ '^[0-9]{4,6}$';

-- …every other product gets the next numbers, oldest first.
WITH base AS (
  SELECT company_id, MAX(short_code::bigint) AS mx
    FROM "app"."products" WHERE short_code IS NOT NULL GROUP BY company_id
), numbered AS (
  SELECT id, company_id, row_number() OVER (PARTITION BY company_id ORDER BY created_at, id) AS rn
    FROM "app"."products" WHERE short_code IS NULL
)
UPDATE "app"."products" p
   SET short_code = lpad((COALESCE(b.mx, 0) + n.rn)::text, greatest(4, length((COALESCE(b.mx, 0) + n.rn)::text)), '0')
  FROM numbered n LEFT JOIN base b ON b.company_id = n.company_id
 WHERE p.id = n.id;

CREATE UNIQUE INDEX "products_company_id_short_code_key" ON "app"."products"("company_id", "short_code");

CREATE TRIGGER "products_assign_short_code"
  BEFORE INSERT ON "app"."products"
  FOR EACH ROW EXECUTE FUNCTION "app"."assign_product_short_code"();

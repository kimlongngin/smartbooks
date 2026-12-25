-- Short courses: the school's own name, logo and contact details (set by each business)
ALTER TABLE "app"."education_settings" ADD COLUMN IF NOT EXISTS "school_name" TEXT;
ALTER TABLE "app"."education_settings" ADD COLUMN IF NOT EXISTS "school_name_km" TEXT;
ALTER TABLE "app"."education_settings" ADD COLUMN IF NOT EXISTS "school_logo_url" TEXT;
ALTER TABLE "app"."education_settings" ADD COLUMN IF NOT EXISTS "school_phone" TEXT;
ALTER TABLE "app"."education_settings" ADD COLUMN IF NOT EXISTS "school_address" TEXT;

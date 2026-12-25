-- AlterTable
ALTER TABLE "dataset_versions" ADD COLUMN     "output_schema" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "rule_stats" JSONB NOT NULL DEFAULT '{}';

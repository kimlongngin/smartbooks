-- Voice messages in the Sales Inbox: customer voice notes (Telegram, Messenger, web chat), seller recordings and
-- the AI's spoken replies. The transcript or spoken text stays in "body".
ALTER TABLE "social_messages" ADD COLUMN "audio_path" TEXT;
ALTER TABLE "social_messages" ADD COLUMN "audio_mime" TEXT;
ALTER TABLE "social_messages" ADD COLUMN "audio_seconds" DOUBLE PRECISION;

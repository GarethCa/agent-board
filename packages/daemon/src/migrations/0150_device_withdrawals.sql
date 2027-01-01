-- backward-safe: only columns, each null or with a default: an older daemon reads none of them. Until a newer one runs again, it
-- may type a withdrawn message again, and forgets ids without keeping how new they were.
-- 1 for a message withdrawn once its text had gone in (its device revoked or made read-only): never typed again, a restart after.
ALTER TABLE outbox ADD COLUMN withdrawn INTEGER NOT NULL DEFAULT 0;
-- When the device signed the message, in milliseconds since 1970, by its own word.
ALTER TABLE device_messages ADD COLUMN signed_at INTEGER;
-- The newest `signed_at` of the device's messages whose ids are forgotten: one signed no later may have been taken before, so
-- it is refused, even if this machine's clock went far ahead and came back.
ALTER TABLE devices ADD COLUMN forgotten_to INTEGER;

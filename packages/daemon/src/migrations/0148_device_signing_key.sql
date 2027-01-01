-- backward-safe: it only adds a column, which an older daemon never reads; a device one pairs has null here, as below.
-- The public half of the key a device signs with, given as it paired: its SubjectPublicKeyInfo, in base64url. Null for a
-- device that gave none, one paired before this column among them: a key is never added later, only by pairing again.
ALTER TABLE devices ADD COLUMN signing_key TEXT;

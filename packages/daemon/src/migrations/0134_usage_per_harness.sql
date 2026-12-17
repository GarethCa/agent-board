-- backward-safe: a new table; the old one stays for an older daemon.
-- One newest usage reading per harness, each with the windows its plan has: Claude's 5-hour and weekly, whatever Codex's
-- plan gives. `windows` is a JSON array of {minutes, used, resetsAt (epoch seconds, or null)}. The old single
-- reading's table stays, for an older daemon on this database; nothing reads it any more.
CREATE TABLE usage_readings (
  harness TEXT PRIMARY KEY,
  windows TEXT NOT NULL,
  read_at TEXT NOT NULL
);

INSERT INTO usage_readings (harness, windows, read_at)
SELECT 'claude', (
  SELECT json_group_array(json_object('minutes', minutes, 'used', used, 'resetsAt', resets_at))
  FROM (
    SELECT 300 AS minutes, five_hour_used AS used, five_hour_resets_at AS resets_at
    UNION ALL
    SELECT 10080, seven_day_used, seven_day_resets_at
  )
  WHERE used IS NOT NULL
), read_at
FROM usage_reading
WHERE five_hour_used IS NOT NULL OR seven_day_used IS NOT NULL;

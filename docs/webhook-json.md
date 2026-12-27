# Take agent-board's notifications as JSON

A webhook channel that sends **Plain JSON** makes one `POST` to your address for each notification, so a script or a service of yours can act on it. Add one in Settings › Alerts › **Add a channel** › **Webhook**, and paste the address: **Plain JSON** is picked under Sends for any address that isn't Slack's or Discord's. **Send a test** tries it before you save.

## The body

```json
{
  "id": "5f0c1a9be27d4c3f8a6b0d1e2f3a4b5c",
  "event": "merged",
  "title": "Fix login’s pull request merged",
  "body": "#412 Keep the session after a restart",
  "agent": "Fix login",
  "board": null,
  "url": "https://github.com/example/app/pull/412",
  "happenedAt": "2026-12-24T09:30:00.000Z"
}
```

The words in `title` and `body` are only an example: they are for people, and may be put differently in a later version.

| Field | Type | What it is |
|---|---|---|
| `id` | string | The same each time one notification is sent. Use it to drop a repeat. |
| `event` | string | `needs-you`, `finished`, `stuck` or `merged`; `test` for a test. |
| `title` | string | Who it is about, in at most 200 characters. |
| `body` | string | One line of at most 200 characters. For a permission prompt it is the tool's name only, never its command or file. |
| `agent` | string or null | The agent's name. Null when it isn't about one agent. |
| `board` | string or null | The agent's board, when it isn't the one on screen. |
| `url` | string or null | The pull request that merged. Null for every other event. |
| `happenedAt` | string | When it happened, in UTC (ISO 8601). It can be hours before it was sent, after quiet hours or a retry. |

## What you can rely on

- These fields keep their names, types and meanings, and every one is always there.
- New fields may be added, and new values of `event`. Ignore what you don't know.
- `title`, `body`, `agent` and `board` hold text an agent may have written. It is raw: not escaped for HTML, Markdown or a shell. Treat it as you would any stranger's text, and escape it for wherever you show or use it.

## What to answer

- **Any `2xx`** within ten seconds: it was taken.
- **`408`, `429`, a `5xx` or no answer**: it is sent again later, with the same `id`. A `Retry-After` of up to an hour is kept to.
- **A redirect or any other `4xx`**: the channel stops, Settings › Alerts says why, and what waits is kept until you put it right. `404` and `410` read as "gone".

The request has `content-type: application/json` and no signature. Whoever has the address can post to it, so put something nobody can guess in it, and replace it in the channel's **Set up** if it gets out.

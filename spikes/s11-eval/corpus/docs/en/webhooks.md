---
title: Webhooks
url: https://help.norrfield.example/en/webhooks
---
# Webhooks

Webhooks send an HTTPS POST to your server when an event happens in your home. Manage them through the cloud API (scope `webhooks:manage`). An account can have up to 10 webhook endpoints, and they must use HTTPS.

## Events

`device.offline`, `battery.low`, `alarm.smoke`, `alarm.leak`, `automation.failed`.

## Verifying a webhook

Each request carries two headers:

- `X-Norrfield-Timestamp`: when it was sent (Unix seconds). Reject requests older than 5 minutes.
- `X-Norrfield-Signature`: the HMAC-SHA256 of the timestamp, a dot and the raw request body, keyed with your webhook secret, in hex.

## Retries

If your server doesn't answer with a 2xx status within 10 seconds, we retry 6 times: after 1 minute, 5 minutes, 30 minutes, 2 hours, 6 hours and 15 hours. An endpoint that keeps failing for 3 days is disabled, and we email you.

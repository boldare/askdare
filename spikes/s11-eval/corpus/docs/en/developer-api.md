---
title: Cloud API for developers (v2)
url: https://help.norrfield.example/en/developer-api
---
# Cloud API (v2)

The cloud API lets your own software read and control your Norrfield home from anywhere. It needs a Plus or Premium plan.

## Basics

- **Base URL:** `https://api.norrfield.example/v2`
- **Authentication:** a personal access token in the `Authorization: Bearer` header. Create tokens in the app under Settings > Developer. Tokens expire after 90 days.
- **Scopes:** `devices:read`, `devices:write`, `energy:read`, `webhooks:manage`.

## Rate limits

| Plan | Requests per minute |
| --- | --- |
| Plus | 60 |
| Premium | 300 |

Over the limit, the API answers `429 Too Many Requests` with a `Retry-After` header in seconds.

## Webhooks

The API can call your server when something happens; see [Webhooks](webhooks).

API v1 is no longer available; see the v1 shutdown notice.

---
title: Local API on the H2 Hub
url: https://help.norrfield.example/en/local-api
---
# Local API

The H2 Hub offers a local HTTPS API, so home automation software on your network can read and control devices without the cloud. It is generally available from firmware 5.6 (it was a beta from 5.2). The H2 Mini and H1 don't have a local API.

## Connecting

- **Address:** `https://norrfield-hub.local:8443` (or the hub's IP address on port 8443).
- **Certificate:** the hub uses a self-signed certificate. Its fingerprint is shown in the app under Hub > Local API.
- **Tokens:** create a token in the app under Hub > Local API. Tokens don't expire, but you can revoke them there. A hub can have up to 5 tokens.

## Limits

Up to 20 requests per second per token. Live events are sent as Server-Sent Events from `/events`.

The local API keeps working without an internet connection, and it doesn't need a Plus or Premium plan.

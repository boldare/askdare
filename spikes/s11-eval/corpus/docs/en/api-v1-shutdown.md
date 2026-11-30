---
title: API v1 shutdown date brought forward
url: https://help.norrfield.example/en/api-v1-shutdown
---
# API v1 shutdown brought forward to 30 June 2026

Published 2 March 2026. This notice replaces the deprecation notice of 15 September 2025.

To close a security weakness in the way v1 API keys are checked, we are shutting down API v1 earlier than planned: on **30 June 2026** instead of 31 December 2026.

From 1 July 2026, every v1 request returns `410 Gone`. Existing v1 API keys can't be used with v2; create a personal access token instead (see [Cloud API](developer-api)).

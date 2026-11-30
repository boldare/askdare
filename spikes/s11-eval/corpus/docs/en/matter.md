---
title: Matter and Thread
url: https://help.norrfield.example/en/matter
---
# Matter and Thread

## Devices with native Matter

NT-3, NT-3 Pro, RV-2, DS-2, MS-2, SP-2 and AQ-2 are Matter devices over Thread. You can add them to any Matter controller with the pairing code on the device label and on the card in the box. Each device can be shared with up to 5 Matter controllers at the same time (multi-admin).

They need a Thread border router: the H2 Hub (firmware 5.3 or later), the H2 Mini, or a border router from another brand.

## Zigbee devices in Matter

Older Zigbee devices (NT-1, NT-2, NT-2 Pro, RV-1, DS-1, MS-1, LS-1, SA-1, SP-1) don't speak Matter themselves. The **H2 Hub** makes them available to Matter controllers through its Matter bridge (firmware 5.4 or later). The H2 Mini and the H1 don't have a Matter bridge.

The SA-1 Smoke Alarm appears in Matter controllers as a read-only sensor: it can't be silenced or tested from another app.

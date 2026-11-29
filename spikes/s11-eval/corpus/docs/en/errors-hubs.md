---
title: Hub status and error codes (H1, H2, H2 Mini)
url: https://help.norrfield.example/en/errors-hubs
---

# Hub status and error codes (H1, H2, H2 Mini)

Hub errors appear in the app under Hub > Status. The LED on the hub also changes colour.

## H01

**Meaning:** No internet connection (LED blinks orange).

**What to do:** Check the router. Automations and schedules keep running locally; remote access and notifications pause.

## H02

**Meaning:** Zigbee radio fault (LED solid red).

**What to do:** Restart the hub by unplugging it for 10 seconds. If H02 stays, contact support.

## H03

**Meaning:** Thread network fault (H2 and H2 Mini).

**What to do:** Another Thread border router may be using a conflicting network. Open Hub > Thread and choose Repair network.

## H04

**Meaning:** Device limit reached.

**What to do:** The hub cannot pair more devices. H1 supports 50 devices, H2 Mini 40. For H2 see the current limit in the firmware release notes.

## H05

**Meaning:** Storage almost full.

**What to do:** Event history on the hub is trimmed automatically. No action is needed unless the code stays for more than a day.

## H06

**Meaning:** Cloud backup failed (H2, firmware 5.5 or later).

**What to do:** The hub retries every 6 hours. Check that the hub has internet access.

## H07

**Meaning:** Hub overheating (LED blinks red).

**What to do:** Move the hub out of direct sun and away from radiators. It needs 10 cm of free space around it.

## H08

**Meaning:** Wi-Fi password rejected (H2 and H2 Mini).

**What to do:** Reconnect the hub to Wi-Fi under Hub > Network. Ethernet on H2 keeps working if it is plugged in.

## H09

**Meaning:** Firmware rollback.

**What to do:** An update failed and the hub returned to the previous version. It tries again within 24 hours.

## H10

**Meaning:** Clock out of sync.

**What to do:** The hub could not reach a time server. Schedules may run up to a few minutes late until it reconnects.

## Still stuck?

Contact support from the app (Help > Contact) and tell us the code and the device.

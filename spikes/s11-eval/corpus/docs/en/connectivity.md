---
title: Fixing connection problems (Zigbee and Thread)
url: https://help.norrfield.example/en/connectivity
---
# Connection problems

Norrfield devices build a mesh network. Mains-powered devices repeat the signal for others (they are routers); battery devices don't.

- **Zigbee routers:** SP-1, NT-2 Pro and the hubs.
- **Thread routers:** SP-2, NT-3 Pro, AQ-2 (when on USB power) and the hubs.

## Tips

- Keep a router within about 10 m, through no more than two walls, of each battery device.
- The H2's Zigbee channel is 15 by default. If your Wi-Fi is busy on the same frequencies, change it under Hub > Zigbee > Channel (11, 15, 20 or 25). Changing the channel can take up to 30 minutes while devices move.
- Thread devices choose their routes automatically. Use Hub > Thread > Repair network if a device stays offline.

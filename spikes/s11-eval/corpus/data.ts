/**
 * Structured facts behind the generated part of the corpus (datasheets, price lists, error codes,
 * release notes). Norrfield Home is fictional: every name, number, address and date is invented
 * for this spike. The hand-written documents in docs/ must agree with these facts, except where a
 * document is deliberately superseded or regional (see corpus/SOURCES.md).
 */

export interface Product {
  readonly id: string;
  readonly name: string;
  readonly family: 'thermostat' | 'valve' | 'sensor' | 'hub' | 'plug' | 'air';
  readonly released: string;
  readonly status: string;
  readonly specs: readonly (readonly [string, string])[];
  /** PLN, EUR, GBP; undefined where not sold. Price list from 2026-01-01. */
  readonly priceJan?: readonly [string, string, string];
  /** Price list from 2026-07-01. */
  readonly priceJul?: readonly [string, string, string];
  readonly blurb: string;
}

const zigbee = 'Zigbee 3.0';
const thread = 'Thread 1.4, Matter 1.4';

export const PRODUCTS: readonly Product[] = [
  {
    id: 'NT-1', name: 'NT-1 Thermostat', family: 'thermostat', released: '2019', status: 'Discontinued June 2025; firmware support until June 2028',
    blurb: 'The first Norrfield thermostat for wet heating systems with a boiler relay.',
    specs: [['Radio', zigbee], ['Power', '2 x AA batteries'], ['Battery life', 'up to 12 months'], ['Temperature range (setpoint)', '5-30 °C in 0.5 °C steps'], ['Operating temperature', '0-40 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '86 x 86 x 24 mm'], ['Weight', '140 g (with batteries)'], ['Display', 'Monochrome LCD'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'NT-2', name: 'NT-2 Thermostat', family: 'thermostat', released: '2022', status: 'On sale',
    blurb: 'A battery thermostat for boilers and underfloor heating controllers.',
    priceJan: ['449 PLN', '€99', '£89'], priceJul: ['429 PLN', '€95', '£85'],
    specs: [['Radio', zigbee], ['Power', '2 x AA batteries'], ['Battery life', 'up to 18 months'], ['Temperature range (setpoint)', '5-30 °C in 0.5 °C steps'], ['Operating temperature', '0-40 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '86 x 86 x 22 mm'], ['Weight', '150 g (with batteries)'], ['Display', 'Monochrome e-ink'], ['Boiler interface', 'Volt-free relay, max 3 A'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'NT-2 Pro', name: 'NT-2 Pro Thermostat', family: 'thermostat', released: '2022', status: 'On sale',
    blurb: 'The mains-powered NT-2 with a humidity sensor and OpenTherm.',
    priceJan: ['599 PLN', '€129', '£115'], priceJul: ['579 PLN', '€125', '£109'],
    specs: [['Radio', zigbee], ['Power', '230 V AC wired (no battery)'], ['Sensors', 'Temperature, humidity'], ['Temperature range (setpoint)', '5-30 °C in 0.5 °C steps'], ['Operating temperature', '0-40 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '86 x 86 x 24 mm'], ['Weight', '165 g'], ['Display', 'Monochrome e-ink'], ['Boiler interface', 'OpenTherm 4.0 or volt-free relay, max 5 A'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'NT-3', name: 'NT-3 Thermostat', family: 'thermostat', released: '2025', status: 'On sale',
    blurb: 'Our Thread and Matter thermostat with adaptive early start.',
    priceJan: ['549 PLN', '€119', '£105'], priceJul: ['549 PLN', '€119', '£105'],
    specs: [['Radio', thread], ['Power', '2 x AA batteries'], ['Battery life', 'up to 18 months (see firmware release notes for updates)'], ['Temperature range (setpoint)', '5-32 °C in 0.1 °C steps'], ['Operating temperature', '0-45 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '90 x 90 x 21 mm'], ['Weight', '140 g (with batteries)'], ['Display', 'Colour LCD, 2.4 in'], ['Boiler interface', 'OpenTherm 4.0 or volt-free relay, max 3 A'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'NT-3 Pro', name: 'NT-3 Pro Thermostat', family: 'thermostat', released: '2025', status: 'On sale',
    blurb: 'The mains-powered NT-3 with a presence sensor for room-by-room comfort.',
    priceJan: ['749 PLN', '€165', '£145'], priceJul: ['699 PLN', '€155', '£135'],
    specs: [['Radio', thread], ['Power', '230 V AC or 24 V AC/DC wired'], ['Sensors', 'Temperature, humidity, presence (mmWave, 4 m)'], ['Temperature range (setpoint)', '5-32 °C in 0.1 °C steps'], ['Operating temperature', '0-45 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '90 x 90 x 23 mm'], ['Weight', '160 g'], ['Display', 'Colour LCD, 2.4 in'], ['Boiler interface', 'OpenTherm 4.0 or volt-free relay, max 5 A'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'RV-1', name: 'RV-1 Radiator Valve', family: 'valve', released: '2021', status: 'On sale',
    blurb: 'A smart radiator valve head for most thermostatic radiator valves.',
    priceJan: ['229 PLN', '€49', '£45'], priceJul: ['199 PLN', '€45', '£39'],
    specs: [['Radio', zigbee], ['Power', '2 x AA batteries'], ['Battery life', 'up to 12 months'], ['Thread fitting', 'M30 x 1.5 (adapters for M28 x 1.5 included)'], ['Stroke', '4.5 mm'], ['Noise', 'below 30 dB(A) while moving'], ['Operating temperature', '0-50 °C'], ['Dimensions', '55 x 55 x 92 mm'], ['Weight', '190 g (with batteries)'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'RV-2', name: 'RV-2 Radiator Valve', family: 'valve', released: '2025', status: 'On sale',
    blurb: 'A quieter Thread valve head with open-window detection.',
    priceJan: ['279 PLN', '€59', '£55'], priceJul: ['279 PLN', '€59', '£55'],
    specs: [['Radio', thread], ['Power', '2 x AA batteries'], ['Battery life', 'up to 24 months'], ['Thread fitting', 'M30 x 1.5 (adapters for M28 x 1.5 and M32 x 1 included)'], ['Stroke', '4.5 mm'], ['Noise', 'below 25 dB(A) while moving'], ['Operating temperature', '0-50 °C'], ['Dimensions', '53 x 53 x 85 mm'], ['Weight', '175 g (with batteries)'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'DS-1', name: 'DS-1 Door and Window Sensor', family: 'sensor', released: '2020', status: 'On sale',
    blurb: 'A small contact sensor for doors and windows.',
    priceJan: ['79 PLN', '€17', '£15'], priceJul: ['79 PLN', '€17', '£15'],
    specs: [['Radio', zigbee], ['Power', '1 x CR2032 coin cell'], ['Battery life', 'up to 24 months'], ['Range', 'up to 30 m indoors'], ['Operating temperature', '-10 to 50 °C'], ['Ingress protection', 'IP20 (indoor use only)'], ['Dimensions', '45 x 22 x 11 mm (sensor), 30 x 12 x 9 mm (magnet)'], ['Weight', '18 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'DS-2', name: 'DS-2 Door and Window Sensor', family: 'sensor', released: '2025', status: 'On sale',
    blurb: 'A weather-sealed Thread contact sensor for doors, windows, garages and sheds.',
    priceJan: ['99 PLN', '€22', '£19'], priceJul: ['89 PLN', '€19', '£17'],
    specs: [['Radio', thread], ['Power', '1 x CR2032 coin cell'], ['Battery life', 'up to 36 months'], ['Range', 'up to 40 m indoors'], ['Operating temperature', '-20 to 55 °C'], ['Ingress protection', 'IP54'], ['Dimensions', '48 x 24 x 12 mm (sensor), 30 x 12 x 9 mm (magnet)'], ['Weight', '20 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'MS-1', name: 'MS-1 Motion Sensor', family: 'sensor', released: '2020', status: 'On sale',
    blurb: 'A passive infrared motion sensor for rooms and hallways.',
    priceJan: ['119 PLN', '€25', '£22'], priceJul: ['119 PLN', '€25', '£22'],
    specs: [['Radio', zigbee], ['Power', '1 x CR2450 coin cell'], ['Battery life', 'up to 24 months'], ['Detection', 'up to 7 m, 120° field of view'], ['Pet immunity', 'no'], ['Operating temperature', '-10 to 45 °C'], ['Ingress protection', 'IP20'], ['Dimensions', '50 x 50 x 32 mm'], ['Weight', '42 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'MS-2', name: 'MS-2 Motion Sensor', family: 'sensor', released: '2025', status: 'On sale',
    blurb: 'A Thread motion sensor with a light sensor and pet immunity.',
    priceJan: ['149 PLN', '€32', '£29'], priceJul: ['149 PLN', '€32', '£29'],
    specs: [['Radio', thread], ['Power', '2 x AAA batteries'], ['Battery life', 'up to 30 months'], ['Detection', 'up to 9 m, 140° field of view'], ['Light sensor', '0-10,000 lux'], ['Pet immunity', 'pets up to 20 kg'], ['Operating temperature', '-10 to 45 °C'], ['Ingress protection', 'IP44'], ['Dimensions', '55 x 55 x 35 mm'], ['Weight', '58 g (with batteries)'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'LS-1', name: 'LS-1 Leak Sensor', family: 'sensor', released: '2021', status: 'On sale',
    blurb: 'A water leak sensor with a built-in siren.',
    priceJan: ['99 PLN', '€22', '£19'], priceJul: ['99 PLN', '€22', '£19'],
    specs: [['Radio', zigbee], ['Power', '1 x CR2032 coin cell'], ['Battery life', 'up to 24 months'], ['Siren', '85 dB at 1 m'], ['Probe', 'Gold-plated contacts, triggers at 0.5 mm of water'], ['Operating temperature', '0-50 °C'], ['Ingress protection', 'IP67'], ['Dimensions', '60 x 60 x 18 mm'], ['Weight', '45 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'SA-1', name: 'SA-1 Smoke Alarm', family: 'sensor', released: '2022', status: 'On sale in Poland and Germany; not sold in the UK',
    blurb: 'A connected optical smoke alarm that also works without the hub.',
    priceJan: ['249 PLN', '€55', '–'], priceJul: ['249 PLN', '€55', '–'],
    specs: [['Radio', `${zigbee} (alarm works standalone)`], ['Power', 'Sealed lithium battery, 10-year life'], ['Sensor', 'Optical (photoelectric) smoke chamber'], ['Siren', '85 dB at 3 m'], ['Standard', 'EN 14604'], ['Operating temperature', '0-40 °C'], ['Dimensions', '110 mm diameter, 38 mm high'], ['Weight', '160 g'], ['Manufacturer warranty', '5 years']],
  },
  {
    id: 'AQ-1', name: 'AQ-1 Air Quality Monitor', family: 'air', released: '2023', status: 'On sale',
    blurb: 'An indoor air quality monitor for particulates and CO2.',
    priceJan: ['499 PLN', '€109', '£99'], priceJul: ['469 PLN', '€99', '£89'],
    specs: [['Radio', 'Wi-Fi 2.4 GHz'], ['Power', 'USB-C, 5 V 1 A (no battery)'], ['Measures', 'PM2.5, CO2 (NDIR, 400-5,000 ppm), temperature, humidity'], ['Display', 'Colour ring light'], ['Update interval', 'every 60 s'], ['Operating temperature', '0-40 °C'], ['Dimensions', '80 x 80 x 110 mm'], ['Weight', '210 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'AQ-2', name: 'AQ-2 Air Quality Monitor', family: 'air', released: 'May 2026', status: 'On sale since 12 May 2026',
    blurb: 'Our second air quality monitor adds VOC and PM1/PM10, and runs for hours on battery.',
    priceJul: ['649 PLN', '€139', '£125'],
    specs: [['Radio', thread], ['Power', 'USB-C, 5 V 1 A, with 2,000 mAh backup battery (about 8 hours)'], ['Measures', 'PM1, PM2.5, PM10, CO2 (NDIR, 400-10,000 ppm), VOC index, temperature, humidity'], ['Display', 'E-ink, 4.2 in'], ['Update interval', 'every 30 s'], ['Operating temperature', '0-40 °C'], ['Dimensions', '96 x 70 x 120 mm'], ['Weight', '260 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'H1', name: 'H1 Hub', family: 'hub', released: '2019', status: 'Discontinued 2024; cloud service ends 31 March 2027',
    blurb: 'The first Norrfield hub, for Zigbee devices only.',
    specs: [['Radio', 'Zigbee 3.0'], ['Network', 'Ethernet only'], ['Power', 'Micro-USB, 5 V 1 A'], ['Maximum devices', '50'], ['Local mode', 'yes (schedules keep running offline)'], ['Dimensions', '90 x 90 x 25 mm'], ['Weight', '120 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'H2', name: 'H2 Hub', family: 'hub', released: '2023', status: 'On sale',
    blurb: 'Our main hub: Zigbee and Thread, Ethernet and Wi-Fi.',
    priceJan: ['399 PLN', '€89', '£79'], priceJul: ['379 PLN', '€85', '£75'],
    specs: [['Radio', 'Zigbee 3.0, Thread border router (firmware 5.3 or later)'], ['Network', 'Ethernet (100 Mbit/s) and Wi-Fi 5'], ['Power', 'USB-C, 5 V 2 A, adapter included'], ['Maximum devices', '100'], ['Backup battery', 'none'], ['Local API', 'yes (firmware 5.2 beta, 5.6 general availability)'], ['Dimensions', '110 x 110 x 28 mm'], ['Weight', '210 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'H2 Mini', name: 'H2 Mini Hub', family: 'hub', released: '2024', status: 'On sale',
    blurb: 'A compact Wi-Fi hub for flats and small homes.',
    priceJan: ['249 PLN', '€55', '£49'], priceJul: ['249 PLN', '€55', '£49'],
    specs: [['Radio', 'Zigbee 3.0, Thread border router'], ['Network', 'Wi-Fi 5 only (no Ethernet)'], ['Power', 'USB-C, 5 V 1 A'], ['Maximum devices', '40'], ['Local API', 'no'], ['Dimensions', '70 x 70 x 20 mm'], ['Weight', '85 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'SP-1', name: 'SP-1 Smart Plug', family: 'plug', released: '2021', status: 'On sale in Poland and Germany; not sold in the UK',
    blurb: 'A Zigbee smart plug that also repeats the Zigbee signal.',
    priceJan: ['69 PLN', '€15', '–'], priceJul: ['69 PLN', '€15', '–'],
    specs: [['Radio', `${zigbee} (router)`], ['Socket', 'Type E/F (Schuko-compatible)'], ['Maximum load', '16 A, 3,680 W'], ['Energy metering', 'no'], ['Operating temperature', '0-35 °C'], ['Dimensions', '55 x 55 x 75 mm'], ['Weight', '90 g'], ['Manufacturer warranty', '2 years']],
  },
  {
    id: 'SP-2', name: 'SP-2 Smart Plug', family: 'plug', released: '2025', status: 'On sale',
    blurb: 'A Thread smart plug with energy metering, in EU and UK versions.',
    priceJan: ['99 PLN', '€22', '£19'], priceJul: ['99 PLN', '€22', '£19'],
    specs: [['Radio', `${thread} (router)`], ['Socket', 'Type E/F (EU version) or Type G (UK version)'], ['Maximum load', 'EU: 16 A, 3,680 W; UK: 13 A, 3,000 W'], ['Energy metering', 'yes, accuracy ±1%'], ['Operating temperature', '0-35 °C'], ['Dimensions', 'EU: 52 x 52 x 70 mm; UK: 52 x 52 x 60 mm'], ['Weight', '95 g'], ['Manufacturer warranty', '2 years']],
  },
];

/** Error codes per family: code, what the device shows, meaning, what to do. */
export const ERROR_CODES: Record<string, { title: string; slug: string; intro: string; codes: readonly (readonly [string, string, string])[] }> = {
  thermostat: {
    title: 'Thermostat error codes (NT-1, NT-2, NT-2 Pro, NT-3, NT-3 Pro)',
    slug: 'errors-thermostats',
    intro: 'Thermostats show an error code on the display and in the app. Codes E01 to E12 apply to all Norrfield thermostats unless a line says otherwise.',
    codes: [
      ['E01', 'Internal temperature sensor fault.', 'Restart the thermostat by removing the batteries (or switching off the power) for 30 seconds. If E01 comes back, contact support: the unit needs replacing.'],
      ['E02', 'Batteries critically low.', 'Replace both batteries with new AA alkaline or lithium batteries. Do not mix old and new batteries.'],
      ['E03', 'No connection to the hub for more than 2 hours.', 'Check that the hub is online. Move the thermostat or add a mains-powered device (such as a smart plug) between them to extend the network.'],
      ['E04', 'Boiler relay did not respond.', 'Check the wiring to the boiler terminals. On NT-2 Pro, NT-3 and NT-3 Pro check whether OpenTherm or relay mode is selected under Settings > Boiler.'],
      ['E05', 'OpenTherm communication lost (NT-2 Pro, NT-3, NT-3 Pro).', 'Switch the boiler off and on. If the boiler does not support OpenTherm 2.2 or later, use relay mode.'],
      ['E06', 'Room temperature below 3 °C.', 'Frost protection has switched the heating on. Check that the boiler is running.'],
      ['E07', 'Firmware update failed.', 'The thermostat keeps working on the previous firmware. It retries the update the next night. If it fails three nights in a row, restart the hub.'],
      ['E08', 'Calibration offset out of range.', 'The offset can be set between -3 °C and +3 °C. Reset it under Settings > Calibration.'],
      ['E09', 'Humidity sensor fault (NT-2 Pro, NT-3 Pro).', 'Heating keeps working. Contact support for a replacement if the error stays for more than 24 hours.'],
      ['E10', 'Presence sensor blocked (NT-3 Pro).', 'Remove anything within 30 cm in front of the thermostat. The presence sensor needs a clear view of the room.'],
      ['E11', 'Supply voltage out of range (wired models).', 'The thermostat measured less than 195 V or more than 253 V on a 230 V supply. Ask an electrician to check the circuit.'],
      ['E12', 'Clock not set.', 'The thermostat lost the time after a long power cut. It sets itself as soon as it reconnects to the hub.'],
    ],
  },
  valve: {
    title: 'Radiator valve error codes (RV-1, RV-2)',
    slug: 'errors-valves',
    intro: 'Radiator valves blink their LED red and show the code in the app.',
    codes: [
      ['V01', 'Valve pin not found during calibration.', 'Check that the valve head is screwed fully onto the valve body and that the right adapter is used. Then start calibration again from the app.'],
      ['V02', 'Motor blocked.', 'The valve pin may be stuck after the summer. Remove the head, press the pin in and out by hand a few times, refit the head and calibrate.'],
      ['V03', 'Batteries low.', 'Replace both AA batteries. The valve opens fully before shutting down, so the radiator keeps heating.'],
      ['V04', 'No connection to the hub.', 'Bring the hub or a mains-powered router device closer. RV-1 needs a Zigbee router, RV-2 a Thread router.'],
      ['V05', 'Valve stroke too short (less than 1 mm).', 'The valve body is not compatible or is damaged. Ask a plumber to check the valve insert.'],
      ['V06', 'Open window detected.', 'Not a fault: heating is paused for up to 30 minutes (RV-2; RV-1 pauses for 15 minutes).'],
      ['V07', 'Frost protection active.', 'Room temperature fell below the frost protection setting, so the valve opened fully.'],
      ['V08', 'Anti-limescale run failed.', 'Every Thursday at 11:00 the valve moves once fully to prevent limescale. If it fails, check for V02.'],
    ],
  },
  hub: {
    title: 'Hub status and error codes (H1, H2, H2 Mini)',
    slug: 'errors-hubs',
    intro: 'Hub errors appear in the app under Hub > Status. The LED on the hub also changes colour.',
    codes: [
      ['H01', 'No internet connection (LED blinks orange).', 'Check the router. Automations and schedules keep running locally; remote access and notifications pause.'],
      ['H02', 'Zigbee radio fault (LED solid red).', 'Restart the hub by unplugging it for 10 seconds. If H02 stays, contact support.'],
      ['H03', 'Thread network fault (H2 and H2 Mini).', 'Another Thread border router may be using a conflicting network. Open Hub > Thread and choose Repair network.'],
      ['H04', 'Device limit reached.', 'The hub cannot pair more devices. H1 supports 50 devices, H2 Mini 40. For H2 see the current limit in the firmware release notes.'],
      ['H05', 'Storage almost full.', 'Event history on the hub is trimmed automatically. No action is needed unless the code stays for more than a day.'],
      ['H06', 'Cloud backup failed (H2, firmware 5.5 or later).', 'The hub retries every 6 hours. Check that the hub has internet access.'],
      ['H07', 'Hub overheating (LED blinks red).', 'Move the hub out of direct sun and away from radiators. It needs 10 cm of free space around it.'],
      ['H08', 'Wi-Fi password rejected (H2 and H2 Mini).', 'Reconnect the hub to Wi-Fi under Hub > Network. Ethernet on H2 keeps working if it is plugged in.'],
      ['H09', 'Firmware rollback.', 'An update failed and the hub returned to the previous version. It tries again within 24 hours.'],
      ['H10', 'Clock out of sync.', 'The hub could not reach a time server. Schedules may run up to a few minutes late until it reconnects.'],
    ],
  },
  sensor: {
    title: 'Sensor error codes (DS-1, DS-2, MS-1, MS-2, LS-1, SA-1, AQ-1, AQ-2)',
    slug: 'errors-sensors',
    intro: 'Sensors report errors in the app. Smoke alarm faults also chirp every 45 seconds.',
    codes: [
      ['S01', 'Battery low.', 'Replace the battery within 2 weeks. The SA-1 battery is sealed: replace the whole alarm.'],
      ['S02', 'Tamper: the cover was opened (DS-2, MS-2).', 'Close the cover. The alert clears by itself.'],
      ['S03', 'Leak probe dirty or wet for more than 24 hours (LS-1).', 'Dry the sensor and clean the gold contacts with a dry cloth.'],
      ['S04', 'Smoke chamber dirty (SA-1).', 'Vacuum the openings gently. If S04 returns within a week, replace the alarm.'],
      ['S05', 'CO2 sensor needs recalibration (AQ-1, AQ-2).', 'Place the monitor in fresh outdoor air or by an open window for 20 minutes, then choose Calibrate CO2 in the app.'],
      ['S06', 'Particle sensor fan blocked (AQ-1, AQ-2).', 'Unplug the monitor and blow out the air inlet. Never use water or cleaning sprays.'],
    ],
  },
};

export interface Release {
  readonly product: 'H2' | 'NT-3';
  readonly version: string;
  readonly date: string;
  readonly changes: readonly string[];
  readonly fixes?: readonly string[];
  readonly known?: readonly string[];
}

export const RELEASES: readonly Release[] = [
  { product: 'H2', version: '5.0', date: '2025-01-20', changes: ['New automation engine: automations now run on the hub instead of in the cloud.', 'Automations can have up to 5 conditions each.'] },
  { product: 'H2', version: '5.1', date: '2025-03-11', changes: ['Faster pairing for DS-1 and MS-1.'], fixes: ['Schedules could start an hour late after the daylight saving time change.'] },
  { product: 'H2', version: '5.2', date: '2025-05-06', changes: ['Local API (beta) on port 8443, available on the local network as norrfield-hub.local.', 'Event history can be exported from the app as CSV.'] },
  { product: 'H2', version: '5.3', date: '2025-07-15', changes: ['The H2 is now a Thread border router. Thread devices (NT-3, RV-2, DS-2, MS-2, SP-2) can be paired directly.', 'Automations can have up to 10 conditions each.'] },
  { product: 'H2', version: '5.4', date: '2025-10-02', changes: ['Matter bridge: Zigbee devices connected to the H2 appear in Matter controllers (for example Apple Home, Google Home or Amazon Alexa).'], known: ['RV-1 valves may fail to pair. Workaround: pair them before updating, or wait for a fix.'] },
  { product: 'H2', version: '5.5', date: '2026-02-17', changes: ['The maximum number of devices per H2 hub is raised from 100 to 150.', 'Nightly cloud backup of the hub configuration (Plus and Premium plans).'], known: ['RV-1 valves may still fail to pair (see 5.4).'] },
  { product: 'H2', version: '5.6', date: '2026-08-25', changes: ['The local API leaves beta and is generally available. API tokens for the local API are created in the app under Hub > Local API.', 'Energy dashboard for SP-2 plugs.'], fixes: ['RV-1 pairing works again.'] },
  { product: 'H2', version: '5.6.1', date: '2026-09-30', changes: ['Security update. Updating is strongly recommended.'], fixes: ['The hub could restart when more than 120 devices were paired.'] },
  { product: 'NT-3', version: '3.0', date: '2025-04-08', changes: ['First release for NT-3 and NT-3 Pro.'] },
  { product: 'NT-3', version: '3.1', date: '2025-08-19', changes: ['Adaptive early start: the thermostat learns how long the room takes to heat up and starts early, by up to 2 hours, to reach the target temperature on time.'] },
  { product: 'NT-3', version: '3.2', date: '2026-01-12', changes: ['Battery life of the NT-3 rises from up to 18 months to up to 24 months, thanks to less frequent radio polling.', 'Display brightness can be set to 5 levels.'] },
  { product: 'NT-3', version: '3.3', date: '2026-06-03', changes: ['Holiday mode on the thermostat itself (previously only in the app). See the holiday mode guide for how to use it.'], fixes: ['The temperature shown could differ by 0.1 °C between the app and the display.'] },
  { product: 'NT-3', version: '3.4', date: '2026-10-20', changes: ['Open-window detection sensitivity can be set to low, medium or high (default: medium).', 'NT-3 Pro: the presence sensor range can be limited to 2, 3 or 4 m.'] },
];

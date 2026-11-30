/**
 * Writes the generated part of the corpus into corpus/docs/: product datasheets and price lists
 * (PDF, with tables), the H2 installation manual (PDF), error code pages and firmware release
 * notes (Markdown). Hand-written documents live next to them and are not touched.
 * Usage: `pnpm corpus`. Deterministic: running it twice gives the same bytes.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ERROR_CODES, PRODUCTS, RELEASES } from './data.ts';
import { PdfDocument } from './pdf.ts';

const DOCS = join(import.meta.dirname, 'docs');
const SITE = 'https://help.norrfield.example';
const manifest: Record<string, { title: string; url?: string }> = {};

async function write(path: string, content: string | Buffer): Promise<void> {
  await mkdir(dirname(join(DOCS, path)), { recursive: true });
  await writeFile(join(DOCS, path), content);
}

const slug = (id: string) => id.toLowerCase().replace(/\s+/g, '-');

// ---------------------------------------------------------------- datasheets
for (const p of PRODUCTS) {
  const title = `${p.name} datasheet`;
  const pdf = new PdfDocument(title)
    .heading(`Norrfield ${p.name}`, 18)
    .paragraph('Technical datasheet. Norrfield Home sp. z o.o., Gdansk, Poland.')
    .paragraph(p.blurb)
    .heading('Specifications', 13)
    .table(['Specification', 'Value'], p.specs, [0.35, 0.65])
    .heading('Availability', 13)
    .table(
      ['Released', 'Status'],
      [[p.released, p.status]],
      [0.35, 0.65],
    )
    .paragraph(
      'Specifications are those at release. Firmware updates can change features and limits; see the release notes in the help centre. Prices are in the current price list.',
      8,
    );
  const path = `pdf/datasheets/${slug(p.id)}.pdf`;
  await write(path, pdf.toBytes());
  manifest[path] = { title, url: `${SITE}/datasheets/${slug(p.id)}.pdf` };
}

// ---------------------------------------------------------------- price lists
const lists = [
  {
    path: 'pdf/price-list-2026-01.pdf',
    title: 'Price list, valid 1 January to 30 June 2026',
    pick: (p: (typeof PRODUCTS)[number]) => p.priceJan,
    kit: ['1,099 PLN', '€239', '£215'],
    note: 'This price list replaces the price list of 1 July 2025 and is valid until 30 June 2026.',
  },
  {
    path: 'pdf/price-list-2026-07.pdf',
    title: 'Price list, valid from 1 July 2026',
    pick: (p: (typeof PRODUCTS)[number]) => p.priceJul,
    kit: ['999 PLN', '€219', '£199'],
    note: 'This price list replaces the price list of 1 January 2026 and is valid until further notice.',
  },
];
for (const list of lists) {
  const rows = PRODUCTS.flatMap((p) => {
    const price = list.pick(p);
    return price ? [[p.name, ...price]] : [];
  });
  rows.push(['Starter kit (H2 Hub, NT-3 Thermostat, 2 x RV-2 Radiator Valve)', ...list.kit]);
  const pdf = new PdfDocument(list.title)
    .heading(`Norrfield Home: ${list.title}`, 16)
    .paragraph(list.note)
    .paragraph(
      'Recommended retail prices for the Norrfield online shop, including VAT (Poland 23%, Germany 19%, United Kingdom 20%). A dash means the product is not sold in that country. Discontinued products are not listed.',
    )
    .table(['Product', 'Poland (PLN)', 'Germany (EUR)', 'United Kingdom (GBP)'], rows, [0.46, 0.18, 0.18, 0.18]);
  await write(list.path, pdf.toBytes());
  manifest[list.path] = { title: list.title, url: `${SITE}/${list.path.replace('pdf/', 'downloads/')}` };
}

// ---------------------------------------------------------------- H2 installation manual
{
  const title = 'H2 Hub installation manual';
  const pdf = new PdfDocument(title)
    .heading('Norrfield H2 Hub: installation manual', 18)
    .paragraph('Edition 4, March 2026. Applies to H2 hubs with firmware 5.5 or later.')
    .heading('In the box', 13)
    .paragraph('H2 Hub, USB-C power adapter (5 V 2 A) with a 1.5 m cable, Ethernet cable (1 m), quick start card.')
    .heading('Where to place the hub', 13)
    .paragraph(
      'Place the hub centrally in your home, at least 1 m above the floor and at least 2 m away from microwave ovens and Wi-Fi routers if you use Zigbee channels 11-14. Keep 10 cm of free space around it for cooling. Do not place it inside a metal cabinet.',
    )
    .heading('LED colours', 13)
    .table(
      ['LED', 'Meaning'],
      [
        ['Solid white', 'Ready'],
        ['Blinking white', 'Pairing mode, for up to 5 minutes'],
        ['Green flash', 'A device was paired'],
        ['Blue pulse', 'Firmware update in progress: do not unplug the hub'],
        ['Blinking orange', 'No internet connection (H01); local automations keep running'],
        ['Solid red', 'Zigbee radio fault (H02)'],
        ['Blinking red', 'Overheating (H07)'],
        ['Off', 'No power, or the LED is switched off in the app (Hub > LED)'],
      ],
      [0.3, 0.7],
    )
    .heading('Reset button', 13)
    .table(
      ['Hold for', 'Effect'],
      [
        ['2 seconds', 'Restart'],
        ['10 seconds', 'Network reset: forgets Wi-Fi settings, keeps paired devices and automations'],
        ['30 seconds', 'Factory reset: removes all devices, automations and the hub from your account'],
      ],
      [0.3, 0.7],
    )
    .heading('Ports', 13)
    .table(
      ['Port', 'Use'],
      [
        ['USB-C', 'Power only'],
        ['Ethernet (RJ45)', '100 Mbit/s; recommended over Wi-Fi for homes with more than 50 devices'],
      ],
      [0.3, 0.7],
    )
    .heading('Electrical safety', 13)
    .paragraph('Use only the supplied adapter or a USB-C adapter rated 5 V 2 A or more. Indoor use only, 0-40 °C, non-condensing humidity.');
  const path = 'pdf/h2-installation-manual.pdf';
  await write(path, pdf.toBytes());
  manifest[path] = { title, url: `${SITE}/downloads/h2-installation-manual.pdf` };
}

// ---------------------------------------------------------------- error codes (Markdown)
for (const family of Object.values(ERROR_CODES)) {
  const body = [
    `---\ntitle: ${family.title}\nurl: ${SITE}/en/${family.slug}\n---`,
    `# ${family.title}`,
    family.intro,
    ...family.codes.map(([code, meaning, fix]) => `## ${code}\n\n**Meaning:** ${meaning}\n\n**What to do:** ${fix}`),
    '## Still stuck?\n\nContact support from the app (Help > Contact) and tell us the code and the device.',
  ].join('\n\n');
  await write(`en/${family.slug}.md`, `${body}\n`);
}

// ---------------------------------------------------------------- release notes (Markdown)
for (const r of RELEASES) {
  const name = r.product === 'H2' ? 'H2 Hub' : 'NT-3 and NT-3 Pro thermostats';
  const sections = [
    `---\ntitle: ${name} firmware ${r.version} release notes\nurl: ${SITE}/releases/${slug(r.product)}-${r.version}\n---`,
    `# ${name}: firmware ${r.version}`,
    `Released ${r.date}. Updates install automatically overnight between 02:00 and 05:00 local time.`,
    `## What's new\n\n${r.changes.map((c) => `- ${c}`).join('\n')}`,
  ];
  if (r.fixes) sections.push(`## Fixes\n\n${r.fixes.map((c) => `- ${c}`).join('\n')}`);
  if (r.known) sections.push(`## Known issues\n\n${r.known.map((c) => `- ${c}`).join('\n')}`);
  await write(`releases/${slug(r.product)}-${r.version}.md`, `${sections.join('\n\n')}\n`);
}

// ---------------------------------------------------------------- manifest (titles and URLs for PDFs)
const manifestPath = join(DOCS, 'askdare.kb.json');
let existing: Record<string, unknown> = {};
try {
  existing = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
} catch {
  // First run.
}
const merged = Object.fromEntries(Object.entries({ ...existing, ...manifest }).sort(([a], [b]) => a.localeCompare(b)));
await writeFile(manifestPath, `${JSON.stringify(merged, null, 2)}\n`);
console.log(`wrote ${Object.keys(manifest).length} PDFs, ${Object.keys(ERROR_CODES).length} error pages, ${RELEASES.length} release notes`);

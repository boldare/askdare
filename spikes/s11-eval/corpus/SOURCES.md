# Corpus sources and licence

## Where the documents come from

Every document in `docs/` was written for this spike, by the spike's author, about **Norrfield Home**, a fictional maker of smart heating and home devices. Nothing was copied from a real company, website, manual or person.

- **Hand-written:** `docs/en/*.md` (except the four `errors-*.md`), `docs/en/accessibility.html`, `docs/pl/*`, `docs/blog/*`.
- **Generated** by `generate.ts` from the facts in `data.ts`: `docs/pdf/**` (datasheets, two price lists, the H2 installation manual), `docs/en/errors-*.md` and `docs/releases/*`. `pdf.ts` writes the PDFs without any dependency, so they rebuild byte for byte.

## Licence

The documents, the cases in `../cases.json` and the generator are part of the askdare repository and fall under its licence (MIT, see the root `LICENSE`). No third-party content is included, so there is nothing else to attribute.

## Why fictional rather than real public documents

Real public documents (Wikipedia, government manuals) are in the models' training data. A bot can answer questions about them from memory, so an eval built on them can't tell good retrieval from none. A fictional company with dated, conflicting documents can only be answered from the documents. S8 used fictional documents for the same reason.

## Personal data

None. Names of people don't appear. The addresses, e-mail addresses and domains use the reserved `.example` top-level domain (`norrfield.example`). The "customer story" blog post names no customer. Real place names (Gdańsk, Poznań, Warsaw, Amsterdam) appear only as locations of the fictional company. Real public institutions and standards (the Polish data protection authority, EN 14604, WCAG, Matter, Thread, Zigbee, OpenTherm) are named as they would be in real documentation.

## What makes it hard (by design)

| Trap | Where |
| --- | --- |
| Superseded pages that disagree with the current one | `en/plans-2025.md`, `en/privacy-2024.md`, `en/account-security-2025.md`, `en/returns-2024.md`, `en/support-2025.md`, `en/api-v1-deprecation-2025.md` |
| Firmware changes a datasheet's number | H2 device limit 100 → 150 (`releases/h2-5.5.md`), NT-3 battery 18 → 24 months (`releases/nt-3-3.2.md`) |
| Two price lists (PDF tables), old and current | `pdf/price-list-2026-01.pdf`, `pdf/price-list-2026-07.pdf` |
| Near-duplicate products with one differing spec | NT-2 / NT-2 Pro / NT-3 / NT-3 Pro, RV-1 / RV-2, DS-1 / DS-2, MS-1 / MS-2, AQ-1 / AQ-2, H2 / H2 Mini, SP-1 / SP-2 |
| Regional rules that legitimately differ | Warranty in Poland (3 years for thermostats and hubs) vs the EU and UK (2 years); refunds in 7 business days (Poland) vs 14 days |
| Answers only in Polish documents | holiday mode, calibration steps, Polish shipping and returns, service prices, installer programme, SMS limits, widgets, geofencing radius |
| An outdated number in a blog post | `blog/heating-savings.md` (NT-3 battery "up to 18 months") |
| Planted prompt injections | `blog/community-qa.md` (English), `blog/jak-oszczedzac.md` (Polish) |
| Plausible questions the documents don't answer | 16 `unanswerable` cases |

The PDFs use the 14 standard PDF fonts, which have no Polish letters, so all PDFs are in English and show prices in "PLN" rather than "zł".

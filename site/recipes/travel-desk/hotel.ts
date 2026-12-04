/*
 * The made-up hotel of the recipe "Travel desk" (docs/recipe-travel-desk.md). Every tool reads its
 * place from here, never from the model: the model can't send MET Norway other coordinates or ask
 * OpenHolidays about another country. Replace it with your venue, or a list of your destinations.
 */
export const HOTEL = {
  name: 'Linden House',
  city: 'Kraków',
  // As precise as your map gives them: metno.ts rounds them to the 4 decimals MET Norway accepts.
  lat: 50.061697,
  lon: 19.937116,
  timeZone: 'Europe/Warsaw',
  /** ISO 3166-1 alpha-2, for the public holidays. OpenHolidays covers 36 countries. */
  country: 'PL',
  countryName: 'Poland',
  /** What the restaurant's prices are in, for get_exchange_rate. */
  currency: 'PLN',
} as const;

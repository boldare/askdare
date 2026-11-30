// What the e2e mock answers in the console video (MOCK_OPENAI_ANSWERS), instead of its echo:
// Brightloop's fictional facts from site/knowledge/, by the visitor's exact message. `usage` is a
// turn's tokens as a model with the knowledge base would report them, so the dashboard has a cost.
const turn = (input, output) => ({ input, output });

export default {
  'What does the Business plan include?': {
    text: [
      'The **Business** plan is €15 per user per month, with no limit on users. On top of Team, it adds:',
      '',
      '- **Single sign-on** with SAML (Okta, Microsoft Entra ID, Google Workspace)',
      '- An **audit log** that keeps a year of sign-ins, permission changes and exports',
      '- **1 TB** of storage and **priority support**',
      '',
      'Paying yearly saves 20%, and every paid plan starts with a 14-day free trial.',
    ].join('\n'),
    usage: turn(7200, 140),
  },
  'What are your support hours?': {
    text: 'Our team answers **Monday to Friday, 9:00–17:00 CET**. The fastest way in is **Help → Contact support** in the app.',
    usage: turn(5900, 60),
  },
  'Where is our data stored?': {
    text: 'In the **European Union**: Frankfurt, with backups in Amsterdam. It is encrypted in transit (TLS 1.3) and at rest (AES-256).',
    usage: turn(7000, 70),
  },
  'Is there a discount for schools?': {
    text: 'Yes: registered **schools and non-profits get 50% off** the Business plan. Write to the support team with proof of status.',
    usage: turn(7100, 60),
  },
  'Can we get a demo for our team?': {
    text: 'Gladly. Leave your details below and the sales team will set up a demo.',
    form: true,
    usage: turn(5700, 50),
  },
  'Can you import our boards from another tool?': {
    text: 'I couldn’t find anything about importing boards in Brightloop’s documents, so I can’t say for sure. The support team will know.',
    usage: turn(7300, 60),
  },
  'How do I cancel?': {
    text: 'In **Settings → Billing**, at any time. Monthly plans aren’t refunded; yearly plans cancelled within 30 days are refunded in full.',
    usage: turn(7000, 70),
  },
};

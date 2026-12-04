import { defineForm } from '@boldare/askdare';

/** A sales lead, for the CRM. */
export const leadForm = defineForm({
  name: 'lead',
  description:
    'Contact details for the sales team. Show it when the visitor wants a quote, a demo or a call.',
  title: 'Talk to sales',
  fields: [
    { name: 'name', type: 'text', label: 'Name', required: true },
    { name: 'email', type: 'email', label: 'Work email', required: true },
    { name: 'company', type: 'text', label: 'Company' },
    {
      name: 'topic',
      type: 'select',
      label: 'What are you interested in?',
      options: [
        { value: 'pricing', label: 'Pricing' },
        { value: 'demo', label: 'A demo' },
        { value: 'other', label: 'Something else' },
      ],
      toModel: true,
    },
    {
      name: 'consent',
      type: 'consent',
      label: 'Our sales team may contact me about my request.',
      required: true,
    },
  ],
  done: 'Thanks! Someone from sales will write to you within one working day.',
});

/** Contact details for a person from support, posted to Slack. */
export const handoffForm = defineForm({
  name: 'handoff',
  model: false,
  title: 'How can we reach you?',
  fields: [
    { name: 'name', type: 'text', label: 'Name' },
    { name: 'email', type: 'email', label: 'Email', required: true },
    { name: 'message', type: 'textarea', label: 'What do you need help with?', maxLength: 1000 },
  ],
});

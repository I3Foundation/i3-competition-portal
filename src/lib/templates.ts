/**
 * Starter email templates. An admin adds these to the active season from the
 * Templates tab and edits them there; nothing reads this list after that.
 *
 * Placeholders: {{first_name}}, {{org_name}}, {{sender_name}}.
 * The unsubscribe footer is appended automatically on send, so it is not here.
 */
export type StarterTemplate = {
  kind: 'teacher' | 'business_owner';
  name: string;
  subject: string;
  body_text: string;
};

const lines = (...l: string[]) => l.join('\n');

export const STARTER_TEMPLATES: StarterTemplate[] = [
  // --- Recruiting: teachers -------------------------------------------------
  {
    kind: 'teacher', name: 'First invitation',
    subject: 'Inviting {{org_name}} students to the I³ Competition',
    body_text: lines(
      'Hi {{first_name}},', '',
      "I'm reaching out from the I³ Competition, a free program where high school students team up with local small businesses to build them a website, app or social media presence over about 14 weeks, coached by professional mentors.", '',
      "We're looking for teachers at {{org_name}} who know a few students who would enjoy it. Teams of 3 to 5 work best, and no prior coding experience is needed.", '',
      'Would you be open to a 15 minute call, or should I send a one-page summary you could pass along?', '',
      'Thank you,', '{{sender_name}}', 'I³ Competition',
    ),
  },
  {
    kind: 'teacher', name: 'Follow-up',
    subject: 'Re: Inviting {{org_name}} students to the I³ Competition',
    body_text: lines(
      'Hi {{first_name}},', '',
      'Just following up on my note about the I³ Competition in case it got buried. No problem at all if the timing is wrong this year. A one-line reply either way would really help us plan.', '',
      'Thanks,', '{{sender_name}}',
    ),
  },
  {
    kind: 'teacher', name: 'Thanks for replying',
    subject: 'Next steps for {{org_name}} and the I³ Competition',
    body_text: lines(
      'Hi {{first_name}},', '',
      'Thank you for getting back to me. Here is how students from {{org_name}} can get started:', '',
      '1. Each student fills in a short sign-up form (I can send the link for you to share).',
      '2. We group them into a team and introduce them to a mentor.',
      '3. The team picks a local business from our registry and starts outreach.', '',
      'Is there a good time this week for a quick call to answer any questions?', '',
      'Best,', '{{sender_name}}',
    ),
  },
  {
    kind: 'teacher', name: 'Info session invite',
    subject: 'Info session for {{org_name}} students',
    body_text: lines(
      'Hi {{first_name}},', '',
      "We're running a short online info session for students curious about the I³ Competition. It's 30 minutes, covers what teams build and how mentoring works, and leaves plenty of time for questions.", '',
      'Would you be willing to share it with students at {{org_name}}? I can send a flyer with the date and link.', '',
      'Thanks so much,', '{{sender_name}}',
    ),
  },

  // --- Partnering: business owners -------------------------------------------
  {
    kind: 'business_owner', name: 'First approach',
    subject: 'Free website help for {{org_name}}',
    body_text: lines(
      'Hello {{first_name}},', '',
      "We're a team of high school students taking part in the I³ Competition. Over the next few months we'll build a website, app or social media presence for a local business, free of charge and with guidance from professional mentors.", '',
      "We'd love to do that for {{org_name}}. It takes about an hour of your time up front so we understand what you need, then occasional feedback as we go.", '',
      'Would you be interested in hearing more?', '',
      'Thank you,', '{{sender_name}}',
    ),
  },
  {
    kind: 'business_owner', name: 'Follow-up',
    subject: 'Re: Free website help for {{org_name}}',
    body_text: lines(
      'Hello {{first_name}},', '',
      "Just checking whether you saw our note about building something for {{org_name}} as part of the I³ Competition. If now isn't a good time, a quick reply letting us know would be great.", '',
      'Thanks,', '{{sender_name}}',
    ),
  },
  {
    kind: 'business_owner', name: 'Schedule a kickoff',
    subject: 'Kickoff call with {{org_name}}',
    body_text: lines(
      'Hello {{first_name}},', '',
      "Thank you for agreeing to work with us! We'd like to set up a 30 to 45 minute kickoff call to learn about {{org_name}}, your customers, and what would help you most.", '',
      'Could you share two or three times that work for you next week? We can meet by video or in person.', '',
      'Looking forward to it,', '{{sender_name}}',
    ),
  },
  {
    kind: 'business_owner', name: 'Progress update',
    subject: 'Update on your project for {{org_name}}',
    body_text: lines(
      'Hello {{first_name}},', '',
      "Here's a quick update on what we've built for {{org_name}} so far:", '',
      '- [what you finished]',
      '- [what you are working on next]', '',
      "We'd really value your feedback. Is there anything you'd like us to change or focus on?", '',
      'Thanks,', '{{sender_name}}',
    ),
  },
];

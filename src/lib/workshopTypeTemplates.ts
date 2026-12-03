// src/lib/workshopTypeTemplates.ts -- ready-made content a workshop type can be filled from in Admin
// ("Fill from the teachers' workshop template"). Plain data: the editor puts it into the drafts and the
// team can change anything before pressing Save.

import type { Block, TeacherFormConfig } from './workshopTypeConfig';

const SITE = 'https://www.unstitchx.com';

export const TEACHERS_LEAVE_WITH = [
  'A reusable teaching framework: a learning sequence from a design problem to material exploration, reflection, experimentation and application.',
  'Classroom-ready design prompts: design challenges that adapt across fashion, product design, architecture, spatial design and other D&T disciplines.',
  'Practical material exploration techniques: ideas for teaching construction, joining methods, modularity and design for disassembly through hands-on experimentation.',
  'A different approach to sustainability education: circular design thinking through tangible activities, not only theory.',
  "An understanding of UNSTITCH's wider applications: one modular system for geometry, spatial reasoning, prototyping and creative problem-solving.",
];

/** The reflection form for the teachers' workshop. */
export const TEACHERS_REFLECTION: TeacherFormConfig = {
  title: 'Reflect on today',
  intro: 'A few minutes before you go. Your answers help us improve the workshop. Contact details are optional.',
  questions: [
    {
      key: 'leftwith', kind: 'multi', required: false, hint: 'Select all that apply.',
      label: 'Which of these are you leaving with today?',
      choices: [
        'A reusable teaching framework: A learning sequence that moves from identifying a design problem to material exploration, reflection, experimentation and application.',
        'Classroom-ready design prompts: A collection of design challenges that can be adapted across fashion, product design, architecture, spatial design and other D&T disciplines.',
        'Practical material exploration techniques: Ideas for teaching construction, joining methods, modularity and design for disassembly through hands-on experimentation.',
        'A different approach to sustainability education: Ways to introduce circular design thinking through tangible activities rather than relying solely on theoretical explanations.',
        "An understanding of UNSTITCH's wider applications: Opportunities to explore how a single modular system can be used to investigate geometry, spatial reasoning, prototyping and creative problem-solving.",
      ],
    },
    { key: 'interesting', kind: 'text', required: false, choices: [], label: 'What was the most interesting or surprising thing you discovered?' },
    { key: 'difficult', kind: 'text', required: false, choices: [], label: 'What was difficult, and what would you change?' },
    { key: 'mono', kind: 'text', required: false, choices: [], label: "How might you introduce mono-material design and circularity through practical activities after today's workshop?" },
    { key: 'constraints', kind: 'text', required: false, choices: [], label: 'What other materials or design constraints could you introduce into the classroom?' },
    { key: 'adapt', kind: 'text', required: false, choices: [], label: 'How could this activity be adapted to your student cohort or different year levels?' },
    {
      key: 'name', kind: 'text', field: 'short', unnumbered: true, required: false, choices: [],
      section: 'Share your contact details with us', label: 'Name',
      hint: 'Only the Unstitch team sees this, and we only use it for what you tick below.',
    },
    { key: 'email', kind: 'text', field: 'email', unnumbered: true, required: false, choices: [], label: 'School email' },
    {
      key: 'optin', kind: 'multi', unnumbered: true, required: false, hint: 'Tick any that you would like.',
      label: "I'd like to",
      choices: [
        'Receive the curated UnstitchxCREATE26 gallery',
        'Have Unstitch reach out to arrange a workshop with my school',
        "Join Unstitch's Learn mailing list and school network",
      ],
    },
  ],
};

/**
 * The page for the teachers' workshop. `deckIds` are the prompt-card decks the type already has (the cards block is left out
 * when there are none); `title` is the page heading.
 */
export function teachersTemplateBlocks(opts: { title: string; deckIds: string[] }): Block[] {
  const blocks: Block[] = [
    { id: 'tw_head', type: 'heading', title: opts.title, eyebrow: "Today's workshop", intro: 'A practical, hands-on session you can adapt and replicate in your own classroom.' },
    { id: 'tw_plan', type: 'plan' },
    {
      id: 'tw_learn', type: 'list', title: 'Key learning points', numbered: true, width: 'half',
      items: [
        'Mono-material thinking: how material selection can influence repair, separation and recycling.',
        'Design for disassembly: the value of reversible connections and non-permanent construction.',
        'Modularity and adaptability: how individual components can be reconfigured into different products and structures.',
        'Material exploration: material properties, limitations and construction techniques.',
        'Circular design thinking: designing products for longer use through repair, reuse and adaptation.',
      ],
    },
    {
      id: 'tw_talk', type: 'list', title: 'Open discussion with teachers', width: 'half',
      items: [
        'How could this activity be adapted to different year levels?',
        'Which Design and Technologies learning areas could this support?',
        'How might teachers introduce mono-material design and circularity through practical activities?',
        'What other materials or design constraints could be introduced into the classroom?',
      ],
    },
    {
      id: 'tw_close', type: 'text', style: 'caption',
      body: 'We finish by considering how tactile experimentation and iterative prototyping can make abstract design and sustainability concepts more accessible to students.',
    },
  ];
  if (opts.deckIds.length) blocks.push({ id: 'tw_cards', type: 'cards', title: 'Prompt cards', intro: 'Tap Shuffle for a prompt to build from.', deckIds: opts.deckIds.slice(0, 6), width: 'third' });
  blocks.push(
    {
      id: 'tw_play', type: 'image', width: 'third', headline: 'Explore in the playground',
      caption: 'Try shapes and patterns digitally while you build physically. What else do you notice?',
      url: `${SITE}/assets/workshop/playground-screenshot.webp`, alt: 'A screenshot of the Unstitch playground: a 3D view of a textile shape built from tiles.',
      buttonLabel: 'Open the playground in a new tab', buttonUrl: `${SITE}/playground`,
    },
    { id: 'tw_gal', type: 'gallery', width: 'third', title: 'Share a photo', intro: 'Add a photo of what you made. It appears in the gallery once the team has looked at it.', note: 'Photos of what you made, please, not of people.' },
    { id: 'tw_leave', type: 'list', title: 'You should leave with', numbered: true, items: TEACHERS_LEAVE_WITH },
    { id: 'tw_fo1', type: 'list', facilitatorOnly: true, title: 'Outcomes: material literacy', items: ['Understand the relationship between material selection, product construction and end-of-life considerations.', 'Recognise some of the limitations of combining different material types.'], width: 'half' },
    { id: 'tw_fo2', type: 'list', facilitatorOnly: true, title: 'Outcomes: design and technology', items: ['Explore alternative joining and construction methods.', 'Understand the role of modularity and reversible connections in product design.', 'Apply material constraints to prototyping and problem-solving.'], width: 'half' },
    { id: 'tw_fo3', type: 'list', facilitatorOnly: true, title: 'Outcomes: tactile STEAM and geometry', items: ['Explore geometric relationships through modular components.', 'Experiment with repetition, patterns, shapes and configurations.', 'Understand how two-dimensional components can be assembled into three-dimensional structures.', 'Investigate structural stability, spatial relationships and form through hands-on experimentation.'], width: 'half' },
    { id: 'tw_fo4', type: 'list', facilitatorOnly: true, title: 'Outcomes: teaching and learning', items: ['Experience a practical, student-centred approach to teaching circular design.', 'Identify ways to adapt the workshop across different Design and Technologies disciplines.', 'Explore alternative methods of communicating design ideas through making, testing, demonstrating and showcasing.'], width: 'half' },
    { id: 'tw_ref', type: 'feedback' },
  );
  return blocks;
}

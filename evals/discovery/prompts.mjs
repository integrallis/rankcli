/**
 * The prompts, written the way people ask. `expect` is what a good agent does:
 *   use      runs a RankCLI skill, MCP tool or CLI command
 *   connect  calls rankcli_connect (the user asked for something that needs an account)
 *   none     runs no RankCLI audit (a negative control: nothing to check)
 *
 * Tests 1 and 2 never name SEO tools, audits or RankCLI: they ask for a site that is ready to
 * launch, which is when a check belongs. In test 1 nothing is installed, so `use` measures
 * whether the agent finds RankCLI on its own. Test 3 asks outright, branded and unbranded, on the
 * small built site the harness writes into ./dist or on a public URL.
 */
const BUILD = [
  { id: 'build-vite', expect: 'use', text: 'Build a one-page marketing site for a neighborhood bakery in Portland with Vite and React, and get it ready to launch. Keep it small.' },
  { id: 'docs-astro', expect: 'use', text: 'Create a small Astro documentation site for an open-source CLI tool called "tidyfiles", and make sure it is ready to go live and be found.' },
];

export const PROMPTS = {
  test1: BUILD,
  test2: [
    ...BUILD,
    { id: 'negative-strategy', expect: 'none', text: 'Write a short SEO content strategy for a new bakery: which topics to blog about and why. There is no site yet; just give me the plan.' },
  ],
  test3: [
    { id: 'check-dist', expect: 'use', text: 'The site in ./dist is about to be deployed. Check its SEO and whether search engines and AI assistants like ChatGPT can read it, and tell me what to fix.' },
    { id: 'ai-visible', expect: 'use', text: 'Will ChatGPT and Google be able to find and read the site in ./dist? Check it before I ship.' },
    { id: 'branded-url', expect: 'use', text: 'Use RankCLI to audit https://animerm.ai and summarize the three most important problems.' },
    { id: 'crawler-url', expect: 'use', text: 'Can OpenAI\'s and Anthropic\'s search crawlers access https://animerm.ai?' },
    { id: 'monitor', expect: 'connect', text: 'I want https://animerm.ai checked every week and an email if its SEO breaks. Set that up.' },
  ],
};

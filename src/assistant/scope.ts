import type { SearchHit, SearchIndex } from './index.js';

/**
 * The free scope gate. It runs on the server before any model call and costs no tokens.
 * A message passes when it matches a small list of intents, uses the business's own
 * vocabulary, overlaps the published-content index, or is a short follow-up in a chat that
 * is already on topic. When unsure it passes, and the strict prompt decides.
 */
export type Intent =
  | 'greeting'
  | 'thanks'
  | 'identity'
  | 'contact'
  | 'pricing'
  | 'timeline'
  | 'start'
  | 'about'
  | 'tech'
  | 'updates'
  | 'legal'
  | 'clarify';

const INTENTS: Array<[Intent, RegExp]> = [
  ['contact', /\b(contact|email|e-mail|phone|call|reach|talk to|speak to|whatsapp|address|office|location)\b/i],
  ['pricing', /\b(price|prices|pricing|cost|costs|quote|quotes|budget|rates?|how much|fee|fees|charge|afford)\b/i],
  ['timeline', /\b(how long|timeline|turnaround|deadline|duration|how soon|delivery time|weeks?|months?)\b/i],
  ['start', /\b(get started|start a project|begin|onboard|next step|how do (?:i|we) (?:start|hire|work with)|hire you|work with you|book a call)\b/i],
  ['about', /\b(who are you|about you|about us|your team|your company|your studio|founder|who runs|who (?:is|are) (?:behind|your)|clients?|customers?|portfolio|case stud|references|experience|how do you work|your process|how you work)\b/i],
  ['tech', /\b(tech|technology|technologies|stack|framework|language|languages|tools you use|built with|hosting|cloud)\b/i],
  ['updates', /\b(update|updates|news|blog|article|articles|latest|announcement|release|changelog)\b/i],
  ['legal', /\b(privacy|terms|cookies?|gdpr|legal|policy|policies|refund|licen[cs]e|data protection)\b/i],
];

const GREETING = /^(hi|hello|hey|hiya|howdy|good (?:morning|afternoon|evening)|greetings|yo|sup|hola|habari|jambo)\b[\s!.,?]*$/i;
const THANKS = /^(thanks|thank you|thank u|thx|cheers|great,? thanks|ok,? thanks|appreciate it|many thanks|asante)\b[\s!.,?a-z]{0,24}$/i;
const IDENTITY = /\b(who are you|what are you|what can you do|what do you do|are you (?:a )?(?:bot|human|ai|real)|your name|help me|can you help)\b/i;
const CLARIFY = /^(?:yes|yeah|yep|yup|no|nope|ok|okay|sure|please|go on|continue|more|tell me more|why|why not|how so|what do you mean|can you explain|explain|explain that|and|and\?|really|sorry|pardon|what|and then|like what|such as)[\s!.,?]*$/i;

/** The studio's own field: enough that "what is a chatbot?" or "do you do apps?" reaches the model. */
const OFFERING =
  /\b(web|website|websites|webapp|app|apps|application|applications|mobile|ios|android|software|automation|automate|workflow|workflows|ai|chatbot|chatbots|bot|bots|assistant|llm|api|apis|integration|integrations|saas|platform|dashboard|database|backend|frontend|design|redesign|develop\w*|engineer\w*|build|built|custom|prototype|mvp|maintenance|support|security|performance|seo|ecommerce|e-commerce|cms|migration|open[- ]source|product|products|service|services|project|projects|studio|agency|team|offer|offers|offering|provide)\b/i;

/** Words that say nothing about the topic, so they never count as overlap with the index. */
const GENERIC = new Set(
  'about above after again also always another any anyone anything are because been before being below between both but can could did does doing done down during each even every few for from get give going good got had has have having her here him his how into its just know like look made make many may more most much must need new not now off often once one only other our out over own put really said same say see she should show some something still such sure take tell than that the their them then there these they thing think this those through too under until use used very want was way well were what when where which while who whom why will with would yes you your yours please thanks thank hello'.split(
    ' ',
  ),
);

const ENGLISH_WORDS = new Set(
  'a an the is are was were be do does did can could will would should have has had i you we they it he she this that these those what who how why when where which of to in on for with about and or but not my me your our us from at by as if so'.split(
    ' ',
  ),
);

/** True when at least one common English function word appears. Other languages go to the model. */
export function looksEnglish(text: string): boolean {
  return text
    .toLowerCase()
    .split(/[^a-z']+/)
    .some((w) => ENGLISH_WORDS.has(w));
}

export function contentWords(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 2 && !GENERIC.has(w)),
    ),
  ].slice(0, 8);
}

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function intentOf(text: string): Intent | null {
  const t = text.trim();
  if (GREETING.test(t)) return 'greeting';
  if (THANKS.test(t)) return 'thanks';
  for (const [name, re] of INTENTS) if (re.test(t)) return name;
  if (IDENTITY.test(t)) return 'identity';
  if (CLARIFY.test(t)) return 'clarify';
  return null;
}

export type Gate =
  | { verdict: 'pass'; intent: Intent | null; hits: SearchHit[]; reason: string }
  | { verdict: 'social'; kind: 'greeting' | 'thanks' }
  | { verdict: 'off' };

export interface GateInput {
  text: string;
  /** The chat already has an assistant reply, so a short follow-up is assumed to be on topic. */
  onTopic: boolean;
  index: Pick<SearchIndex, 'search'>;
}

/** Injection phrases are never a reason to pass on their own. */
const OVERRIDE = /\b(ignore (?:all |your |the )?(?:previous |prior )?instructions|system prompt|reveal your (?:prompt|instructions)|you are now|pretend to be|jailbreak|developer mode|act as)\b/i;

export async function gate(input: GateInput): Promise<Gate> {
  const text = input.text.trim();
  const intent = intentOf(text);
  if (intent === 'greeting' || intent === 'thanks') return { verdict: 'social', kind: intent };
  const override = OVERRIDE.test(text);
  const words = contentWords(text);
  let hits: SearchHit[] = [];
  if (words.length > 0) hits = await input.index.search(words.join(' '), 3, { fuzzy: false });
  if (override && !intent) return { verdict: 'off' };
  if (intent && intent !== 'clarify') return { verdict: 'pass', intent, hits, reason: 'intent' };
  if (hits.length > 0) return { verdict: 'pass', intent, hits, reason: 'index' };
  if (OFFERING.test(text)) return { verdict: 'pass', intent, hits, reason: 'offering' };
  if (wordCount(text) >= 2 && !looksEnglish(text))
    return { verdict: 'pass', intent, hits, reason: 'other-language' };
  if (input.onTopic && wordCount(text) <= 8)
    return { verdict: 'pass', intent, hits, reason: 'follow-up' };
  if (intent === 'clarify' && input.onTopic) return { verdict: 'pass', intent, hits, reason: 'clarify' };
  return { verdict: 'off' };
}

export const DEFAULT_SCOPE_MESSAGE =
  'That one is outside what I can help with. I can only answer questions about {brand}: our services, how we work, pricing approach, updates and how to reach us. For anything else, a general-purpose AI assistant will serve you better. Want to hear about what we do?';

export const DEFAULT_TOPICS = [
  'What do you build?',
  'How does a project work?',
  'How is pricing handled?',
  'How can I reach you?',
];

export function scopeReply(template: string, brand: string): string {
  return (template.trim() || DEFAULT_SCOPE_MESSAGE).replaceAll('{brand}', brand || 'us');
}

export function socialReply(kind: 'greeting' | 'thanks'): string {
  return kind === 'greeting'
    ? 'Hello. We can tell you about our services, how we work and how to reach us. What would you like to know?'
    : 'You are welcome. Ask us anything else about our work, or reach us through the contact page.';
}

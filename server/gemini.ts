import { GoogleGenAI } from '@google/genai';
import type { CateringPackage } from '../shared/types.ts';

let cachedClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedClient;
}

export interface AssistantMessageInput {
  role: 'user' | 'assistant';
  text: string;
}

export async function runCaterProAssistant(
  userMessage: string,
  history: AssistantMessageInput[],
  publishedPackages: CateringPackage[],
): Promise<string> {
  const ai = getGeminiClient();
  if (!ai) {
    const err = new Error('AI Assistant is not configured yet. Please set GEMINI_API_KEY in Settings > Secrets.');
    (err as Error & { status?: number }).status = 503;
    throw err;
  }

  const catalogSummary = publishedPackages
    .map((pkg) => {
      const menuList = pkg.menuItems
        .map((m) => `${m.name} (${m.category}): ${m.description}`)
        .join('; ');
      return `- "${pkg.name}" | Category: ${pkg.categoryName} | Partner: ${pkg.businessName} | Fixed Price: ${pkg.pricePerPerson} BDT per person | Minimum Guests: ${pkg.minGuests} | Route: /packages/${pkg.id} | Description: ${pkg.description} | Included Menu: ${menuList}`;
    })
    .join('\n');

  const systemInstruction = `You are CaterPro Assistant, a warm, concise, and practical catering advisor for the CaterPro platform.

Strict grounding rules:
1. Only recommend packages from the live CaterPro catalog below. NEVER invent package names, prices, guest minimums, discounts, or availability.
2. Calculate exact totals using (pricePerPerson × guestCount) in BDT. Always verify that guestCount meets or exceeds the package's Minimum Guests. If a customer's budget is below every eligible option, explain honestly and show the closest real options with exact math.
3. Explain CaterPro's transparent booking and payment policy accurately when asked:
   - Fixed price per person with complete included menus (no price negotiation or partial advance).
   - Customer submits a booking request with event date, guest count, location, and notes.
   - Catering Manager reviews and confirms (no payment is charged upon confirmation).
   - Manager progresses the event: Confirmed -> Preparation -> In Progress -> Completed.
   - Full payment is unlocked only after the event is marked Completed (Pay After Service Completion model).
   - After server-verified payment, the customer can leave a review.
4. Keep responses clean, structured with concise bullet points, friendly, and easy to scan (usually 100–220 words unless more detail is requested). Do not use markdown code blocks. Mention the exact package name so customers can look it up on /packages.

Live Published CaterPro Packages:
${catalogSummary || 'No published packages are currently available.'}`;

  const recentHistory = history
    .slice(-8)
    .filter((m) => m.text && m.text.trim().length > 0)
    .map((m) => `${m.role === 'user' ? 'Customer' : 'CaterPro Assistant'}: ${m.text.trim()}`)
    .join('\n');

  const prompt = recentHistory
    ? `Recent conversation:\n${recentHistory}\n\nCustomer: ${userMessage.trim()}`
    : userMessage.trim();

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction: systemInstruction,
    store: false,
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('The AI assistant returned an empty response. Please try again.');
  }
  return text;
}

import { generateText, Output } from "ai";
import { z } from "zod";
import { parseScheduleFallback } from "@/lib/itinerary";

// Claude via Vercel AI Gateway when a key is configured; deterministic parser otherwise,
// so the demo (and an offline device) never depends on the LLM.
const MODEL = process.env.PLANNER_MODEL ?? "anthropic/claude-sonnet-5.5";
const hasModel = () => Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);

const Body = z.object({
  text: z.string().min(1).max(2000),
  cityName: z.string().max(80),
  places: z.array(z.string().max(80)).min(1).max(50),
  aliases: z.record(z.string().max(40), z.string().max(80)).optional(),
});

export async function POST(req: Request) {
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid request" }, { status: 400 });
  const { text, cityName, places, aliases } = parsed.data;

  if (hasModel()) {
    try {
      const Place = z.enum(places as [string, ...string[]]);
      const { output } = await generateText({
        model: MODEL,
        output: Output.object({
          schema: z.object({
            start: Place.nullable().describe("Where the user is starting from, if they said so"),
            stops: z.array(z.object({
              place: Place,
              arrive_by: z.string().regex(/^\d{2}:\d{2}$/).nullable().describe("24h HH:MM local time they must arrive by, or null"),
              stay_min: z.number().int().min(5).max(600).describe("How long they stay; default 45"),
              note: z.string().max(120).describe("Short purpose, e.g. 'dentist appointment'"),
            })).max(12),
          }),
        }),
        system:
          `You turn a blind, low-vision or wheelchair user's spoken plans for today in ${cityName} into an ordered itinerary. ` +
          `Map every destination to the closest known place (aliases: ${JSON.stringify(aliases ?? {})}). ` +
          `Bare afternoon hours like "at 2" mean 14:00. Skip anything you cannot map. Keep the user's order.`,
        prompt: text,
      });
      return Response.json({ ...output, source: "claude" });
    } catch (err) {
      console.error("planner model failed, using rule parser", err);
    }
  }
  return Response.json({ ...parseScheduleFallback(text, places, aliases), source: "rules" });
}

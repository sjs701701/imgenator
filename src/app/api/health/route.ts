export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return Response.json(
    { ok: true, app: "tone-studio" },
    { headers: { "Cache-Control": "no-store" } },
  );
}

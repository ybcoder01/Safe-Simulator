import { createSafeAppManifest } from "@/lib/api/safe-app-manifest";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    createSafeAppManifest(
      "Review an unsigned Safe transaction before opening Safe's native confirmation.",
    ),
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

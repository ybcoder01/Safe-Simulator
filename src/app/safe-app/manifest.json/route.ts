import { createSafeAppManifest } from "@/lib/api/safe-app-manifest";

export const dynamic = "force-dynamic";

export function GET() {
  return Response.json(
    createSafeAppManifest(
      "Review a Safe transaction with deterministic evidence before opening Safe's native confirmation.",
    ),
    {
      headers: {
        "Cache-Control": "no-store",
      },
    },
  );
}

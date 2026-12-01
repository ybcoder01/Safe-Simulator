import type { MetadataRoute } from "next";

import liveExample from "@/lib/public-live-example.json";

const siteUrl = "https://safe-inspector.vercel.app";
const liveExamplePath = `/safe/${liveExample.chainId}/${liveExample.safe}/tx/${liveExample.safeTxHash}`;

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: siteUrl,
      changeFrequency: "weekly",
      priority: 1,
    },
    {
      url: `${siteUrl}/use-with-safe`,
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${siteUrl}/safes`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    {
      url: `${siteUrl}${liveExamplePath}`,
      changeFrequency: "daily",
      priority: 0.7,
    },
  ];
}

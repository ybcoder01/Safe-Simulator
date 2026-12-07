import { describe, expect, it } from "vitest";

import {
  createSafeAppManifest,
  safeAppName,
} from "../../../../src/lib/api/safe-app-manifest";

describe("Safe App manifest", () => {
  it("labels Preview deployments explicitly", () => {
    expect(safeAppName("preview")).toBe("Safe Inspector Preview");
  });

  it("uses the product name in Production", () => {
    expect(safeAppName("production")).toBe("Safe Inspector");
  });

  it("preserves the requested description and icon", () => {
    expect(
      createSafeAppManifest("Review before signing.", "production"),
    ).toEqual({
      name: "Safe Inspector",
      description: "Review before signing.",
      iconPath: "safe-app-icon.svg",
    });
  });
});

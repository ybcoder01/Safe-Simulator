export type SafeAppManifest = {
  name: string;
  description: string;
  iconPath: string;
};

export function safeAppName(vercelEnvironment = process.env.VERCEL_ENV) {
  return vercelEnvironment === "preview"
    ? "Safe Inspector Preview"
    : "Safe Inspector";
}

export function createSafeAppManifest(
  description: string,
  vercelEnvironment = process.env.VERCEL_ENV,
): SafeAppManifest {
  return {
    name: safeAppName(vercelEnvironment),
    description,
    iconPath: "safe-app-icon.svg",
  };
}

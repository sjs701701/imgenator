import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@openai/codex", "sharp"],
  poweredByHeader: false,
};

export default nextConfig;
